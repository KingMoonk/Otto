import { getApi } from './ipc';
import { runSlash as runSharedSlash, type SlashHost as SharedSlashHost, type SlashResult } from '../../shared/slashRunner';

export type { SlashResult };
/** The app's slash host: the same as the shared one, with the IPC bridge filled in. */
export type SlashHost = Omit<SharedSlashHost, 'api'>;

/** Runs a slash command typed into a chat surface (see shared/slashRunner.ts). */
export function runSlash(input: string, host: SlashHost): Promise<SlashResult> {
  return runSharedSlash(input, { ...host, api: getApi() as unknown as SharedSlashHost['api'] });
}
