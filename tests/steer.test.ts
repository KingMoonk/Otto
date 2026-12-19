import { describe, it, expect } from 'vitest';
import { buildSteerMessage } from '../electron/agentRunner';

describe('live steering note', () => {
  it('carries the message and lets the cases combine', () => {
    const one = buildSteerMessage(['also add a dark mode toggle']);
    expect(one).toContain('also add a dark mode toggle');
    expect(one).toMatch(/combine/i);
    expect(one).toMatch(/side question/i);
    const two = buildSteerMessage(['a', 'b']);
    expect(two).toContain('1. a');
    expect(two).toContain('2. b');
  });
});
