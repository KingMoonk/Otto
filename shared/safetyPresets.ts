import type { SafetyConfig, SafetyPreset } from './types';

/** The three safety presets in plain words (internal ids stay strict / balanced / autonomous). */
export const SAFETY_PRESET_INFO: Record<SafetyPreset, { title: string; desc: string }> = {
  strict: {
    title: 'Ask me first',
    desc: 'Otto only reads on its own. It asks before every file change, command and web request.',
  },
  balanced: {
    title: 'Ask only for risky things',
    desc: 'Otto edits files in your project and runs safe commands (tests, builds, git status). It asks before anything else.',
  },
  autonomous: {
    title: 'Just do it',
    desc: 'Otto works without stopping. It still asks before hard-to-undo things like deleting folders or shutting down.',
  },
};

export const SAFETY_PRESET_ORDER: SafetyPreset[] = ['strict', 'balanced', 'autonomous'];

/** Settings the user made themselves, which switching preset or installing a pack must not undo. */
export function keepUserSafetyChoices(prev: SafetyConfig): Pick<SafetyConfig, 'alwaysAllowed' | 'allowInlineCode' | 'commandSecrets' | 'lockCommands'> {
  return { alwaysAllowed: prev.alwaysAllowed, allowInlineCode: prev.allowInlineCode !== false, commandSecrets: prev.commandSecrets ?? [], lockCommands: prev.lockCommands === true };
}

/** What Otto may do without asking, what it asks about, and what it never does, under these settings. */
export function summarizeSafety(safety: SafetyConfig): { free: string[]; asks: string[]; never: string[] } {
  const free: string[] = ['Read and search your files'];
  const asks: string[] = [];
  const strict = safety.preset === 'strict';
  const writeAllowed = !safety.requireApprovalForWrite || safety.preset === 'autonomous';
  (writeAllowed ? free : asks).push(
    safety.sandboxToWorkspace ? 'Create and edit files in your project folder' : 'Create and edit files'
  );
  if (!safety.requireApprovalForShell) free.push('Run commands');
  else {
    if (!strict) free.push('Run safe commands (tests, builds, git status, listing files)');
    asks.push(strict ? 'Run any command' : 'Run other commands (installs, scripts, anything that changes your PC)');
  }
  if (safety.allowInlineCode === false) asks.push('Run one-line code (python -c, node -e)');
  (safety.requireApprovalForNetwork ? asks : free).push('Read web pages');
  asks.push('Hard-to-undo actions: deleting folders, force-pushing, sleep or shutdown');
  if (safety.lockCommands) asks.push('Create or edit files outside your project folder');
  const never = [...(safety.lockCommands ? ['Let commands change anything outside your project folder'] : []), 'Touch passwords, keys or .env files', 'Wipe drives or system folders'];
  return { free, asks, never };
}

/** The "Always allow" entry for an approval: the tool, or for a command, how it starts (`npm install`). */
export function alwaysAllowEntry(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'run_shell' || toolName === 'start_process') {
    const tokens = String(args.command || '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return toolName;
    const second = tokens[1] && /^[a-z][\w.-]*$/i.test(tokens[1]) ? ` ${tokens[1]}` : '';
    return `shell:${tokens[0]}${second}`;
  }
  return toolName;
}

/** An always-allowed entry in plain words. */
export function describeAllowEntry(entry: string): string {
  if (entry.startsWith('shell:')) return `Commands starting with "${entry.slice(6)}"`;
  return entry.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}
