/**
 * Structured parser for Otto's computer-use & desktop process tool outputs
 * (`interact_process`, `check_process`, `start_process`, `stop_process`, `take_screenshot`).
 *
 * Turns raw text reports (step counts, partial-stop reasons, numbered UIA controls,
 * dialog alerts, JS page errors, and screenshot dimensions) into crisp UI badges
 * and inspectable cards inside `AgentWorkChain.tsx`.
 */

export interface ParsedControl {
  num: number;
  role: string;
  name: string;
  value?: string;
  states: string[];
}

export interface ComputerUseBadge {
  text: string;
  tone: 'emerald' | 'amber' | 'rose' | 'cyan';
}

export interface ComputerUseSummary {
  kind: 'interact' | 'process' | 'screenshot';
  outcome: 'ok' | 'partial' | 'blocked' | 'info';
  windowTitle?: string;
  stepsDone?: number;
  stepsTotal?: number;
  stopReason?: string;
  notDone: string[];
  postedInBackground?: boolean;
  newWindowOpened?: string;
  skippedActions?: string;
  processLine?: string;
  processExited?: boolean;
  processExitCode?: number;
  processCommand?: string;
  processOutput?: string;
  pageError?: string;
  screenshotInfo?: string;
  screenshotDimensions?: string;
  screenshotUnchanged?: boolean;
  controlsTitle?: string;
  controls: ParsedControl[];
  texts: { num: number; text: string }[];
  pageTexts: string[];
  moreControlsCount?: number;
  badge?: ComputerUseBadge;
}

const COMPUTER_USE_TOOLS = new Set([
  'interact_process',
  'check_process',
  'start_process',
  'stop_process',
  'take_screenshot',
]);

export function isComputerUseTool(name: string): boolean {
  return COMPUTER_USE_TOOLS.has(name);
}

/** Parse a single numbered control line emitted by `describeControls` (`#1 text box "Note" = "old" (focused)`). */
function parseControlLine(line: string): ParsedControl | null {
  const m = /^#(\d+)\s+([a-z][a-z ]*?)\s+(?:"([^"]*)"|(without a name at \d+ \d+))(?:\s*=\s*"([^"]*)")?(?:\s+\(([^)]+)\))?\s*$/.exec(
    line.trim()
  );
  if (!m) return null;
  const num = Number(m[1]);
  const role = m[2].trim();
  const name = m[3] !== undefined ? m[3] : m[4] || '';
  const value = m[5];
  const states = m[6]
    ? m[6]
        .replace(/out of view,\s*scrolled to when clicked/gi, 'out of view')
        .split(/,\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  return { num, role, name, ...(value !== undefined ? { value } : {}), states };
}

/** Parse `Texts: #41 "Otto", #42 "Search"` into numbered text entries. */
function parseTextsLine(line: string): { num: number; text: string }[] {
  const out: { num: number; text: string }[] = [];
  const re = /#(\d+)\s+"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push({ num: Number(m[1]), text: m[2] });
  }
  return out;
}

/** Parse `Other text on the page: "Clicks: 0", "Ready"` into plain strings. */
function parsePageTextLine(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push(m[1]);
  }
  return out;
}

/** Parse a comma-separated list of quoted step descriptions from `NOT done: "click #2", "type hi".` */
function parseNotDoneLine(line: string): string[] {
  const body = line.replace(/^NOT done:\s*/i, '').replace(/\.\s*Look at the screenshot.*$/i, '').trim();
  const quoted: string[] = [];
  const re = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) quoted.push(m[1]);
  const more = /and (\d+ more)$/i.exec(body);
  if (more) quoted.push(`+${more[1]}`);
  return quoted.length > 0 ? quoted : body ? [body] : [];
}

/**
 * Parse raw tool output from computer-use / managed-process tools into a structured summary.
 * Returns `null` if the tool is not a computer-use tool or if `result` is empty.
 */
export function parseComputerUseResult(name: string, result: string | undefined): ComputerUseSummary | null {
  if (!isComputerUseTool(name)) return null;
  const raw = (result || '').trim();
  if (!raw) return null;

  const kind: ComputerUseSummary['kind'] =
    name === 'interact_process' ? 'interact' : name === 'take_screenshot' ? 'screenshot' : 'process';

  const summary: ComputerUseSummary = {
    kind,
    outcome: 'info',
    notDone: [],
    controls: [],
    texts: [],
    pageTexts: [],
  };

  const lines = raw.split(/\r?\n/);
  let inControls = false;
  let inOutput = false;
  const outputLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Stop collecting stdout/stderr once a known structured section begins
    if (
      inOutput &&
      (/^(Controls in "|The page's JavaScript failed:|Screenshot |Captured |\(No window screenshot|Nothing changed on screen|Compare the screenshot|A new window opened:)/.test(
        trimmed
      ) ||
        /^data:image\//i.test(trimmed))
    ) {
      inOutput = false;
    }

    if (inOutput) {
      outputLines.push(line);
      continue;
    }

    if (!trimmed) continue;

    // 1. interact_process headline outcomes
    const partial = /^Sent (\d+) of (\d+) action\(s\) to "([^"]*)", then stopped:\s*(.+?)\.?$/.exec(trimmed);
    if (partial) {
      summary.outcome = 'partial';
      summary.stepsDone = Number(partial[1]);
      summary.stepsTotal = Number(partial[2]);
      summary.windowTitle = partial[3];
      summary.stopReason = partial[4].trim();
      continue;
    }

    const fullSent = /^Sent (\d+) action\(s\) to "([^"]*)"\.?$/.exec(trimmed);
    if (fullSent) {
      summary.outcome = 'ok';
      summary.stepsDone = Number(fullSent[1]);
      summary.stepsTotal = Number(fullSent[1]);
      summary.windowTitle = fullSent[2];
      continue;
    }

    const nothingSent = /^Nothing was sent:\s*(.+)$/.exec(trimmed);
    if (nothingSent) {
      summary.outcome = 'blocked';
      summary.stopReason = nothingSent[1].trim();
      continue;
    }

    const inputFailed = /^Input failed:\s*(.+?)(?:\s*Take a new screenshot.*)?$/.exec(trimmed);
    if (inputFailed) {
      summary.outcome = 'blocked';
      summary.stopReason = inputFailed[1].trim();
      continue;
    }

    const notStarted = /^\[Otto did not start this\]\s*(.+)$/.exec(trimmed);
    if (notStarted) {
      summary.outcome = 'blocked';
      summary.stopReason = notStarted[1].trim();
      continue;
    }

    if (/^(No usable actions\.|No window was found to send input|No process "|There is no screen |Unable to capture the screen|Screenshots need the Otto app window)/.test(trimmed)) {
      if (summary.outcome === 'info') summary.outcome = 'blocked';
      if (!summary.stopReason) summary.stopReason = trimmed;
      continue;
    }

    if (/^NOT done:/i.test(trimmed)) {
      summary.notDone.push(...parseNotDoneLine(trimmed));
      continue;
    }

    if (/input was posted to it in the background/i.test(trimmed)) {
      summary.postedInBackground = true;
      continue;
    }

    const openedWin = /^A new window opened:\s*"([^"]*)"/.exec(trimmed);
    if (openedWin) {
      summary.newWindowOpened = openedWin[1];
      if (!summary.windowTitle) summary.windowTitle = openedWin[1];
      continue;
    }

    const skipped = /^Skipped:\s*(.+)$/.exec(trimmed);
    if (skipped) {
      summary.skippedActions = skipped[1].trim();
      continue;
    }

    // 2. Process state & output
    const procHead = /^Process\s+(\S+)\s+\(pid\s+([^)]+)\):\s*(.+)$/.exec(trimmed);
    if (procHead) {
      summary.processLine = trimmed;
      const exitMatch = /EXITED with code\s+(-?\d+)/i.exec(procHead[3]);
      if (exitMatch) {
        summary.processExited = true;
        summary.processExitCode = Number(exitMatch[1]);
        if (summary.outcome === 'info') {
          summary.outcome = summary.processExitCode === 0 ? 'ok' : 'blocked';
        }
      } else if (summary.outcome === 'info') {
        summary.outcome = 'ok';
      }
      continue;
    }

    const cmdLine = /^Command:\s*(.+)$/.exec(trimmed);
    if (cmdLine) {
      summary.processCommand = cmdLine[1].trim();
      continue;
    }

    const openWin = /^Open windows:\s*"([^"]*)"/.exec(trimmed);
    if (openWin && !summary.windowTitle) {
      summary.windowTitle = openWin[1];
      continue;
    }

    if (/^Output \(last lines\):$/i.test(trimmed)) {
      inOutput = true;
      continue;
    }

    const pageErr = /^The page's JavaScript failed:\s*(.+?)(?:\.\s*Code after that error.*)?$/.exec(trimmed);
    if (pageErr) {
      summary.pageError = pageErr[1].trim();
      if (summary.outcome === 'ok' || summary.outcome === 'info') summary.outcome = 'partial';
      continue;
    }

    // 3. Screenshot info
    const captured = /^Captured\s+(.+?)(?:,\s*(\d+x\d+)\s*pixels)?(?:,\s*attached as an image\.?)?$/i.exec(trimmed);
    if (captured) {
      summary.screenshotInfo = trimmed;
      if (captured[2]) summary.screenshotDimensions = captured[2].replace('x', '×');
      if (summary.outcome === 'info') summary.outcome = 'ok';
      continue;
    }

    if (/Nothing changed on screen/i.test(trimmed)) {
      summary.screenshotUnchanged = true;
      summary.screenshotInfo = summary.screenshotInfo || trimmed;
      continue;
    }

    const winShot = /(\d+x\d+)\s*(?:px|pixels)/i.exec(trimmed);
    if (winShot && /screenshot|captured|attached/i.test(trimmed)) {
      summary.screenshotDimensions = winShot[1].replace('x', '×');
      summary.screenshotInfo = trimmed;
      continue;
    }

    // 4. UI Automation numbered controls section
    const ctrlHead = /^Controls in "([^"]*)"/.exec(trimmed);
    if (ctrlHead) {
      inControls = true;
      summary.controlsTitle = ctrlHead[1];
      if (!summary.windowTitle) summary.windowTitle = ctrlHead[1];
      continue;
    }

    if (inControls) {
      if (trimmed.startsWith('Texts:')) {
        summary.texts.push(...parseTextsLine(trimmed.slice(6)));
        continue;
      }
      if (trimmed.startsWith('Other text on the page:')) {
        summary.pageTexts.push(...parsePageTextLine(trimmed.slice('Other text on the page:'.length)));
        continue;
      }
      const moreM = /^\((\d+) more not listed\)$/.exec(trimmed);
      if (moreM) {
        summary.moreControlsCount = Number(moreM[1]);
        inControls = false;
        continue;
      }
      const parsedCtrl = parseControlLine(trimmed);
      if (parsedCtrl) {
        summary.controls.push(parsedCtrl);
        continue;
      }
      // Left the controls block
      inControls = false;
    }

    // stop_process summary
    if (name === 'stop_process' && /^Stopped\s+/i.test(trimmed) && summary.outcome === 'info') {
      summary.outcome = 'ok';
    }
  }

  if (outputLines.length > 0) {
    summary.processOutput = outputLines.join('\n').trim();
  }

  // Compute the single compact badge for the collapsed ToolStep row
  if (kind === 'interact') {
    if (summary.outcome === 'partial' && summary.stepsDone !== undefined && summary.stepsTotal !== undefined) {
      summary.badge = { text: `${summary.stepsDone}/${summary.stepsTotal} · stopped`, tone: 'amber' };
    } else if (summary.outcome === 'blocked') {
      summary.badge = { text: 'not sent', tone: 'rose' };
    } else if (summary.stepsDone !== undefined && summary.stepsTotal !== undefined) {
      summary.badge = {
        text: `${summary.stepsDone}/${summary.stepsTotal} ${summary.stepsTotal === 1 ? 'step' : 'steps'}`,
        tone: 'emerald',
      };
    }
  } else if (kind === 'screenshot') {
    if (summary.outcome === 'blocked') {
      summary.badge = { text: 'failed', tone: 'rose' };
    } else if (summary.screenshotDimensions) {
      summary.badge = { text: summary.screenshotDimensions, tone: 'cyan' };
    } else if (summary.outcome === 'ok') {
      summary.badge = { text: 'captured', tone: 'cyan' };
    }
  } else {
    const ctrlCount = summary.controls.length + summary.texts.length;
    if (summary.outcome === 'blocked') {
      summary.badge = {
        text: summary.processExitCode !== undefined ? `exit ${summary.processExitCode}` : 'blocked',
        tone: 'rose',
      };
    } else if (summary.pageError) {
      summary.badge = { text: 'JS error', tone: 'amber' };
    } else if (ctrlCount > 0) {
      summary.badge = { text: `${ctrlCount} controls`, tone: 'cyan' };
    } else if (summary.processExited) {
      summary.badge = {
        text: `exit ${summary.processExitCode ?? 0}`,
        tone: summary.processExitCode === 0 ? 'emerald' : 'rose',
      };
    } else if (summary.processLine) {
      summary.badge = { text: 'running', tone: 'emerald' };
    }
  }

  // Only return a structured card if we recognized meaningful structured data
  const hasStructured =
    Boolean(summary.badge) ||
    summary.controls.length > 0 ||
    summary.texts.length > 0 ||
    summary.pageTexts.length > 0 ||
    Boolean(summary.stopReason) ||
    Boolean(summary.newWindowOpened) ||
    Boolean(summary.screenshotInfo) ||
    Boolean(summary.processLine);

  return hasStructured ? summary : null;
}
