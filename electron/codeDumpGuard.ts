import type { AgentStrideMode, CodeCopilotMode } from '../shared/types';

/** Languages that represent real source files rather than quick shell commands or text notes */
const SOURCE_CODE_LANGS = new Set([
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'js',
  'javascript',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'typescript',
  'tsx',
  'py',
  'python',
  'c',
  'cpp',
  'cxx',
  'cc',
  'h',
  'hpp',
  'cs',
  'csharp',
  'java',
  'kt',
  'kotlin',
  'rs',
  'rust',
  'go',
  'golang',
  'rb',
  'ruby',
  'php',
  'swift',
  'dart',
  'lua',
  'glsl',
  'wgsl',
  'hlsl',
  'svelte',
  'vue',
  'sql',
]);

/** Non-source fence languages that are fine to display directly in chat */
const CHAT_SAFE_LANGS = new Set([
  'bash',
  'sh',
  'zsh',
  'shell',
  'powershell',
  'ps1',
  'pwsh',
  'cmd',
  'bat',
  'dos',
  'console',
  'terminal',
  'text',
  'txt',
  'plaintext',
  'markdown',
  'md',
  'mermaid',
  'diff',
  'patch',
  'log',
  'csv',
  'tsv',
]);

const STRUCTURAL_CODE_RE =
  /(<!doctype\s+html|<html\b|<canvas\b|<script\b|<style\b|\bfunction\s+\w+\s*\(|\bclass\s+\w+\s*[\{\(:]|\bdef\s+\w+\s*\(|\bexport\s+(default\s+)?(function|const|class|interface|type)\b|\bimport\s+[\w\{\*\s]+\s+from\s+['"]|\bfrom\s+\w+\s+import\b|\brequestAnimationFrame\s*\(|\bdocument\.(getElementById|querySelector|createElement)\b|\baddEventListener\s*\(|\b#include\s*[<"]|\bfn\s+main\s*\(|\bpublic\s+static\s+void\s+main\b)/i;

/**
 * Returns true ONLY when the user explicitly asks to see/paste/explain code directly in chat
 * or explicitly asks NOT to create/modify files.
 */
export function userExplicitlyRequestedCodeInChat(userPrompt: string): boolean {
  const q = (userPrompt || '').trim();
  if (!q) return false;
  return (
    /\b(in chat|in the chat|here in chat|paste (the |some |a )?code|print (the |some )?code|show me (the |an? )?(code|snippet|example)|just show|code snippet|don'?t (create|write|edit|touch|modify|make) (any )?files?|without (creating|writing|editing|modifying) (any )?files?|do not (create|write|edit|modify) (any )?files?)\b/i.test(
      q
    ) ||
    (/^(explain|what does|how does|why does|walk me through|summarize)\b/i.test(q) &&
      !/\b(make|build|create|write|implement|fix|edit|add|update|refactor|generate|sim|simulation|game)\b/i.test(
        q
      ))
  );
}

/**
 * Default to enforcing real workspace file writes/edits (`write_file` / `edit_file`)
 * unless we are in voice mode, read-only `ask`/`guide`/`plan` mode, or the user explicitly asked for code in chat.
 */
export function shouldEnforceRealFileEdits(params: {
  userPrompt: string;
  copilotMode?: CodeCopilotMode;
  strideMode?: AgentStrideMode | 'plan' | 'ask' | 'sprint';
  isVoice?: boolean;
}): boolean {
  if (params.isVoice) return false;
  if (params.copilotMode === 'guide') return false;
  if (params.strideMode === 'ask' || params.strideMode === 'plan') return false;
  if (userExplicitlyRequestedCodeInChat(params.userPrompt)) return false;
  return true;
}

function isJsonToolCallBlock(lang: string, body: string): boolean {
  if (lang !== 'json' && lang !== 'tool_call' && lang !== '') return false;
  return /^\s*\{\s*"name"\s*:\s*"[a-z0-9_]+"/i.test(body);
}

function countNonEmptyLines(text: string): number {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean).length;
}

/**
 * Fast mid-stream detector called while tokens arrive from Ollama.
 * Catches a raw code dump early (at >= 7 code lines inside an open or closed source code fence)
 * so we abort the wasted generation right away and force a real `write_file` / `edit_file` tool call!
 */
export function detectStreamingCodeDump(partialText: string): {
  shouldIntercept: boolean;
  language?: string;
  lines?: number;
} {
  if (!partialText || partialText.length < 120) return { shouldIntercept: false };

  // Never intercept legitimate <tool_call>...</tool_call> fallback syntax
  if (/<tool_call>/i.test(partialText) && !/<\/tool_call>/i.test(partialText)) {
    return { shouldIntercept: false };
  }

  // Raw unfenced HTML document streaming straight into chat
  if (/<!doctype\s+html/i.test(partialText) || /<html[\s>]/i.test(partialText)) {
    const htmlStart = partialText.search(/<!doctype\s+html|<html[\s>]/i);
    const lines = countNonEmptyLines(partialText.slice(htmlStart));
    if (lines >= 6) {
      return { shouldIntercept: true, language: 'html', lines };
    }
  }

  // Inspect all fenced blocks (including a currently open trailing fence!)
  const fenceOpenRe = /```([a-zA-Z0-9_+-]*)[ \t]*\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = fenceOpenRe.exec(partialText)) !== null) {
    const lang = (match[1] || '').toLowerCase();

    const bodyStart = match.index + match[0].length;
    const closeIdx = partialText.indexOf('```', bodyStart);
    const body = closeIdx === -1 ? partialText.slice(bodyStart) : partialText.slice(bodyStart, closeIdx);
    // Resume scanning AFTER this block's closing fence, otherwise the closing ``` is mis-read as a
    // new (language-less) opening fence and the following prose is treated as a code body.
    if (closeIdx !== -1) fenceOpenRe.lastIndex = closeIdx + 3;
    if (CHAT_SAFE_LANGS.has(lang)) continue;
    if (isJsonToolCallBlock(lang, body)) continue;

    const lines = countNonEmptyLines(body);
    const isSourceLang = SOURCE_CODE_LANGS.has(lang);
    const hasStructural = STRUCTURAL_CODE_RE.test(body);

    if ((isSourceLang && lines >= 7) || (isSourceLang && lines >= 5 && hasStructural)) {
      return { shouldIntercept: true, language: lang, lines };
    }
    if (!lang && lines >= 8 && hasStructural) {
      return { shouldIntercept: true, language: 'code', lines };
    }
  }

  return { shouldIntercept: false };
}

/**
 * Post-step detector inspecting a completed assistant message (with 0 tool calls)
 * to determine if Ollama dumped real code into chat instead of calling `write_file` / `edit_file`.
 */
export function detectSubstantialCodeDumpInChat(fullText: string): {
  isCodeDump: boolean;
  blockCount: number;
  totalCodeLines: number;
  languages: string[];
} {
  if (!fullText || fullText.trim().length < 80) {
    return { isCodeDump: false, blockCount: 0, totalCodeLines: 0, languages: [] };
  }

  // Strip any <tool_call> blocks before checking
  const cleaned = fullText.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '');

  const languages = new Set<string>();
  let blockCount = 0;
  let totalCodeLines = 0;
  let hasStructuralProgram = false;

  const fenceRe = /```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(cleaned)) !== null) {
    const lang = (m[1] || '').toLowerCase();
    const body = m[2] || '';
    if (CHAT_SAFE_LANGS.has(lang)) continue;
    if (isJsonToolCallBlock(lang, body)) continue;

    const lines = countNonEmptyLines(body);
    if (lines === 0) continue;

    const isSource = SOURCE_CODE_LANGS.has(lang);
    const structural = STRUCTURAL_CODE_RE.test(body);

    if (isSource || structural) {
      blockCount++;
      totalCodeLines += lines;
      languages.add(lang || 'code');
      if (structural && lines >= 5) hasStructuralProgram = true;
    }
  }

  // Also detect unfenced raw HTML documents dumped directly into chat
  if (blockCount === 0 && (/<!doctype\s+html/i.test(cleaned) || /<html[\s>][\s\S]*<\/html>/i.test(cleaned))) {
    const startIdx = cleaned.search(/<!doctype\s+html|<html[\s>]/i);
    const lines = countNonEmptyLines(cleaned.slice(startIdx));
    if (lines >= 6) {
      return { isCodeDump: true, blockCount: 1, totalCodeLines: lines, languages: ['html'] };
    }
  }

  const isCodeDump =
    totalCodeLines >= 9 ||
    (hasStructuralProgram && totalCodeLines >= 5) ||
    (blockCount >= 2 && totalCodeLines >= 8);

  return {
    isCodeDump,
    blockCount,
    totalCodeLines,
    languages: Array.from(languages),
  };
}

/**
 * Generates an unmistakable corrective harness prompt instructing Ollama to use `write_file` / `edit_file`
 * instead of dumping code blocks into chat, including exact JSON arguments & fallback syntax if needed.
 */
export function buildCodeDumpRejectionMessage(params: {
  workspacePath: string;
  activeFilePath?: string;
  copilotMode?: CodeCopilotMode;
  attempt: number;
  languages: string[];
}): string {
  const { workspacePath, activeFilePath, copilotMode, attempt, languages } = params;
  const langHint = languages.length > 0 ? languages.join(', ') : 'source code';
  const primaryTool = copilotMode === 'pair' ? 'propose_edit' : 'write_file';

  const fallbackBlock =
    attempt >= 2
      ? `\nIf native function calling fails, output a raw tool call block like this (NOTHING else):\n<tool_call>{"name":"${primaryTool}","arguments":{"path":"simulation.html","content":"<!DOCTYPE html>..."}}</tool_call>`
      : '';

  if (copilotMode === 'pair') {
    return `[HARNESS INTERCEPTOR — CODE IN CHAT REJECTED (Attempt ${attempt}/2)]
STOP: Your response tried to paste ${langHint} directly into chat instead of making a real edit.
Code dumps in chat are BLOCKED unless the user explicitly asks for code in chat.
Use the \`propose_edit\` tool (for existing files) or \`write_file\` tool (for new files) RIGHT NOW:
- \`propose_edit\`: {"path": "${activeFilePath || 'relative/file.ts'}", "target": "<exact lines>", "replacement": "<new lines>", "explanation": "<why>"}
- \`write_file\`: {"path": "<new-file.html>", "content": "<complete file contents>"}
Workspace root: ${workspacePath}${fallbackBlock}
Do NOT print the code in chat. Call the tool right now.`;
  }

  return `[HARNESS INTERCEPTOR — CODE IN CHAT REJECTED (Attempt ${attempt}/2)]
STOP: Your response tried to paste ${langHint} directly into chat instead of creating or editing real workspace files.
Raw code blocks in chat are BLOCKED here. You MUST write real files on disk using your tools:
- To create a new file (like a simulation, game, script, or web app): call \`write_file\` with JSON arguments:
  {"path": "falling-sand.html", "content": "<complete runnable file contents>"}
- To modify an existing file: call \`edit_file\` with JSON arguments:
  {"path": "${activeFilePath || 'relative/path.ts'}", "target": "<exact existing snippet>", "replacement": "<new snippet>"}
Workspace root: ${workspacePath}${activeFilePath ? `\nActive open file: ${activeFilePath}` : ''}${fallbackBlock}
Easiest option for a long file: write it as ONE fenced block with the file path right after the language, e.g. \`\`\`python falling_sand.py — Otto saves it to disk for you. For a change to an existing file, put the path on its own line followed by a <<<<<<< SEARCH / ======= / >>>>>>> REPLACE block.
Now do one of these (no unlabeled code blocks). After the file is saved, reply with a concise summary and the file path.`;
}
