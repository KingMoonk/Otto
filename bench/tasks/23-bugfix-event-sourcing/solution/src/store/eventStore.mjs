export function createEventStore() {
  const streams = new Map();
  return {
    append(streamId, expectedVersion, newEvents) {
      const list = streams.get(streamId) || [];
      const currentVersion = list.length;
      if (expectedVersion !== currentVersion) {
        const err = new Error(`Expected stream "${streamId}" at version ${expectedVersion}, found ${currentVersion}`);
        err.name = 'ConcurrencyError';
        throw err;
      }
      let v = currentVersion;
      const stamped = newEvents.map((e) => ({ ...e, version: ++v }));
      streams.set(streamId, [...list, ...stamped]);
      return stamped;
    },
    read(streamId) {
      return [...(streams.get(streamId) || [])];
    },
  };
}
