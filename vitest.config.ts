import os from 'node:os';
import { defineConfig } from 'vitest/config';

const isWin = os.platform() === 'win32';

export default defineConfig({
  test: {
    // Benchmark tasks hold tests of their own that only work inside a benchmark run.
    include: ['tests/**/*.test.ts'],
    // Cap worker concurrency on Windows so parallel git/node/powershell tests don't thrash
    // process creation and trip 5s defaults under heavy load.
    maxWorkers: isWin ? Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2))) : undefined,
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
