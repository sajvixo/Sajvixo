import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  Copy,
  FileArchive,
  Link2,
  Loader2,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Upload,
  X,
} from 'lucide-react';
import type { WorkspaceFile } from '../types/workspace';
import { formatBytes } from '../utils/archiveSecurity';
import { resolveWorkspaceFileBytes } from '../utils/storage';
import { buildZipArchive } from '../utils/zipClient';
import {
  BeamSession,
  buildBeamShareUrl,
  formatBeamRoomCode,
  generateBeamRoomCode,
  normalizeBeamRoomCode,
  type BeamConnectionState,
  type BeamReceivedFile,
  type BeamTransferProgress,
} from '../utils/p2pBeam';

interface BeamTransferModalProps {
  open: boolean;
  initialRoomCode?: string | null;
  workspaceFiles: WorkspaceFile[];
  onClose: () => void;
  onReceiveFiles: (files: BeamReceivedFile[]) => Promise<void>;
}

type BeamTab = 'host' | 'join' | 'manual';

export function BeamTransferModal({
  open,
  initialRoomCode = null,
  workspaceFiles,
  onClose,
  onReceiveFiles,
}: BeamTransferModalProps) {
  const [tab, setTab] = useState<BeamTab>(initialRoomCode ? 'join' : 'host');
  const [roomCode, setRoomCode] = useState<string>(() => generateBeamRoomCode());
  const [joinInput, setJoinInput] = useState<string>(initialRoomCode ?? '');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [connState, setConnState] = useState<BeamConnectionState>('idle');
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Manual serverless Offer/Answer state
  const [manualRole, setManualRole] = useState<'host' | 'guest'>('host');
  const [localToken, setLocalToken] = useState('');
  const [remoteToken, setRemoteToken] = useState('');
  const [manualBusy, setManualBusy] = useState(false);

  // Active transfer + received history
  const [progress, setProgress] = useState<BeamTransferProgress | null>(null);
  const [sending, setSending] = useState(false);
  const [packingZip, setPackingZip] = useState(false);
  const [history, setHistory] = useState<
    Array<{ id: string; direction: 'sent' | 'received'; name: string; size: number; verified: boolean }>
  >([]);

  const sessionRef = useRef<BeamSession | null>(null);
  const diskInputRef = useRef<HTMLInputElement | null>(null);
  const onReceiveRef = useRef(onReceiveFiles);
  onReceiveRef.current = onReceiveFiles;

  const shareUrl = useMemo(() => {
    if (typeof window === 'undefined') return '';
    return buildBeamShareUrl(window.location.origin, roomCode);
  }, [roomCode]);

  const workspaceTotalBytes = useMemo(
    () => workspaceFiles.reduce((acc, f) => acc + f.size, 0),
    [workspaceFiles]
  );

  // Render crisp editorial QR code whenever roomCode changes
  useEffect(() => {
    if (!open || !shareUrl) return;
    let alive = true;
    QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 2,
      color: { dark: '#181715', light: '#FAF8F4' },
      errorCorrectionLevel: 'M',
    })
      .then((url) => {
        if (alive) setQrDataUrl(url);
      })
      .catch(() => {
        if (alive) setQrDataUrl('');
      });
    return () => {
      alive = false;
    };
  }, [open, shareUrl]);

  // Create fresh BeamSession when modal opens; dispose cleanly when closed
  useEffect(() => {
    if (!open) {
      sessionRef.current?.dispose();
      sessionRef.current = null;
      setConnState('idle');
      setProgress(null);
      setErrorMsg(null);
      return;
    }

    const session = new BeamSession({
      onStateChange: (state, detail) => {
        setConnState(state);
        setStatusDetail(detail || '');
        if (state === 'connected') setErrorMsg(null);
      },
      onProgress: (p) => setProgress(p),
      onFileReceived: (file) => {
        setHistory((prev) => [
          {
            id: `${Date.now()}-${file.name}`,
            direction: 'received',
            name: file.name,
            size: file.bytes.byteLength,
            verified: file.verified,
          },
          ...prev,
        ]);
        void onReceiveRef.current([file]);
      },
      onError: (msg) => setErrorMsg(msg),
    });
    sessionRef.current = session;

    if (initialRoomCode) {
      const normalized = normalizeBeamRoomCode(initialRoomCode);
      if (normalized) {
        setTab('join');
        setJoinInput(formatBeamRoomCode(normalized));
        session.connectRoom(normalized);
        return () => {
          session.dispose();
          sessionRef.current = null;
        };
      }
    }

    if (tab === 'host') {
      session.connectRoom(roomCode);
    }

    return () => {
      session.dispose();
      sessionRef.current = null;
    };
  }, [open]);

  if (!open) return null;

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1600);
    } catch {
      // Clipboard blocked in iframe fallback
    }
  };

  const switchTab = (next: BeamTab) => {
    setTab(next);
    setErrorMsg(null);
    if (next === 'host' && connState !== 'connected') {
      sessionRef.current?.connectRoom(roomCode);
    }
  };

  const handleNewRoom = () => {
    const next = generateBeamRoomCode();
    setRoomCode(next);
    setErrorMsg(null);
    sessionRef.current?.connectRoom(next);
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = normalizeBeamRoomCode(joinInput);
    if (!normalized) {
      setErrorMsg('Enter a valid 6-character Beam code (e.g. K7M-4P9).');
      return;
    }
    setErrorMsg(null);
    sessionRef.current?.connectRoom(normalized);
  };

  const handleManualCreateOffer = async () => {
    if (!sessionRef.current) return;
    setManualBusy(true);
    setErrorMsg(null);
    try {
      const token = await sessionRef.current.createManualOffer();
      setLocalToken(token);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not build Offer code.');
    } finally {
      setManualBusy(false);
    }
  };

  const handleManualApplyAnswer = async () => {
    if (!sessionRef.current) return;
    setManualBusy(true);
    setErrorMsg(null);
    try {
      await sessionRef.current.applyManualAnswer(remoteToken);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not apply Answer code.');
    } finally {
      setManualBusy(false);
    }
  };

  const handleManualAcceptOffer = async () => {
    if (!sessionRef.current) return;
    setManualBusy(true);
    setErrorMsg(null);
    try {
      const answer = await sessionRef.current.acceptManualOffer(remoteToken);
      setLocalToken(answer);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not accept Offer code.');
    } finally {
      setManualBusy(false);
    }
  };

  const handleSendWorkspaceZip = async () => {
    if (!sessionRef.current || workspaceFiles.length === 0) return;
    setErrorMsg(null);
    setPackingZip(true);
    setSending(true);
    try {
      const resolvedEntries: Array<{ path: string; data: Uint8Array }> = [];
      for (const f of workspaceFiles) {
        resolvedEntries.push({
          path: f.path,
          data: await resolveWorkspaceFileBytes(f),
        });
      }
      const zipBlob = await buildZipArchive(resolvedEntries);
      const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
      setPackingZip(false);
      const stamp = new Date().toISOString().slice(0, 10);
      const name = `sajvixo-beam-${stamp}.zip`;
      await sessionRef.current.sendFiles([
        { name, mimeType: 'application/zip', bytes: zipBytes },
      ]);
      setHistory((prev) => [
        {
          id: `${Date.now()}-${name}`,
          direction: 'sent',
          name,
          size: zipBytes.byteLength,
          verified: true,
        },
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transfer stopped.');
    } finally {
      setPackingZip(false);
      setSending(false);
    }
  };

  const handleSendDiskFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !sessionRef.current) return;
    setErrorMsg(null);
    setSending(true);
    try {
      const prepared: Array<{ name: string; mimeType: string; bytes: Uint8Array }> = [];
      for (const f of Array.from(fileList)) {
        const buf = await f.arrayBuffer();
        prepared.push({
          name: f.name,
          mimeType: f.type || 'application/octet-stream',
          bytes: new Uint8Array(buf),
        });
      }
      await sessionRef.current.sendFiles(prepared);
      setHistory((prev) => [
        ...prepared.map((p) => ({
          id: `${Date.now()}-${p.name}`,
          direction: 'sent' as const,
          name: p.name,
          size: p.bytes.byteLength,
          verified: true,
        })),
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transfer stopped.');
    } finally {
      setSending(false);
      if (diskInputRef.current) diskInputRef.current.value = '';
    }
  };

  const isConnected = connState === 'connected';
  const progressPct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.bytesTransferred / progress.totalBytes) * 100))
      : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Direct Peer-to-Peer Beam Transfer"
      data-testid="beam-transfer-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto"
    >
      <div className="w-full max-w-xl rounded-2xl border border-[#DFD7C8] dark:border-[#322E28] bg-[#FAF8F4] dark:bg-[#191714] text-[#181715] dark:text-[#F4F0E8] shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#E5DFD3] dark:border-[#2C2924] px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <Radio className="h-4 w-4 text-[#8C6B32] dark:text-[#C29B57]" />
              <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[#8C6B32] dark:text-[#C29B57]">
                Zero-Cloud Direct Transfer
              </p>
            </div>
            <h2 className="mt-1 font-serif text-2xl font-medium">
              Phone ↔ Laptop Beam
            </h2>
            <p className="mt-0.5 text-xs text-[#6B655D] dark:text-[#A39B8E]">
              Stream full-resolution ZIPs and photos directly over encrypted WebRTC into offline storage.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Beam modal"
            className="rounded-lg p-1.5 text-[#6B655D] hover:bg-[#EAE3D5] dark:text-[#A39B8E] dark:hover:bg-[#2A2620]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Connection Banner */}
        <div
          className={`flex items-center justify-between gap-3 px-6 py-2.5 text-xs border-b border-[#E5DFD3] dark:border-[#2C2924] ${
            isConnected
              ? 'bg-[#EAE3D2] dark:bg-[#2B251B] text-[#4E3B19] dark:text-[#F1D59B]'
              : 'bg-[#F3EFE6]/80 dark:bg-[#1F1D19] text-[#5E5850] dark:text-[#B5ADA0]'
          }`}
        >
          <span className="inline-flex items-center gap-2 font-medium">
            {isConnected ? (
              <ShieldCheck className="h-4 w-4 text-[#7E602D] dark:text-[#E2C282]" />
            ) : connState === 'connecting-signal' || connState === 'negotiating' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8C6B32]" />
            ) : (
              <Smartphone className="h-3.5 w-3.5 text-[#8C6B32]" />
            )}
            <span>
              {statusDetail ||
                (isConnected
                  ? 'Paired · DTLS end-to-end encrypted'
                  : 'Choose Host QR, Join Code, or Offline Manual Pair.')}
            </span>
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider shrink-0">
            {isConnected ? 'DTLS P2P' : 'No Server Storage'}
          </span>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {/* Mode Tabs (hidden once connected so transfer UI stays crisp) */}
          {!isConnected && (
            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F2EDE3] dark:bg-[#141311] p-1">
              {(
                [
                  { id: 'host', label: 'Show QR Code', icon: QrCode },
                  { id: 'join', label: 'Enter Code', icon: Smartphone },
                  { id: 'manual', label: 'Manual Pair', icon: Link2 },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => switchTab(item.id)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-white dark:bg-[#24211C] text-[#181715] dark:text-[#F4F0E8] shadow-xs'
                        : 'text-[#6B655D] dark:text-[#A39B8E] hover:text-[#181715] dark:hover:text-[#F4F0E8]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Tab 1: Host QR Code */}
          {!isConnected && tab === 'host' && (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-center">
              <div className="sm:col-span-5 flex flex-col items-center">
                <div className="rounded-2xl border border-[#DFD7C8] dark:border-[#353029] bg-[#FAF8F4] p-3 shadow-xs">
                  {qrDataUrl ? (
                    <img
                      src={qrDataUrl}
                      alt={`QR code for Beam room ${formatBeamRoomCode(roomCode)}`}
                      className="h-44 w-44 block rounded-lg"
                    />
                  ) : (
                    <div className="flex h-44 w-44 items-center justify-center text-xs text-[#6B655D]">
                      Generating QR…
                    </div>
                  )}
                </div>
              </div>
              <div className="sm:col-span-7 space-y-3">
                <div>
                  <p className="text-[11px] font-mono uppercase tracking-wider text-[#6B655D] dark:text-[#A39B8E]">
                    Room Pairing Code
                  </p>
                  <div className="mt-1 flex items-center gap-2">
                    <span
                      data-testid="beam-room-code"
                      className="font-mono text-2xl font-bold tracking-[0.18em] text-[#181715] dark:text-[#F4F0E8]"
                    >
                      {formatBeamRoomCode(roomCode)}
                    </span>
                    <button
                      type="button"
                      onClick={handleNewRoom}
                      title="Generate new room code"
                      className="rounded-lg border border-[#D8D0C2] dark:border-[#34302A] p-1.5 text-[#6B655D] hover:text-[#181715] dark:hover:text-[#F4F0E8]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-[#6B655D] dark:text-[#A39B8E]">
                  Scan the QR code with your phone camera, or open SAJVIXO on another device and type this code under <strong>Enter Code</strong>. Both devices can send and receive files once paired.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void copyText(shareUrl, 'link')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#23201B] px-3 py-1.5 text-xs font-medium hover:border-[#9E7B3E]"
                  >
                    {copiedKey === 'link' ? (
                      <Check className="h-3.5 w-3.5 text-[#7E602D]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedKey === 'link' ? 'Link Copied' : 'Copy Pair Link'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyText(formatBeamRoomCode(roomCode), 'code')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#23201B] px-3 py-1.5 text-xs font-medium hover:border-[#9E7B3E]"
                  >
                    {copiedKey === 'code' ? (
                      <Check className="h-3.5 w-3.5 text-[#7E602D]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedKey === 'code' ? 'Code Copied' : 'Copy Code'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Tab 2: Join Room by Code */}
          {!isConnected && tab === 'join' && (
            <form onSubmit={handleJoinRoom} className="space-y-3">
              <label className="block text-xs font-medium text-[#4E4942] dark:text-[#D5CEC2]">
                Enter the 6-character code shown on your other device
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value.toUpperCase())}
                  placeholder="K7M-4P9"
                  maxLength={9}
                  aria-label="Beam room code"
                  className="flex-1 rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] px-4 py-2.5 font-mono text-lg tracking-[0.2em] uppercase outline-none focus:border-[#8C6B32]"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#181715] dark:bg-[#C29B57] px-5 py-2.5 text-xs font-semibold text-[#FAF8F4] dark:text-[#141311] hover:opacity-90"
                >
                  <Radio className="h-3.5 w-3.5" />
                  Pair Now
                </button>
              </div>
              <p className="text-[11px] text-[#6B655D] dark:text-[#A39B8E]">
                Rooms expire automatically after 10 minutes and hold at most two devices.
              </p>
            </form>
          )}

          {/* Tab 3: Serverless Offline Manual Pair */}
          {!isConnected && tab === 'manual' && (
            <div className="space-y-3 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setManualRole('host');
                    setLocalToken('');
                    setRemoteToken('');
                  }}
                  className={`rounded-lg border px-3 py-1.5 font-medium ${
                    manualRole === 'host'
                      ? 'border-[#8C6B32] bg-[#8C6B32] text-white'
                      : 'border-[#D8D0C2] dark:border-[#34302A]'
                  }`}
                >
                  1. I’m Host (Create Offer)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManualRole('guest');
                    setLocalToken('');
                    setRemoteToken('');
                  }}
                  className={`rounded-lg border px-3 py-1.5 font-medium ${
                    manualRole === 'guest'
                      ? 'border-[#8C6B32] bg-[#8C6B32] text-white'
                      : 'border-[#D8D0C2] dark:border-[#34302A]'
                  }`}
                >
                  2. I’m Joining (Paste Offer)
                </button>
              </div>

              {manualRole === 'host' ? (
                <div className="space-y-2.5">
                  <button
                    type="button"
                    disabled={manualBusy}
                    onClick={() => void handleManualCreateOffer()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-3.5 py-2 font-semibold text-[#FAF8F4] dark:text-[#141311] disabled:opacity-50"
                  >
                    {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Generate Offer Code
                  </button>
                  {localToken && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[10px] uppercase text-[#6B655D]">
                          Your Offer Code (send to other device)
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyText(localToken, 'offer')}
                          className="text-[11px] font-medium text-[#8C6B32] hover:underline"
                        >
                          {copiedKey === 'offer' ? 'Copied' : 'Copy Offer'}
                        </button>
                      </div>
                      <textarea
                        readOnly
                        rows={2}
                        value={localToken}
                        className="w-full rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] p-2 font-mono text-[10px]"
                      />
                      <label className="block pt-1 font-mono text-[10px] uppercase text-[#6B655D]">
                        Paste Answer Code returned from guest
                      </label>
                      <textarea
                        rows={2}
                        value={remoteToken}
                        onChange={(e) => setRemoteToken(e.target.value)}
                        placeholder="SVXB1...."
                        className="w-full rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] p-2 font-mono text-[10px]"
                      />
                      <button
                        type="button"
                        disabled={manualBusy || !remoteToken.trim()}
                        onClick={() => void handleManualApplyAnswer()}
                        className="rounded-lg bg-[#8C6B32] px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
                      >
                        Connect Peer
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <label className="block font-mono text-[10px] uppercase text-[#6B655D]">
                    Paste Host’s Offer Code
                  </label>
                  <textarea
                    rows={2}
                    value={remoteToken}
                    onChange={(e) => setRemoteToken(e.target.value)}
                    placeholder="SVXB1...."
                    className="w-full rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] p-2 font-mono text-[10px]"
                  />
                  <button
                    type="button"
                    disabled={manualBusy || !remoteToken.trim()}
                    onClick={() => void handleManualAcceptOffer()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#181715] dark:bg-[#C29B57] px-3.5 py-2 font-semibold text-[#FAF8F4] dark:text-[#141311] disabled:opacity-50"
                  >
                    {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Create Answer Code
                  </button>
                  {localToken && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[10px] uppercase text-[#6B655D]">
                          Send this Answer Code back to host
                        </span>
                        <button
                          type="button"
                          onClick={() => void copyText(localToken, 'answer')}
                          className="text-[11px] font-medium text-[#8C6B32] hover:underline"
                        >
                          {copiedKey === 'answer' ? 'Copied' : 'Copy Answer'}
                        </button>
                      </div>
                      <textarea
                        readOnly
                        rows={2}
                        value={localToken}
                        className="w-full rounded-lg border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#141311] p-2 font-mono text-[10px]"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Connected Transfer Controls */}
          {isConnected && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={sending || workspaceFiles.length === 0}
                  onClick={() => void handleSendWorkspaceZip()}
                  className="flex flex-col items-start gap-1.5 rounded-xl border border-[#D8D0C2] dark:border-[#34302A] bg-white dark:bg-[#221F1A] p-4 text-left hover:border-[#8C6B32] transition-colors disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2 text-sm font-semibold">
                    <FileArchive className="h-4 w-4 text-[#8C6B32] dark:text-[#C29B57]" />
                    Beam Workspace ZIP
                  </span>
                  <span className="text-xs text-[#6B655D] dark:text-[#A39B8E] font-mono tabular-nums">
                    {workspaceFiles.length} files · {formatBytes(workspaceTotalBytes)}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={sending}
                  onClick={() => diskInputRef.current?.click()}
                  className="flex flex-col items-start gap-1.5 rounded-xl border border-[#8C6B32] bg-[#181715] dark:bg-[#C29B57] p-4 text-left text-[#FAF8F4] dark:text-[#141311] hover:opacity-95 transition-opacity disabled:opacity-50"
                >
                  <span className="inline-flex items-center gap-2 text-sm font-semibold">
                    <Upload className="h-4 w-4" />
                    Pick ZIP or Photos
                  </span>
                  <span className="text-xs opacity-80">
                    Stream any local files directly
                  </span>
                </button>
                <input
                  ref={diskInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleSendDiskFiles(e.target.files)}
                />
              </div>

              {(packingZip || (progress && progress.phase !== 'done')) && (
                <div className="rounded-xl border border-[#E5DFD3] dark:border-[#2C2924] bg-[#F3EFE6]/80 dark:bg-[#201D18] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-medium truncate">
                      <Send className="h-3.5 w-3.5 text-[#8C6B32] shrink-0" />
                      {packingZip
                        ? 'Packing workspace archive off-thread…'
                        : progress?.direction === 'send'
                        ? `Sending ${progress.fileName}`
                        : `Receiving ${progress?.fileName}`}
                    </span>
                    {sending && !packingZip && (
                      <button
                        type="button"
                        onClick={() => sessionRef.current?.cancelSend()}
                        className="text-[11px] font-medium text-[#991B1B] hover:underline shrink-0"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                  <div className="h-2 w-full rounded-full bg-[#E1D9C9] dark:bg-[#312D26] overflow-hidden">
                    <div
                      className="h-full bg-[#8C6B32] dark:bg-[#C29B57] transition-all duration-150"
                      style={{ width: `${packingZip ? 12 : progressPct}%` }}
                    />
                  </div>
                  {progress && !packingZip && (
                    <div className="flex items-center justify-between text-[11px] font-mono text-[#6B655D] dark:text-[#A39B8E] tabular-nums">
                      <span>
                        {progress.phase === 'hashing'
                          ? 'Computing SHA-256…'
                          : progress.phase === 'verifying'
                          ? 'Verifying checksum…'
                          : `${formatBytes(progress.bytesTransferred)} / ${formatBytes(progress.totalBytes)} (${progressPct}%)`}
                      </span>
                      {progress.speedBps > 0 && (
                        <span>
                          {formatBytes(progress.speedBps)}/s
                          {progress.etaSeconds !== null ? ` · ~${Math.ceil(progress.etaSeconds)}s` : ''}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              <p className="text-[11px] text-[#6B655D] dark:text-[#A39B8E]">
                Incoming ZIP archives unpack automatically off-thread and save straight into your local offline workspace. Every file is SHA-256 verified.
              </p>
            </div>
          )}

          {/* Error Banner */}
          {errorMsg && (
            <div className="rounded-xl border border-[#DC2626]/30 bg-[#FEF2F2] dark:bg-[#2A1616] px-3.5 py-2.5 text-xs text-[#991B1B] dark:text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}

          {/* Transfer History */}
          {history.length > 0 && (
            <div className="space-y-1.5 border-t border-[#E5DFD3] dark:border-[#2C2924] pt-3">
              <p className="text-[10px] font-mono uppercase tracking-wider text-[#6B655D] dark:text-[#A39B8E]">
                Session Transfers
              </p>
              <ul className="space-y-1 max-h-32 overflow-y-auto">
                {history.map((h) => (
                  <li
                    key={h.id}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[#F3EFE6]/70 dark:bg-[#221F1A] px-3 py-1.5 text-xs"
                  >
                    <span className="truncate font-medium">
                      {h.direction === 'sent' ? '↑ Sent' : '↓ Saved'}: {h.name}
                    </span>
                    <span className="font-mono text-[10px] text-[#7E602D] dark:text-[#E2C282] shrink-0 tabular-nums">
                      {formatBytes(h.size)} · SHA-256 ✓
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
