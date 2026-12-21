import { slashHelpText } from '../shared/slashCommands';
import fs from 'node:fs';
import path from 'node:path';
import { keepUserSafetyChoices } from '../shared/safetyPresets';
import { runsInlineCode } from './inlineCode';
import { getDefaultSpillDir } from './toolOutputCompressor';
import type {
  AgentConfig,
  PermissionPolicy,
  SafetyAuditEntry,
  SafetyPreset,
} from '../shared/types';
import { buildSafetyPreset } from '../shared/defaults';
import { AppStore } from './store';
import { WINDOWS_CONTROL_TOOL_NAMES } from './windowsControl';

/**
 * A blocked pattern is a case-insensitive regex. If a saved pattern is not valid regex, fall back to a
 * literal case-insensitive substring match: an invalid pattern must never silently stop blocking.
 */
export function blockedPatternMatches(pattern: string, text: string): boolean {
  if (!pattern) return false;
  try {
    return new RegExp(pattern, 'i').test(text);
  } catch {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
}


/** Tools whose `path` argument reads from disk (blocked patterns always apply; sandbox only in strict). */
const PATH_READ_TOOLS = new Set([
  'read_symbol',
  'read_file',
  'list_directory',
  'file_outline',
  'csv_inspect',
  'file_stat_tree',
  'git_blame_lines',
  'app_open_file',
  'multi_read_files',
  'regex_test',
]);

/** Tools whose `path` argument modifies disk (blocked patterns + workspace sandbox apply). */
const PATH_WRITE_TOOLS = new Set([
  'replace_symbol',
  'write_file',
  'edit_file',
  'patch_json',
  'create_directory',
  'delete_file',
  'create_document',
]);

/** Write tools that honour `requireApprovalForWrite` (content-changing; dir creation is benign). */
/** Shell commands that are hard to undo: always confirmed, whatever the preset. */
export const RISKY_SHELL_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /\bgit\s+push\b[^\n]*\s(--force(-with-lease)?|-f)\b/i, why: 'Force push rewrites remote history' },
  { re: /\bgit\s+reset\s+--hard\b/i, why: 'git reset --hard discards uncommitted work' },
  { re: /\bgit\s+clean\s+-[a-z]*f/i, why: 'git clean deletes untracked files' },
  { re: /\bgit\s+(checkout|restore)\s+(--\s+)?\.(\s|$)/i, why: 'This discards all local changes' },
  { re: /\bgit\s+branch\s+-D\b/, why: 'Force-deleting a branch can lose commits' },
  { re: /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/i, why: 'Recursive force delete' },
  { re: /\bRemove-Item\b[^\n]*-Recurse/i, why: 'Recursive delete' },
  { re: /\b(rd|rmdir)\s+\/s\b/i, why: 'Recursive delete' },
  { re: /\bdel\s+\/[a-z]*s/i, why: 'Recursive delete' },
  { re: /\b(drop\s+(database|table|schema)|truncate\s+table)\b/i, why: 'Deletes database data' },
  { re: /\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b/i, why: 'Publishes a package' },
  { re: /\b(docker\s+system\s+prune|docker\s+volume\s+rm)\b/i, why: 'Deletes Docker data' },
];

const APPROVAL_WRITE_TOOLS = new Set(['write_file', 'edit_file', 'replace_symbol', 'patch_json', 'delete_file']);

/** True when `target` equals `root` or lies beneath it (case-insensitive, tolerant of a trailing separator). */
export function isPathWithinRoot(root: string, target: string): boolean {
  const r = path.resolve(root).toLowerCase();
  const t = path.resolve(target).toLowerCase();
  if (t === r) return true;
  const prefix = r.endsWith(path.sep) ? r : `${r}${path.sep}`;
  return t.startsWith(prefix);
}

/**
 * Resolves symlinks/junctions for the longest existing ancestor of `p`, so a link inside the workspace
 * that points elsewhere (e.g. `ws/link -> C:\Windows`) cannot be used to escape the sandbox.
 */
export function resolveRealPath(p: string): string {
  const abs = path.resolve(p);
  let cur = abs;
  const rest: string[] = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length > 0 ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
  return abs;
}

/** Characters that chain, substitute or redirect in bash / PowerShell / cmd. */
const SHELL_SUBSTITUTION_OR_REDIRECT = /[`\r\n<>]|\$\(|@\(/;
/** Harmless stream plumbing that should not, by itself, force an approval prompt. */
const BENIGN_REDIRECTS = /\s*(?:2>&1|[12]?>\s*(?:\$null|nul|\/dev\/null))(?=\s|$)/gi;

/**
 * Whether a shell command may skip approval because it is made only of allowlisted read-only commands.
 * A plain prefix test lets `git status && del /s /q C:\\x` or `ls; rm -rf ~` through, so every segment of a
 * pipeline/chain must itself match an allowed prefix at a word boundary, and substitution or redirection
 * (which can write files or run nested commands) always requires approval.
 */
export function isShellCommandAutoAllowed(command: string, allowedPrefixes: string[]): boolean {
  const cmd = (command || '').replace(BENIGN_REDIRECTS, '').trim();
  if (!cmd || allowedPrefixes.length === 0) return false;
  if (SHELL_SUBSTITUTION_OR_REDIRECT.test(cmd)) return false;
  const segments = cmd.split(/\|\||&&|[|;&]/).map((s) => s.trim());
  if (segments.some((s) => !s)) return false;
  return segments.every((seg) => {
    const lower = seg.toLowerCase();
    return allowedPrefixes.some((rawPrefix) => {
      const prefix = (rawPrefix || '').toLowerCase();
      if (!prefix.trim() || !lower.startsWith(prefix)) return false;
      // Prefixes ending in a space already carry a boundary; otherwise require end or whitespace next.
      if (/\s$/.test(prefix)) return true;
      const next = lower.charAt(prefix.length);
      return next === '' || /\s/.test(next);
    });
  });
}

export interface SafetyEvaluation {
  decision: 'allow' | 'ask' | 'deny';
  riskLevel: 'low' | 'medium' | 'high';
  reason: string;
  /** When true, session-wide tool allowances must NOT bypass the confirmation prompt. */
  forceAsk?: boolean;
}

export class SafetyEngine {
  constructor(private store: AppStore) {}

  evaluateTool(
    config: AgentConfig,
    toolName: string,
    args: Record<string, unknown>
  ): SafetyEvaluation {
    const safety = config.safety;

    // A program started this way runs outside the lock on commands. Web links are fine.
    const url = String(args.url || '').trim();
    const startsProgram = toolName === 'windows_launch_app' || (toolName === 'windows_browser_open' && url !== '' && !/^https?:\/\//i.test(url));
    if (safety.lockCommands === true && config.windowsControlEnabled !== false && startsProgram) {
      return { decision: 'ask', riskLevel: 'high', forceAsk: true, reason: 'This starts a program outside the lock on commands.' };
    }

    // 0. Master gate for Windows-level OS control tools (top-bar & Settings toggle)
    if (WINDOWS_CONTROL_TOOL_NAMES.has(toolName)) {
      if (config.windowsControlEnabled === false) {
        return {
          decision: 'deny',
          riskLevel: 'high',
          reason:
            'Windows-level control tools are currently turned OFF. Toggle Windows Control ON in the top bar or Settings to allow OS actions.',
        };
      }
      if (toolName === 'windows_power_control') {
        const powerAct = String(args.action || '').toLowerCase();
        const isPowerDisruptive =
          powerAct === 'shutdown' ||
          powerAct === 'restart' ||
          powerAct === 'sleep' ||
          powerAct === 'hibernate';
        if (config.windowsControlConfirmPower && isPowerDisruptive) {
          return {
            decision: 'ask',
            riskLevel: 'high',
            forceAsk: true,
            reason: `Windows power action "${powerAct}" requires confirmation (configurable in Settings -> Permissions & Safety).`,
          };
        }
      }
      return {
        decision: 'allow',
        riskLevel: toolName === 'windows_power_control' ? 'medium' : 'low',
        reason: 'Permitted because Windows-level control tools are toggled ON.',
      };
    }

    // 1. Check explicit tool policy (default to 'allow' for non-destructive read tools)
    const readOnlyTools = new Set([
      'read_file',
      'list_directory',
      'search_files',
      'repo_map',
      'symbol_lookup',
      'git_status',
      'git_diff',
      'graph_query',
      'graph_add_memory',
      'memory_recall',
      'memory_update_core',
      'note_search',
      'note_save',
      'system_info',
      'calculate',
      'propose_edit',
      'rename_assistant',
    ]);
    const explicitPolicy = safety.toolPolicies[toolName];
    if (explicitPolicy === 'deny') {
      return {
        decision: 'deny',
        riskLevel: 'high',
        reason: `Tool "${toolName}" is denied by current permissions policy.`,
      };
    }

    const userAllowed = Array.isArray(safety.alwaysAllowed) ? safety.alwaysAllowed : [];
    const allowOverrides = safety.preset !== 'strict';
    const userAllowedTool = allowOverrides && userAllowed.includes(toolName);
    const policy: PermissionPolicy = userAllowedTool
      ? 'allow'
      : (explicitPolicy ?? (readOnlyTools.has(toolName) ? 'allow' : 'ask'));

    // 2. Filesystem checks (every tool that takes a path, not just read/write/edit/list)
    if (PATH_READ_TOOLS.has(toolName) || PATH_WRITE_TOOLS.has(toolName)) {
      const isReadOnly = PATH_READ_TOOLS.has(toolName);
      const rawPaths: string[] =
        toolName === 'multi_read_files'
          ? (Array.isArray(args.files) ? args.files : [])
              .map((f) => (f && typeof f === 'object' ? String((f as { path?: unknown }).path || '') : ''))
              .filter(Boolean)
          : toolName === 'regex_test'
            ? (typeof args.path === 'string' && args.path.trim() ? [args.path.trim()] : [])
            : [String(args.path || config.workspacePath || '')];

      for (const rawPath of rawPaths) {
        const resolved = path.isAbsolute(rawPath)
          ? path.normalize(rawPath)
          : path.resolve(config.workspacePath || '', rawPath);
        const realResolved = resolveRealPath(resolved);

        for (const pat of safety.blockedPathPatterns) {
          if (blockedPatternMatches(pat, resolved) || blockedPatternMatches(pat, realResolved)) {
            return {
              decision: 'deny',
              riskLevel: 'high',
              reason: `Path "${resolved}" matches blocked safety pattern (${pat}).`,
            };
          }
        }

        // Only enforce workspace sandbox on writes/edits (or in strict mode for reads)
        // A lock on commands means little if the file tools can still write anywhere.
        const confined = safety.sandboxToWorkspace || (safety.lockCommands === true && !isReadOnly);
        if (confined && (!isReadOnly || safety.preset === 'strict')) {
          const allowedRoots = [
            config.workspacePath,
            ...safety.allowedPaths,
            ...(isReadOnly ? [getDefaultSpillDir()] : []),
          ].filter(Boolean);
          const inside = allowedRoots.some(
            (root) =>
              isPathWithinRoot(root, resolved) &&
              (isPathWithinRoot(resolveRealPath(root), realResolved) || isPathWithinRoot(root, realResolved))
          );
          if (!inside) {
            return {
              decision: safety.preset === 'strict' ? 'deny' : 'ask',
              riskLevel: 'high',
              forceAsk: safety.preset !== 'strict',
              reason: `Path "${resolved}" is outside the sandboxed workspace root.`,
            };
          }
        }

        // Git settings and hooks can start programs outside the lock.
        if (safety.lockCommands === true && !isReadOnly && /[\\/]\.git([\\/]|$)/i.test(realResolved)) {
          return { decision: 'ask', riskLevel: 'high', forceAsk: true, reason: `"${resolved}" is part of the project's Git settings, which commands are locked out of.` };
        }

        if (APPROVAL_WRITE_TOOLS.has(toolName) && safety.requireApprovalForWrite && !userAllowedTool) {
          return {
            decision: policy === 'allow' && safety.preset === 'autonomous' ? 'allow' : 'ask',
            riskLevel: 'medium',
            reason: `File modification on "${path.basename(resolved)}" requires approval.`,
          };
        }
      }
    }

    // 3. Shell command checks
    if (toolName === 'run_shell' || toolName === 'start_process') {
      const cmd = String(args.command || '').trim();
      for (const pat of safety.blockedShellPatterns) {
        if (blockedPatternMatches(pat, cmd)) {
          return {
            decision: 'deny',
            riskLevel: 'high',
            reason: `Command blocked by safety guardrail pattern: ${pat}`,
          };
        }
      }

      // Hard-to-undo commands always ask, in every preset (including autonomous) and despite allowlists.
      const risky = RISKY_SHELL_PATTERNS.find((r) => r.re.test(cmd));
      if (risky) {
        return {
          decision: 'ask',
          riskLevel: 'high',
          forceAsk: true,
          reason: `${risky.why}: "${cmd.slice(0, 80)}" needs your OK.`,
        };
      }

      // The user turned one-line code off, so allowlists such as `python ` must not let it through.
      if (safety.allowInlineCode === false && runsInlineCode(cmd)) {
        return {
          decision: 'ask',
          riskLevel: 'medium',
          forceAsk: true,
          reason: `This runs one-line code: "${cmd.slice(0, 80)}". You chose to be asked first (Permissions & Safety).`,
        };
      }

      const userPrefixes = allowOverrides
        ? userAllowed.filter((a) => a.startsWith('shell:')).map((a) => a.slice(6))
        : [];
      if (userPrefixes.length > 0 && isShellCommandAutoAllowed(cmd, userPrefixes)) {
        return { decision: 'allow', riskLevel: 'low', reason: 'You chose to always allow this kind of command.' };
      }

      const matchesAllowedPrefix = isShellCommandAutoAllowed(cmd, safety.allowedShellPrefixes);

      if (matchesAllowedPrefix && safety.preset !== 'strict') {
        return {
          decision: 'allow',
          riskLevel: 'low',
          reason: 'Matches trusted read-only/allowlisted shell command prefix.',
        };
      }

      // A tool set to "allow" on purpose beats the preset's blanket shell approval; risky and blocked
      // commands are still caught above.
      if ((safety.requireApprovalForShell && policy !== 'allow') || policy === 'ask') {
        return {
          decision: 'ask',
          // Asked because of the setting, not because the command is dangerous (that is RISKY_SHELL_PATTERNS
          // above): "make a venv and pip install" showed as HIGH RISK.
          riskLevel: 'medium',
          reason: `Shell command "${cmd.slice(0, 80)}" requires user approval.`,
        };
      }
    }

    // 4. Network checks
    if (toolName === 'web_fetch' || toolName === 'http_request') {
      if ((safety.requireApprovalForNetwork && !userAllowedTool) || policy === 'ask') {
        return {
          decision: 'ask',
          riskLevel: 'medium',
          reason: `Network call to "${String(args.url || '')}" requires approval.`,
        };
      }
    }

    return {
      decision: policy,
      riskLevel: policy === 'allow' ? 'low' : 'medium',
      reason:
        policy === 'allow'
          ? 'Permitted by current safety policy.'
          : `Tool "${toolName}" requires confirmation.`,
    };
  }

  recordAudit(
    action: string,
    target: string,
    decision: SafetyAuditEntry['decision'],
    reason: string
  ): SafetyAuditEntry {
    const entry: SafetyAuditEntry = {
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      action,
      target,
      decision,
      reason,
    };
    this.store.appendAudit(entry);
    return entry;
  }

  /**
   * Executes intuitive safety & agent setup slash commands directly from Shell or Chat.
   */
  handleSlashCommand(
    rawInput: string,
    onConfigChanged?: (cfg: AgentConfig) => void
  ): { handled: boolean; output: string; action?: string; payload?: Record<string, unknown> } {
    const trimmed = rawInput.trim();
    if (!trimmed.startsWith('/')) return { handled: false, output: '' };

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const rest = parts.slice(1);
    const cfg = this.store.getConfig();

    switch (cmd) {
      case '/help':
      case '/?':
        return { handled: true, output: `Otto slash commands\n\n${slashHelpText('shell')}` };

      case '/status': {
        return {
          handled: true,
          output: [
            `Model:      ${cfg.activeModel || '(none)'}`,
            `Context:    ${cfg.numCtx} tokens`,
            `Stride:     ${cfg.strideMode || 'instinct'}`,
            `Thinking:   ${cfg.enableThinking ? 'on' : 'off'}`,
            `Safety:     ${cfg.safety.preset}${cfg.safety.sandboxToWorkspace ? ' (sandboxed)' : ''}`,
            `Workspace:  ${cfg.workspacePath || '(none)'}`,
          ].join('\n'),
        };
      }

      case '/safety': {
        const arg = (rest[0] || 'status').toLowerCase();
        if (arg === 'strict' || arg === 'balanced' || arg === 'autonomous' || arg === 'yolo') {
          const preset: SafetyPreset = arg === 'yolo' ? 'autonomous' : (arg as SafetyPreset);
          const next: AgentConfig = {
            ...cfg,
            safety: { ...buildSafetyPreset(preset, cfg.workspacePath), ...keepUserSafetyChoices(cfg.safety) },
          };
          this.store.saveConfig(next);
          this.recordAudit('/safety', preset, 'allowed', `Preset switched to ${preset} via shell`);
          onConfigChanged?.(next);
          return {
            handled: true,
            output: `[Safety] Switched preset to "${preset.toUpperCase()}". Sandbox=${next.safety.sandboxToWorkspace ? 'ON' : 'OFF'}, ShellApproval=${next.safety.requireApprovalForShell ? 'ON' : 'OFF'}, WriteApproval=${next.safety.requireApprovalForWrite ? 'ON' : 'OFF'}.`,
          };
        }
        return {
          handled: true,
          output: [
            `[Safety Status]`,
            `  Preset:             ${cfg.safety.preset.toUpperCase()}`,
            `  Workspace Sandbox:  ${cfg.safety.sandboxToWorkspace ? 'ON' : 'OFF'} (${cfg.workspacePath})`,
            `  Write Approval:     ${cfg.safety.requireApprovalForWrite ? 'ASK' : 'AUTO'}`,
            `  Shell Approval:     ${cfg.safety.requireApprovalForShell ? 'ASK' : 'AUTO'}`,
            `  Network Approval:   ${cfg.safety.requireApprovalForNetwork ? 'ASK' : 'AUTO'}`,
            `  Max Tool Steps:     ${cfg.safety.maxToolStepsPerTurn}`,
            `  Allowlisted Cmds:   ${cfg.safety.allowedShellPrefixes.length}`,
            `  Blocked Patterns:   ${cfg.safety.blockedShellPatterns.length}`,
          ].join('\n'),
        };
      }

      case '/allow': {
        const kind = (rest[0] || '').toLowerCase();
        const value = rest.slice(1).join(' ').trim();
        if (!kind || !value) {
          return {
            handled: true,
            output: 'Usage: /allow tool <name> | /allow cmd <prefix> | /allow path <directory>',
          };
        }
        const next: AgentConfig = { ...cfg, safety: { ...cfg.safety } };
        if (kind === 'tool') {
          next.safety.toolPolicies = { ...cfg.safety.toolPolicies, [value]: 'allow' };
        } else if (kind === 'cmd' || kind === 'command') {
          next.safety.allowedShellPrefixes = Array.from(
            new Set([...cfg.safety.allowedShellPrefixes, value])
          );
        } else if (kind === 'path') {
          next.safety.allowedPaths = Array.from(new Set([...cfg.safety.allowedPaths, value]));
        } else {
          return { handled: true, output: `Unknown /allow target "${kind}". Use tool, cmd, or path.` };
        }
        this.store.saveConfig(next);
        this.recordAudit('/allow', `${kind}:${value}`, 'allowed', 'Added via slash command');
        onConfigChanged?.(next);
        return { handled: true, output: `[Safety] Allowed ${kind}: "${value}".` };
      }

      case '/deny': {
        const kind = (rest[0] || '').toLowerCase();
        const value = rest.slice(1).join(' ').trim();
        if (!kind || !value) {
          return {
            handled: true,
            output: 'Usage: /deny tool <name> | /deny cmd <regex> | /deny path <regex>',
          };
        }
        const next: AgentConfig = { ...cfg, safety: { ...cfg.safety } };
        if (kind === 'tool') {
          next.safety.toolPolicies = { ...cfg.safety.toolPolicies, [value]: 'deny' };
        } else if (kind === 'cmd' || kind === 'command') {
          next.safety.blockedShellPatterns = Array.from(
            new Set([...cfg.safety.blockedShellPatterns, value])
          );
        } else if (kind === 'path') {
          next.safety.blockedPathPatterns = Array.from(
            new Set([...cfg.safety.blockedPathPatterns, value])
          );
        } else {
          return { handled: true, output: `Unknown /deny target "${kind}". Use tool, cmd, or path.` };
        }
        this.store.saveConfig(next);
        this.recordAudit('/deny', `${kind}:${value}`, 'blocked', 'Added via slash command');
        onConfigChanged?.(next);
        return { handled: true, output: `[Safety] Denied ${kind}: "${value}".` };
      }

      case '/sandbox': {
        const mode = (rest[0] || 'status').toLowerCase();
        const newPath = rest.slice(1).join(' ').trim();
        if (mode === 'on' || mode === 'off') {
          const next: AgentConfig = {
            ...cfg,
            workspacePath: newPath || cfg.workspacePath,
            safety: {
              ...cfg.safety,
              sandboxToWorkspace: mode === 'on',
            },
          };
          this.store.saveConfig(next);
          onConfigChanged?.(next);
          return {
            handled: true,
            output: `[Safety] Workspace sandbox is now ${mode.toUpperCase()} (root: ${next.workspacePath}).`,
          };
        }
        return {
          handled: true,
          output: `[Safety] Workspace sandbox: ${cfg.safety.sandboxToWorkspace ? 'ON' : 'OFF'} (root: ${cfg.workspacePath})`,
        };
      }

      case '/model': {
        const target = rest.join(' ').trim();
        if (!target) {
          return {
            handled: true,
            output: `[Model] Active model: ${cfg.activeModel} | Context: ${cfg.numCtx} | Dual-Model Routing: ${cfg.intelligence.dualModelRouting ? `ON (${cfg.intelligence.fastModel} / ${cfg.intelligence.smartModel})` : 'OFF'}`,
          };
        }
        const next: AgentConfig = { ...cfg, activeModel: target };
        this.store.saveConfig(next);
        onConfigChanged?.(next);
        return { handled: true, output: `[Model] Active model switched to "${target}".` };
      }

      case '/ctx': {
        const raw = (rest[0] || '').trim().toLowerCase();
        if (!raw) {
          return {
            handled: true,
            output: `[Context] Current num_ctx: ${cfg.numCtx} tokens (model: ${cfg.activeModel}). Usage: /ctx 8k | /ctx 16384`,
          };
        }
        const parsed = raw.endsWith('k')
          ? Math.round(parseFloat(raw.slice(0, -1)) * 1024)
          : parseInt(raw, 10);
        if (!Number.isFinite(parsed) || parsed < 512 || parsed > 262144) {
          return {
            handled: true,
            output: `Invalid context size "${raw}". Use a value between 512 and 262144 (e.g. /ctx 4k, /ctx 8k, /ctx 16k, /ctx 32k).`,
          };
        }
        const next: AgentConfig = { ...cfg, numCtx: parsed };
        this.store.saveConfig(next);
        onConfigChanged?.(next);
        return {
          handled: true,
          output: `[Context] Switched num_ctx to ${parsed} tokens for "${cfg.activeModel}".`,
        };
      }

      case '/pull': {
        const target = rest.join(' ').trim();
        if (!target) return { handled: true, output: 'Usage: /pull <ollama-model-tag>' };
        return {
          handled: true,
          output: `[Ollama] Pulling "${target}"...`,
          action: 'pull_model',
          payload: { model: target },
        };
      }

      case '/graph': {
        const sub = (rest[0] || 'stats').toLowerCase();
        return {
          handled: true,
          output: `[Graphify] Dispatching "${sub}"...`,
          action: 'graph_cmd',
          payload: { sub, query: rest.slice(1).join(' ') },
        };
      }

      case '/voice': {
        const sub = (rest[0] || 'status').toLowerCase();
        return {
          handled: true,
          output: `[Voice] Hotkey: ${cfg.voice.hotkey} | STT: ${cfg.voice.sttEngine} (${cfg.voice.whisperModel}) | TTS: ${cfg.voice.ttsEngine}`,
          action: sub === 'hud' ? 'toggle_voice_hud' : undefined,
        };
      }

      case '/mcp': {
        if (cfg.mcpServers.length === 0) {
          return { handled: true, output: '[MCP] No MCP servers configured. Add one in Permissions & Settings.' };
        }
        const lines = cfg.mcpServers.map(
          (s) =>
            `  - ${s.name} [${s.transport}] enabled=${s.enabled} status=${s.status || 'disconnected'} tools=${s.discoveredTools?.length || 0}`
        );
        return { handled: true, output: ['[MCP Servers]', ...lines].join('\n') };
      }

      case '/cls':
      case '/clear':
        return { handled: true, output: '', action: 'clear' };

      default:
        // Not a command (e.g. a pasted `/usr/bin/...` path): let the caller treat it as normal input.
        return { handled: false, output: '' };
    }
  }
}
