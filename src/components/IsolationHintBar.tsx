import React, { useMemo } from 'react';
import { Shield } from 'lucide-react';
import type { ToolCallRecord } from '../../shared/types';
import { useApp } from '../context/AppContext';
import { detectIsolationNotices, type IsolationNotice } from '../lib/isolationHints';

const IsolationHintRow: React.FC<{ notices: IsolationNotice[]; compact?: boolean }> = ({
  notices,
  compact = false,
}) => {
  const { setViewMode, focusPanel } = useApp();
  const text = notices.map((n) => n.summary).join(' ');

  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] ${
        compact ? 'px-2 py-1 text-[10px]' : 'px-2.5 py-1.5 text-[11px]'
      } text-amber-100/90`}
      role="status"
    >
      <span className="flex items-center gap-1.5 min-w-0 truncate" title={text}>
        <Shield className="w-3.5 h-3.5 shrink-0 text-amber-300" />
        <span className="truncate">{text}</span>
      </span>
      <button
        type="button"
        onClick={() => {
          setViewMode('chat');
          focusPanel('permissions');
        }}
        className="shrink-0 font-medium text-amber-200 hover:text-white underline underline-offset-2 transition"
      >
        Permissions
      </button>
    </div>
  );
};

/**
 * Renders one compact status line with a link to Permissions when a turn's tool output
 * reports a folder-lock refusal/hint or a hidden environment secret.
 */
export const IsolationHintBar: React.FC<{
  toolCalls?: ToolCallRecord[];
  compact?: boolean;
}> = ({ toolCalls, compact = false }) => {
  const notices = useMemo(() => detectIsolationNotices(toolCalls), [toolCalls]);
  if (notices.length === 0) return null;
  return <IsolationHintRow notices={notices} compact={compact} />;
};
