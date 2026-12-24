import { useCallback, useRef } from 'react';

/** Where a feed is scrolled to: `top` as in scrollTop, `height` of all of it, `view` of what is seen. */
export interface Place {
  top: number;
  height: number;
  view: number;
}

/** How near the end (px) still counts as being there. */
export const NEAR_END = 80;

const placeOf = (el: HTMLElement): Place => ({ top: el.scrollTop, height: el.scrollHeight, view: el.clientHeight });

export const atEnd = (p: Place) => p.height - p.top - p.view <= NEAR_END;

/**
 * Whether the newest is still followed after the feed has moved from `last` to `now`. Text that wraps
 * anew, or a lower window, moves the end away without anyone scrolling, so only going up leaves it. A
 * feed that got shorter or a view that got taller makes the browser itself move up: that does not count.
 * Who has left the end follows again by coming back to it, not by still being near it.
 */
export function followsEnd(following: boolean, now: Place, last: Place): boolean {
  const lessToScroll = now.height < last.height || now.view > last.view;
  if (now.top < last.top && !lessToScroll) return following && last.top - now.top <= 1;
  return following || (atEnd(now) && (now.top > last.top || lessToScroll));
}

const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

/** Whether this wheel turn or key press scrolls `feed` up, and not something inside of it. */
function goesUp(e: WheelEvent | KeyboardEvent, feed: HTMLElement): boolean {
  if (e.defaultPrevented || e.ctrlKey || feed.scrollTop <= 0) return false;
  if ('deltaY' in e ? e.deltaY >= 0 : !UP_KEYS.has(e.key)) return false;
  for (let n = e.target as Element | null; n && n !== feed; n = n.parentElement) {
    if (n.scrollTop > 0 || (!('deltaY' in e) && n.matches('input, textarea, select, [contenteditable]'))) return false;
  }
  return true;
}

/**
 * Keeps a feed at its end, where the newest is, until someone scrolls up to read, also when the feed
 * changes size. Give the feed `attach` as its ref, and call `moved` for its scroll events and `follow`
 * when something new has come. With `live` off nothing new comes, and a change of size leaves the feed
 * where it is.
 */
export function useStayAtEnd(live = true) {
  const feed = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const last = useRef<Place>({ top: 0, height: 0, view: 0 });
  const liveRef = useRef(live);
  liveRef.current = live;
  const detach = useRef<(() => void) | null>(null);

  const toEnd = useCallback((smooth = false) => {
    following.current = true;
    const el = feed.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'instant' });
    last.current = placeOf(el);
  }, []);

  /** Whether the feed is at its end now. */
  const moved = useCallback((): boolean => {
    const el = feed.current;
    if (!el) return following.current;
    const now = placeOf(el);
    following.current = followsEnd(following.current, now, last.current);
    last.current = now;
    return atEnd(now);
  }, []);

  /**
   * Something new has come: goes to it, unless someone reads further up. On a busy computer that comes
   * before the scroll event of someone who has just gone up, so where the feed is now counts too.
   */
  const follow = useCallback((): boolean => {
    moved();
    if (following.current) toEnd();
    return following.current;
  }, [moved, toEnd]);

  const attach = useCallback(
    (el: HTMLDivElement | null) => {
      detach.current?.();
      detach.current = null;
      feed.current = el;
      if (!el) return;
      const size = new ResizeObserver(() => {
        if (liveRef.current) follow();
      });
      size.observe(el);
      // The browser starts to scroll slowly, and going to the end for the next word would stop it.
      const leave = (e: WheelEvent | KeyboardEvent) => {
        if (goesUp(e, el)) following.current = false;
      };
      el.addEventListener('wheel', leave, { passive: true });
      el.addEventListener('keydown', leave);
      detach.current = () => {
        size.disconnect();
        el.removeEventListener('wheel', leave);
        el.removeEventListener('keydown', leave);
      };
    },
    [follow]
  );

  return { feed, attach, toEnd, moved, follow };
}
