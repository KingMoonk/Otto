import type { SpiderWorkFocus } from './spiderWorkAwareness';

const sameFile = (a: string, b: string) => {
  const x = a.replace(/\\/g, '/').toLowerCase();
  const y = b.replace(/\\/g, '/').toLowerCase();
  return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
};

/**
 * Where on screen Otto is working: the line it reads or edits, else that file's tab, the terminal,
 * or the reply being written. `y` is the top of that thing; `margin` keeps x off the editor's right edge.
 */
export function findWorkAnchor(focus: SpiderWorkFocus, ceiling: number, margin: number): { x: number; y: number } | null {
  const visible = (r: DOMRect) => r.width > 4 && r.height > 4 && r.bottom > ceiling + 20 && r.top < window.innerHeight - 20;
  if ((focus.kind === 'edit' || focus.kind === 'read') && focus.file) {
    const activeTab = document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"][title]');
    const editor = document.querySelector<HTMLElement>('.cm-editor');
    if (editor && activeTab && sameFile(activeTab.title, focus.file)) {
      const er = editor.getBoundingClientRect();
      const x = Math.min(er.right - margin, er.left + 150);
      if (focus.line) {
        for (const g of editor.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')) {
          if (g.textContent?.trim() !== String(focus.line)) continue;
          const gr = g.getBoundingClientRect();
          if (gr.top >= er.top && gr.bottom <= er.bottom && visible(gr)) return { x, y: gr.top };
        }
      }
      if (visible(er)) return { x, y: er.top + 28 };
    }
    for (const t of document.querySelectorAll<HTMLElement>('[role="tab"][title]')) {
      if (!sameFile(t.title, focus.file)) continue;
      const tr = t.getBoundingClientRect();
      if (visible(tr)) return { x: tr.left + tr.width / 2, y: tr.top };
    }
  }
  if (focus.kind === 'shell') {
    const r = document.querySelector<HTMLElement>('.xterm, [data-panel-id="shell"]')?.getBoundingClientRect();
    if (r && visible(r)) return { x: r.left + Math.min(r.width - 40, 120), y: r.top };
  }
  if (focus.kind === 'search' || focus.kind === 'web' || focus.kind === 'think' || focus.kind === 'read') {
    const r = document.querySelector<HTMLElement>('[data-streaming-bubble="true"]')?.getBoundingClientRect();
    if (r && visible(r)) return { x: r.right - 48, y: r.top };
  }
  return null;
}
