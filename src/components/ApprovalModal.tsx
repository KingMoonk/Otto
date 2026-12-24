import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { alwaysAllowEntry, describeAllowEntry } from '../../shared/safetyPresets';
import { useFocusTrap } from './dialogHelpers';

export const ApprovalModal: React.FC = () => {
  const { pendingApproval, pendingApprovalCount, resolveApproval } = useApp();
  const dialogRef = useRef<HTMLDivElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const requestId = pendingApproval?.id;
  const isSubmitting = Boolean(requestId && submittingId === requestId);

  useFocusTrap(dialogRef, Boolean(pendingApproval));

  // Focus the safe choice (Deny) when a request appears so a stray Enter/Space never approves it.
  useEffect(() => {
    setSubmittingId(null);
    if (requestId) denyRef.current?.focus();
  }, [requestId]);

  useEffect(() => {
    if (!requestId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSubmittingId(requestId);
        void resolveApproval(false, false);
      }
    };
    // Capture phase so Escape denies the request instead of closing whatever is underneath.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [requestId, resolveApproval]);

  if (!pendingApproval) return null;

  const riskBadge =
    pendingApproval.riskLevel === 'high'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
      : pendingApproval.riskLevel === 'medium'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
        : 'bg-sky-500/15 text-sky-300 border-sky-500/40';

  let argsText: string;
  try {
    argsText = JSON.stringify(pendingApproval.args, null, 2) ?? '';
  } catch {
    argsText = String(pendingApproval.args);
  }

  return (
    // Above every other overlay (palette, settings, onboarding, lightbox): the agent is blocked until
    // this is answered, so it must never be hidden behind another modal.
    <div className="fixed inset-0 z-[200] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        aria-describedby="approval-reason"
        className="w-full max-w-lg max-h-[calc(100vh-2rem)] flex flex-col rounded-2xl bg-[#11131a] border border-zinc-700/80 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between gap-3 bg-[#0d0f15] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <h3 id="approval-title" className="text-sm font-semibold text-white">
                Approval needed
              </h3>
              <p className="text-xs text-slate-400">
                The agent wants to run a protected action
                {pendingApprovalCount > 1 ? ` · ${pendingApprovalCount - 1} more waiting` : ''}
              </p>
            </div>
          </div>
          <span className={`text-[11px] font-semibold uppercase px-2 py-0.5 rounded border shrink-0 ${riskBadge}`}>
            {pendingApproval.riskLevel} risk
          </span>
        </div>

        <div className="p-5 space-y-3 overflow-y-auto min-h-0">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="text-slate-400 shrink-0">Tool</span>
            <span className="font-mono font-semibold text-indigo-300 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/30 truncate">
              {pendingApproval.toolName}
            </span>
          </div>

          <div
            id="approval-reason"
            className="flex items-start gap-2 text-xs text-amber-200/90 bg-amber-500/10 border border-amber-500/25 rounded-lg p-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span className="break-words min-w-0">{pendingApproval.reason}</span>
          </div>

          <div>
            <div className="text-[11px] font-medium text-slate-400 mb-1">Arguments</div>
            <pre className="text-xs font-mono text-slate-200 bg-[#080b11] border border-slate-800 rounded-lg p-3 max-h-48 overflow-auto whitespace-pre-wrap break-all">
              {argsText}
            </pre>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-slate-800 bg-[#0e131e] flex flex-wrap items-center justify-end gap-2 shrink-0">
          <span className="mr-auto text-[10px] text-slate-500 hidden sm:inline">Esc to deny</span>
          <button
            ref={denyRef}
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              if (!requestId || isSubmitting) return;
              setSubmittingId(requestId);
              void resolveApproval(false, false);
            }}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-200 hover:text-rose-200 border border-slate-700 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
          >
            <X className="w-3.5 h-3.5" />
            Deny
          </button>
          {pendingApproval.riskLevel !== 'high' && (() => {
            const entry = alwaysAllowEntry(pendingApproval.toolName, pendingApproval.args);
            return (
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  if (!requestId || isSubmitting) return;
                  setSubmittingId(requestId);
                  void resolveApproval(true, false, entry);
                }}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/35 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
                title={`${describeAllowEntry(entry)}: never ask again (undo in Settings > Permissions)`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Always allow
              </button>
            );
          })()}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              if (!requestId || isSubmitting) return;
              setSubmittingId(requestId);
              void resolveApproval(true, true);
            }}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-medium flex items-center gap-1.5 transition disabled:opacity-50"
            title={`Allow ${pendingApproval.toolName} without asking again until Otto restarts`}
          >
            Allow for now
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => {
              if (!requestId || isSubmitting) return;
              setSubmittingId(requestId);
              void resolveApproval(true, false);
            }}
            className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-lg shadow-indigo-500/25 transition disabled:opacity-50"
          >
            <Check className="w-3.5 h-3.5" />
            Allow once
          </button>
        </div>
      </div>
    </div>
  );
};
