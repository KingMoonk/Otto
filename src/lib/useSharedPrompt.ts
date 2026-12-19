/**
 * Co-prompting: a prompt box whose text is one shared doc in the collab room, so everyone drafts
 * the same prompt live. Remote edits keep the local caret where it was relative to the text.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';
import { SHARED_PROMPT_DOC } from '../../shared/collabText';
import {
  closeCollabDoc,
  getCollabDoc,
  getCollabDocsEpoch,
  openCollabDoc,
  setCollabText,
  subscribeCollabDocs,
  type CollabDocEntry,
} from './collabDocs';

type DeltaOp = { retain?: number; insert?: unknown; delete?: number };

/** Where index `i` of the old text lands after a Yjs text delta. */
export function mapIndexThroughDelta(delta: DeltaOp[], i: number): number {
  let oldPos = 0;
  let shift = 0;
  for (const op of delta) {
    if (oldPos > i) break;
    if (op.retain) {
      oldPos += op.retain;
    } else if (op.insert !== undefined) {
      // Text inserted at or before the caret pushes it right
      shift += typeof op.insert === 'string' ? op.insert.length : 1;
    } else if (op.delete) {
      const end = oldPos + op.delete;
      shift -= Math.min(op.delete, Math.max(0, i - oldPos));
      oldPos = end;
    }
  }
  return Math.max(0, i + shift);
}

export function useSharedPrompt(
  enabled: boolean,
  inputRef: React.RefObject<HTMLTextAreaElement | null>
): { ready: boolean; text: string; setText: (next: string) => void; clear: () => void } {
  const epoch = useSyncExternalStore(subscribeCollabDocs, getCollabDocsEpoch);
  const [entry, setEntry] = useState<CollabDocEntry | null>(null);
  const [text, setTextState] = useState('');
  const pendingSel = useRef<[number, number] | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void openCollabDoc(SHARED_PROMPT_DOC).then(({ entry: e }) => {
      if (alive) setEntry(e);
    });
    return () => {
      alive = false;
      setEntry(null);
      closeCollabDoc(SHARED_PROMPT_DOC);
    };
  }, [enabled]);

  // The doc object changes when the host resets it
  useEffect(() => {
    if (!enabled) return;
    const cur = getCollabDoc(SHARED_PROMPT_DOC) || null;
    setEntry((prev) => (prev === cur ? prev : cur));
  }, [enabled, epoch]);

  useEffect(() => {
    if (!entry) {
      setTextState('');
      return;
    }
    setTextState(entry.text.toString());
    const onChange = (ev: Y.YTextEvent, tr: Y.Transaction) => {
      const el = inputRef.current;
      if (!tr.local && el && document.activeElement === el) {
        const delta = ev.delta as DeltaOp[];
        pendingSel.current = [
          mapIndexThroughDelta(delta, el.selectionStart),
          mapIndexThroughDelta(delta, el.selectionEnd),
        ];
      }
      setTextState(entry.text.toString());
    };
    entry.text.observe(onChange);
    return () => entry.text.unobserve(onChange);
  }, [entry, inputRef]);

  useLayoutEffect(() => {
    const sel = pendingSel.current;
    const el = inputRef.current;
    if (!sel || !el) return;
    pendingSel.current = null;
    el.setSelectionRange(Math.min(sel[0], text.length), Math.min(sel[1], text.length));
  }, [text, inputRef]);

  const setText = useCallback(
    (next: string) => {
      if (!entry) return;
      setCollabText(entry, next);
      setTextState(next);
    },
    [entry]
  );
  const clear = useCallback(() => setText(''), [setText]);

  return { ready: Boolean(entry), text, setText, clear };
}
