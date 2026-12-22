import fs from 'node:fs';
import path from 'node:path';
import {
  asksPermissionToProceed,
  buildRelaunchNudge,
  isDirectBuildRequest,
  type LaunchState,
} from './promiseNudge';
import {
  buildFeatureTestNudge,
  buildObservedFailureNudge,
  untestedFeatures,
  type ActionKind,
  type FeatureCheck,
} from './featureChecks';
import { changedSince, checkWebPages, isCodeFile, isTestFile } from './finishChecks';
import { buildRequirementNudge, uncheckedRequirements } from './requirementCheck';
import { checkWebPagesRuntime } from './webRuntimeCheck';
import type { HorizonLedger } from './horizonLedger';

/**
 * Finish-Gate Pipeline for `AgentRunner`:
 * Evaluates all completion guards in priority order whenever the model emits no tool calls and
 * tries to conclude a turn (crashed app, uninspected GUI, unanswered Ottobot question, broken
 * web page static/runtime checks, unrun tests, unchecked requirements, observed failures, stale-code retest, untested
 * features, unasked permission prompts, unclosed running app, unresolved compiler diagnostics).
 * Extracted from `agentRunner.ts` so every gate is cleanly unit-testable in isolation.
 */
export interface FinishGateCounters {
  relaunchNudges: number;
  lookNudged: boolean;
  questionNudged: boolean;
  pageCheckNudges: number;
  testRunNudged: boolean;
  requirementsNudged: boolean;
  failureNudged: boolean;
  retestNudged: boolean;
  featureNudges: number;
  proceedNudged: boolean;
  closeNudged: boolean;
}

export function createFinishGateCounters(): FinishGateCounters {
  return {
    relaunchNudges: 0,
    lookNudged: false,
    questionNudged: false,
    pageCheckNudges: 0,
    testRunNudged: false,
    requirementsNudged: false,
    failureNudged: false,
    retestNudged: false,
    featureNudges: 0,
    proceedNudged: false,
    closeNudged: false,
  };
}

export interface FinishGateInput {
  counters: FinishGateCounters;
  step: number;
  maxSteps: number;
  budgetCap: number;
  stepModel: string;
  userPrompt: string;
  replyContent: string;
  hasTools: boolean;
  workspacePath: string;
  turnStartedAt: number;
  lastTestRunAt: number;
  /** When the model last ran a check it wrote itself this turn (0: never). */
  lastOwnCheckAt?: number;
  /** Setting: ask for a check of every requirement before finishing. */
  requirementCheckGate?: boolean;
  launchState: LaunchState;
  sawProgram: boolean;
  lookedAtProgram: boolean;
  openBotQuestion: string;
  failureSeen: string;
  failureEpoch: number;
  codeEpoch: number;
  epochAtLaunch: number;
  featureChecks: FeatureCheck[];
  sentKinds: Partial<Record<ActionKind, number>>;
  openProcessIds: string[];
  horizonLedger?: HorizonLedger;
  hadUnresolvedDiagError: boolean;
  editedAnyFile: boolean;
  readOnly?: boolean;
  checkRuntimePages?: (root: string, changed: string[]) => Promise<string[]>;
}

export type FinishGateDecision =
  | { action: 'allow' }
  | {
      action: 'nudge';
      reason: string;
      status: string;
      nudgePrompt: string;
      extraSteps: number;
      logWarn?: string;
      emitHorizonRsi?: boolean;
    };

export async function evaluateFinishGate(inp: FinishGateInput): Promise<FinishGateDecision> {
  const { counters: c, step, maxSteps, budgetCap, stepModel, userPrompt } = inp;

  if (inp.launchState === 'crashed' && c.relaunchNudges < 2 && step < maxSteps - 2) {
    c.relaunchNudges += 1;
    return {
      action: 'nudge',
      reason: 'crashed_relaunch',
      extraSteps: 1,
      logWarn: `${stepModel} tried to finish while its program was crashed — nudging (${c.relaunchNudges}/2)`,
      status: 'The program crashed last run — asking Otto to relaunch and check it...',
      nudgePrompt: buildRelaunchNudge(),
    };
  }

  if (
    inp.sawProgram &&
    !inp.lookedAtProgram &&
    !c.lookNudged &&
    step < maxSteps - 1 &&
    /\b(check|verify|confirm|test|looks? right|make sure|works?)\b/i.test(userPrompt)
  ) {
    c.lookNudged = true;
    return {
      action: 'nudge',
      reason: 'never_looked_at_program',
      extraSteps: 3,
      status: 'Otto has not looked at the program yet — asking it to check...',
      nudgePrompt:
        '[HARNESS] You were asked to check the program, but you never looked at it. Start it again if you closed it, call check_process with screenshot=true, test what was asked with interact_process, then close it with stop_process.',
    };
  }

  if (inp.openBotQuestion && !c.questionNudged) {
    c.questionNudged = true;
    return {
      action: 'nudge',
      reason: 'unanswered_ottobot_question',
      extraSteps: 4,
      logWarn: `${stepModel} tried to finish with an Ottobot question unanswered — nudging`,
      status: 'An Ottobot asked Otto a question — asking Otto to answer it...',
      nudgePrompt: `[HARNESS] ${inp.openBotQuestion} asked you a question and is waiting. You are the lead: answer it yourself now with send_agent_message (to its id), then call wait_for_ottobots and check the result. Do not just describe the answer.`,
    };
  }

  if (!inp.readOnly && inp.hasTools && (c.pageCheckNudges < 2 || !c.testRunNudged || !c.requirementsNudged) && step < budgetCap - 2 && inp.workspacePath) {
    const changed = changedSince(inp.workspacePath, inp.turnStartedAt);
    let pageIssues = c.pageCheckNudges < 2 ? checkWebPages(inp.workspacePath, changed) : [];
    if (pageIssues.length === 0 && c.pageCheckNudges < 2) {
      const runtimeCheck = inp.checkRuntimePages ?? checkWebPagesRuntime;
      pageIssues = await runtimeCheck(inp.workspacePath, changed);
    }
    if (pageIssues.length > 0) {
      c.pageCheckNudges += 1;
      return {
        action: 'nudge',
        reason: 'web_page_issues',
        extraSteps: 4,
        logWarn: `${stepModel} tried to finish with web page problems — nudging (${c.pageCheckNudges}/2): ${pageIssues[0]}`,
        status: `Otto's page check found ${pageIssues.length} problem(s) — asking Otto to fix them...`,
        nudgePrompt: `[HARNESS] Before you finish: Otto checked the web pages in this folder and found problems that stop them from working in a browser:\n${pageIssues.map((i) => `- ${i}`).join('\n')}\nFix them now, then finish. Do not report the page as working until they are fixed.`,
      };
    }

    const tests = changed.filter(isTestFile);
    const lastCodeChange = Math.max(
      0,
      ...changed.filter((f) => isCodeFile(f)).map((f) => {
        try {
          return fs.statSync(path.join(inp.workspacePath, f)).mtimeMs;
        } catch {
          return 0;
        }
      })
    );
    // The project's own tests count too, also when the model left those files alone.
    const hasTests = tests.length > 0 || (inp.requirementCheckGate && lastCodeChange > 0 && changedSince(inp.workspacePath, 0).some(isTestFile));
    if (!c.testRunNudged && hasTests && lastCodeChange > inp.lastTestRunAt) {
      c.testRunNudged = true;
      return {
        action: 'nudge',
        reason: 'tests_not_rerun',
        extraSteps: 3,
        logWarn: `${stepModel} tried to finish without running the tests after the last change — nudging`,
        status: 'The tests have not run since the last change — asking Otto to run them...',
        nudgePrompt: `[HARNESS] Before you finish: the code changed after the tests last ran${inp.lastTestRunAt ? '' : ' (they never ran this turn)'}. Run them now${tests.length ? ` (${tests.slice(0, 3).join(', ')})` : ''} and fix any failure, then report the real result.`,
      };
    }

    // One round at most, and only with room left to act on it.
    if (inp.requirementCheckGate && inp.editedAnyFile && !inp.sawProgram && !c.requirementsNudged && step < budgetCap - 8) {
      const open = uncheckedRequirements({
        prompt: userPrompt,
        changed,
        lastCodeChange,
        lastTestRunAt: inp.lastTestRunAt,
        lastOwnCheckAt: inp.lastOwnCheckAt ?? 0,
      });
      if (open.length > 0) {
        c.requirementsNudged = true;
        return {
          action: 'nudge',
          reason: 'unchecked_requirements',
          extraSteps: 6,
          logWarn: `${stepModel} tried to finish without checking ${open.length} requirement(s) itself — nudging`,
          status: 'Asking Otto to check everything you asked for...',
          nudgePrompt: buildRequirementNudge(open),
        };
      }
    }
  }

  if (inp.failureSeen && inp.failureEpoch === inp.codeEpoch && !c.failureNudged && step < budgetCap - 2) {
    c.failureNudged = true;
    return {
      action: 'nudge',
      reason: 'observed_failure_unfixed',
      extraSteps: 5,
      logWarn: `${stepModel} tried to finish after seeing a feature fail — nudging: ${inp.failureSeen}`,
      status: 'Otto saw a feature fail while testing — asking it to fix it...',
      nudgePrompt: buildObservedFailureNudge(inp.failureSeen),
    };
  }

  if (
    inp.sawProgram &&
    inp.epochAtLaunch !== -1 &&
    inp.codeEpoch !== inp.epochAtLaunch &&
    !c.retestNudged &&
    step < budgetCap - 2
  ) {
    c.retestNudged = true;
    return {
      action: 'nudge',
      reason: 'code_changed_after_launch',
      extraSteps: 6,
      logWarn: `${stepModel} tried to finish with code changed after its last run — nudging to relaunch`,
      status: 'The code changed after the last test run — asking Otto to run it again...',
      nudgePrompt:
        '[HARNESS] You changed the code after the last time you started the program, so the version you are describing has never run. Stop the old one, start it again, and test the features you changed with interact_process before you finish. Report only what you saw in this new run.',
    };
  }

  if (inp.sawProgram && inp.featureChecks.length > 0 && c.featureNudges < 3 && step < budgetCap - 2) {
    const missing = untestedFeatures(inp.featureChecks, inp.sentKinds);
    if (missing.length > 0) {
      c.featureNudges += 1;
      return {
        action: 'nudge',
        reason: 'untested_features',
        extraSteps: Math.min(6, 2 + missing.length),
        logWarn: `${stepModel} tried to finish with ${missing.length} requested feature(s) untested — nudging (${c.featureNudges}/3)`,
        status: `${missing.length} requested feature(s) not tested yet — asking Otto to test them...`,
        nudgePrompt: buildFeatureTestNudge(missing, inp.openProcessIds.length > 0),
      };
    }
  }

  if (
    !inp.readOnly &&
    !c.proceedNudged &&
    inp.hasTools &&
    step < maxSteps - 1 &&
    asksPermissionToProceed(inp.replyContent) &&
    isDirectBuildRequest(userPrompt)
  ) {
    c.proceedNudged = true;
    return {
      action: 'nudge',
      reason: 'asked_permission_to_proceed',
      extraSteps: 1,
      status: 'Otto asked to go ahead with what was already asked — continuing...',
      nudgePrompt:
        '[HARNESS] Yes: the user already asked you to do this, so do not ask for permission. Carry out the plan now with tool calls.',
    };
  }

  if (
    !c.closeNudged &&
    step < maxSteps - 1 &&
    /\b(close|stop|quit|shut)\b/i.test(userPrompt) &&
    inp.openProcessIds.length > 0
  ) {
    c.closeNudged = true;
    return {
      action: 'nudge',
      reason: 'program_still_open',
      extraSteps: 1,
      status: 'The program is still open — asking Otto to close it...',
      nudgePrompt: `[HARNESS] You were asked to close the program when done, but ${inp.openProcessIds.join(', ')} is still running. Call stop_process for it now, then give your final answer (do not claim it was closed before it is).`,
    };
  }

  const horizonNudge = inp.readOnly
    ? null
    : inp.horizonLedger?.getContinuationNudgeIfIncomplete({
        step,
        maxSteps,
        hadUnresolvedDiagError: inp.hadUnresolvedDiagError,
        editedAnyFile: inp.editedAnyFile,
      });
  if (horizonNudge) {
    return {
      action: 'nudge',
      reason: 'unresolved_diagnostics',
      extraSteps: 0,
      status: 'Unresolved errors remain — nudging Otto to finish fixing...',
      nudgePrompt: horizonNudge,
      emitHorizonRsi: true,
    };
  }

  return { action: 'allow' };
}
