import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CURATED_MODELS } from '../shared/models';
import { profileForModel, resolveSampling } from '../shared/modelProfiles';
import { finalReplyOf, TraceRecorder, userPromptOf } from '../electron/traceRecorder';

const TAG_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*(:[a-z0-9][a-z0-9._-]*)?$/i;

describe('model catalog', () => {
  it('has unique, pullable tags', () => {
    const ids = CURATED_MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(TAG_RE.test(id), id).toBe(true);
  });
  it('labels every community/HF model as experimental with a caveat', () => {
    for (const m of CURATED_MODELS) {
      if (m.source === 'huggingface' || m.source === 'community') {
        expect(m.stability, m.id).toBe('experimental');
        expect(m.caveat, m.id).toBeTruthy();
      }
    }
  });
});

describe('model sampling profiles', () => {
  const cfg = { temperature: 0.3, topP: 0.9, repeatPenalty: 1.08, intelligence: {} } as never;
  it('matches families', () => {
    expect(profileForModel('qwen3-coder:30b')?.id).toBe('qwen-coder');
    expect(profileForModel('qwen3.5:9b')?.id).toBe('qwen');
    expect(profileForModel('gemma4:12b')?.id).toBe('gemma');
    expect(profileForModel('qwen3-embedding:0.6b')).toBeNull();
    expect(profileForModel('some-unknown:1b')).toBeNull();
  });
  it('uses thinking vs instant values for Qwen', () => {
    expect(resolveSampling(cfg, 'qwen3.5:9b', true).temperature).toBe(0.6);
    expect(resolveSampling(cfg, 'qwen3.5:9b', false).temperature).toBe(0.7);
  });
  it('falls back to global values when off or unknown', () => {
    const off = { temperature: 0.3, topP: 0.9, repeatPenalty: 1.08, intelligence: { useModelProfiles: false } } as never;
    expect(resolveSampling(off, 'gemma4:12b', false).temperature).toBe(0.3);
    expect(resolveSampling(cfg, 'mystery:3b', false).temperature).toBe(0.3);
  });
});

describe('training traces', () => {
  it('keeps tool calls, trims results, and scrubs secrets', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-trace-'));
    const rec = new TraceRecorder(dir);
    rec.recordTrace({
      source: 'compile_clean',
      model: 'qwen3.5:9b',
      systemPrompt: 'sys',
      userPrompt: 'fix the build please',
      assistantReply: 'Fixed the missing import in main.ts.',
      trajectory: [
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ type: 'function', function: { name: 'read_file', arguments: { path: 'main.ts', token: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' } } }],
        },
        { role: 'tool', content: 'x'.repeat(5000) },
      ],
      tools: [{ type: 'function', function: { name: 'read_file' } }],
    });
    const line = fs.readFileSync(path.join(dir, 'training-traces', 'dataset.jsonl'), 'utf-8').trim().split('\n')[0];
    const obj = JSON.parse(line);
    expect(obj.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant']);
    expect(obj.messages[2].tool_calls[0].function.name).toBe('read_file');
    expect(JSON.stringify(obj)).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(obj.messages[3].content.length).toBeLessThan(2100);
    expect(obj.tools).toHaveLength(1);
    expect(finalReplyOf(obj)).toBe('Fixed the missing import in main.ts.');
    expect(userPromptOf(obj)).toBe('fix the build please');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
