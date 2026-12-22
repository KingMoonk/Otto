import crypto from 'node:crypto';
import http from 'node:http';

/** Endpoints that would change the user's installed models. */
const BLOCKED = /^\/api\/(pull|push|delete|create|copy|blobs)\b/;
const GENERATES = /^\/api\/(chat|generate)$/;

/**
 * Each model call gets its own seed derived from the run's seed. One fixed seed for every call would make
 * Otto's retries repeat the same bad reply word for word, which never happens in real use.
 */
export function callSeed(runSeed, callIndex) {
  return crypto.createHash('sha256').update(`${runSeed}:${callIndex}`).digest().readUInt32BE(0) & 0x7fffffff;
}

/**
 * Sits between Otto and Ollama: sets the seed and records tokens and timings of every model call, including
 * those made by subagents and background features, without Otto having to report them. `nudges` lists what
 * Otto itself told the model during the task, and before which call, so a feature's effect can be traced.
 */
export async function startProxy({ upstream, seed }) {
  const target = new URL(upstream);
  const calls = [];
  const nudges = [];
  let index = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://proxy');
    if (BLOCKED.test(url.pathname)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'The benchmark does not allow changing installed models.' }));
      req.resume();
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = Buffer.concat(chunks);
      let call = null;
      if (req.method === 'POST' && GENERATES.test(url.pathname)) {
        try {
          const json = JSON.parse(body.toString('utf8'));
          // A request without content only loads or unloads a model.
          if (json.messages?.length || json.prompt) {
            const callIndex = index++;
            json.options = { ...json.options, seed: callSeed(seed, callIndex) };
            const { seed: _seed, ...options } = json.options;
            const inputHash = crypto.createHash('sha256').update(JSON.stringify({ ...json, options })).digest('hex').slice(0, 16);
            call = {
              inputHash, index: callIndex, path: url.pathname, model: json.model, seed: json.options.seed,
              numCtx: json.options.num_ctx ?? null, messages: json.messages?.length ?? 0,
              tools: json.tools?.length ?? 0, status: 0, promptTokens: 0, evalTokens: 0,
              loadMs: 0, promptMs: 0, evalMs: 0, wallMs: 0, doneReason: null, completed: false, error: null,
            };
            calls.push(call);
            for (const m of json.messages ?? []) {
              const text = m.role === 'user' ? String(m.content ?? '') : '';
              if (text.startsWith('[HARNESS]') && !nudges.some((n) => n.text === text)) nudges.push({ call: callIndex, text });
            }
            body = Buffer.from(JSON.stringify(json));
          }
        } catch {
          // Not JSON: pass it through and let Ollama answer.
        }
      }
      const started = performance.now();
      const finish = (error) => {
        if (!call || call.wallMs) return;
        call.wallMs = Math.max(1, Math.round(performance.now() - started));
        if (error) call.error = String(error);
      };
      const up = http.request(
        {
          hostname: target.hostname, port: target.port || 80, method: req.method, path: url.pathname + url.search,
          headers: { ...req.headers, host: target.host, 'content-length': body.length },
        },
        (upRes) => {
          res.writeHead(upRes.statusCode || 502, upRes.headers);
          let tail = '';
          const readLine = (line) => {
            if (!line.trim()) return;
            try {
              const d = JSON.parse(line);
              if (d.error) call.error = String(d.error);
              if (!d.done) return;
              call.completed = true;
              call.doneReason = d.done_reason ?? null;
              call.promptTokens = d.prompt_eval_count ?? 0;
              call.evalTokens = d.eval_count ?? 0;
              call.loadMs = Math.round((d.load_duration ?? 0) / 1e6);
              call.promptMs = Math.round((d.prompt_eval_duration ?? 0) / 1e6);
              call.evalMs = Math.round((d.eval_duration ?? 0) / 1e6);
            } catch {
              // A partial or non-JSON line carries no counts.
            }
          };
          if (call) {
            call.status = upRes.statusCode || 0;
            upRes.setEncoding('utf8');
          }
          upRes.on('data', (chunk) => {
            res.write(chunk);
            if (!call) return;
            const lines = (tail + chunk).split('\n');
            tail = lines.pop() ?? '';
            lines.forEach(readLine);
          });
          upRes.on('end', () => {
            if (call && tail) readLine(tail);
            finish();
            res.end();
          });
          upRes.on('error', (err) => {
            finish(err.message);
            res.destroy();
          });
        }
      );
      up.on('error', (err) => {
        finish(err.message);
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Ollama is unreachable: ${err.message}` }));
      });
      // Otto cancels a reply by hanging up; pass that on so Ollama stops generating.
      res.on('close', () => {
        if (!res.writableFinished) {
          finish('cancelled by Otto');
          up.destroy();
        }
      });
      up.end(body);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    nudges,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export function summarizeCalls(calls) {
  const sum = (k) => calls.reduce((n, c) => n + c[k], 0);
  return {
    modelCalls: calls.length,
    promptTokens: sum('promptTokens'),
    evalTokens: sum('evalTokens'),
    promptMs: sum('promptMs'),
    evalMs: sum('evalMs'),
    loadMs: sum('loadMs'),
    // Cancelled replies never report counts, so the token totals are a lower bound when this is above 0.
    uncountedCalls: calls.filter((c) => !c.completed).length,
  };
}
