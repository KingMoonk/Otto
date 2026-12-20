import { describe, expect, it } from 'vitest';
import { AUTO_CONTINUE_LIMIT, shouldAutoContinue } from '../shared/autoContinue';
import type { ChatMessage } from '../shared/types';

const reply = (unfinished?: { progressed: boolean }): ChatMessage => ({ id: 'a', role: 'assistant', content: 'x', timestamp: 1, unfinished });

describe('continuing a turn that ran out of steps', () => {
  it('continues on its own only while the turn was making progress, a few times, and not under /goal', () => {
    expect(shouldAutoContinue(reply({ progressed: true }), 0, false)).toBe(true);
    expect(shouldAutoContinue(reply({ progressed: true }), AUTO_CONTINUE_LIMIT, false)).toBe(false);
    expect(shouldAutoContinue(reply({ progressed: false }), 0, false)).toBe(false);
    expect(shouldAutoContinue(reply({ progressed: true }), 0, true)).toBe(false);
    expect(shouldAutoContinue(reply(), 0, false)).toBe(false);
  });
});
