import { describe, it, expect } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { streamHttpJsonLines } from '../electron/ollama';

describe('Ollama stall watchdog', () => {
  it('gives up when the stream goes silent instead of waiting forever', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write('{"message":{"content":"hi"}}\n'); // then nothing, like a wedged runner
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const lines: string[] = [];
    try {
      await expect(
        streamHttpJsonLines({
          url: `http://127.0.0.1:${port}/api/chat`,
          method: 'POST',
          body: {},
          stall: { firstMs: 2000, idleMs: 300 },
          onLine: (l) => lines.push(l),
        })
      ).rejects.toThrow(/stopped responding/);
      expect(lines).toHaveLength(1);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
