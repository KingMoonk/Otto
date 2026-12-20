import { describe, expect, it } from 'vitest';
import { ownToolHistory } from '../electron/rabbitManager';
import { repeatsEarlierStep } from '../electron/promiseNudge';

describe('ownToolHistory', () => {
  it('replays what an Ottobot sent as real tool calls, not reply text it could copy', () => {
    const poem = "The Fracture's Lullaby\nCells fall like rain,\nrectangles hold.";
    const out = ownToolHistory([
      { name: 'send_agent_message', arguments: { to: 'otto', message: poem }, result: 'Delivered to Otto.', status: 'completed' },
    ]);
    expect(out[0].role).toBe('assistant');
    expect(out[0].content).toBe('');
    expect(out[0].tool_calls?.[0].function.arguments.message).toBe(poem);
    expect(out[1]).toMatchObject({ role: 'tool', tool_name: 'send_agent_message' });
  });
  it('is empty with no calls', () => {
    expect(ownToolHistory([])).toEqual([]);
  });
});

describe('repeatsEarlierStep', () => {
  const block =
    "Analysis\nWhat you're asking for: Open and run the existing cell_fracture_sim.py file.\nCurrent situation: the file exists (11,283 bytes). It requires pygame to be installed. pygame can't be installed in this environment.\nLet me try to run the cell fracture simulation:";
  it('spots the same narration said again', () => {
    expect(repeatsEarlierStep([block], block.replace('11,283 bytes', '11,283 bytes, 285 lines'))).toBe(true);
  });
  it('lets a different step through', () => {
    expect(repeatsEarlierStep([block], 'pygame-ce installed fine. The window opened and the cells crumble when the block lands on the floor.')).toBe(false);
  });
});
