export function createConcurrencyQueue(concurrency) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency must be a positive integer');
  }
  const waiting = [];
  const idleWaiters = [];
  let running = 0;

  function checkIdle() {
    if (running === 0 && waiting.length === 0) {
      while (idleWaiters.length > 0) idleWaiters.shift()();
    }
  }

  function pump() {
    while (running < concurrency && waiting.length > 0) {
      const item = waiting.shift();
      running += 1;
      Promise.resolve()
        .then(() => item.fn())
        .then(
          (val) => item.resolve(val),
          (err) => item.reject(err)
        )
        .finally(() => {
          running -= 1;
          pump();
          checkIdle();
        });
    }
  }

  return {
    get pending() {
      return running;
    },
    get size() {
      return waiting.length;
    },
    add(fn) {
      return new Promise((resolve, reject) => {
        waiting.push({ fn, resolve, reject });
        pump();
      });
    },
    onIdle() {
      if (running === 0 && waiting.length === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
  };
}
