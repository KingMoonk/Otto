import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** At least this many of the latest messages are on the page; older ones follow when they are scrolled to. */
export const LATEST = 40;
/** They leave the page in groups, so that not every new message moves the beginning. */
const GROUP = 20;
const EARLIER = 40;
/** How near the beginning (px) the next ones are added. */
const NEAR = 800;

/** The first message on the page when only the latest are shown. */
export const latestFrom = (count: number) => Math.max(0, Math.floor((count - LATEST) / GROUP) * GROUP);

/**
 * Which messages of a chat are on the page. All of a long chat at once takes seconds to open.
 * `from` is the first one shown. What is being read stays in place when others are added above it.
 */
export function useLatestMessages(feed: RefObject<HTMLElement | null>, chat: string | undefined, count: number) {
  const [earlier, setEarlier] = useState<{ chat: string | undefined; from: number } | null>(null);
  const latest = latestFrom(count);
  const from = earlier && earlier.chat === chat ? Math.min(earlier.from, latest) : latest;
  const reading = useRef<{ el: Element; top: number } | null>(null);

  const showEarlier = useCallback(() => {
    const box = feed.current;
    if (!box || !from) return;
    const edge = box.getBoundingClientRect().top;
    const el = [...box.children].find((x) => !x.hasAttribute('data-earlier') && x.getBoundingClientRect().bottom > edge);
    reading.current = el ? { el, top: el.getBoundingClientRect().top } : null;
    setEarlier({ chat, from: Math.max(0, from - EARLIER) });
  }, [feed, chat, from]);

  useLayoutEffect(() => {
    const was = reading.current;
    reading.current = null;
    if (was?.el.isConnected && feed.current) feed.current.scrollTop += was.el.getBoundingClientRect().top - was.top;
  }, [feed, from]);

  /** For every scroll of the feed. Back at the end, only the latest are needed again. */
  const onScroll = useCallback(
    (atEnd: boolean) => {
      if (atEnd) setEarlier(null);
      else if ((feed.current?.scrollTop ?? NEAR) < NEAR) showEarlier();
    },
    [feed, showEarlier]
  );

  return { from, showEarlier, onScroll };
}
