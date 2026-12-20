import { useEffect, useRef, useState } from 'react';
import { formatElapsed, quietHint } from '../../shared/liveStatus';

/**
 * Elapsed time for the running turn, and a plain hint when nothing new has arrived for a while.
 * Local models can sit silent for a minute reading a long prompt; without this the app looked frozen.
 * `activity` is anything that changes when the agent does something (status, streamed text length,
 * tool count); `toolRunning` says the silence is a tool, not the model.
 */
export default function LiveTurnClock({
  startedAt,
  activity,
  toolRunning,
  compact = false,
}: {
  startedAt: number;
  activity: string;
  toolRunning: boolean;
  compact?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const lastActivityRef = useRef(Date.now());
  const lastKeyRef = useRef(activity);
  if (lastKeyRef.current !== activity) {
    lastKeyRef.current = activity;
    lastActivityRef.current = Date.now();
  }
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const total = (now - (startedAt || now)) / 1000;
  const quiet = (now - lastActivityRef.current) / 1000;
  const hint = quietHint(quiet, toolRunning);
  return (
    <>
      <span
        className="text-[10px] font-mono tabular-nums text-zinc-500"
        title={`This turn has run for ${formatElapsed(total)}${quiet >= 5 ? `; nothing new for ${formatElapsed(quiet)}` : ''}`}
      >
        {formatElapsed(total)}
      </span>
      {hint && (
        <span className={`basis-full text-[11px] text-zinc-400 ${compact ? '' : 'pl-5'}`} role="status">
          {hint}
        </span>
      )}
    </>
  );
}
