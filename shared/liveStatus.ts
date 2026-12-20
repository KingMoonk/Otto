/** Plain words for what the agent is doing, for the live status line (chat, Code bubble, CLI). */

/** "hf.co/Org/Qwen3.5-9B-Distilled-GGUF:Q4_K_M" -> "Qwen3.5-9B-Distilled"; "qwen3.5:9b" stays. */
export function shortModelName(model: string): string {
  const last = model.split('/').pop() || model;
  if (!model.includes('/')) return last;
  return last.split(':')[0].replace(/[-_.]?GGUF$/i, '') || last;
}

const fileOf = (args: Record<string, unknown>) => {
  const p = String(args.path ?? args.file_path ?? args.filePath ?? args.relativePath ?? '').trim();
  return p ? p.split(/[\\/]/).pop() || p : '';
};
const clip = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The status shown while a tool runs: "Writing tip.js", "Running `npm test`". */
export function describeToolStatus(name: string, args: Record<string, unknown> = {}): string {
  const file = fileOf(args);
  const cmd = clip(String(args.command ?? '').replace(/\s+/g, ' ').trim());
  switch (name) {
    case 'write_file':
      return file ? `Writing ${file}` : 'Writing a file';
    case 'edit_file':
    case 'multi_edit':
    case 'replace_symbol':
    case 'patch_json':
      return file ? `Editing ${file}` : 'Editing a file';
    case 'read_file':
    case 'file_outline':
      return file ? `Reading ${file}` : 'Reading a file';
    case 'multi_read_files':
      return 'Reading files';
    case 'delete_file':
      return file ? `Deleting ${file}` : 'Deleting a file';
    case 'list_directory':
    case 'file_stat_tree':
      return 'Looking at the folder';
    case 'search_files':
    case 'find_references':
    case 'symbol_lookup':
    case 'repo_map':
      return 'Searching the code';
    case 'run_shell':
      return cmd ? `Running \`${cmd}\`` : 'Running a command';
    case 'run_tests':
      return 'Running the tests';
    case 'run_diagnostics':
      return 'Checking for errors';
    case 'start_process':
      return cmd ? `Starting \`${cmd}\`` : 'Starting the program';
    case 'check_process':
      return args.screenshot ? 'Looking at the program window' : 'Checking the program';
    case 'interact_process':
      return 'Testing the program (clicking and typing)';
    case 'stop_process':
      return 'Closing the program';
    case 'web_search':
      return `Searching the web${args.query ? ` for "${clip(String(args.query), 40)}"` : ''}`;
    case 'web_fetch':
      return 'Reading a web page';
    case 'spawn_ottobot':
      return `Starting an Ottobot${args.name ? ` (${String(args.name)})` : ''}`;
    case 'wait_for_ottobots':
      return 'Waiting for the Ottobots to report back';
    case 'message_ottobot':
    case 'send_agent_message':
      return 'Messaging an Ottobot';
    case 'git_status':
    case 'git_diff':
    case 'git_log':
      return 'Checking git';
    case 'take_screenshot':
      return 'Taking a screenshot';
    default:
      return `Running ${name.replace(/_/g, ' ')}`;
  }
}

/**
 * A hint for the user when nothing new has shown up for a while (seconds since the last token,
 * thinking chunk, tool update or status change). Empty when there is nothing worth saying.
 */
export function quietHint(quietSecs: number, toolRunning: boolean): string {
  if (toolRunning) {
    return quietSecs >= 60 ? 'This step is taking a while; Stop ends the turn if it looks stuck.' : '';
  }
  if (quietSecs >= 150) return 'Still no reply from Ollama. Otto retries on its own if Ollama is stuck; Stop ends the turn.';
  if (quietSecs >= 25) return 'The model is reading the conversation. On a local GPU, long chats can take a minute or two.';
  return '';
}

export function formatElapsed(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
