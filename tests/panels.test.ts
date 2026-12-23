import { describe, expect, it } from 'vitest';
import {
  cleanForSpeech,
  encodePcmToWavBase64,
  extractWakeWordCommand,
  isValidAccelerator,
  StreamingSpeechQueue,
  takeCompleteSentences,
} from '../src/lib/voiceClient';
import {
  acceleratorError,
  httpUrlError,
  isValidHttpUrl,
  optionalHttpUrlError,
} from '../src/components/dialogHelpers';
import { resolveSettingsSection } from '../src/components/SettingsModal';
import { collabPortError } from '../src/components/CollabModal';
import {
  fileEntryMatchesFilter,
  isTerminalClearCommand,
  resolveModelsHubTab,
} from '../src/lib/panelHelpers';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('takeCompleteSentences', () => {
  it('keeps an unfinished sentence in the buffer', () => {
    expect(takeCompleteSentences('Hello there my friend')).toEqual({
      sentences: [],
      rest: 'Hello there my friend',
    });
  });

  it('does not split on decimals or file names mid-stream', () => {
    const r = takeCompleteSentences('Version 3.5 lives in file.ts now');
    expect(r.sentences).toEqual([]);
  });

  it('merges short fragments with the next sentence instead of blocking', () => {
    const r = takeCompleteSentences('Sure. I can help with that today. And');
    expect(r.sentences).toEqual(['Sure. I can help with that today.']);
    expect(r.rest).toBe('And');
  });

  it('extracts several sentences at once', () => {
    const r = takeCompleteSentences('This is the first one. This is the second one! tail');
    expect(r.sentences).toEqual(['This is the first one.', 'This is the second one!']);
    expect(r.rest).toBe('tail');
  });
});

describe('cleanForSpeech', () => {
  it('strips markdown and keeps link text', () => {
    const out = cleanForSpeech('**Bold** see [the docs](https://example.com) and `code`');
    expect(out).not.toContain('*');
    expect(out).not.toContain('https://');
    expect(out).toContain('the docs');
  });
});

describe('isValidAccelerator / acceleratorError', () => {
  it.each(['CommandOrControl+Space', 'Ctrl+Shift+V', 'Alt+F4', 'Ctrl+Alt+K', 'F12'])(
    'accepts %s',
    (acc) => {
      expect(isValidAccelerator(acc)).toBe(true);
      expect(acceleratorError(acc)).toBeNull();
    }
  );

  it.each(['', 'Ctrl+', 'Ctrl+Shift', 'Ctrl+A+B', 'Banana+Q'])('rejects %s', (acc) => {
    expect(isValidAccelerator(acc)).toBe(false);
    expect(acceleratorError(acc)).toBeTruthy();
  });
});

describe('encodePcmToWavBase64', () => {
  const decode = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

  it('writes a 16 kHz mono 16-bit WAV with the downsampled length', () => {
    const bytes = decode(encodePcmToWavBase64(new Float32Array(48000), 48000));
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(1); // channels
    expect(view.getUint32(24, true)).toBe(16000); // sample rate
    expect(bytes.length).toBe(44 + 16000 * 2);
  });

  it('averages instead of point-sampling when downsampling', () => {
    // Alternating +1/-1 at 48 kHz is pure high-frequency noise: it should average to ~0.
    const src = new Float32Array(4800).map((_, i) => (i % 2 ? 1 : -1));
    const bytes = decode(encodePcmToWavBase64(src, 48000));
    const view = new DataView(bytes.buffer);
    let maxAbs = 0;
    for (let off = 44; off < bytes.length; off += 2) {
      maxAbs = Math.max(maxAbs, Math.abs(view.getInt16(off, true)));
    }
    expect(maxAbs).toBeLessThan(0.5 * 0x7fff);
  });

  it('handles empty input without throwing', () => {
    expect(() => encodePcmToWavBase64(new Float32Array(0), 48000)).not.toThrow();
  });
});

describe('extractWakeWordCommand', () => {
  it('matches the phrase and returns the command', () => {
    expect(extractWakeWordCommand('Hey Otto, open the editor')).toEqual({
      matched: true,
      command: 'open the editor',
    });
  });

  it('matches a phonetic variant', () => {
    expect(extractWakeWordCommand('hey auto what time is it').matched).toBe(true);
  });

  it('ignores unrelated speech', () => {
    expect(extractWakeWordCommand('please open the editor').matched).toBe(false);
  });
});

describe('StreamingSpeechQueue', () => {
  it('speaks sentences in order and only once each', async () => {
    const spoken: string[] = [];
    const q = new StreamingSpeechQueue(
      async (s) => {
        spoken.push(s);
      },
      () => {}
    );
    q.pushToken('This is sentence one. ');
    q.pushToken('This is sentence two. And the tail');
    q.flush();
    for (let i = 0; i < 5; i++) await tick();
    expect(spoken).toEqual(['This is sentence one.', 'This is sentence two.', 'And the tail']);
    expect(q.isSpeaking).toBe(false);
  });

  it('a cancelled pump does not resume after reset (no overlapping speech)', async () => {
    const spoken: string[] = [];
    let release: () => void = () => {};
    const q = new StreamingSpeechQueue(
      (s) => {
        spoken.push(s);
        return new Promise<void>((r) => {
          release = r;
        });
      },
      () => {}
    );
    q.pushToken('Old reply sentence one. Old reply sentence two. ');
    await tick();
    expect(spoken).toEqual(['Old reply sentence one.']);
    q.cancel();
    q.reset();
    release();
    for (let i = 0; i < 5; i++) await tick();
    expect(spoken).toEqual(['Old reply sentence one.']);
  });

  it('keeps going when one sentence fails to speak', async () => {
    const spoken: string[] = [];
    const q = new StreamingSpeechQueue(
      async (s) => {
        if (s.startsWith('Broken')) throw new Error('tts down');
        spoken.push(s);
      },
      () => {}
    );
    q.pushToken('Broken sentence here. Working sentence here. ');
    for (let i = 0; i < 5; i++) await tick();
    expect(spoken).toEqual(['Working sentence here.']);
  });
});

describe('settings validation helpers', () => {
  it('validates http URLs', () => {
    expect(isValidHttpUrl('http://127.0.0.1:11434')).toBe(true);
    expect(isValidHttpUrl('https://example.com/path')).toBe(true);
    expect(isValidHttpUrl('localhost:11434')).toBe(false);
    expect(isValidHttpUrl('ftp://example.com')).toBe(false);
    expect(httpUrlError('')).toBeTruthy();
    expect(optionalHttpUrlError('')).toBeNull();
    expect(optionalHttpUrlError('nope')).toBeTruthy();
  });

  it('resolves settings section aliases', () => {
    expect(resolveSettingsSection('mcp')).toBe('marketplace');
    expect(resolveSettingsSection('Safety')).toBe('safety');
    expect(resolveSettingsSection('permissions')).toBe('safety');
    expect(resolveSettingsSection('unknown-thing')).toBeNull();
    expect(resolveSettingsSection(undefined)).toBeNull();
  });

  it('validates collab ports', () => {
    expect(collabPortError('4747')).toBeNull();
    expect(collabPortError('')).toBeTruthy();
    expect(collabPortError('80')).toBeTruthy();
    expect(collabPortError('70000')).toBeTruthy();
    expect(collabPortError('47a')).toBeTruthy();
  });
});

describe('panel helpers (Files, Shell, Models)', () => {
  it('filters nested file trees case-insensitively by name or relative path', () => {
    const tree = {
      name: 'src',
      path: '/repo/src',
      relativePath: 'src',
      isDirectory: true,
      children: [
        { name: 'App.tsx', path: '/repo/src/App.tsx', relativePath: 'src/App.tsx', isDirectory: false },
        { name: 'utils.ts', path: '/repo/src/utils.ts', relativePath: 'src/utils.ts', isDirectory: false },
      ],
    };
    expect(fileEntryMatchesFilter(tree, '')).toBe(true);
    expect(fileEntryMatchesFilter(tree, 'app.tsx')).toBe(true);
    expect(fileEntryMatchesFilter(tree, 'src/utils')).toBe(true);
    expect(fileEntryMatchesFilter(tree, 'nonexistent')).toBe(false);
  });

  it('recognizes terminal clear commands cleanly', () => {
    expect(isTerminalClearCommand('/clear')).toBe(true);
    expect(isTerminalClearCommand('/cls')).toBe(true);
    expect(isTerminalClearCommand('  CLS  ')).toBe(true);
    expect(isTerminalClearCommand('clear')).toBe(true);
    expect(isTerminalClearCommand('clear && ls')).toBe(false);
  });

  it('falls back to catalog when Compare preview is switched off', () => {
    expect(resolveModelsHubTab('arena', true)).toBe('arena');
    expect(resolveModelsHubTab('arena', false)).toBe('catalog');
    expect(resolveModelsHubTab('catalog', false)).toBe('catalog');
  });
});
