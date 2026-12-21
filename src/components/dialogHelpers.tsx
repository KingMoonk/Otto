import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isValidAccelerator } from '../lib/voiceClient';

/* -------------------------------------------------------------------------- */
/* Shared dialog, confirmation, validation, and form helpers used across      */
/* modals and panels without statically pulling in SettingsModal or           */
/* CommandPalette (keeping both lazy-loaded chunks separate).                 */
/* -------------------------------------------------------------------------- */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps Tab / Shift+Tab focus inside `containerRef` while `active`, and restores focus to the element
 * that was focused before the dialog opened once it closes. Shared by the shell's modal dialogs.
 */
export function useFocusTrap(containerRef: React.RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;
      const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement as HTMLElement | null;
      const inside = current ? container.contains(current) : false;
      if (e.shiftKey && (current === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (previouslyFocused && previouslyFocused !== document.body && document.contains(previouslyFocused)) {
        // Deferred so the closing click/keypress finishes before focus moves back.
        setTimeout(() => previouslyFocused.focus?.(), 0);
      }
    };
  }, [active, containerRef]);
}

/**
 * Dialog accessibility: moves focus into the dialog when it opens, keeps Tab/Shift+Tab
 * inside it, closes on Escape, and returns focus to whatever was focused before.
 */
export function useDialogA11y(
  open: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusTimer = window.setTimeout(() => {
      const el = containerRef.current;
      if (!el || el.contains(document.activeElement)) return;
      const first =
        el.querySelector<HTMLElement>('[data-autofocus]') ||
        el.querySelector<HTMLElement>(FOCUSABLE);
      (first || el).focus();
    }, 0);

    const onKey = (e: KeyboardEvent) => {
      const el = containerRef.current;
      if (!el) return;
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (n) => n.offsetParent !== null || n === document.activeElement
      );
      if (items.length === 0) {
        e.preventDefault();
        el.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !el.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [open, containerRef]);
}

/**
 * Two-step confirmation for destructive buttons: the first click arms the action
 * (the button should switch to a "Click again to confirm" label), the second click
 * within `timeoutMs` runs it. Arming another key disarms the previous one.
 */
export function useConfirmClick(timeoutMs = 4000) {
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    []
  );

  const confirm = useCallback(
    (key: string, action: () => void) => {
      if (timer.current) window.clearTimeout(timer.current);
      if (pending === key) {
        setPending(null);
        action();
        return;
      }
      setPending(key);
      timer.current = window.setTimeout(() => setPending(null), timeoutMs);
    },
    [pending, timeoutMs]
  );

  const cancel = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    setPending(null);
  }, []);

  return { pending, confirm, cancel };
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export function httpUrlError(raw: string): string | null {
  if (!raw.trim()) return 'URL is required.';
  return isValidHttpUrl(raw) ? null : 'Enter a full http:// or https:// URL.';
}

export function optionalHttpUrlError(raw: string): string | null {
  return raw.trim() ? httpUrlError(raw) : null;
}

export function acceleratorError(raw: string): string | null {
  return isValidAccelerator(raw)
    ? null
    : 'Use modifiers + one key, e.g. CommandOrControl+Shift+Space or Ctrl+Shift+V.';
}

/** Formats Electron accelerator strings (e.g. CommandOrControl+Shift+Space) for display. */
export function formatVoiceHotkey(raw?: string | null): string {
  const value = (raw || '').trim();
  if (!value) return 'Ctrl+Shift+Space';
  return value
    .replace(/\bCommandOrControl\b/gi, 'Ctrl')
    .replace(/\bCmdOrCtrl\b/gi, 'Ctrl')
    .replace(/\bControl\b/gi, 'Ctrl');
}

/**
 * Text field that edits a local draft and only commits to config after a short pause,
 * on blur, or on Enter. Committing every keystroke made each character an IPC save +
 * full config round-trip, and a late save response could overwrite characters typed
 * in the meantime. Invalid values (per `validate`) are shown but never committed.
 */
export const DraftField: React.FC<{
  value: string;
  onCommit: (value: string) => void;
  validate?: (value: string) => string | null;
  multiline?: boolean;
  rows?: number;
  debounceMs?: number;
  className?: string;
  placeholder?: string;
  id?: string;
  spellCheck?: boolean;
  list?: string;
  title?: string;
  'aria-label'?: string;
}> = ({
  value,
  onCommit,
  validate,
  multiline,
  rows,
  debounceMs = 600,
  className,
  placeholder,
  id,
  spellCheck,
  list,
  title,
  'aria-label': ariaLabel,
}) => {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);
  const draftRef = useRef(value);
  const committedRef = useRef(value);
  const timerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const validateRef = useRef(validate);
  validateRef.current = validate;

  // Follow external changes (agent tools, other windows, presets) while not editing.
  useEffect(() => {
    committedRef.current = value;
    if (!focusedRef.current) {
      draftRef.current = value;
      setDraft(value);
    }
  }, [value]);

  const commit = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const next = draftRef.current;
    if (next === committedRef.current) return;
    if (validateRef.current?.(next)) return;
    committedRef.current = next;
    onCommitRef.current(next);
  }, []);

  // Flush a pending edit if the field unmounts (tab switch, dialog close) mid-debounce.
  useEffect(() => () => commit(), [commit]);

  const error = validate ? validate(draft) : null;

  const handleChange = (next: string) => {
    draftRef.current = next;
    setDraft(next);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(commit, debounceMs);
  };

  const shared = {
    id,
    value: draft,
    placeholder,
    spellCheck,
    title,
    'aria-label': ariaLabel,
    'aria-invalid': error ? true : undefined,
    onFocus: () => {
      focusedRef.current = true;
    },
    onBlur: () => {
      focusedRef.current = false;
      // Invalid drafts stay visible (with their error) so they can be fixed; they are never saved.
      commit();
    },
    className: `${className || ''}${error ? ' !border-rose-500/70' : ''}`,
  };

  return (
    <>
      {multiline ? (
        <textarea {...shared} rows={rows} onChange={(e) => handleChange(e.target.value)} />
      ) : (
        <input
          {...shared}
          list={list}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
      )}
      {error && (
        <span role="alert" className="block text-[10px] text-rose-300 mt-0.5">
          {error}
        </span>
      )}
    </>
  );
};
