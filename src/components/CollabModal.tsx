import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Shield,
  UserMinus,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import type { TailscaleStatusInfo } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useConfirmClick, useDialogA11y } from './dialogHelpers';

const errText = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message ? err.message : fallback;

/** Returns an error message for an invalid TCP port string, or null when valid. */
export function collabPortError(raw: string): string | null {
  const t = raw.trim();
  if (!t) return 'Port is required.';
  if (!/^\d+$/.test(t)) return 'Port must be a whole number.';
  const n = Number(t);
  if (n < 1024 || n > 65535) return 'Port must be between 1024 and 65535.';
  return null;
}

export const CollabModal: React.FC = () => {
  const { collabModalOpen, setCollabModalOpen, collabState, setViewMode, pendingApproval } = useApp();
  const api = getApi();

  const [tab, setTab] = useState<'host' | 'join'>('host');
  const [tsStatus, setTsStatus] = useState<TailscaleStatusInfo | null>(null);
  const [loadingTs, setLoadingTs] = useState(false);

  // Host form
  const [hostName, setHostName] = useState('');
  // Kept as text: a numeric state turned an emptied field into 0 and silently hosted on 4747.
  const [port, setPort] = useState('4747');
  const [defaultRole, setDefaultRole] = useState<'editor' | 'codriver' | 'viewer'>('editor');

  // Join form
  const [inviteInput, setInviteInput] = useState('');
  const [guestName, setGuestName] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [tsError, setTsError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { pending: confirmPending, confirm, cancel: cancelConfirm } = useConfirmClick();

  const close = () => setCollabModalOpen(false);
  useDialogA11y(collabModalOpen && !pendingApproval, dialogRef, close);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadTailscale = async () => {
    setLoadingTs(true);
    setTsError('');
    try {
      const st = await api.collabTailscaleStatus();
      if (!mountedRef.current) return;
      setTsStatus(st);
      if (st.hostName) {
        setHostName((prev) => prev || st.hostName);
        setGuestName((prev) => prev || st.hostName);
      }
    } catch (err) {
      if (mountedRef.current) setTsError(errText(err, 'Could not read Tailscale status.'));
    } finally {
      if (mountedRef.current) setLoadingTs(false);
    }
  };

  useEffect(() => {
    if (!collabModalOpen) return;
    setErrorMsg('');
    cancelConfirm();
    void loadTailscale();
    if (collabState.mode === 'hosting') setTab('host');
    else if (collabState.mode === 'joined') setTab('join');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collabModalOpen]);

  if (!collabModalOpen) return null;

  const portError = collabPortError(port);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (!mountedRef.current) return;
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      if (mountedRef.current) setErrorMsg('Could not copy to the clipboard. Select the code and copy it manually.');
    }
  };

  /** Runs a quick host/peer action and shows its failure instead of an unhandled rejection. */
  const runAction = async (fn: () => Promise<unknown>, fallback: string) => {
    setErrorMsg('');
    try {
      await fn();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(errText(err, fallback));
    }
  };

  const handleStartHosting = async () => {
    if (portError) {
      setErrorMsg(portError);
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.collabStartHosting({
        displayName: hostName.trim() || tsStatus?.hostName || 'Host',
        port: Number(port.trim()),
        defaultGuestRole: defaultRole,
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setErrorMsg(res.error || 'Failed to start hosting.');
      } else {
        setViewMode('code');
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(errText(err, 'Failed to start hosting.'));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleJoin = async () => {
    if (!inviteInput.trim()) {
      setErrorMsg('Paste an invite code (otto-collab://100.x.y.z:4747#token).');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    try {
      const res = await api.collabJoinRoom({
        inviteOrHost: inviteInput.trim(),
        displayName: guestName.trim() || tsStatus?.hostName || 'Collaborator',
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setErrorMsg(res.error || 'Could not join room.');
      } else {
        setViewMode('code');
        setCollabModalOpen(false);
      }
    } catch (err) {
      if (mountedRef.current) setErrorMsg(errText(err, 'Could not join room.'));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleLeaveOrStop = async () => {
    setBusy(true);
    setErrorMsg('');
    try {
      await api.collabLeaveOrStop();
    } catch (err) {
      if (mountedRef.current) setErrorMsg(errText(err, 'Could not leave the session.'));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={close}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="collab-dialog-title"
        tabIndex={-1}
        className="w-full max-w-lg rounded-2xl bg-[#0e131f] border border-zinc-800 shadow-2xl overflow-hidden text-xs text-zinc-200 focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-800 bg-[#0a0e17] flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <div id="collab-dialog-title" className="text-sm font-semibold text-white">
                Live collaboration
              </div>
              <div className="text-[10px] text-zinc-400">
                Peer-to-peer encrypted coding, shared cursors, team chat &amp; co-prompting over Tailscale
              </div>
            </div>
          </div>
          <button
            onClick={close}
            aria-label="Close collaboration dialog"
            title="Close (Esc)"
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[80vh] overflow-y-auto">
          {/* Tailscale Network Card */}
          <div className="rounded-xl bg-[#090d16] border border-zinc-800 p-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  tsStatus?.running
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                    : 'bg-amber-400'
                }`}
              />
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-zinc-100 flex items-center gap-1.5">
                  <Wifi className="w-3.5 h-3.5 text-cyan-400" />
                  {!tsStatus && !tsError
                    ? 'Checking Tailscale...'
                    : tsStatus?.running
                      ? `Tailscale Online · ${tsStatus.selfIp}`
                      : 'Tailscale Offline — LAN Fallback'}
                </div>
                <div
                  className={`text-[10px] font-mono truncate ${tsError ? 'text-rose-300' : 'text-zinc-400'}`}
                  title={tsError || undefined}
                >
                  {tsError
                    ? tsError
                    : !tsStatus
                      ? 'Looking for your tailnet...'
                      : tsStatus.running
                    ? `${tsStatus.dnsName || tsStatus.hostName} · ${tsStatus.onlinePeers.filter((p) => p.online).length} tailnet peer(s) online`
                    : `Local LAN IP: ${tsStatus?.lanIp || '127.0.0.1'}`}
                </div>
              </div>
            </div>
            <button
              onClick={() => void loadTailscale()}
              disabled={loadingTs}
              className="p-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-100 disabled:opacity-60 shrink-0"
              title="Refresh Tailscale status"
              aria-label="Refresh Tailscale status"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingTs ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Mode Tabs (when not locked to active room) */}
          {collabState.mode === 'off' && (
            <div
              role="tablist"
              aria-label="Collaboration mode"
              className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#080c14] border border-zinc-800"
            >
              <button
                role="tab"
                aria-selected={tab === 'host'}
                onClick={() => {
                  setTab('host');
                  setErrorMsg('');
                }}
                className={`py-1.5 rounded-lg font-medium transition ${
                  tab === 'host'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Host Session
              </button>
              <button
                role="tab"
                aria-selected={tab === 'join'}
                onClick={() => {
                  setTab('join');
                  setErrorMsg('');
                }}
                className={`py-1.5 rounded-lg font-medium transition ${
                  tab === 'join'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Join Collaborator
              </button>
            </div>
          )}

          {/* ACTIVE HOSTING VIEW */}
          {collabState.mode === 'hosting' ? (
            <div className="space-y-3">
              <div className="rounded-xl bg-emerald-950/20 border border-emerald-500/35 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 animate-pulse" />
                    Hosting Live: {collabState.roomName}
                  </span>
                  <span className="text-[10px] font-mono text-zinc-400">
                    {collabState.peers.length} connected
                  </span>
                </div>

                {/* Primary Tailscale Invite Code */}
                <div className="space-y-1">
                  <div className="text-[10px] text-zinc-400">Invite Code (Tailscale IP)</div>
                  <div className="flex items-center gap-1.5">
                    <input
                      readOnly
                      aria-label="Invite code"
                      onFocus={(e) => e.currentTarget.select()}
                      value={collabState.inviteCode}
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#070a11] border border-zinc-800 font-mono text-[11px] text-cyan-200 select-all"
                    />
                    <button
                      onClick={() => void copyText('ip', collabState.inviteCode)}
                      className="px-2.5 py-1.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-zinc-950 font-semibold flex items-center gap-1"
                    >
                      {copiedKey === 'ip' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedKey === 'ip' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                {collabState.dnsInviteCode && (
                  <div className="space-y-1">
                    <div className="text-[10px] text-zinc-400">MagicDNS Invite Code</div>
                    <div className="flex items-center gap-1.5">
                      <input
                        readOnly
                        aria-label="MagicDNS invite code"
                        onFocus={(e) => e.currentTarget.select()}
                        value={collabState.dnsInviteCode}
                        className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#070a11] border border-zinc-800 font-mono text-[10px] text-zinc-300 select-all"
                      />
                      <button
                        onClick={() => void copyText('dns', collabState.dnsInviteCode!)}
                        aria-label="Copy MagicDNS invite code"
                        title="Copy MagicDNS invite code"
                        className="px-2 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 flex items-center gap-1"
                      >
                        {copiedKey === 'dns' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </div>
                  </div>
                )}

                <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={collabState.promptMode === 'shared'}
                    onChange={(e) =>
                      void runAction(
                        () => api.collabSetPromptMode(e.target.checked ? 'shared' : 'individual'),
                        'Could not change the prompt mode.'
                      )
                    }
                    className="mt-0.5 accent-emerald-500"
                  />
                  <span className="text-[11px] leading-snug">
                    <span className="text-zinc-200 font-medium">Shared prompt (co-prompt)</span>
                    <span className="block text-zinc-500">
                      {collabState.promptMode === 'shared'
                        ? 'Everyone types one prompt together, live. You or a Co-Driver sends it to your Otto.'
                        : 'Off: each person has their own prompt box. Code is still shared live.'}
                    </span>
                  </span>
                </label>

                <div className="flex items-center justify-between pt-1">
                  <button
                    onClick={() =>
                      void runAction(
                        () => api.collabSetEditsPaused(!collabState.editsPaused),
                        'Could not change guest edit permissions.'
                      )
                    }
                    aria-pressed={collabState.editsPaused}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] flex items-center gap-1.5 ${
                      collabState.editsPaused
                        ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    {collabState.editsPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                    {collabState.editsPaused ? 'Resume Guest Edits' : 'Pause Guest Edits'}
                  </button>
                  <button
                    onClick={() =>
                      // Stopping disconnects every guest, so it takes a second click.
                      collabState.peers.some((p) => !p.isSelf)
                        ? confirm('stop', () => void handleLeaveOrStop())
                        : void handleLeaveOrStop()
                    }
                    disabled={busy}
                    className="px-3 py-1 rounded-lg bg-rose-600/80 hover:bg-rose-500 disabled:opacity-50 text-white text-[11px] font-medium flex items-center gap-1.5"
                  >
                    {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                    {confirmPending === 'stop' ? 'Disconnect everyone?' : 'Stop Hosting'}
                  </button>
                </div>
              </div>

              {/* Connected Peers + Role Controls */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-zinc-300 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  Collaborators &amp; Host Safety Controls
                </div>
                <div className="space-y-1.5">
                  {!collabState.peers.some((p) => !p.isSelf) && (
                    <div className="px-3 py-2 rounded-lg border border-dashed border-zinc-800 text-[11px] text-zinc-500">
                      No collaborators yet. Share the invite code above to bring someone in.
                    </div>
                  )}
                  {collabState.peers.map((peer) => (
                    <div
                      key={peer.id}
                      className="px-3 py-2 rounded-lg bg-[#0b101b] border border-zinc-800 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: peer.color }}
                        />
                        <div className="min-w-0">
                          <div className="text-zinc-100 font-medium truncate">
                            {peer.name} {peer.isSelf ? '(You)' : ''}
                          </div>
                          <div className="text-[10px] text-zinc-500 font-mono truncate">
                            {peer.activeFileRel
                              ? `${peer.activeFileRel}${peer.cursorLine ? `:${peer.cursorLine}` : ''}`
                              : 'Browsing workspace'}
                          </div>
                        </div>
                      </div>
                      {peer.role === 'host' ? (
                        <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[10px] font-mono">
                          host
                        </span>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <select
                            value={peer.role}
                            aria-label={`Role for ${peer.name}`}
                            onChange={(e) => {
                              const role = e.target.value as 'viewer' | 'editor' | 'codriver';
                              void runAction(
                                () => api.collabSetPeerRole(peer.id, role),
                                `Could not change ${peer.name}'s role.`
                              );
                            }}
                            className="px-2 py-1 rounded bg-[#070a11] border border-zinc-700 text-[10px] text-zinc-200"
                          >
                            <option value="editor">Editor</option>
                            <option value="codriver">Co-Driver</option>
                            <option value="viewer">Viewer</option>
                          </select>
                          <button
                            onClick={() =>
                              confirm(`kick:${peer.id}`, () =>
                                void runAction(
                                  () => api.collabKickPeer(peer.id),
                                  `Could not remove ${peer.name}.`
                                )
                              )
                            }
                            className={`p-1 rounded text-[10px] flex items-center gap-1 ${
                              confirmPending === `kick:${peer.id}`
                                ? 'bg-rose-600 text-white px-1.5'
                                : 'bg-zinc-900 hover:bg-rose-600/80 text-zinc-400 hover:text-white'
                            }`}
                            title={
                              confirmPending === `kick:${peer.id}`
                                ? 'Click again to remove'
                                : `Remove ${peer.name} from the session`
                            }
                            aria-label={
                              confirmPending === `kick:${peer.id}`
                                ? `Confirm removing ${peer.name}`
                                : `Remove ${peer.name}`
                            }
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                            {confirmPending === `kick:${peer.id}` && 'Remove?'}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : collabState.mode === 'joined' ? (
            /* ACTIVE GUEST VIEW */
            <div className="rounded-xl bg-cyan-950/20 border border-cyan-500/35 p-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-cyan-200 truncate">
                    Connected to {collabState.roomName}
                  </div>
                  <div className="text-[10px] text-zinc-400 font-mono truncate">
                    Host: {collabState.hostAddress} · Role: {collabState.selfRole}
                  </div>
                </div>
                <button
                  onClick={() => void handleLeaveOrStop()}
                  disabled={busy}
                  className="px-3 py-1 rounded-lg bg-rose-600/80 hover:bg-rose-500 disabled:opacity-50 text-white text-[11px] font-medium shrink-0 flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                  Leave Room
                </button>
              </div>
              <div className="space-y-1">
                {collabState.peers.map((peer) => (
                  <div
                    key={peer.id}
                    className="px-2.5 py-1.5 rounded-lg bg-[#0a0e17] border border-zinc-800 flex items-center justify-between text-[11px]"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: peer.color }}
                      />
                      {peer.name} {peer.isSelf ? '(You)' : ''}
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400">{peer.role}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : tab === 'host' ? (
            /* START HOSTING FORM */
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <span className="text-[10px] text-zinc-400">Your Display Name</span>
                  <input
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    placeholder="Host name"
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-zinc-800 text-zinc-100"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[10px] text-zinc-400">Port (Tailscale / LAN)</span>
                  <input
                    inputMode="numeric"
                    value={port}
                    onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
                    aria-invalid={!!portError}
                    aria-describedby={portError ? 'collab-port-error' : undefined}
                    className={`w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border text-zinc-100 font-mono ${
                      portError ? 'border-rose-500/70' : 'border-zinc-800'
                    }`}
                  />
                  {portError && (
                    <span id="collab-port-error" role="alert" className="block text-[10px] text-rose-300">
                      {portError}
                    </span>
                  )}
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[10px] text-zinc-400">Default Guest Role</span>
                <select
                  value={defaultRole}
                  onChange={(e) =>
                    setDefaultRole(e.target.value as 'editor' | 'codriver' | 'viewer')
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-zinc-800 text-zinc-100"
                >
                  <option value="editor">Editor (live edit + team chat)</option>
                  <option value="codriver">Co-Driver (edit + chat + prompt your Otto)</option>
                  <option value="viewer">Viewer (read-only watch + team chat)</option>
                </select>
              </label>
              <div className="text-[10px] text-zinc-400 bg-[#080c14] border border-zinc-800/80 rounded-lg p-2.5 leading-relaxed">
                Your local filesystem and Ollama GPU stay on your machine. Host Safety rules (`safety.ts`) block guests from reading or editing `.env`, `.ssh`, or paths outside your active workspace.
              </div>
              <button
                onClick={() => void handleStartHosting()}
                disabled={busy || !!portError}
                className="w-full py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-zinc-950 font-semibold flex items-center justify-center gap-2 transition"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radio className="w-4 h-4" />}
                Start Hosting on Tailscale
              </button>
            </div>
          ) : (
            /* JOIN COLLABORATOR FORM */
            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-[10px] text-zinc-400">Invite Code (from Host)</span>
                <input
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !busy && !e.nativeEvent.isComposing) void handleJoin();
                  }}
                  spellCheck={false}
                  placeholder="otto-collab://100.64.47.115:4747#AbCdEf123456"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-zinc-800 text-zinc-100 font-mono text-[11px]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[10px] text-zinc-400">Your Display Name</span>
                <input
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="Your name"
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#080c14] border border-zinc-800 text-zinc-100"
                />
              </label>

              {/* Online Tailscale Peers Quick-Pick */}
              {tsStatus && tsStatus.onlinePeers.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] text-zinc-400 flex items-center gap-1">
                    <Globe className="w-3 h-3 text-cyan-400" />
                    Online Tailnet Machines (click to prefill host IP, then add the token after #)
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {tsStatus.onlinePeers.slice(0, 10).map((tp) => (
                      <button
                        key={tp.ip}
                        type="button"
                        onClick={() => setInviteInput(`otto-collab://${tp.ip}:4747#`)}
                        title={`Prefill ${tp.hostName} (${tp.ip})`}
                        className="px-2 py-1 rounded-lg bg-[#090d16] hover:bg-zinc-800 border border-zinc-800 text-[10px] font-mono flex items-center gap-1.5"
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            tp.online ? 'bg-emerald-400' : 'bg-zinc-600'
                          }`}
                        />
                        <span className="text-zinc-200">{tp.hostName}</span>
                        <span className="text-zinc-500">{tp.ip}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <button
                onClick={() => void handleJoin()}
                disabled={busy || !inviteInput.trim()}
                className="w-full py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-zinc-950 font-semibold flex items-center justify-center gap-2 transition"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4" />}
                Join Live Session
              </button>
            </div>
          )}

          {(errorMsg || collabState.error) && (
            <div
              role="alert"
              className="rounded-lg bg-rose-950/40 border border-rose-500/40 px-3 py-2 text-[11px] text-rose-200 break-words"
            >
              {errorMsg || collabState.error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
