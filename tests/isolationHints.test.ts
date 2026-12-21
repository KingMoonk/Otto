import { describe, expect, it } from 'vitest';
import { detectIsolationNotices } from '../src/lib/isolationHints';

describe('detectIsolationNotices', () => {
  it('returns empty for normal tool results', () => {
    expect(detectIsolationNotices([])).toEqual([]);
    expect(detectIsolationNotices([{ result: 'All 42 tests passed.' }])).toEqual([]);
  });

  it('detects command lock refusal, folder-lock hint, and singular/plural hidden secrets', () => {
    const notices = detectIsolationNotices([
      { result: 'Otto did not run this: helper binary is outdated.' },
      { result: 'Access denied\n[HINT] Commands are locked to the project folder.' },
      { result: 'GITHUB_TOKEN is set on this PC, but Otto hides secrets from commands.' },
      { result: 'NPM_TOKEN, GITHUB_TOKEN are set on this PC, but Otto hides secrets from commands.' },
    ]);

    expect(notices.map((n) => n.kind)).toEqual(['lock-refused', 'lock-blocked', 'hidden-secret']);
    expect(notices[2].secrets).toEqual(['GITHUB_TOKEN', 'NPM_TOKEN']);
    expect(notices[2].summary).toBe('Otto hid GITHUB_TOKEN, NPM_TOKEN from commands.');
  });

  it('falls back cleanly when hidden-secret message omits a variable name', () => {
    const notices = detectIsolationNotices([
      { result: 'A key is set on this PC, but Otto hides secrets from commands.' },
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0].kind).toBe('hidden-secret');
  });
});
