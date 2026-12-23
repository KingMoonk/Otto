/**
 * Runs long work in short pieces, so windows and clicks keep being served in between. The work is a
 * generator that yields wherever it may be interrupted. Returns undefined if `cancelled` says so.
 */
export async function runInPieces<T>(work: Generator<void, T>, cancelled: () => boolean = () => false, pieceMs = 8): Promise<T | undefined> {
  let start = performance.now();
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() - start < pieceMs) continue;
    await new Promise((r) => setImmediate(r));
    if (cancelled()) return undefined;
    start = performance.now();
  }
}

/** The same work in one go. */
export function runAtOnce<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}
