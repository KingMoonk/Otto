import { describe, expect, it } from 'vitest';
import { recallOwnActions } from '../electron/rabbitManager';

describe('recallOwnActions', () => {
  it('keeps the exact text an Ottobot sent to the lead', () => {
    const poem = 'The Fracture\'s Lullaby\nCells fall like rain,\nrectangles hold.';
    const out = recallOwnActions([{ name: 'send_agent_message', arguments: { to: 'otto', message: poem }, status: 'completed' }]);
    expect(out).toContain('send_agent_message to otto');
    expect(out).toContain('rectangles hold.');
  });
  it('is empty with no calls', () => {
    expect(recallOwnActions([])).toBe('');
  });
});
