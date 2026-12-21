import { jobBus } from './bus.mjs';

export async function runWithCancel(jobFn, jobId) {
  let cancelled = false;
  const onCancel = (id) => {
    if (id === jobId) cancelled = true;
  };
  jobBus.on('cancel', onCancel);
  const result = await jobFn(() => cancelled);
  jobBus.off('cancel', onCancel);
  return result;
}
