import React, { useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { editableGlyph, textFieldGlyph } from '../lib/caretRect';
import { ordersOf } from '../lib/creature/orders';
import { Stage } from '../lib/creature/stage';
import { describeWork, latestRunningTool, reactToToolResult } from '../lib/spiderWorkAwareness';
import { findWorkAnchor } from '../lib/workAnchor';

/**
 * One of the animals, living on top of the chat box instead of Otto's own spider. Everything it does
 * is decided in lib/creature; this only tells it what goes on in the app.
 */
export const CompanionOverlay: React.FC<{ animal: string; onFail: () => void }> = ({ animal, onFail }) => {
  const { config, streaming, awareness, pendingQuestion, pendingApproval, spiderCommand, clearSpiderCommand } = useApp();
  const holder = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const first = useRef(animal);
  const fail = useRef(onFail);
  fail.current = onFail;
  const now = useRef({ streaming, awareness, waiting: false });
  now.current = { streaming, awareness, waiting: !!pendingQuestion || !!pendingApproval };

  useEffect(() => {
    // Made here rather than in the markup: a canvas that lost its graphics context is of no more use.
    const [gl, fx] = [0, 1].map(() => {
      const c = document.createElement('canvas');
      c.className = 'fixed top-0 left-0 max-w-none';
      holder.current!.append(c);
      return c;
    });
    const mine = new Stage(gl, fx, first.current, {
      agent: () => (now.current.waiting ? 'waiting' : now.current.streaming.active || now.current.awareness?.active ? 'busy' : 'idle'),
      task: () => {
        const s = now.current;
        if (!s.streaming.active && !s.awareness?.active) return null;
        const focus = describeWork(s.awareness, latestRunningTool(s.streaming.toolCalls));
        if (!focus) return null;
        const top = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
        return { kind: focus.kind, ...findWorkAnchor(focus, top, 60) };
      },
    });
    const away = () => {
      mine.dispose();
      gl.remove();
      fx.remove();
    };
    if (!mine.ok) {
      away();
      fail.current();
      return;
    }
    stage.current = mine;
    (window as unknown as { __ottoCompanion?: Stage }).__ottoCompanion = mine;
    mine.start();

    const typed = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el.closest('[role="dialog"]')) return;
      const text = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|search|)$/.test(el.type));
      const g = text ? textFieldGlyph(el as HTMLTextAreaElement) : el.isContentEditable ? editableGlyph() : null;
      if (g) mine.typed(g.x + g.w, g.y);
    };
    window.addEventListener('input', typed, true);
    return () => {
      window.removeEventListener('input', typed, true);
      stage.current = null;
      const win = window as unknown as { __ottoCompanion?: Stage };
      if (win.__ottoCompanion === mine) delete win.__ottoCompanion;
      away();
    };
  }, []);

  useEffect(() => stage.current?.swap(animal), [animal]);

  // Animations switched on or off: it sits down, or gets going again. The page learns about it right after this.
  const moves = config?.animationsEnabled !== false;
  useEffect(() => {
    const later = setTimeout(() => {
      stage.current?.pause();
      stage.current?.start();
    });
    return () => clearTimeout(later);
  }, [moves]);

  // A message sets off from the chat box; when the reply is finished, that calls for something.
  const wasActive = useRef(streaming.active);
  useEffect(() => {
    if (streaming.active === wasActive.current) return;
    wasActive.current = streaming.active;
    if (!streaming.active) return stage.current?.cue('done');
    const r = document.querySelector('[data-otto-composer]')?.getBoundingClientRect();
    stage.current?.cue('sent', r && { x: r.right - 40, y: r.top + 10 });
  }, [streaming.active]);

  // Every finished tool call is news once.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    if (!streaming.active) return seen.current.clear();
    for (const call of streaming.toolCalls) {
      if (call.status === 'running' || seen.current.has(call.id)) continue;
      seen.current.add(call.id);
      const r = reactToToolResult(call);
      if (r) stage.current?.cue(r.emotion === 'startled' ? 'fail' : r.emotion === 'happy' ? 'pass' : 'saved');
    }
  }, [streaming.active, streaming.toolCalls]);

  useEffect(() => {
    if (!spiderCommand?.steps.length) return;
    stage.current?.command(ordersOf(spiderCommand.steps));
    clearSpiderCommand();
  }, [spiderCommand, clearSpiderCommand]);

  return <div ref={holder} aria-hidden="true" data-spider-ui="true" className="pointer-events-none fixed inset-0 z-[109]" />;
};
