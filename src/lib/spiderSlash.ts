import type { SpiderActionStep } from '../../shared/types';

/**
 * Parse a `/spider ...` slash command into a 1-to-8 step choreography sequence.
 * Supports single moves (`/spider tazer`, `/spider backflip`), preset combos (`/spider show`),
 * or comma-chained custom routines (`/spider swing, breach, tazer, backflip, happy`).
 */
export function parseSpiderSlashCommand(rawInput: string): SpiderActionStep[] | null {
  const m = rawInput.trim().match(/^\/spider(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  const arg = (m[1] || 'show').trim();
  const lower = arg.toLowerCase();

  if (lower === 'show' || lower === 'combo' || lower === 'demo') {
    return [
      { action: 'backflip', caption: 'Showtime!', pauseAfterMs: 320 },
      { action: 'tazer_laser', durationMs: 2200, caption: 'Chain-lightning test!', pauseAfterMs: 300 },
      { action: 'breach_divider', caption: 'Breaching divider!', pauseAfterMs: 350 },
      { action: 'groom', durationMs: 1800, emotion: 'happy', caption: 'All clean ^ ^' },
    ];
  }

  const tokens = arg
    .split(/[,;>|]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

  const steps: SpiderActionStep[] = [];
  for (const tok of tokens) {
    const t = tok.toLowerCase();
    if (/^(tazer|taser|zap|shock|lightning|electrocute)\b/.test(t)) {
      const target = tok.replace(/^\S+\s*/, '').trim() || undefined;
      steps.push({ action: 'tazer_laser', target, durationMs: 2400, caption: 'High-voltage arc!' });
    } else if (/^(laser|fire|flame|burn)\b/.test(t)) {
      const target = tok.replace(/^\S+\s*/, '').trim() || undefined;
      steps.push({ action: 'fire_laser', target, durationMs: 2400 });
    } else if (/^(tunnel|dig|burrow|excavate)\b/.test(t)) {
      const target = tok.replace(/^\S+\s*/, '').trim() || undefined;
      steps.push({ action: 'tunnel', target, caption: 'Tunneling underground!' });
    } else if (/^(breach|hole|divider)\b/.test(t)) {
      steps.push({ action: 'breach_divider', caption: 'Breaching divider!' });
    } else if (/^(outer|escape|wall)\b/.test(t)) {
      steps.push({ action: 'probe_outer_wall', caption: 'Testing outer hull...' });
    } else if (/^(swing|web)\b/.test(t)) {
      const dir = /\bleft\b/.test(t) ? 'left' : /\bright\b/.test(t) ? 'right' : undefined;
      steps.push({ action: 'web_swing', direction: dir });
    } else if (/^(drones?|swarm|strafe|airstrike|kamikaze)\b/.test(t)) {
      const target = tok.replace(/^\S+\s*/, '').trim() || undefined;
      steps.push({ action: 'deploy_drones', target, caption: 'Drones out!' });
    } else if (/^(jetpack|jet|boost|fly)\b/.test(t)) {
      steps.push({ action: 'jetpack', caption: 'Need fuel. Five letters!' });
    } else if (/^(pull|tug|drag)\b/.test(t)) {
      steps.push({ action: 'web_pull', caption: 'Heave!' });
    } else if (/^(yank|rip)\b/.test(t)) {
      steps.push({ action: 'web_yank' });
    } else if (/^(backflip|flip)\b/.test(t)) {
      steps.push({ action: 'backflip' });
    } else if (/^(roll|tuck|ball|sphere)\b/.test(t)) {
      steps.push({ action: 'tuck_roll', caption: 'Sphere roll!' });
    } else if (/^(hop|jump)\b/.test(t)) {
      steps.push({ action: 'hop' });
    } else if (/^(groom|wipe|clean)\b/.test(t)) {
      steps.push({ action: 'groom', durationMs: 2100 });
    } else if (/^(desk|laptop|computer)\b/.test(t)) {
      steps.push({ action: 'spawn_desk', durationMs: 4800 });
    } else if (/^(climb)\b/.test(t)) {
      steps.push({ action: 'climb_wall' });
    } else if (/^(ceiling)\b/.test(t)) {
      steps.push({ action: 'ceiling_prowl' });
    } else if (/^(sleep|nap)\b/.test(t)) {
      steps.push({ action: 'sleep' });
    } else if (/^(wake)\b/.test(t)) {
      steps.push({ action: 'wake' });
    } else if (/^(happy|curious|startled|focused|smug)\b/.test(t)) {
      const emo = t.split(/\s+/)[0] as SpiderActionStep['emotion'];
      steps.push({ action: 'express', emotion: emo, durationMs: 2400 });
    } else if (/^(inspect|look|scan|find)\b/.test(t)) {
      const target = tok.replace(/^\S+\s*/, '').trim() || 'code';
      steps.push({ action: 'inspect_text', target, caption: `Scanning ${target.slice(0, 24)}` });
    } else if (/^(move|go)\b/.test(t)) {
      const target = tok.replace(/^\S+\s*/, '').trim() || 'center';
      steps.push({ action: 'move_to', target });
    } else {
      steps.push({ action: 'inspect_text', target: tok, caption: `Checking ${tok.slice(0, 24)}` });
    }
  }

  return steps.length > 0 ? steps : [{ action: 'backflip' }];
}
