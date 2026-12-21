export function createEventStore() {
  const streams = new Map();
  return {
    append(streamId, expectedVersion, newEvents) {
      const list = streams.get(streamId) || [];
      let v = list.length;
      const stamped = newEvents.map((e) => ({ ...e, version: ++v }));
      streams.set(streamId, [...list, ...stamped]);
      return stamped;
    },
    read(streamId) {
      return [...(streams.get(streamId) || [])];
    },
  };
}
