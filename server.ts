import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DIST_DIR = path.resolve(__dirname, 'dist');
const HAS_DIST_BUILD = fs.existsSync(path.join(DIST_DIR, 'index.html'));
// Default to production static serving whenever dist/ exists unless explicit dev mode is requested.
const IS_DEV =
  process.env.NODE_ENV !== 'production' &&
  (process.env.SAJVIXO_DEV_MODE === '1' || !HAS_DIST_BUILD);

// Ephemeral in-memory WebRTC signaling rooms (only tiny SDP/ICE text — never file bytes)
const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const MAX_ROOMS = 500;
const MAX_PEERS_PER_ROOM = 2;
const ROOM_IDLE_TTL_MS = 10 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES_SOCKET = 60;
const RATE_MAX_MESSAGES_IP = 120;
const MAX_SOCKETS_PER_IP = 12;
const ROOM_CREATE_WINDOW_MS = 60_000;
const MAX_ROOMS_CREATED_PER_IP = 20;

// Root/project files that must NEVER be served over HTTP, even in dev middleware mode.
const BLOCKED_DEV_PATHS = new Set([
  '/server.ts',
  '/firestore.rules',
  '/firestore.rules.test.ts',
  '/draft_firestore.rules',
  '/firebase-blueprint.json',
  '/security_spec.md',
  '/package.json',
  '/bun.lock',
  '/eslint.config.js',
  '/tsconfig.json',
  '/vite.config.ts',
  '/metadata.json',
  '/walkthrough.md',
]);

function isBlockedDevRequest(rawPath: string): boolean {
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }
  const normalized = decoded.replace(/\\/g, '/').toLowerCase();
  if (BLOCKED_DEV_PATHS.has(normalized)) return true;
  if (
    normalized.startsWith('/.env') ||
    normalized.startsWith('/.git') ||
    normalized.startsWith('/.aistudio') ||
    normalized.includes('/../') ||
    normalized.endsWith('/..') ||
    normalized.endsWith('.map')
  ) {
    return true;
  }
  return false;
}

interface BeamPeer {
  ws: WebSocket;
  role: 'host' | 'guest';
  joinedAt: number;
}

interface BeamRoom {
  code: string;
  peers: BeamPeer[];
  lastActivity: number;
}

const rooms = new Map<string, BeamRoom>();
const ipActiveSockets = new Map<string, number>();
const ipMessageTimestamps = new Map<string, number[]>();
const ipRoomCreateTimestamps = new Map<string, number[]>();

function getClientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim().length > 0) {
    return xff.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isSameOriginUpgrade(req: http.IncomingMessage): boolean {
  const originHeader = req.headers.origin;
  // Non-browser clients / native tools may omit Origin; browsers always send Origin on WS upgrades.
  if (!originHeader) return true;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHost =
    (typeof forwardedHost === 'string' && forwardedHost.split(',')[0].trim()) ||
    req.headers.host ||
    '';
  if (!rawHost) return false;
  return parsedOrigin.host.toLowerCase() === rawHost.toLowerCase();
}

function pushWithinWindow(
  map: Map<string, number[]>,
  key: string,
  now: number,
  windowMs: number,
  maxCount: number
): boolean {
  const list = map.get(key) ?? [];
  while (list.length > 0 && now - list[0] > windowMs) {
    list.shift();
  }
  if (list.length >= maxCount) {
    map.set(key, list);
    return false;
  }
  list.push(now);
  map.set(key, list);
  return true;
}

function safeSend(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function removePeerFromRoom(ws: WebSocket, code: string | null): void {
  if (!code) return;
  const room = rooms.get(code);
  if (!room) return;
  const before = room.peers.length;
  room.peers = room.peers.filter((p) => p.ws !== ws);
  if (room.peers.length !== before) {
    room.lastActivity = Date.now();
    for (const remaining of room.peers) {
      safeSend(remaining.ws, { type: 'peer-left' });
    }
  }
  if (room.peers.length === 0) {
    rooms.delete(code);
  }
}

// Sweep stale signaling rooms and idle per-IP rate buckets every minute
const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastActivity > ROOM_IDLE_TTL_MS || room.peers.length === 0) {
      for (const peer of room.peers) {
        safeSend(peer.ws, { type: 'error', message: 'Beam room expired due to inactivity.' });
        peer.ws.close(1000, 'Room expired');
      }
      rooms.delete(code);
    }
  }
  for (const [ip, list] of ipMessageTimestamps.entries()) {
    const recent = list.filter((t) => now - t <= RATE_WINDOW_MS);
    if (recent.length === 0) ipMessageTimestamps.delete(ip);
    else ipMessageTimestamps.set(ip, recent);
  }
  for (const [ip, list] of ipRoomCreateTimestamps.entries()) {
    const recent = list.filter((t) => now - t <= ROOM_CREATE_WINDOW_MS);
    if (recent.length === 0) ipRoomCreateTimestamps.delete(ip);
    else ipRoomCreateTimestamps.set(ip, recent);
  }
}, 60_000);
sweepTimer.unref();

function sanitizeSignalPayload(signal: unknown): Record<string, unknown> | null {
  if (!signal || typeof signal !== 'object' || Array.isArray(signal)) return null;
  const rec = signal as Record<string, unknown>;
  const kind = rec.kind;
  if (kind === 'offer' || kind === 'answer') {
    if (typeof rec.sdp === 'string' && rec.sdp.length > 0 && rec.sdp.length <= 48_000) {
      return { kind, sdp: rec.sdp };
    }
    return null;
  }
  if (kind === 'ice') {
    if (rec.candidate === null) return { kind: 'ice', candidate: null };
    if (!rec.candidate || typeof rec.candidate !== 'object' || Array.isArray(rec.candidate)) {
      return null;
    }
    const c = rec.candidate as Record<string, unknown>;
    if (typeof c.candidate !== 'string' || c.candidate.length > 2048) return null;
    const cleanCandidate: Record<string, unknown> = { candidate: c.candidate };
    if (typeof c.sdpMid === 'string' && c.sdpMid.length <= 128) cleanCandidate.sdpMid = c.sdpMid;
    if (
      typeof c.sdpMLineIndex === 'number' &&
      Number.isInteger(c.sdpMLineIndex) &&
      c.sdpMLineIndex >= 0 &&
      c.sdpMLineIndex < 64
    ) {
      cleanCandidate.sdpMLineIndex = c.sdpMLineIndex;
    }
    if (typeof c.usernameFragment === 'string' && c.usernameFragment.length <= 128) {
      cleanCandidate.usernameFragment = c.usernameFragment;
    }
    return { kind: 'ice', candidate: cleanCandidate };
  }
  return null;
}

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self' https://apis.google.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://lh3.googleusercontent.com",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "child-src 'self' blob: https://*.firebaseapp.com https://accounts.google.com",
  "frame-src 'self' blob: https://*.firebaseapp.com https://accounts.google.com",
  "connect-src 'self' blob: ws: wss: https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Defense-in-depth HTTP security headers (no X-Frame-Options: DENY so preview iframe keeps working)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
    );
    const proto = req.headers['x-forwarded-proto'];
    if (req.secure || proto === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (!IS_DEV) {
      res.setHeader('Content-Security-Policy', PROD_CSP);
    }
    next();
  });

  // Minimal health check — avoids leaking live room count or internal metrics
  app.get('/api/beam/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = req.url || '';
    const pathname = reqUrl.split('?')[0];
    if (pathname !== '/ws/beam') {
      return;
    }

    if (!isSameOriginUpgrade(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const ip = getClientIp(req);
    const activeForIp = ipActiveSockets.get(ip) ?? 0;
    if (activeForIp >= MAX_SOCKETS_PER_IP) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    const ip = getClientIp(req);
    ipActiveSockets.set(ip, (ipActiveSockets.get(ip) ?? 0) + 1);
    let decremented = false;
    const releaseIpSlot = () => {
      if (decremented) return;
      decremented = true;
      const next = (ipActiveSockets.get(ip) ?? 1) - 1;
      if (next <= 0) ipActiveSockets.delete(ip);
      else ipActiveSockets.set(ip, next);
    };

    let joinedRoom: string | null = null;
    const msgTimestamps: number[] = [];

    ws.on('message', (raw) => {
      const now = Date.now();
      while (msgTimestamps.length > 0 && now - msgTimestamps[0] > RATE_WINDOW_MS) {
        msgTimestamps.shift();
      }
      if (
        msgTimestamps.length >= RATE_MAX_MESSAGES_SOCKET ||
        !pushWithinWindow(ipMessageTimestamps, ip, now, RATE_WINDOW_MS, RATE_MAX_MESSAGES_IP)
      ) {
        safeSend(ws, { type: 'error', message: 'Too many signaling messages. Please pause.' });
        return;
      }
      msgTimestamps.push(now);

      let parsed: unknown;
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        parsed = JSON.parse(text);
      } catch {
        safeSend(ws, { type: 'error', message: 'Invalid signaling frame.' });
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const msg = parsed as Record<string, unknown>;

      if (msg.type === 'ping') {
        safeSend(ws, { type: 'pong' });
        return;
      }

      if (msg.type === 'leave') {
        removePeerFromRoom(ws, joinedRoom);
        joinedRoom = null;
        return;
      }

      if (msg.type === 'join') {
        const rawCode = typeof msg.room === 'string' ? msg.room.trim().toUpperCase() : '';
        if (!ROOM_CODE_RE.test(rawCode)) {
          safeSend(ws, { type: 'error', message: 'Invalid 6-character Beam room code.' });
          return;
        }

        if (joinedRoom && joinedRoom !== rawCode) {
          removePeerFromRoom(ws, joinedRoom);
          joinedRoom = null;
        }

        let room = rooms.get(rawCode);
        if (!room) {
          if (rooms.size >= MAX_ROOMS) {
            safeSend(ws, {
              type: 'error',
              message: 'Signaling server is busy. Try manual pairing.',
            });
            return;
          }
          if (
            !pushWithinWindow(
              ipRoomCreateTimestamps,
              ip,
              now,
              ROOM_CREATE_WINDOW_MS,
              MAX_ROOMS_CREATED_PER_IP
            )
          ) {
            safeSend(ws, {
              type: 'error',
              message: 'Too many pairing rooms opened recently. Please wait a minute.',
            });
            return;
          }
          room = { code: rawCode, peers: [], lastActivity: now };
          rooms.set(rawCode, room);
        }

        const already = room.peers.find((p) => p.ws === ws);
        if (already) {
          safeSend(ws, {
            type: 'joined',
            room: rawCode,
            role: already.role,
            peerCount: room.peers.length,
          });
          return;
        }

        if (room.peers.length >= MAX_PEERS_PER_ROOM) {
          safeSend(ws, {
            type: 'error',
            message: 'This Beam room already has two paired devices.',
          });
          return;
        }

        const role: 'host' | 'guest' = room.peers.length === 0 ? 'host' : 'guest';
        room.peers.push({ ws, role, joinedAt: now });
        room.lastActivity = now;
        joinedRoom = rawCode;

        safeSend(ws, {
          type: 'joined',
          room: rawCode,
          role,
          peerCount: room.peers.length,
        });

        if (room.peers.length === 2) {
          for (const peer of room.peers) {
            safeSend(peer.ws, {
              type: 'peer-ready',
              initiator: peer.role === 'host',
            });
          }
        }
        return;
      }

      if (msg.type === 'signal') {
        if (!joinedRoom) {
          safeSend(ws, { type: 'error', message: 'Join a Beam room first.' });
          return;
        }
        const room = rooms.get(joinedRoom);
        if (!room) return;
        const cleanSignal = sanitizeSignalPayload(msg.signal);
        if (!cleanSignal) {
          safeSend(ws, { type: 'error', message: 'Malformed WebRTC signaling payload.' });
          return;
        }
        room.lastActivity = now;
        for (const peer of room.peers) {
          if (peer.ws !== ws) {
            safeSend(peer.ws, { type: 'signal', signal: cleanSignal });
          }
        }
      }
    });

    ws.on('close', () => {
      releaseIpSlot();
      removePeerFromRoom(ws, joinedRoom);
      joinedRoom = null;
    });

    ws.on('error', () => {
      releaseIpSlot();
      removePeerFromRoom(ws, joinedRoom);
      joinedRoom = null;
    });
  });

  if (IS_DEV) {
    // Block direct HTTP access to backend code, rules, manifests, and dotfiles even in dev mode
    app.use((req, res, next) => {
      if (isBlockedDevRequest(req.path)) {
        res.status(403).type('text/plain').send('Forbidden');
        return;
      }
      next();
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(
      express.static(DIST_DIR, {
        dotfiles: 'deny',
        index: 'index.html',
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (base === 'manifest.webmanifest') {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (base === 'sw.js') {
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Service-Worker-Allowed', '/');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `SAJVIXO server listening on http://0.0.0.0:${PORT} (${IS_DEV ? 'development' : 'production'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start SAJVIXO server:', err);
  process.exit(1);
});
