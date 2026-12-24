import { describe, expect, it } from 'vitest';
import { atEnd, followsEnd } from '../src/lib/useStayAtEnd';

const end = { top: 8000, height: 8900, view: 900 };

describe('staying at the end of a feed', () => {
  it('leaves the end when someone scrolls up, also while a reply grows', () => {
    expect(followsEnd(true, { ...end, top: 7700 }, end)).toBe(false);
    expect(followsEnd(true, { ...end, top: 7700, height: 9000 }, end)).toBe(false);
  });

  it('takes a small step on a touchpad for scrolling up', () => {
    expect(followsEnd(true, { ...end, top: 7994 }, end)).toBe(false);
    expect(followsEnd(true, { ...end, top: 7999.5 }, end)).toBe(true);
  });

  it('stays when the panel gets taller or wider, and the browser moves up for it', () => {
    expect(followsEnd(true, { top: 7700, height: 8900, view: 1200 }, end)).toBe(true);
    expect(followsEnd(true, { top: 7000, height: 7900, view: 900 }, end)).toBe(true);
  });

  it('stays when the panel gets narrower or lower, and the end moves away by itself', () => {
    expect(followsEnd(true, { top: 8700, height: 9900, view: 900 }, end)).toBe(true);
    expect(followsEnd(true, { ...end, view: 500 }, end)).toBe(true);
  });

  it('stays when older messages leave the page and the browser moves up for it', () => {
    expect(followsEnd(true, { top: 6000, height: 7200, view: 900 }, end)).toBe(true);
  });

  it('does not pull anyone back who reads further up', () => {
    const up = { ...end, top: 5000 };
    expect(followsEnd(false, { ...up, top: 5200 }, up)).toBe(false);
    expect(followsEnd(false, { ...up, height: 9500 }, up)).toBe(false);
  });

  it('follows again once someone comes back to the end', () => {
    expect(atEnd({ ...end, top: 7950 })).toBe(true);
    expect(followsEnd(false, { ...end, top: 7950 }, { ...end, top: 5000 })).toBe(true);
    // What is below them went away, so the end came to them.
    expect(followsEnd(false, { top: 5000, height: 5900, view: 900 }, { ...end, top: 5200 })).toBe(true);
  });

  it('does not take someone who has just left the end for having come back', () => {
    expect(followsEnd(false, end, end)).toBe(false);
    expect(followsEnd(false, { ...end, height: 8930 }, end)).toBe(false);
    expect(followsEnd(false, { ...end, top: 7999.5 }, end)).toBe(false);
  });
});
