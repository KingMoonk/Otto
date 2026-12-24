import { useCallback, useRef } from 'react';

/** Where a feed is scrolled to: `top` as in scrollTop, `height` of all of it, `view` of what is seen. */
export interface Place {
  top: number;
  height: number;
  view: number;
}

/** How near the end (px) still counts as being there. */
export const NEAR_END = 80;

export const atEnd = (p: Place) => p.height - p.top - p.view <= NEAR_END;

/**
 * Whether the newest is still followed after the feed has moved from `last` to `now`. Text that wraps
 * anew, or a lower window, moves the end away without anyone scrolling. So only going up leaves it,
 * and not when the feed got shorter: then the browser itself moves up.
 */
export function followsEnd(following: boolean, now: Place, last: Pick<Place, 'top' | 'height'>): boolean {
  if (atEnd(now)) return true;
  return following && !(now.top < last.top && now.height >= last.height);
}

/**
 * Keeps a feed at its end, where the newest is, until someone scrolls up to read, also when the feed
 * changes size. Give the feed `attach` as its ref, and call `moved` for its scroll events.
 */
export function useStayAtEnd() {
  const feed = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const last = useRef({ top: 0, height: 0 });
  const size = useRef<ResizeObserver | null>(null);

  const toEnd = useCallback((smooth = false) => {
    following.current = true;
    const el = feed.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
    last.current = { top: el.scrollTop, height: el.scrollHeight };
  }, []);

  /** Whether the feed is at its end now. */
  const moved = useCallback((): boolean => {
    const el = feed.current;
    if (!el) return following.current;
    const now = { top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight };
    following.current = followsEnd(following.current, now, last.current);
    last.current = now;
    return atEnd(now);
  }, []);

  const attach = useCallback(
    (el: HTMLDivElement | null) => {
      size.current?.disconnect();
      size.current = null;
      feed.current = el;
      if (!el) return;
      size.current = new ResizeObserver(() => {
        if (following.current) toEnd();
      });
      size.current.observe(el);
    },
    [toEnd]
  );

  return { feed, attach, following, toEnd, moved };
}
