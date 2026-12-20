import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  clipboard: { readText: () => '', writeText: () => {} },
}));

import { AppStore } from '../electron/store';
import { SafetyEngine } from '../electron/safety';
import { CodebaseIndexEngine } from '../electron/codebaseIndex';
import { HierarchicalMemoryEngine } from '../electron/memoryEngine';
import { CheckpointEngine } from '../electron/checkpointEngine';
import { DiagnosticsEngine } from '../electron/diagnosticsEngine';
import { modelsMatch, normalizeModelTag, OllamaClient } from '../electron/ollama';
import { findFuzzySnippetMatch } from '../electron/toolEngine';
import { buildCompressedToolBundle, rankToolsForQuery } from '../electron/toolSchemaRouter';
import { getRuleStatus, ReflexionEngine } from '../electron/reflexionEngine';
import {
  computeTurnScore,
  normalizeErrorTemplate,
  RsiJournal,
  selectLogDepth,
  selectTraceTag,
  SHARED_LEARNED_BUDGET_TOKENS,
  templateOverlapScore,
} from '../electron/rsiJournal';
import { HarnessRsiEngine } from '../electron/harnessRsi';
import {
  buildEditMissRecoveryHint,
  extractFallbackToolCallsRobust,
  repairToolCallArguments,
} from '../electron/toolCallRepair';
import { ageOldToolResultsInMessages, HorizonLedger } from '../electron/horizonLedger';
import { buildAstPrefetchBlock } from '../electron/astPrefetch';
import { compressToolOutput } from '../electron/toolOutputCompressor';
import {
  buildCodeDumpRejectionMessage,
  detectStreamingCodeDump,
  detectSubstantialCodeDumpInChat,
  shouldEnforceRealFileEdits,
  userExplicitlyRequestedCodeInChat,
} from '../electron/codeDumpGuard';
import { SpiderBrain, perceiveEnvironment } from '../src/lib/spiderBrain';
import {
  SpiderStoryDirector,
  computeFeetDrivenBodyDynamics,
  getMetachronalRank,
  getTetrapodGroup,
  stepAdaptiveSpiderGait,
  type GaitLegMeta,
  type LivePlantedFoot,
} from '../src/lib/spiderStoryDirector';
import {
  extractSolidDividers,
  isOnWallFaceSide,
  resolveDividerPenetration,
  segmentCrossesSolidDivider,
} from '../src/lib/spiderDividers';
import { CollabEngine, parseCollabInvite } from '../electron/collabEngine';
import { BUILTIN_TOOLS, createDefaultConfig } from '../shared/defaults';
import { extractWakeWordCommand } from '../src/lib/voiceClient';
import { parseYouTubeVideoFromHtml, WINDOWS_CONTROL_TOOL_NAMES } from '../electron/windowsControl';
import { parseSpiderSlashCommand } from '../src/lib/spiderSlash';
import { scrubSecretsForTraining, TraceRecorder } from '../electron/traceRecorder';
import { BUILTIN_TOOLS, MCP_TEMPLATES } from '../shared/defaults';
import { renderSafeMarkdown } from '../src/lib/markdown';

describe('SimpleAgent Commercial v1.0 Core Engines', () => {
  let tmpDir: string;
  let workspaceDir: string;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simpleagent-test-'));
    workspaceDir = path.join(tmpDir, 'sample-repo');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'math.ts'),
      'export function addNumbers(a: number, b: number): number {\n  return a + b;\n}\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'app.ts'),
      "import { addNumbers } from './math';\nexport function runApp() {\n  return addNumbers(2, 3);\n}\n",
      'utf8'
    );
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('normalizes and matches Ollama :latest model tags reliably', () => {
    expect(normalizeModelTag('phi4-mini')).toBe('phi4-mini:latest');
    expect(modelsMatch('phi4-mini', 'phi4-mini:latest')).toBe(true);
    expect(modelsMatch('qwen3.5:4b', 'qwen3.5:4b')).toBe(true);
    expect(modelsMatch('qwen3.5:4b', 'qwen3.5:9b')).toBe(false);
  });

  it('enforces lenient read safety while blocking destructive commands and sensitive paths', () => {
    const store = new AppStore(path.join(tmpDir, 'store-safety'));
    const safety = new SafetyEngine(store);
    const cfg = store.getConfig();

    expect(cfg.assistantName).toBe('Otto');
    expect(cfg.assistantNickname).toBe('Otto');
    expect(safety.evaluateTool(cfg, 'read_file', { path: 'package.json' }).decision).toBe('allow');
    expect(safety.evaluateTool(cfg, 'symbol_lookup', { query: 'runApp' }).decision).toBe('allow');
    expect(safety.evaluateTool(cfg, 'rename_assistant', { name: 'Atlas' }).decision).toBe('allow');
    expect(safety.evaluateTool(cfg, 'read_file', { path: '.env' }).decision).toBe('deny');
    expect(safety.evaluateTool(cfg, 'run_shell', { command: 'rm -rf /' }).decision).toBe('deny');

    const ctxRes = safety.handleSlashCommand('/ctx 16k');
    expect(ctxRes.handled).toBe(true);
    expect(store.getConfig().numCtx).toBe(16384);
  });

  it('migrates legacy Jack Rabbit / SimpleAgent identity defaults to Otto while keeping custom names', () => {
    const legacyDir = path.join(tmpDir, 'store-legacy-identity');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'config.json'),
      JSON.stringify({
        assistantName: 'Jack Rabbit',
        assistantNickname: 'Jack',
        systemPrompt: 'You are SimpleAgent, a sharp local AI companion.',
        voice: { wakeWordPhrase: 'hey jack' },
      }),
      'utf8'
    );
    const store = new AppStore(legacyDir);
    const migrated = store.getConfig();
    expect(migrated.assistantName).toBe('Otto');
    expect(migrated.assistantNickname).toBe('Otto');
    expect(migrated.systemPrompt).toMatch(/^You are Otto,/);
    expect(migrated.voice.wakeWordPhrase).toBe('hey otto');

    // Custom user-set names must stay untouched
    store.saveConfig({ ...migrated, assistantName: 'Atlas', assistantNickname: 'At' });
    expect(store.getConfig().assistantName).toBe('Atlas');
    expect(store.getConfig().assistantNickname).toBe('At');
  });

  it('indexes workspace with PageRank RepoMap, BM25 symbol search, and incremental file update', () => {
    const idx = new CodebaseIndexEngine();
    const stats = idx.indexWorkspace(workspaceDir);
    expect(stats.totalFiles).toBe(2);
    expect(stats.totalSymbols).toBeGreaterThanOrEqual(2);

    const map = idx.buildRepoMap({ focusQuery: 'addNumbers', tokenBudget: 600 });
    expect(map.text).toContain('addNumbers');
    expect(map.tokens).toBeLessThanOrEqual(650);

    const search = idx.searchSymbolsAndCode('addNumbers', 4);
    expect(search.symbols[0]?.name).toBe('addNumbers');

    // Incremental single-file update
    const newFile = path.join(workspaceDir, 'src', 'extra.ts');
    fs.writeFileSync(newFile, 'export function greetJack(name: string) { return `Hi ${name}`; }\n', 'utf8');
    const updated = idx.updateSingleFile(newFile);
    expect(updated?.totalFiles).toBe(3);
    expect(idx.searchSymbolsAndCode('greetJack', 4).symbols[0]?.name).toBe('greetJack');
  });

  it('persists and recalls 4-Tier Hierarchical Memory (Core + Episodic)', async () => {
    const store = new AppStore(path.join(tmpDir, 'store-mem'));
    const ollama = new OllamaClient();
    const mem = new HierarchicalMemoryEngine(path.join(tmpDir, 'mem-db'), ollama);
    const cfg = { ...store.getConfig(), workspacePath: workspaceDir, intelligence: { ...store.getConfig().intelligence, embedModel: '' } };

    mem.updateCoreBlock(workspaceDir, 'active_goal', 'Ship SimpleAgent v1.0');
    const core = mem.formatCoreMemoryBlock(workspaceDir);
    expect(core.text).toContain('Ship SimpleAgent v1.0');

    await mem.addEpisode(cfg, {
      title: 'Windows Junction Fix',
      summary: 'Resolved ~/.ollama/models junction via fs.realpathSync for OLLAMA_MODELS',
      tags: ['ollama', 'junction'],
      importance: 9,
    });
    const recall = await mem.recallEpisodes(cfg, 'ollama junction realpathSync', 3);
    expect(recall.episodes.length).toBeGreaterThan(0);
    expect(recall.episodes[0].title).toBe('Windows Junction Fix');
  });

  it('captures multi-file checkpoints and restores exact prior file contents', () => {
    const ckpt = new CheckpointEngine(path.join(tmpDir, 'ckpts'));
    const targetFile = path.join(workspaceDir, 'src', 'math.ts');
    const original = fs.readFileSync(targetFile, 'utf8');

    const rec = ckpt.captureBeforeEdit(workspaceDir, [targetFile], 'Edit math.ts', 'edit_file');
    fs.writeFileSync(targetFile, '// overwritten content\n', 'utf8');
    expect(fs.readFileSync(targetFile, 'utf8')).toContain('overwritten');

    const restored = ckpt.restore(rec.id);
    expect(restored.ok).toBe(true);
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(original);
  });

  it('parses TypeScript compiler diagnostics and sanitizes unsafe HTML in markdown', () => {
    const diag = new DiagnosticsEngine();
    const parsed = diag.parseTypeScriptOutput(
      "src/app.ts(12,5): error TS2339: Property 'foo' does not exist on type 'Bar'.\n",
      workspaceDir
    );
    expect(parsed.length).toBe(1);
    expect(parsed[0].line).toBe(12);
    expect(parsed[0].code).toBe('TS2339');

    const html = renderSafeMarkdown('Hello <script>alert(1)</script><img src=x onerror=alert(2)> **world**');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror=');
    expect(html).toContain('<strong>world</strong>');
  });

  it('matches edited snippets resiliently across exact, indentation-trimmed, and whitespace variants', () => {
    const src = 'function demo() {\r\n    const x = 1;\r\n    return x + 2;\r\n}\r\n';
    const exact = findFuzzySnippetMatch(src, 'const x = 1;');
    expect(exact?.mode).toBe('exact');

    const indentOff = findFuzzySnippetMatch(src, '  const x = 1;\n  return x + 2;');
    expect(indentOff?.mode).toBe('line-trimmed');
    expect(indentOff?.matched).toContain('return x + 2;');

    const spacingOff = findFuzzySnippetMatch(src, 'return   x   +   2;');
    expect(spacingOff?.mode).toBe('whitespace');
  });

  it('persists and restores per-workspace Code IDE state (tabs, mode, bubble history)', () => {
    const store = new AppStore(path.join(tmpDir, 'store-ide'));
    store.saveWorkspaceIdeState(workspaceDir, {
      workspacePath: workspaceDir,
      openTabPaths: [path.join(workspaceDir, 'src', 'math.ts')],
      activeFilePath: path.join(workspaceDir, 'src', 'math.ts'),
      copilotMode: 'agent',
      bubbleMessages: [{ id: 'm1', role: 'user', content: 'Explain math.ts', timestamp: 123 }],
      updatedAt: Date.now(),
    });
    const loaded = store.getWorkspaceIdeState(workspaceDir);
    expect(loaded.openTabPaths).toHaveLength(1);
    expect(loaded.copilotMode).toBe('agent');
    expect(loaded.bubbleMessages[0]?.content).toBe('Explain math.ts');
  });

  it('compresses 40+ tool schemas into a tiny active budget and routes deferred tools by intent', () => {
    expect(BUILTIN_TOOLS.length).toBeGreaterThanOrEqual(38);

    const gitBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'Check git blame and recent commit log for math.ts',
      copilotMode: 'agent',
      numCtx: 8192,
    });
    expect(gitBundle.activeTools.length).toBeLessThanOrEqual(13);
    expect(gitBundle.deferredTools.length).toBeGreaterThanOrEqual(25);
    expect(gitBundle.tokensSaved).toBeGreaterThan(800);
    expect(gitBundle.activeTools.some((t) => t.name === 'git_log' || t.name === 'git_blame_lines')).toBe(true);
    expect(gitBundle.deferredCatalogPrompt).toContain('tool_search');

    const rabbitHits = rankToolsForQuery(BUILTIN_TOOLS, 'spawn a rabbit subagent to check tests', 6);
    expect(rabbitHits.some((t) => t.name === 'spawn_ottobot')).toBe(true);

    // Mid-turn hydration promotes requested deferred tools into active schemas
    const hydrated = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'hello',
      copilotMode: 'agent',
      numCtx: 8192,
      hydratedNames: new Set(['csv_inspect', 'port_inspector']),
    });
    expect(hydrated.activeTools.some((t) => t.name === 'csv_inspect')).toBe(true);
    expect(hydrated.activeTools.some((t) => t.name === 'port_inspector')).toBe(true);
  });

  it('distills Reflexion playbook lessons, prefetches AST import contracts, compresses logs, and scrubs training secrets', () => {
    const rx = new ReflexionEngine(path.join(tmpDir, 'rx-store'));
    const first = rx.recordErrorRecovery(
      workspaceDir,
      'edit_file',
      'TS2339: Property output does not exist on stdout/stderr',
      'electron/toolEngine.ts',
      'use result.stdout instead of result.output'
    );
    // 1st recovery enters quarantine (conf 6)
    expect(first.rule?.status).toBe('quarantine');
    expect(first.rule?.confidence).toBe(6);
    expect(first.promoted).toBe(false);
    // 2nd matching recovery promotes to live
    const second = rx.recordErrorRecovery(
      workspaceDir,
      'edit_file',
      'TS2339: Property output does not exist on stdout/stderr',
      'electron/other.ts',
      'use result.stdout instead of result.output'
    );
    expect(second.promoted).toBe(true);
    expect(second.rule?.status).toBe('live');

    rx.extractUserRuleIfAny(workspaceDir, 'Always use PowerShell 5.1 syntax without && chaining.');
    const formatted = rx.formatForPrompt(workspaceDir, 400);
    expect(formatted.count).toBeGreaterThanOrEqual(2);
    expect(formatted.text).toContain('PowerShell 5.1');

    const appPath = path.join(workspaceDir, 'src', 'app.ts');
    const astPrefetch = buildAstPrefetchBlock({
      workspacePath: workspaceDir,
      activeFile: {
        path: appPath,
        relativePath: 'src/app.ts',
        language: 'typescript',
        content: fs.readFileSync(appPath, 'utf8'),
      },
      userPrompt: 'Update runApp to call addNumbers properly',
    });
    expect(astPrefetch.text).toContain('addNumbers');

    const noisyLog = Array.from({ length: 120 }, (_, i) => `noise line ${i} ok`).join('\n') +
      '\nsrc/app.ts(10,2): error TS2345: Argument of type string is not assignable to number\nDone.';
    const compressed = compressToolOutput('run_tests', noisyLog, 700);
    expect(compressed.length).toBeLessThanOrEqual(700);
    expect(compressed).toContain('TS2345');

    const scrubbed = scrubSecretsForTraining('token gho_1234567890abcdefghij123456 and sk-proj1234567890abcdef');
    expect(scrubbed).not.toContain('gho_');
    expect(scrubbed).not.toContain('sk-proj');

    const tr = new TraceRecorder(path.join(tmpDir, 'traces-store'));
    const stats = tr.recordTrace({
      source: 'user_thumbs_up',
      model: 'qwen3.5:4b',
      systemPrompt: 'You are Jack Rabbit.',
      userPrompt: 'How do I run tests?',
      assistantReply: 'Run `npm test` inside the workspace directory to execute Vitest.',
    });
    expect(stats.totalTraces).toBe(1);
    expect(stats.likedReplies).toBe(1);
  });

  it('ships 54+ deferred built-in tools, 16+ GitHub MCP templates, cyberpunk defaults, and routes agent-native tools cleanly', () => {
    const store = new AppStore(path.join(tmpDir, 'store-defaults'));
    const cfg = store.getConfig();
    expect(BUILTIN_TOOLS.length).toBeGreaterThanOrEqual(54);
    expect(MCP_TEMPLATES.length).toBeGreaterThanOrEqual(16);
    expect(cfg.theme).toBe('cyberpunk');
    expect(cfg.strideMode).toBe('instinct');

    // Verify key GitHub MCP Hub templates are wired
    const mcpNames = MCP_TEMPLATES.map((m) => m.name.toLowerCase());
    expect(mcpNames.some((n) => n.includes('blender'))).toBe(true);
    expect(mcpNames.some((n) => n.includes('playwright'))).toBe(true);
    expect(mcpNames.some((n) => n.includes('context7'))).toBe(true);
    expect(mcpNames.some((n) => n.includes('openstreetmap'))).toBe(true);
    expect(mcpNames.some((n) => n.includes('desktop commander'))).toBe(true);

    // Verify agent-native UI control, timer, chart, map, and question tools route cleanly under tight context compression
    const uiBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'Switch to code mode and change theme to magma',
      copilotMode: 'agent',
      numCtx: 8192,
    });
    expect(uiBundle.activeTools.length).toBeLessThanOrEqual(13);
    expect(uiBundle.activeTools.some((t) => t.name === 'app_switch_mode')).toBe(true);
    expect(uiBundle.activeTools.some((t) => t.name === 'app_set_theme')).toBe(true);

    const utilityBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'Set a 5 minute timer and plot a bar chart of GPU latency',
      copilotMode: 'agent',
      numCtx: 8192,
    });
    expect(utilityBundle.activeTools.length).toBeLessThanOrEqual(13);
    expect(utilityBundle.activeTools.some((t) => t.name === 'set_timer')).toBe(true);
    expect(utilityBundle.activeTools.some((t) => t.name === 'render_visual_chart')).toBe(true);

    const mapHits = rankToolsForQuery(BUILTIN_TOOLS, 'geocode Tokyo latitude longitude map', 5);
    expect(mapHits.some((t) => t.name === 'map_geocode')).toBe(true);
  });

  it('always hydrates write_file and intercepts raw code dumps in chat unless user explicitly asked for code in chat', () => {
    // 1. write_file MUST be active immediately for build/sim requests in both Chat and Code Agent modes
    const sandChatBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'make a falling sand simulation',
      numCtx: 8192,
    });
    expect(sandChatBundle.activeTools.some((t) => t.name === 'write_file')).toBe(true);
    expect(sandChatBundle.activeTools.some((t) => t.name === 'edit_file')).toBe(true);

    const skyscraperAgentBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'build a skyscraper destruction sim',
      copilotMode: 'agent',
      numCtx: 8192,
    });
    expect(skyscraperAgentBundle.activeTools.some((t) => t.name === 'write_file')).toBe(true);

    // 2. Policy defaults to real file edits, EXCEPT when user explicitly asks for code in chat or read-only mode
    expect(shouldEnforceRealFileEdits({ userPrompt: 'make a falling sand simulation', strideMode: 'sprint' })).toBe(true);
    expect(shouldEnforceRealFileEdits({ userPrompt: 'build a skyscraper destruction sim', copilotMode: 'agent' })).toBe(true);
    expect(userExplicitlyRequestedCodeInChat('show me the code in chat for quicksort')).toBe(true);
    expect(shouldEnforceRealFileEdits({ userPrompt: 'show me the code in chat for quicksort', strideMode: 'sprint' })).toBe(false);
    expect(shouldEnforceRealFileEdits({ userPrompt: 'make a falling sand simulation', strideMode: 'ask' })).toBe(false);
    expect(shouldEnforceRealFileEdits({ userPrompt: 'make a falling sand simulation', copilotMode: 'guide' })).toBe(false);

    // 3. Detects both mid-stream and completed code dumps while allowing shell snippets & <tool_call> tags
    const rawSandDump = `Here is your falling sand simulation:\n\`\`\`html\n<!DOCTYPE html>\n<html>\n<body>\n<canvas id="c" width="600" height="400"></canvas>\n<script>\nconst canvas = document.getElementById('c');\nfunction step() { requestAnimationFrame(step); }\nstep();\n</script>\n</body>\n</html>\n\`\`\``;
    expect(detectStreamingCodeDump(rawSandDump.slice(0, 260)).shouldIntercept).toBe(true);
    const fullDet = detectSubstantialCodeDumpInChat(rawSandDump);
    expect(fullDet.isCodeDump).toBe(true);
    expect(fullDet.languages).toContain('html');

    // Shell command snippets and <tool_call> blocks must NOT be intercepted
    expect(detectSubstantialCodeDumpInChat('Run this:\n```bash\nnpm install\nnpm run dev\n```').isCodeDump).toBe(false);
    expect(
      detectStreamingCodeDump('<tool_call>{"name":"write_file","arguments":{"path":"sand.html","content":"<!DOCTYPE html>\\n<html>\\n<body>\\n<canvas></canvas>\\n</body>\\n</html>"}}</tool_call>').shouldIntercept
    ).toBe(false);

    const rejMsg = buildCodeDumpRejectionMessage({
      workspacePath: 'C:\\Users\\<user>\\Code\\Demo',
      attempt: 2,
      languages: ['html'],
    });
    expect(rejMsg).toContain('write_file');
    expect(rejMsg).toContain('<tool_call>');
  });

  it('runs 24-ray SpiderBrain environment perception and learns skill mastery through self-play', () => {
    const perception = perceiveEnvironment({
      x: 300,
      y: 300,
      platforms: [
        { left: 220, top: 240, right: 380, bottom: 260, kind: 'text' },
      ],
      walls: [
        { x: 420, top: 44, bottom: 800, nx: -1, isDivider: true },
      ],
      viewportW: 1280,
      viewportH: 800,
      ceilingY: 44,
    });
    expect(perception.rays.length).toBe(24);
    expect(perception.nearestText).not.toBeNull();
    expect(perception.nearestDivider).not.toBeNull();
    expect(perception.nearestDivider!.dist).toBeLessThan(140);

    const brain = new SpiderBrain();
    const initialMastery = brain.getMastery('web_yank_rip');
    brain.recordSkillOutcome('web_yank_rip', 0.95);
    expect(brain.getMastery('web_yank_rip')).toBeGreaterThan(initialMastery);

    const nextSkill = brain.chooseNextSkill({
      perception,
      surface: 'floor',
      canFire: true,
      canSwing: true,
      canDesk: true,
      canYank: true,
      canBreach: true,
      canProbeOuterWall: true,
      hasWalls: true,
      nowMs: Date.now(),
    });
    expect(typeof nextSkill).toBe('string');

    // Verify self-play learning for temporary divider breaching & impenetrable outer-wall probing
    const breachBefore = brain.getMastery('breach_divider');
    brain.recordSkillOutcome('breach_divider', 0.95);
    expect(brain.getMastery('breach_divider')).toBeGreaterThan(breachBefore);

    const outerRewardBefore = brain.getSkills().probe_outer_wall.avgReward;
    brain.recordSkillOutcome('probe_outer_wall', 0.18);
    expect(brain.getSkills().probe_outer_wall.avgReward).toBeLessThan(outerRewardBefore);

    const tazerBefore = brain.getMastery('tazer_chain');
    brain.recordSkillOutcome('tazer_chain', 0.92);
    expect(brain.getMastery('tazer_chain')).toBeGreaterThan(tazerBefore);

    const combo = parseSpiderSlashCommand('/spider swing, tazer, tunnel, backflip, happy');
    expect(combo).not.toBeNull();
    expect(combo!.map((s) => s.action)).toEqual(['web_swing', 'tazer_laser', 'tunnel', 'backflip', 'express']);

    const tunnelBefore = brain.getMastery('tunnel_excavate');
    brain.recordSkillOutcome('tunnel_excavate', 0.96);
    expect(brain.getMastery('tunnel_excavate')).toBeGreaterThan(tunnelBefore);
  });

  it('scores RSI turns, adapts log depth, normalizes error templates, caps retrieval, and respects shared 260-token budget', () => {
    const rsiDir = path.join(tmpDir, 'rsi-journal-test');
    const journal = new RsiJournal(rsiDir);
    const rx = new ReflexionEngine(rsiDir);

    // 1. Score math: neutral no-edit, clean edit raise, error drop, late thumbs-up & restore
    const neutral = computeTurnScore({
      editedAnyFile: false,
      hadUnresolvedDiagError: false,
      diagErrorCount: 0,
      recoveredCount: 0,
      codeDumpRejections: 0,
      repeatedToolBlocks: 0,
      stuckEscalated: false,
    });
    expect(neutral).toBeGreaterThanOrEqual(0.5);
    expect(neutral).toBeLessThanOrEqual(0.6);

    const cleanEdit = computeTurnScore({
      editedAnyFile: true,
      hadUnresolvedDiagError: false,
      diagErrorCount: 0,
      recoveredCount: 0,
      codeDumpRejections: 0,
      repeatedToolBlocks: 0,
      stuckEscalated: false,
    });
    expect(cleanEdit).toBeGreaterThan(0.8);

    const failedEdit = computeTurnScore({
      editedAnyFile: true,
      hadUnresolvedDiagError: true,
      diagErrorCount: 2,
      recoveredCount: 0,
      codeDumpRejections: 1,
      repeatedToolBlocks: 1,
      stuckEscalated: true,
    });
    expect(failedEdit).toBeLessThan(0.2);

    expect(
      selectTraceTag({ score: cleanEdit, hadUnresolvedDiagError: false, userAccepted: false })
    ).toBe('compile_clean');
    expect(
      selectTraceTag({ score: cleanEdit, hadUnresolvedDiagError: false, userAccepted: true })
    ).toBe('user_accepted');
    expect(
      selectTraceTag({ score: failedEdit, hadUnresolvedDiagError: true })
    ).toBe('failed_turn');

    // 2. Adaptive depth: forensic on error; compact when last 5 average > 0.8 and clean
    expect(
      selectLogDepth(
        {
          hadUnresolvedDiagError: true,
          diagErrorCount: 1,
          codeDumpRejections: 0,
          repeatedToolBlocks: 0,
          stuckEscalated: false,
        },
        [{ score: 0.9 }, { score: 0.9 }, { score: 0.9 }, { score: 0.9 }, { score: 0.9 }]
      )
    ).toBe('forensic');

    expect(
      selectLogDepth(
        {
          hadUnresolvedDiagError: false,
          diagErrorCount: 0,
          codeDumpRejections: 0,
          repeatedToolBlocks: 0,
          stuckEscalated: false,
        },
        [{ score: 0.85 }, { score: 0.86 }, { score: 0.84 }, { score: 0.88 }, { score: 0.85 }]
      )
    ).toBe('compact');

    // 3. Normalized error template strips paths, numbers, and quoted identifiers
    const tpl1 = normalizeErrorTemplate(
      'edit_file',
      'TS2304',
      "Cannot find name 'fooBar' at src/alpha.ts:12:4"
    );
    const tpl2 = normalizeErrorTemplate(
      'edit_file',
      'TS2304',
      "Cannot find name 'bazQux' at src/beta.ts:99:18"
    );
    expect(tpl1).toBe(tpl2);
    expect(templateOverlapScore(tpl1, tpl2)).toBe(1);

    // 4. Append-only events with secret scrubbing + turns.json late labels + 2-card retrieval cap
    const ev = journal.appendEvent(
      workspaceDir,
      {
        turnId: 'turn-secret-1',
        model: 'qwen3.5:9b',
        strideMode: 'sprint',
        kind: 'diagnostic_error',
        toolName: 'edit_file',
        errorTemplate: tpl1,
        argsPreview: 'API_KEY=supersecretvalue123456 Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
        errorBody: '-----BEGIN RSA PRIVATE KEY-----\nSECRETKEYDATA\n-----END RSA PRIVATE KEY-----',
      },
      'forensic'
    );
    expect(ev.argsPreview).not.toContain('supersecretvalue123456');
    expect(ev.argsPreview).not.toContain('eyJhbGciOi');
    expect(ev.errorBody).not.toContain('SECRETKEYDATA');

    for (let i = 0; i < 4; i++) {
      journal.recordTurnCard(workspaceDir, {
        turnId: `turn-err-${i}`,
        model: 'qwen3.5:9b',
        strideMode: 'sprint',
        taskClass: 'debug_error',
        promptPreview: `Fix TS2304 missing import #${i}`,
        filesTouched: [i === 2 ? 'src/target.ts' : `src/other${i}.ts`],
        toolsUsed: ['edit_file'],
        toolSteps: 2,
        editedAnyFile: true,
        hadUnresolvedDiagError: false,
        diagErrorCount: 1,
        recoveredCount: 1,
        codeDumpRejections: 0,
        repeatedToolBlocks: 0,
        stuckEscalated: false,
        toolRepairs: 0,
        errorTemplates: [tpl1],
        injectedRuleIds: [],
        evidenceSummary: `added missing import in file ${i}`,
      });
    }

    // Late labels update turns.json without touching events.jsonl
    const accepted = journal.applyLateLabel(workspaceDir, { turnId: 'turn-err-1' }, 'user_accepted');
    expect(accepted?.traceTag).toBe('user_accepted');
    const restored = journal.applyLateLabel(workspaceDir, { turnId: 'turn-err-0' }, 'checkpoint_restored');
    expect(restored?.traceTag).toBe('failed_turn');

    // Retrieval caps at 2 cards, breaks ties by basename, and shares 260-token budget with playbook
    const retrieved = journal.retrieveMatchingCards(workspaceDir, tpl1, {
      fileBasename: 'src/target.ts',
      maxCards: 2,
      maxTokens: SHARED_LEARNED_BUDGET_TOKENS,
    });
    expect(retrieved.cards.length).toBeLessThanOrEqual(2);
    expect(retrieved.cards[0].turnId).toBe('turn-err-2');
    expect(retrieved.tokens).toBeLessThanOrEqual(SHARED_LEARNED_BUDGET_TOKENS);

    // Promote a matching reflexion rule & verify shared remaining budget + KV-stable prefix separation
    rx.addRule(workspaceDir, 'Always keep exports typed strictly in this repo.', 'user_preference', 9);
    rx.recordErrorRecovery(workspaceDir, 'edit_file', "TS2304: Cannot find name 'foo'", 'src/a.ts', 'import { foo } from "./types"');
    const promo = rx.recordErrorRecovery(workspaceDir, 'edit_file', "TS2304: Cannot find name 'bar'", 'src/b.ts', 'import { bar } from "./types"');
    expect(promo.promoted).toBe(true);

    const stablePrefix = rx.formatStablePrefixForPrompt(workspaceDir, 200);
    expect(stablePrefix.text).toContain('Always keep exports typed strictly');
    expect(stablePrefix.text).not.toContain('TS2304'); // Learned rules stay out of stable prefix!

    const remaining = Math.max(0, SHARED_LEARNED_BUDGET_TOKENS - retrieved.tokens);
    const volatileRules = rx.formatVolatileMatchesForPrompt(workspaceDir, [tpl1], remaining);
    expect(volatileRules.tokens + retrieved.tokens).toBeLessThanOrEqual(SHARED_LEARNED_BUDGET_TOKENS + 15);
    expect(volatileRules.matchedRuleIds.length).toBeGreaterThanOrEqual(1);
  });

  it('enforces targeted single-rule decay, separate quotas sparing user rules, staleness decay, and legacy status compatibility', () => {
    const rxDir = path.join(tmpDir, 'rx-quota-decay');
    const rx = new ReflexionEngine(rxDir);

    // Legacy rule with missing `status` must default to 'live'
    expect(
      getRuleStatus({
        id: 'legacy-1',
        rule: 'Legacy rule without status',
        source: 'reflexion',
        confidence: 7,
        hitCount: 2,
        createdAt: Date.now(),
      })
    ).toBe('live');

    // Add 3 user rules and 38 learned live rules -> user rules MUST never be evicted, live learned caps at 30
    for (let u = 0; u < 3; u++) {
      rx.addRule(workspaceDir, `User invariant rule #${u}: never drop me from playbook`, 'user_preference', 9);
    }
    for (let i = 0; i < 38; i++) {
      const err = `TS${3000 + i}: Unique compiler error alpha_${i} token_${i}`;
      rx.recordErrorRecovery(workspaceDir, 'edit_file', err, `src/f${i}.ts`, `fix_${i}`);
      const r2 = rx.recordErrorRecovery(workspaceDir, 'edit_file', err, `src/g${i}.ts`, `fix_${i}`);
      if (i < 5 && r2.rule) {
        // Boost helpCount on first 5 so they survive eviction
        rx.recordRuleOutcome(workspaceDir, [r2.rule.id], r2.rule.signature!, true);
      }
    }

    const allAfterQuota = rx.getRules(workspaceDir);
    const userCount = allAfterQuota.filter((r) => r.source === 'user_preference').length;
    const liveLearned = allAfterQuota.filter((r) => r.source === 'reflexion' && getRuleStatus(r) === 'live');
    expect(userCount).toBe(3);
    expect(liveLearned.length).toBeLessThanOrEqual(30);

    // Targeted decay: penalize ONLY the matching injected rule; leave co-injected unrelated rule untouched!
    const ruleA = liveLearned[0];
    const ruleB = liveLearned[1];
    const confBStart = ruleB.confidence;
    let confA = ruleA.confidence;
    while (confA > 2) {
      rx.recordRuleOutcome(workspaceDir, [ruleA.id, ruleB.id], ruleA.signature!, false);
      const curA = rx.getRules(workspaceDir).find((r) => r.id === ruleA.id)!;
      confA = curA.confidence;
    }
    const finalA = rx.getRules(workspaceDir).find((r) => r.id === ruleA.id)!;
    const finalB = rx.getRules(workspaceDir).find((r) => r.id === ruleB.id)!;
    expect(finalA.status).toBe('archived');
    expect((finalA.failCount ?? 0)).toBeGreaterThanOrEqual(1);
    expect(finalB.confidence).toBe(confBStart);
    expect(finalB.failCount ?? 0).toBe(0);

    // Staleness decay drops confidence after 15+ unmatched days
    const beforeDecayConf = finalB.confidence;
    const decayRes = rx.decayStaleRules(workspaceDir, {
      staleDays: 14,
      now: Date.now() + 20 * 24 * 60 * 60 * 1000,
    });
    expect(decayRes.decayed).toBeGreaterThanOrEqual(1);
    const afterDecayB = rx.getRules(workspaceDir).find((r) => r.id === ruleB.id)!;
    expect(afterDecayB.confidence).toBe(beforeDecayConf - 1);
  });

  it('repairs malformed local Ollama tool calls, coerces aliased args, maintains HorizonLedger, and ages stale tool results', () => {
    const allowed = new Set(BUILTIN_TOOLS.map((t) => t.name));

    // 1. Robust fallback extraction with trailing comma & fenced JSON
    const messyReply =
      'Sure, editing now:\n<tool_call>{"name": "edit_file", "arguments": {"file_path": "src/app.ts", "old_string": "addNumbers(2, 3)", "new_string": "addNumbers(4, 5)",}}</tool_call>';
    const parsed = extractFallbackToolCallsRobust(messyReply, allowed);
    expect(parsed.length).toBe(1);
    expect(parsed[0].name).toBe('edit_file');

    // 2. Schema-guided alias & primitive coercion
    const editDef = BUILTIN_TOOLS.find((t) => t.name === 'edit_file')!;
    const repaired = repairToolCallArguments(editDef, parsed[0].arguments);
    expect(repaired.ok).toBe(true);
    expect(repaired.args.path).toBe('src/app.ts');
    expect(repaired.args.target).toBe('addNumbers(2, 3)');
    expect(repaired.args.replacement).toBe('addNumbers(4, 5)');
    expect(repaired.repairs.length).toBeGreaterThanOrEqual(3);

    const readDef = BUILTIN_TOOLS.find((t) => t.name === 'read_file')!;
    const coercedRead = repairToolCallArguments(readDef, { filepath: 'src/math.ts', start_line: '5', end_line: '20' });
    expect(coercedRead.ok).toBe(true);
    expect(coercedRead.args.path).toBe('src/math.ts');
    expect(coercedRead.args.startLine).toBe(5);
    expect(coercedRead.args.endLine).toBe(20);

    // Missing required arg produces crisp validation hint
    const missing = repairToolCallArguments(editDef, { path: 'src/app.ts' });
    expect(missing.ok).toBe(false);
    expect(missing.missingRequired).toContain('target');
    expect(missing.hint).toContain('TOOL ARG VALIDATION');

    // Edit miss recovery hint locates nearest lines
    const missHint = buildEditMissRecoveryHint(
      'line1\nexport function addNumbers(a: number, b: number) {\n  return a + b;\n}\n',
      'export function addNumbers(x, y)'
    );
    expect(missHint).toContain('Closest lines');
    expect(missHint).toContain('addNumbers');

    // 3. HorizonLedger working memory + anti-premature-stop gate + tool-result aging
    const ledger = new HorizonLedger('1. Inspect math.ts\n2. Update addNumbers\n3. Verify diagnostics');
    ledger.recordToolOutcome({
      toolName: 'edit_file',
      args: { path: 'src/math.ts' },
      ok: true,
      activeDiagErrors: ['src/math.ts:2 [TS2322] Type string is not assignable to number'],
    });
    const reminder = ledger.formatPinnedReminder(2, 10);
    expect(reminder).toContain('HORIZON LEDGER');
    expect(reminder).toContain('math.ts');
    expect(reminder).toContain('TS2322');

    const nudge1 = ledger.getContinuationNudgeIfIncomplete({
      step: 2,
      maxSteps: 10,
      hadUnresolvedDiagError: true,
      editedAnyFile: true,
    });
    expect(nudge1).toContain('HARNESS COMPLETION GATE');
    // Capped at 1 nudge per turn
    expect(
      ledger.getContinuationNudgeIfIncomplete({
        step: 3,
        maxSteps: 10,
        hadUnresolvedDiagError: true,
        editedAnyFile: true,
      })
    ).toBeNull();

    // Tool-result aging folds old big tool outputs while keeping unresolved diagnostics & recent tail
    const bigRead = 'x'.repeat(1200);
    const msgs = [
      { role: 'system' as const, content: 'SYS' },
      { role: 'user' as const, content: 'REQ' },
      { role: 'tool' as const, tool_name: 'read_file', content: bigRead },
      { role: 'tool' as const, tool_name: 'edit_file', content: `[AUTO-DIAGNOSTICS] ${'e'.repeat(600)}` },
      { role: 'assistant' as const, content: 's1' },
      { role: 'tool' as const, tool_name: 'read_file', content: bigRead },
      { role: 'assistant' as const, content: 's2' },
      { role: 'tool' as const, tool_name: 'edit_file', content: 'ok' },
      { role: 'assistant' as const, content: 's3' },
      { role: 'tool' as const, tool_name: 'run_tests', content: 'pass' },
    ];
    const aged = ageOldToolResultsInMessages(msgs, { keepRecentTail: 4, minCharsToFold: 400 });
    expect(aged.foldedCount).toBe(2);
    expect(aged.messages[2].content).toContain('[Aged read_file output');
    expect(aged.messages[3].content).toContain('[AUTO-DIAGNOSTICS]'); // Never folds open diagnostics!
  });

  it('runs HarnessRsiEngine self-tuning: tool router, co-edit prefetch, model matrix, macro synthesis, shadow gate & DPO export', () => {
    const hrsiDir = path.join(tmpDir, 'hrsi-full');
    const hrsi = new HarnessRsiEngine(hrsiDir);
    const rx = new ReflexionEngine(hrsiDir);
    const traces = new TraceRecorder(hrsiDir);

    // 1. Self-learning tool router
    hrsi.recordToolSearchSuccess(workspaceDir, {
      toolName: 'port_inspector',
      prompt: 'check listening dev server ports',
      fileExt: '.ts',
      mode: 'agent',
    });
    const boosts = hrsi.getLearnedToolBoosts(workspaceDir, {
      prompt: 'listening dev server ports',
      fileExt: '.ts',
      mode: 'agent',
    });
    expect(boosts).toContain('port_inspector');

    // 2. Co-edit tracking + AST prefetch integration
    hrsi.recordTurnFileRelations(workspaceDir, ['src/app.ts'], ['src/math.ts']);
    hrsi.recordTurnFileRelations(workspaceDir, ['src/app.ts'], ['src/math.ts']);
    const coEdited = hrsi.getCoEditedFiles(workspaceDir, 'src/app.ts');
    expect(coEdited).toContain('src/math.ts');

    // 3. Model capability matrix + adaptive guardrails + recommendation
    for (let i = 0; i < 3; i++) {
      hrsi.recordModelTurnOutcome(workspaceDir, {
        model: 'qwen2.5:7b',
        taskClass: 'surgical_edit',
        score: 0.4,
        toolSteps: 5,
        compileClean: false,
        failedTurn: true,
        codeDumpRejections: 1,
        editFailures: 2,
        toolRepairs: 1,
      });
      hrsi.recordModelTurnOutcome(workspaceDir, {
        model: 'qwen3.5:9b',
        taskClass: 'surgical_edit',
        score: 0.88,
        toolSteps: 3,
        compileClean: true,
        failedTurn: false,
        codeDumpRejections: 0,
        editFailures: 0,
        toolRepairs: 0,
      });
    }
    const guardrail = hrsi.getModelAdaptiveGuardrails(workspaceDir, 'qwen2.5:7b', 'surgical_edit');
    expect(guardrail).toContain('ADAPTIVE MODEL CALIBRATION');
    const recModel = hrsi.recommendModelForTask(workspaceDir, 'surgical_edit', ['qwen2.5:7b', 'qwen3.5:9b']);
    expect(recModel?.model).toBe('qwen3.5:9b');

    // 4. Adaptive compressor pattern
    hrsi.addCompressorPattern(workspaceDir, 'CUSTOM_PANIC:', 'Custom panic');
    const extraPats = hrsi.getWorkspaceCompressorPatterns(workspaceDir);
    const customLog = `${'ok line\n'.repeat(120)}CUSTOM_PANIC: reactor core misaligned\ndone`;
    const compOut = compressToolOutput('run_shell', customLog, 550, extraPats);
    expect(compOut).toContain('CUSTOM_PANIC');

    // 5. Workflow macro auto-synthesis after 3 clean turns
    const chain = [
      { name: 'search_files', arguments: { query: 'addNumbers' } },
      { name: 'read_file', arguments: { path: 'src/math.ts' } },
      { name: 'run_diagnostics', arguments: {} },
    ];
    expect(hrsi.recordCleanToolSequence(workspaceDir, chain)).toBeNull();
    expect(hrsi.recordCleanToolSequence(workspaceDir, chain)).toBeNull();
    const synth = hrsi.recordCleanToolSequence(workspaceDir, chain);
    expect(synth).not.toBeNull();
    expect(synth?.status).toBe('quarantine');

    // 6. Shadow Replay Gate + Sleep Consolidation + DPO preference pair export
    const tpl = normalizeErrorTemplate('edit_file', 'TS2307', "Cannot find module './missing'");
    rx.recordErrorRecovery(workspaceDir, 'edit_file', "TS2307: Cannot find module './missing'", 'src/app.ts', 'use ./math');
    rx.recordErrorRecovery(workspaceDir, 'edit_file', "TS2307: Cannot find module './absent'", 'src/app.ts', 'use ./math');
    hrsi.harvestShadowCase(workspaceDir, {
      errorTemplate: tpl,
      toolName: 'edit_file',
      fileRel: 'src/app.ts',
      promptPreview: 'Fix missing import',
      errorSnippet: "TS2307: Cannot find module './missing'",
      fixEvidence: 'use ./math',
      model: 'qwen3.5:9b',
    });

    traces.recordTrace({
      source: 'user_accepted',
      model: 'qwen3.5:9b',
      systemPrompt: 'sys',
      userPrompt: 'Fix missing import in app.ts',
      assistantReply: 'Updated import path to ./math and verified clean build.',
      tags: ['debug_error'],
    });
    traces.recordTrace({
      source: 'failed_turn',
      model: 'qwen2.5:7b',
      systemPrompt: 'sys',
      userPrompt: 'Fix missing import in app.ts',
      assistantReply: 'Tried editing with wrong import path and left TS2307 unresolved.',
      tags: ['debug_error'],
    });

    const skippedSleep = hrsi.runConsolidation(workspaceDir, rx, traces, {
      gpuUtilPercent: 72,
      respectGpuIdle: true,
    });
    expect(skippedSleep.skippedReason).toContain('GPU busy');

    const sleepReport = hrsi.runConsolidation(workspaceDir, rx, traces, {
      gpuUtilPercent: 4,
      respectGpuIdle: true,
    });
    expect(sleepReport.skippedReason).toBeUndefined();
    expect(sleepReport.dpoPairsExported).toBeGreaterThanOrEqual(1);
    expect(sleepReport.shadowPassRate).toBe(1);
  });

  it('parses Tailscale / LAN collab invite codes and runs a full Host<->Guest multiplayer session with safety enforcement', async () => {
    // 1. Invite code parsing
    const tsInvite = parseCollabInvite('otto-collab://100.64.47.115:4747#abc123XYZ');
    expect(tsInvite).toEqual({ host: '100.64.47.115', port: 4747, token: 'abc123XYZ' });
    const dnsInvite = parseCollabInvite('otto-collab://host.tailnet.ts.net:5511#tok99');
    expect(dnsInvite).toEqual({ host: 'host.tailnet.ts.net', port: 5511, token: 'tok99' });
    const defaultPortInvite = parseCollabInvite('192.168.1.42#secret');
    expect(defaultPortInvite).toEqual({ host: '192.168.1.42', port: 4747, token: 'secret' });
    expect(parseCollabInvite('')).toBeNull();

    // 2. Spin up Host & Guest CollabEngines over loopback on ephemeral port 0
    const collabWs = path.join(tmpDir, 'collab-ws');
    fs.mkdirSync(path.join(collabWs, 'src'), { recursive: true });
    fs.writeFileSync(path.join(collabWs, 'src', 'math.ts'), 'export const add = (a: number, b: number) => a + b;\n', 'utf8');
    fs.writeFileSync(path.join(collabWs, '.env'), 'SECRET_KEY=super-secret-value\n', 'utf8');

    const hostCfg = createDefaultConfig(collabWs);
    const guestCfg = createDefaultConfig(collabWs);
    const hostSafety = new SafetyEngine(path.join(tmpDir, 'collab-host-safety'));
    const guestSafety = new SafetyEngine(path.join(tmpDir, 'collab-guest-safety'));

    const hostSyncedEdits: { fileRel: string; content: string; saved?: boolean }[] = [];
    const promptOrder: string[] = [];

    const hostEngine = new CollabEngine({
      getConfig: () => hostCfg,
      safety: hostSafety,
      runOttoPrompt: async ({ prompt, onToken }) => {
        promptOrder.push(prompt);
        await new Promise((r) => setTimeout(r, 25));
        onToken('Done: ');
        onToken(prompt);
        return { content: `Done: ${prompt}`, model: 'qwen3.5:9b' };
      },
      onStateChanged: () => {},
      onFileSync: (ev) => hostSyncedEdits.push({ fileRel: ev.fileRel, content: ev.content, saved: ev.saved }),
      onAwareness: () => {},
      onSpiderCommand: () => {},
    });

    const guestEngine = new CollabEngine({
      getConfig: () => guestCfg,
      safety: guestSafety,
      runOttoPrompt: async () => ({ content: '' }),
      onStateChanged: () => {},
      onFileSync: () => {},
      onAwareness: () => {},
      onSpiderCommand: () => {},
    });

    const waitFor = async (cond: () => boolean, ms = 8000) => {
      const start = Date.now();
      while (!cond()) {
        if (Date.now() - start > ms) throw new Error('timed out waiting for collab condition');
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    try {
      const hostRes = await hostEngine.startHosting({
        displayName: 'HostDev',
        port: 0,
        defaultGuestRole: 'editor',
        roomName: 'UnitTest Room',
      });
      expect(hostRes.ok).toBe(true);
      const boundPort = hostRes.state.port;
      const validToken = hostRes.state.token;
      expect(boundPort).toBeGreaterThan(0);
      expect(validToken.length).toBeGreaterThan(6);

      // 3. Reject invalid token
      const badJoin = await guestEngine.joinRoom({
        inviteOrHost: `127.0.0.1:${boundPort}#wrong-token`,
        displayName: 'GuestDev',
      });
      expect(badJoin.ok).toBe(false);

      // 4. Valid join syncs peers & workspace tree
      const goodJoin = await guestEngine.joinRoom({
        inviteOrHost: `otto-collab://127.0.0.1:${boundPort}#${validToken}`,
        displayName: 'GuestDev',
      });
      expect(goodJoin.ok).toBe(true);
      expect(goodJoin.state.mode).toBe('joined');
      expect(goodJoin.state.peers.length).toBe(2);
      expect(goodJoin.state.files.some((f) => f.name === 'src')).toBe(true);

      // 5. Guest opens allowed file; SafetyEngine blocks .env & path traversal
      const okFile = await guestEngine.openRemoteFile('src/math.ts');
      expect(okFile.ok).toBe(true);
      expect(okFile.content).toContain('export const add');

      const blockedEnv = await guestEngine.openRemoteFile('.env');
      expect(blockedEnv.ok).toBe(false);

      const blockedEscape = await guestEngine.openRemoteFile('../outside.txt');
      expect(blockedEscape.ok).toBe(false);

      // 6. Live file edit & save from Guest syncs to Host & disk
      const nextCode = 'export const add = (a: number, b: number) => a + b + 1;\n';
      guestEngine.sendFileEdit('src/math.ts', nextCode, true);
      await waitFor(
        () =>
          hostSyncedEdits.some((e) => e.fileRel === 'src/math.ts' && e.content === nextCode && e.saved) &&
          fs.readFileSync(path.join(collabWs, 'src', 'math.ts'), 'utf8') === nextCode
      );

      // 7. Role & Pause enforcement (viewer cannot edit)
      const guestPeer = hostEngine.getState().peers.find((p) => !p.isSelf)!;
      hostEngine.setPeerRole(guestPeer.id, 'viewer');
      await waitFor(() => guestEngine.getState().selfRole === 'viewer');
      guestEngine.sendFileEdit('src/math.ts', '// viewer-should-not-write', true);
      await new Promise((r) => setTimeout(r, 80));
      expect(fs.readFileSync(path.join(collabWs, 'src', 'math.ts'), 'utf8')).toBe(nextCode);

      // 8. Restore editor role, test Team Chat + FIFO Prompt Otto queue
      hostEngine.setPeerRole(guestPeer.id, 'codriver');
      hostEngine.setEditsPaused(false);
      await waitFor(() => guestEngine.getState().selfRole === 'codriver');

      guestEngine.sendTeamChat('Hey Host, ready to pair!');
      guestEngine.sendOttoPrompt({ prompt: 'First queued task', copilotMode: 'guide', activeFileRel: 'src/math.ts' });
      await waitFor(() => promptOrder.includes('First queued task'));
      hostEngine.sendOttoPrompt({ prompt: 'Second queued task', copilotMode: 'guide', activeFileRel: 'src/math.ts' });
      await waitFor(() => {
        const msgs = guestEngine.getState().messages;
        return (
          promptOrder.length === 2 &&
          msgs.some((m) => m.kind === 'team_chat' && m.content.includes('ready to pair')) &&
          msgs.some((m) => m.kind === 'otto_reply' && m.content.includes('First queued task')) &&
          msgs.some((m) => m.kind === 'otto_reply' && m.content.includes('Second queued task'))
        );
      });

      expect(promptOrder).toEqual(['First queued task', 'Second queued task']);

      // 9. Kick guest cleanly
      hostEngine.kickPeer(guestPeer.id);
      await waitFor(() => hostEngine.getState().peers.length === 1);
      expect(hostEngine.getState().peers.length).toBe(1);
    } finally {
      await guestEngine.dispose();
      await hostEngine.dispose();
    }
  }, 20_000);

  it('matches wake word phrases (including phonetic variants), gates Windows OS control tools on master toggle, and parses YouTube video URLs', () => {
    // 1. Wake-word parsing ("Hey Otto..." + phonetic variants + bare 2-step arm + custom phrase)
    expect(extractWakeWordCommand('Hey Otto, put my computer to sleep', 'hey otto')).toEqual({
      matched: true,
      command: 'put my computer to sleep',
    });
    expect(
      extractWakeWordCommand(
        "Hey auto open Fireship's latest YouTube video in a brave browser tab",
        'hey otto'
      )
    ).toEqual({
      matched: true,
      command: "open Fireship's latest YouTube video in a brave browser tab",
    });
    expect(extractWakeWordCommand('Hey Otto!', 'hey otto')).toEqual({
      matched: true,
      command: '',
    });
    expect(extractWakeWordCommand('Okay Jarvis, mute the volume', 'okay jarvis')).toEqual({
      matched: true,
      command: 'mute the volume',
    });
    expect(extractWakeWordCommand('Just talking normally about TypeScript', 'hey otto')).toEqual({
      matched: false,
      command: '',
    });

    // 2. Windows OS Control master toggle gating in SafetyEngine & toolSchemaRouter
    const safety = new SafetyEngine(new AppStore(path.join(tmpDir, 'win-ctrl-safety')));
    const cfgOff = { ...createDefaultConfig(workspaceDir), windowsControlEnabled: false };
    expect(safety.evaluateTool(cfgOff, 'windows_power_control', { action: 'sleep' }).decision).toBe('deny');
    expect(safety.evaluateTool(cfgOff, 'windows_browser_open', { youtubeQuery: 'Fireship latest' }).decision).toBe('deny');

    const bundleOff = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: "put my computer to sleep and open Fireship's latest YouTube video in Brave",
      numCtx: 8192,
      windowsControlEnabled: false,
    });
    expect(bundleOff.activeTools.some((t) => WINDOWS_CONTROL_TOOL_NAMES.has(t.name))).toBe(false);
    expect(bundleOff.deferredTools.some((t) => WINDOWS_CONTROL_TOOL_NAMES.has(t.name))).toBe(false);

    const cfgOn = {
      ...createDefaultConfig(workspaceDir),
      windowsControlEnabled: true,
      windowsControlConfirmPower: false,
    };
    expect(safety.evaluateTool(cfgOn, 'windows_power_control', { action: 'sleep' }).decision).toBe('allow');
    expect(safety.evaluateTool(cfgOn, 'windows_browser_open', { youtubeQuery: 'Fireship latest' }).decision).toBe('allow');

    const cfgConfirm = { ...cfgOn, windowsControlConfirmPower: true };
    expect(safety.evaluateTool(cfgConfirm, 'windows_power_control', { action: 'sleep' }).decision).toBe('ask');
    expect(safety.evaluateTool(cfgConfirm, 'windows_power_control', { action: 'lock' }).decision).toBe('allow');

    const sleepBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: 'put my computer to sleep',
      numCtx: 8192,
      windowsControlEnabled: true,
    });
    expect(sleepBundle.activeTools.some((t) => t.name === 'windows_power_control')).toBe(true);

    const ytBundle = buildCompressedToolBundle({
      allTools: BUILTIN_TOOLS,
      userPrompt: "open Fireship's latest YouTube video in a brave browser tab",
      numCtx: 8192,
      windowsControlEnabled: true,
    });
    expect(ytBundle.activeTools.some((t) => t.name === 'windows_browser_open')).toBe(true);

    // 3. YouTube initial-data HTML extraction
    const sampleYtHtml =
      'var ytInitialData = {"videoRenderer":{"videoId":"dQw4w9WgXcQ","title":{"runs":[{"text":"JavaScript in 100 Seconds\\u0021"}]}}};';
    expect(parseYouTubeVideoFromHtml(sampleYtHtml)).toEqual({
      videoId: 'dQw4w9WgXcQ',
      title: 'JavaScript in 100 Seconds!',
    });
  });

  it('coordinates biological alternating tetrapod & metachronal spider gaits, feet-driven body tilt, Pixar 4-act streaming reactions, and typography defaults', () => {
    // 1. Alternating tetrapod splits legs diagonally (L0,R1,L2,R3 vs R0,L1,R2,L3) — NEVER 4-left / 4-right!
    expect(getTetrapodGroup(-1, 0)).toBe(0);
    expect(getTetrapodGroup(1, 0)).toBe(1);
    expect(getTetrapodGroup(-1, 1)).toBe(1);
    expect(getTetrapodGroup(1, 1)).toBe(0);
    expect(getTetrapodGroup(-1, 2)).toBe(0);
    expect(getTetrapodGroup(1, 2)).toBe(1);
    expect(getMetachronalRank(-1, 3)).toBe(0); // Back-left leads the ripple wave
    expect(getMetachronalRank(1, 0)).toBe(7); // Front-right finishes the wave

    // 2. Staggered metachronal creep gait lifts legs sequentially (max 2 airborne, never adjacent same-side!)
    const specs: GaitLegMeta[] = [
      { side: -1, index: 3, restFootX: -12, restFootY: 88 },
      { side: 1, index: 3, restFootX: 112, restFootY: 88 },
      { side: -1, index: 2, restFootX: 2, restFootY: 92 },
      { side: 1, index: 2, restFootX: 98, restFootY: 92 },
      { side: -1, index: 1, restFootX: 16, restFootY: 94 },
      { side: 1, index: 1, restFootX: 84, restFootY: 94 },
      { side: -1, index: 0, restFootX: 30, restFootY: 95 },
      { side: 1, index: 0, restFootX: 70, restFootY: 95 },
    ];
    const planted: LivePlantedFoot[] = specs.map((_, i) => ({
      wx: 100 + i * 5,
      wy: 300,
      startWx: 100 + i * 5,
      startWy: 300,
      targetWx: 100 + i * 5,
      targetWy: 300,
      stepProgress: 1,
      lastLiftAt: 0,
      jitterSeed: (i * 19 % 100) / 100,
    }));
    const lastAny = { value: 0 };
    // Shift all targets right by 14px -> creep mode should lift ONLY 1 leg at a time per stagger window!
    const targets = planted.map((pf) => ({ x: pf.wx + 14, y: pf.wy }));
    const res1 = stepAdaptiveSpiderGait({
      specs,
      planted,
      desiredWorldPoints: targets,
      speed: 42,
      dt: 0.016,
      now: 1000,
      downX: 0,
      downY: 1,
      rightX: 1,
      rightY: 0,
      lastAnyLiftAtRef: lastAny,
      stalking: true,
    });
    expect(res1.mode).toBe('creep');
    expect(res1.airborneCount).toBe(1);

    // 3. Feet-driven body suspension tilts organically when right feet sit lower than left feet
    const slopedLocal = specs.map((sp) => ({
      x: sp.restFootX,
      y: sp.side === 1 ? sp.restFootY + 12 : sp.restFootY - 4,
    }));
    const dyn = computeFeetDrivenBodyDynamics({
      specs,
      localTargets: slopedLocal,
      planted,
      now: 1000,
    });
    expect(dyn.slopeTiltDeg).toBeGreaterThan(4);

    // 4. Pixar 4-Act Story Director triggers immediate startled flee when streaming text expands into Otto!
    const director = new SpiderStoryDirector(1000);
    const fleeDir = director.tick({
      now: 3500,
      spiderX: 400,
      spiderY: 420,
      isStreaming: true,
      streamingBox: { left: 320, top: 380, right: 680, bottom: 440 },
      streamThreatClose: true,
      stableOldTextTarget: { x: 260, y: 210 },
      interestingTextTarget: { x: 260, y: 210 },
      highVoyageTarget: { x: 500, y: 160 },
      dividerTarget: null,
      cursorTarget: null,
      quietCorner: { x: 120, y: 760 },
      energy: 0.9,
    });
    expect(fleeDir.arc).toBe('stream_watcher');
    expect(fleeDir.emotion).toBe('startled');
    expect(fleeDir.triggerBeat).toBe('flee_stream');
    expect(fleeDir.moveTo).toEqual({ x: 260, y: 210 });

    // 5. Typography settings defaults
    const defCfg = createDefaultConfig(workspaceDir);
    expect(defCfg.uiFontFamily).toBe('inter');
    expect(defCfg.codeFontFamily).toBe('jetbrains');
    expect(defCfg.uiFontSize).toBe(14);

    // 6. AppStore Factory Reset wipes custom config, sessions, layout & subdirs back to clean defaults
    const resetDir = path.join(tmpDir, 'factory-reset-store');
    const resetStore = new AppStore(resetDir);
    resetStore.saveConfig({ ...resetStore.getConfig(), assistantName: 'CustomBot', uiFontSize: 18 });
    resetStore.saveSessions([
      { id: 's1', title: 'Old Chat', createdAt: 1, updatedAt: 1, model: 'qwen3.5:4b', messages: [] },
    ]);
    resetStore.saveLayout({ type: 'pane', id: 'single', tabs: ['chat'], activeTab: 'chat' });
    fs.mkdirSync(path.join(resetDir, 'playbooks'), { recursive: true });
    fs.writeFileSync(path.join(resetDir, 'playbooks', 'rule.json'), '{}', 'utf8');

    const resetRes = resetStore.factoryResetAllData();
    expect(resetRes.clearedEntries.length).toBeGreaterThanOrEqual(3);
    expect(resetRes.config.assistantName).toBe('Otto');
    expect(resetRes.config.uiFontSize).toBe(14);
    expect(resetRes.layout.type).toBe('split');
    const freshSessions = resetStore.getSessions();
    expect(freshSessions.some((s) => s.title === 'Old Chat')).toBe(false);
    expect(freshSessions.every((s) => s.messages.length === 0)).toBe(true);
    expect(fs.existsSync(path.join(resetDir, 'playbooks'))).toBe(false);
  });

  it('keeps the spider out of solid dividers unless a laser breach is open there', () => {
    const walls = [
      { x: 4, top: 44, bottom: 796, nx: 1 as const, isDivider: false },
      { x: 598, top: 80, bottom: 796, nx: -1 as const, isDivider: true },
      { x: 602, top: 80, bottom: 796, nx: 1 as const, isDivider: true },
    ];
    const dividers = extractSolidDividers(walls);
    expect(dividers).toEqual([{ x: 600, top: 80, bottom: 796 }]);

    // Walking across is stopped on the side it came from.
    const walk = resolveDividerPenetration({ x: 603, prevX: 586, y: 500, radius: 12, dividers });
    expect(walk.blocked).toBe(true);
    expect(walk.side).toBe(-1);
    expect(walk.x).toBe(588);

    // Tunnelling straight past in one big step is also stopped.
    const leap = resolveDividerPenetration({ x: 640, prevX: 560, y: 500, radius: 12, dividers });
    expect(leap.blocked).toBe(true);
    expect(leap.x).toBe(588);

    // A spider found sitting inside the divider is pushed out to its nearest side.
    const stuck = resolveDividerPenetration({ x: 604, prevX: 604, y: 500, radius: 12, dividers });
    expect(stuck.blocked).toBe(true);
    expect(stuck.x).toBe(612);

    // Above the divider's top edge it can walk over freely.
    expect(resolveDividerPenetration({ x: 603, prevX: 586, y: 60, radius: 12, dividers }).blocked).toBe(false);

    // An open laser breach at that height lets it through.
    const open = (divX: number, y: number) => divX === 600 && Math.abs(y - 500) < 20;
    const through = resolveDividerPenetration({ x: 603, prevX: 586, y: 505, radius: 12, dividers, isOpenAt: open });
    expect(through.blocked).toBe(false);
    expect(through.x).toBe(603);

    // Wall faces can only be grabbed from their own side.
    expect(isOnWallFaceSide(590, walls[1])).toBe(true);
    expect(isOnWallFaceSide(610, walls[1])).toBe(false);
    expect(isOnWallFaceSide(610, walls[2])).toBe(true);

    // Silk anchors never thread through a solid divider (far face counts as through; near face does not).
    expect(segmentCrossesSolidDivider(560, 500, 602, 420, dividers)).toBe(true);
    expect(segmentCrossesSolidDivider(560, 500, 598, 420, dividers)).toBe(false);
    expect(segmentCrossesSolidDivider(560, 500, 680, 420, dividers, open)).toBe(true);
  });
});
