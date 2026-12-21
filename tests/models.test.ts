import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CURATED_MODELS } from '../shared/models';
import { profileForModel, resolveSampling } from '../shared/modelProfiles';
import { finalReplyOf, TraceRecorder, userPromptOf } from '../electron/traceRecorder';
import { OllamaClient, resolveOllamaCli } from '../electron/ollama';
import { resolveTailscaleExe } from '../electron/collabEngine';
import { AppStore } from '../electron/store';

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

describe('cross-platform CLI lookup & fast factory reset', () => {
  it('finds macOS App Store / Homebrew Tailscale and Ollama binaries when not on GUI PATH', () => {
    expect(
      resolveTailscaleExe('darwin', (p) => p === '/Applications/Tailscale.app/Contents/MacOS/Tailscale')
    ).toBe('/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    expect(resolveTailscaleExe('darwin', (p) => p === '/opt/homebrew/bin/tailscale')).toBe(
      '/opt/homebrew/bin/tailscale'
    );
    expect(resolveTailscaleExe('darwin', () => false)).toBe('tailscale');
    expect(
      resolveOllamaCli('darwin', (p) => p === '/Applications/Ollama.app/Contents/Resources/ollama')
    ).toBe('/Applications/Ollama.app/Contents/Resources/ollama');
    expect(resolveOllamaCli('darwin', (p) => p === '/opt/homebrew/bin/ollama')).toBe('/opt/homebrew/bin/ollama');
  });

  it('unloads VRAM models before concurrent deletion and verifies removal', async () => {
    const installed = new Set(['qwen3.5:9b', 'lfm2.5:8b', 'gemma4:12b']);
    const running = new Set(['qwen3.5:9b']);
    const events: string[] = [];

    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/api/version') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ version: '0.40.0' }));
          return;
        }
        if (req.url === '/api/tags') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ models: [...installed].map((name) => ({ name, size: 1000 })) }));
          return;
        }
        if (req.url === '/api/ps') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ models: [...running].map((name) => ({ name, size: 1000 })) }));
          return;
        }
        if (req.url === '/api/generate' && req.method === 'POST') {
          const parsed = JSON.parse(body || '{}') as { model?: string; keep_alive?: number };
          if (parsed.keep_alive === 0 && parsed.model) {
            running.delete(parsed.model);
            events.push(`unload:${parsed.model}`);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ done: true }));
          return;
        }
        if (req.url === '/api/delete' && req.method === 'DELETE') {
          const parsed = JSON.parse(body || '{}') as { model?: string };
          const tag = parsed.model || '';
          // Simulate Windows refusing to delete a still-loaded model
          if (running.has(tag)) {
            res.writeHead(500);
            res.end('file in use');
            return;
          }
          events.push(`delete:${tag}`);
          installed.delete(tag);
          res.writeHead(200);
          res.end('{}');
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const client = new OllamaClient();
      const out = await client.deleteAllModels(`http://127.0.0.1:${port}`);
      expect(out.offline).toBe(false);
      expect(out.failedModels).toEqual([]);
      expect(out.deletedModels.sort()).toEqual(['gemma4:12b', 'lfm2.5:8b', 'qwen3.5:9b']);
      expect(events[0]).toBe('unload:qwen3.5:9b');
      expect(installed.size).toBe(0);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('factoryResetAllDataAsync wipes data concurrently and writes clean defaults', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-reset-async-'));
    try {
      const st = new AppStore(dir);
      fs.mkdirSync(path.join(dir, 'checkpoints', 'cp1'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'checkpoints', 'cp1', 'a.txt'), 'old');
      fs.writeFileSync(path.join(dir, 'notes.json'), '[]');
      const res = await st.factoryResetAllDataAsync();
      expect(res.clearedEntries).toEqual(expect.arrayContaining(['checkpoints', 'notes.json']));
      expect(fs.existsSync(path.join(dir, 'checkpoints'))).toBe(false);
      expect(fs.existsSync(path.join(dir, 'config.json'))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('automatically retries and caches models that reject the think parameter in streamChat', async () => {
    const seenBodies: Record<string, unknown>[] = [];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        seenBodies.push(parsed);
        if ('think' in parsed) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: '"ministral-3:8b" does not support thinking' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end(JSON.stringify({ done: true, message: { content: 'hello ok' } }) + '\n');
      });
    });

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const client = new OllamaClient();
      const url = `http://127.0.0.1:${port}`;
      const r1 = await client.streamChat({
        baseUrl: url,
        model: 'ministral-3:8b',
        messages: [{ role: 'user', content: 'hi' }],
        think: false,
      });
      expect(r1.content).toBe('hello ok');
      expect(seenBodies.length).toBe(2);
      expect('think' in seenBodies[0]).toBe(true);
      expect('think' in seenBodies[1]).toBe(false);

      // Second call should skip sending `think` immediately from cache (only 1 HTTP request)
      const r2 = await client.streamChat({
        baseUrl: url,
        model: 'ministral-3:8b',
        messages: [{ role: 'user', content: 'hi again' }],
        think: false,
      });
      expect(r2.content).toBe('hello ok');
      expect(seenBodies.length).toBe(3);
      expect('think' in seenBodies[2]).toBe(false);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
