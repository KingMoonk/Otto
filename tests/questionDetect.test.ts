import { describe, expect, it } from 'vitest';
import { looksLikeQuestion } from '../electron/questionDetect';

describe('looksLikeQuestion', () => {
  it('finds a question in the middle of an Ottobot message', () => {
    const quill =
      "I notice you dismissed the previous question. Let me ask more directly:\n\n**Which port number should I set in `config.json`?**\n\nCommon choices:\n- **3000** — Node\n- **8080** — Alternative HTTP port\n\nOr tell me any specific number you prefer, and I'll create the config file with that port setting.";
    expect(looksLikeQuestion(quill)).toBe(true);
    expect(looksLikeQuestion('Which port should I use?')).toBe(true);
  });
  it('does not flag a plain completion report', () => {
    expect(looksLikeQuestion('Created config.json with port 8080. Let me know if you want changes.')).toBe(false);
  });
});
