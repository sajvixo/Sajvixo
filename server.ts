import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Ephemeral in-memory WebRTC signaling rooms (only tiny SDP/ICE text — never file bytes)
const ROOM_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const MAX_ROOMS = 500;
const MAX_PEERS_PER_ROOM = 2;
const ROOM_IDLE_TTL_MS = 10 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 64 * 1024;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 60;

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

// Sweep stale signaling rooms every minute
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
    if (typeof c.sdpMLineIndex === 'number' && Number.isInteger(c.sdpMLineIndex) && c.sdpMLineIndex >= 0 && c.sdpMLineIndex < 64) {
      cleanCandidate.sdpMLineIndex = c.sdpMLineIndex;
    }
    if (typeof c.usernameFragment === 'string' && c.usernameFragment.length <= 128) {
      cleanCandidate.usernameFragment = c.usernameFragment;
    }
    return { kind: 'ice', candidate: cleanCandidate };
  }
  return null;
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/beam/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.size });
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
      // Leave any other upgrade paths untouched
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    let joinedRoom: string | null = null;
    const msgTimestamps: number[] = [];

    ws.on('message', (raw) => {
      const now = Date.now();
      while (msgTimestamps.length > 0 && now - msgTimestamps[0] > RATE_WINDOW_MS) {
        msgTimestamps.shift();
      }
      if (msgTimestamps.length >= RATE_MAX_MESSAGES) {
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

        // Leave any previous room first
        if (joinedRoom && joinedRoom !== rawCode) {
          removePeerFromRoom(ws, joinedRoom);
          joinedRoom = null;
        }

        let room = rooms.get(rawCode);
        if (!room) {
          if (rooms.size >= MAX_ROOMS) {
            safeSend(ws, { type: 'error', message: 'Signaling server is busy. Try manual pairing.' });
            return;
          }
          room = { code: rawCode, peers: [], lastActivity: now };
          rooms.set(rawCode, room);
        }

        // Idempotent guard against duplicate join from same socket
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
      removePeerFromRoom(ws, joinedRoom);
      joinedRoom = null;
    });

    ws.on('error', () => {
      removePeerFromRoom(ws, joinedRoom);
      joinedRoom = null;
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SAJVIXO server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SAJVIXO server:', err);
  process.exit(1);
});
