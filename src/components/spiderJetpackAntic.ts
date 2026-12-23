/**
 * Otto's jetpack: he roams the window eating a letter here and a letter there. Five letters fill the
 * tank, and a full tank is one flight at the user's cursor, legs out, to grab it and hang on.
 *
 * The rules and physics are in lib/spiderJetpack. This file runs them on the live spider. Like every
 * antic it only draws: an eaten letter is covered up and grows back, the page's text never changes,
 * and the real cursor is only ever read.
 */

import type { SpiderEmotion } from '../../shared/types';
import { CURSOR_SHAPES, cursorShapeFor, type CursorShapeName } from '../lib/cursorShape';
import { solidBackgroundAt } from '../lib/solidBackground';
import {
  LETTERS_PER_BOOST,
  LETTER_GAP_MIN,
  createFlight,
  createRide,
  farEnough,
  flightFuel,
  isCoughing,
  isEdible,
  legsHolding,
  letterSpots,
  rideMood,
  ridingLegs,
  splayedLegs,
  stepFlight,
  stepRide,
  throwVelocity,
  type Flight,
  type FootPose,
  type Ride,
  type RideMood,
  type Vec,
} from '../lib/spiderJetpack';
import { clampXToPlatform } from '../lib/spiderSurface';
import type { AnticsHost, AnticsPhys, AnticsPlatform } from './spiderAnticsController';
import { drawJetpack, drawLetterGap, drawMorsel, drawTankLetters, type GlyphArt } from './spiderJetpackDraw';

/** A letter as the page shows it. */
export interface LetterHit {
  glyph: string;
  rect: { left: number; top: number; right: number; bottom: number };
  font: string;
  textColor: string;
}

export interface JetPointer {
  x: number;
  y: number;
  movedAt: number;
  /** False once the cursor has left the window. */
  inside: boolean;
  /** A mouse button is held (selecting, dragging). */
  down: boolean;
}

/** What the antics controller lends the jetpack. */
export interface JetFx {
  spawn(x: number, y: number, vx: number, vy: number, life: number, size: number, kind: 'hot' | 'blue' | 'foam' | 'ember'): void;
  burst(x: number, y: number, n: number, kind: 'hot' | 'blue' | 'foam' | 'ember', speed: number, up?: number): void;
  /** Web-zip onto a text line. */
  zipTo(x: number, line: AnticsPlatform): void;
}

interface Eaten extends Vec {
  glyph: string;
}

interface Gap {
  hit: LetterHit;
  background: string;
  age: number;
  checkIn: number;
}

interface Snack {
  phase: 'travel' | 'walk' | 'eat';
  t: number;
  hit: LetterHit;
  line: AnticsPlatform;
  /** Which side of him the letter is on. */
  side: -1 | 1;
  bites: number;
  /** Snapped at the letter and missed (once at most). */
  fumbled: boolean;
  picked: boolean;
  swallowed: boolean;
}

export interface JetState {
  t: number;
  /** The tank: the letters eaten since the last flight, oldest first. */
  eaten: Eaten[];
  gaps: Gap[];
  snack: Snack | null;
  /** Seconds spent warming up the jets, or null. */
  ignite: number | null;
  flight: Flight | null;
  ride: Ride | null;
  /** `/spider jetpack`: eat one letter after another and go, instead of a letter now and then. */
  eager: boolean;
  eagerT: number;
  misses: number;
  lookAt: Vec | null;
  thrust: number;
  /** How far the pack is unfolded, 0..1. It folds away when he isn't using it. */
  show: number;
  showUntil: number;
  lastSnackAt: number;
  lastRideAt: number;
  lastCursorAt: number;
  goneFor: number;
  mood: RideMood | null;
  moodAt: number;
  /** Which picture the cursor is showing, and when we last looked. */
  shape: CursorShapeName;
  shapeAt: number;
}

/** After a flight he leaves the letters alone for a while. */
const REST_MS = 240_000;
const EAGER_GIVE_UP_S = 90;

export function createJet(now: number): JetState {
  return {
    t: 0,
    eaten: [],
    gaps: [],
    snack: null,
    ignite: null,
    flight: null,
    ride: null,
    eager: false,
    eagerT: 0,
    misses: 0,
    lookAt: null,
    thrust: 0,
    show: 0,
    showUntil: 0,
    lastSnackAt: now,
    lastRideAt: now - REST_MS,
    lastCursorAt: 0,
    goneFor: 0,
    mood: null,
    moodAt: 0,
    shape: 'arrow',
    shapeAt: 0,
  };
}

/** In the air or on the cursor: over the top of dividers and panels, and click-through. */
export function jetAirborne(j: JetState): boolean {
  return !!j.flight || !!j.ride;
}

/** The jetpack is telling the spider what to do. */
export function jetActive(j: JetState): boolean {
  return jetAirborne(j) || !!j.snack || j.ignite !== null || j.eager;
}

/** Something of the jetpack is on screen. */
export function jetVisible(j: JetState): boolean {
  return jetActive(j) || j.gaps.length > 0 || j.show > 0;
}

/** Stop what he is doing. The letters already in the tank stay there. */
export function cancelJet(j: JetState): void {
  j.snack = null;
  j.ignite = null;
  j.flight = null;
  j.ride = null;
  j.eager = false;
  j.lookAt = null;
  j.mood = null;
}

/** Work is waiting: he finishes the ride shortly. */
export function wrapUpRide(j: JetState): void {
  if (j.ride) j.ride.stay = Math.min(j.ride.stay, j.ride.t + 1.5);
}

/** `/spider jetpack`: fill the tank now, then fly. */
export function startJetRun(j: JetState): void {
  if (jetAirborne(j)) return;
  j.eager = true;
  j.eagerT = 0;
  j.misses = 0;
}

/** Dev: skip the letters. */
export function fillTank(j: JetState): void {
  j.eaten = [...'otto!'].map((glyph) => ({ x: -999, y: -999, glyph }));
}

/** A turn at deciding what to do next: maybe a letter, or the flight if the tank is full. */
export function pickJet(j: JetState, host: AnticsHost, ptr: JetPointer, fx: JetFx, now: number): boolean {
  if (host.p.surface !== 'floor') return false;
  if (j.eaten.length >= LETTERS_PER_BOOST) {
    if (!cursorIsUp(ptr, now) || Math.random() > 0.5) return false;
    ignite(j, host);
    return true;
  }
  if (now - j.lastRideAt < REST_MS || now - j.lastSnackAt < 5000 || Math.random() > 0.3) return false;
  return startSnack(j, host, fx);
}

/** The user is around, and isn't in the middle of dragging or selecting. */
function cursorIsUp(ptr: JetPointer, now: number): boolean {
  return ptr.inside && !ptr.down && now - ptr.movedAt < 45_000;
}

// ------------------------------------------------------------------------------------------------
// Eating
// ------------------------------------------------------------------------------------------------

function middleOf(hit: LetterHit): Vec {
  return { x: (hit.rect.left + hit.rect.right) / 2, y: (hit.rect.top + hit.rect.bottom) / 2 };
}

/** Letters people are typing, or need to read to press the right button, are off the menu. */
function offLimits(at: Vec): boolean {
  const el = document.elementFromPoint(at.x, at.y);
  return !el || !!el.closest('input, textarea, [contenteditable="true"], button, [role="dialog"], [data-spider-ui="true"]');
}

function letterAt(j: JetState, host: AnticsHost, x: number, y: number): LetterHit | null {
  const hit = host.charAt?.(x, y);
  if (!hit || !isEdible(hit.glyph)) return null;
  const at = middleOf(hit);
  if (offLimits(at)) return null;
  if (j.gaps.some((g) => Math.abs(middleOf(g.hit).x - at.x) < 3 && Math.abs(middleOf(g.hit).y - at.y) < 5)) return null;
  return hit;
}

function startSnack(j: JetState, host: AnticsHost, fx: JetFx): boolean {
  const p = host.p;
  const lines = host
    .platforms()
    .filter((l) => l.kind === 'text' && l.top > host.ceilingY + 30 && l.bottom < window.innerHeight - 6);
  for (const spot of letterSpots(lines, { x: p.x, y: p.y }, j.eaten, Math.random)) {
    const hit = letterAt(j, host, spot.x, spot.y);
    if (!hit) continue;
    const at = middleOf(hit);
    if (!farEnough(at.x, at.y, j.eaten, LETTER_GAP_MIN)) continue;
    const side = at.x >= p.x ? 1 : -1;
    const walk = spot.line === p.currentPlatform && Math.abs(at.x - p.x) < 260;
    j.snack = { phase: walk ? 'walk' : 'travel', t: 0, hit, line: spot.line, side, bites: 0, fumbled: false, picked: false, swallowed: false };
    if (walk) p.targetX = standBeside(j.snack);
    else fx.zipTo(standBeside(j.snack), spot.line);
    host.emote('curious', 1200);
    return true;
  }
  return false;
}

/** He stands just short of the letter, on its line. */
function standBeside(s: Snack): number {
  return clampXToPlatform(middleOf(s.hit).x - s.side * 10, s.line, 7);
}

const EAT = { grab: 0.3, lifted: 0.62, bites: [0.85, 1.12, 1.39], gulp: 1.6, done: 1.95 };

function stepSnack(j: JetState, host: AnticsHost, fx: JetFx, moving: boolean, dt: number, now: number): void {
  const s = j.snack!;
  const p = host.p;
  s.t += dt;
  const at = middleOf(s.hit);
  j.lookAt = at;
  p.lastActivityAt = Date.now();
  p.nextDecisionAt = Date.now() + 1500;
  p.curiousUntil = 0;

  if (s.phase === 'travel') {
    if (moving) return;
    // The zip is over. Did it land where the letter is?
    if (p.surface === 'floor' && Math.abs(p.x - at.x) < 60) nextPhase(s, 'walk');
    else j.snack = null;
    return;
  }

  if (p.surface !== 'floor') {
    // The line scrolled away from under him.
    j.snack = null;
    return;
  }

  if (s.phase === 'walk') {
    if (p.currentPlatform) s.line = p.currentPlatform;
    p.targetX = standBeside(s);
    p.targetY = p.y;
    if (Math.abs(p.x - p.targetX) > 11) {
      if (s.t > 9) j.snack = null;
      return;
    }
    // Text can have moved while he was on his way, so look again before biting.
    const hit = letterAt(j, host, at.x, at.y);
    if (!hit) {
      j.snack = null;
      return;
    }
    s.hit = hit;
    nextPhase(s, 'eat');
    host.emote('focused', 700);
    return;
  }

  if (!s.picked && s.t >= EAT.grab) {
    if (!s.fumbled && Math.random() < 0.28) {
      // Missed it. Shakes his head and tries again.
      s.fumbled = true;
      s.t = -0.35;
      p.vx = 0;
      host.crouch(90);
      host.emote('startled', 420);
      fx.burst(at.x, at.y - 4, 3, 'hot', 60, 45);
      return;
    }
    s.picked = true;
    host.emote('focused', 700);
    j.gaps.push({ hit: s.hit, background: solidBackgroundAt(at.x, at.y), age: 0, checkIn: 0.4 });
    fx.burst(at.x, at.y, 5, 'hot', 70, 40);
  }
  if (s.bites < EAT.bites.length && s.t >= EAT.bites[s.bites]) {
    s.bites++;
    const m = morselAt(s, p);
    fx.burst(m.x, m.y, 5, 'blue', 65, 25);
    host.crouch(70);
    host.emote('happy', 900);
  }
  if (!s.swallowed && s.t >= EAT.gulp) {
    s.swallowed = true;
    j.eaten.push({ x: at.x, y: at.y, glyph: s.hit.glyph });
    j.lastSnackAt = now;
    j.showUntil = now + 3200;
    fx.burst(p.x, p.y - 8, 7, 'blue', 90, 50);
    if (j.eaten.length >= LETTERS_PER_BOOST) host.emote('smug', 2400);
  }
  if (s.t >= EAT.done) j.snack = null;
}

function nextPhase(s: Snack, phase: Snack['phase']): void {
  s.phase = phase;
  s.t = 0;
}

/** Where the letter is while he eats it: out of its line, then held up beside his face. */
function morselAt(s: Snack, p: AnticsPhys): { x: number; y: number; rot: number; scale: number } {
  const from = middleOf(s.hit);
  const hold = { x: p.x + s.side * 14, y: p.y - 3 };
  const k = Math.max(0, Math.min(1, (s.t - EAT.grab) / (EAT.lifted - EAT.grab)));
  const u = k * k * (3 - 2 * k);
  const munch = s.t > EAT.lifted ? Math.sin(s.t * 30) * 0.7 : 0;
  // The last of it goes in whole.
  const gulp = Math.max(0, Math.min(1, (s.t - EAT.bites[2] - 0.08) / 0.12));
  return {
    x: from.x + (hold.x - from.x) * u - s.side * gulp * 9,
    y: from.y + (hold.y - from.y) * u - Math.sin(k * Math.PI) * 9 + munch,
    rot: s.side * (u * 0.35 + Math.sin(k * Math.PI) * 0.5) + munch * 0.05,
    scale: 1 - gulp * 0.8,
  };
}

function stepGaps(j: JetState, host: AnticsHost, dt: number): void {
  const heal = healAfter(host);
  for (let i = j.gaps.length - 1; i >= 0; i--) {
    const g = j.gaps[i];
    g.age += dt;
    g.checkIn -= dt;
    let gone = g.age > heal + 0.7;
    if (!gone && g.checkIn <= 0) {
      // Never leave a patch over text that has changed or moved.
      g.checkIn = 0.4;
      const at = middleOf(g.hit);
      const now = host.charAt?.(at.x, at.y);
      gone = !now || now.glyph !== g.hit.glyph || Math.abs(now.rect.left - g.hit.rect.left) > 1 || Math.abs(now.rect.top - g.hit.rect.top) > 1;
    }
    if (gone) j.gaps.splice(i, 1);
  }
}

function healAfter(host: AnticsHost): number {
  return Math.max(3, Math.min(14, host.healSeconds()));
}

/** Text moved under the patches (scroll, resize): every eaten letter is back at once. */
export function dropGaps(j: JetState): void {
  j.gaps.length = 0;
}

// ------------------------------------------------------------------------------------------------
// Every frame
// ------------------------------------------------------------------------------------------------

/** `moving`: a web-zip is under way. `idle`: nothing else has hold of him. */
export function stepJet(
  j: JetState,
  host: AnticsHost,
  ptr: JetPointer,
  fx: JetFx,
  o: { moving: boolean; idle: boolean },
  dt: number,
  now: number
): void {
  const p = host.p;
  j.t += dt;
  j.lookAt = null;
  stepGaps(j, host, dt);
  if (host.calm() || p.grabbed) cancelJet(j);

  const out = j.ignite !== null || !!j.flight || j.snack?.phase === 'eat' || now < j.showUntil;
  j.show += ((out ? 1 : 0) - j.show) * (1 - Math.exp(-9 * dt));
  if (!out && j.show < 0.02) j.show = 0;
  if (!j.flight && j.ignite === null) j.thrust *= Math.exp(-8 * dt);

  if (j.snack) stepSnack(j, host, fx, o.moving, dt, now);
  else if (j.ignite !== null) stepIgnite(j, host, ptr, fx, dt);
  else if (j.eager && !jetAirborne(j)) stepEager(j, host, ptr, fx, o, dt, now);
}

function stepEager(j: JetState, host: AnticsHost, ptr: JetPointer, fx: JetFx, o: { moving: boolean; idle: boolean }, dt: number, now: number): void {
  const p = host.p;
  j.eagerT += dt;
  p.sleeping = false;
  p.deskUntil = 0;
  p.nextDecisionAt = Date.now() + 1500;
  if (j.eagerT > EAGER_GIVE_UP_S || j.misses > 40) {
    // Nothing here to eat, or the cursor never came back.
    j.eager = false;
    host.emote('curious', 1600);
    return;
  }
  if (o.moving || !o.idle) return;
  if (p.surface === 'leftWall' || p.surface === 'rightWall' || p.surface === 'ceiling') {
    // Letters are down there.
    p.surface = 'air';
    p.currentPlatform = null;
    p.fallStartY = p.y;
    p.fallCatchAttempted = false;
    return;
  }
  if (p.surface !== 'floor' || now - j.lastSnackAt < 250) return;
  if (j.eaten.length >= LETTERS_PER_BOOST) {
    if (ptr.inside && !ptr.down) ignite(j, host);
  } else if (!startSnack(j, host, fx)) {
    j.misses++;
  }
}

const IGNITE_S = 1.05;

function ignite(j: JetState, host: AnticsHost): void {
  j.ignite = 0;
  host.emote('focused', 1400);
}

/** Warming up: shaking on his feet, jets coughing, eyes on the cursor. */
function stepIgnite(j: JetState, host: AnticsHost, ptr: JetPointer, fx: JetFx, dt: number): void {
  const p = host.p;
  j.ignite! += dt;
  const t = j.ignite!;
  j.lookAt = ptr;
  p.nextDecisionAt = Date.now() + 1500;
  p.lastActivityAt = Date.now();
  if (p.surface !== 'floor' || !ptr.inside) {
    j.ignite = null;
    return;
  }
  // Two coughs, then it catches.
  const cough = (t > 0.18 && t < 0.28) || (t > 0.45 && t < 0.57);
  j.thrust = t > 0.75 ? Math.min(1, (t - 0.75) / 0.2) * 0.7 : cough ? 0.35 : 0;
  if (j.thrust > 0 && Math.random() < dt * 45) {
    const side = Math.random() < 0.5 ? -1 : 1;
    fx.spawn(p.x + side * 11, p.y + 9, side * (30 + Math.random() * 60), -10 - Math.random() * 25, 0.5 + Math.random() * 0.4, 1.8, 'foam');
  }
  host.crouch(110);
  if (t < IGNITE_S) return;

  j.ignite = null;
  j.eager = false;
  j.flight = createFlight(p.x, p.y, Math.random);
  j.thrust = 1;
  j.goneFor = 0;
  j.mood = null;
  p.surface = 'web';
  p.currentPlatform = null;
  host.emote('happy', 5000);
  fx.burst(p.x, p.y + 10, 16, 'hot', 190, 10);
  for (let i = 0; i < 10; i++) {
    const side = i % 2 ? 1 : -1;
    fx.spawn(p.x + side * 6, p.y + 11, side * (60 + Math.random() * 130), -8 - Math.random() * 20, 0.6 + Math.random() * 0.4, 2.4, 'foam');
  }
}

/** Drives his body while he eats, warms up, flies or hangs on. True when it did. */
export function jetKinematic(j: JetState, host: AnticsHost, ptr: JetPointer, fx: JetFx, dt: number, now: number): boolean {
  const p = host.p;
  if (j.flight || j.ride) {
    watchCursorShape(j, host, ptr, now);
    j.goneFor = ptr.inside ? 0 : j.goneFor + dt;
    if (j.flight) fly(j, j.flight, host, ptr, fx, dt, now);
    else ride(j, j.ride!, host, ptr, fx, dt, now);
    return true;
  }
  const eating = j.snack?.phase === 'eat';
  if (!eating && j.ignite === null) return false;
  if (p.surface !== 'floor') return false;
  // Stand still, apart from one last step to the letter and the shaking of the jets.
  const spot = eating ? standBeside(j.snack!) : p.x;
  p.x += (spot - p.x) * (1 - Math.exp(-9 * dt));
  if (!eating && j.thrust > 0) p.angle = Math.sin(j.t * 70) * 4 * j.thrust;
  else p.angle *= Math.exp(-10 * dt);
  p.vx = 0;
  p.vy = 0;
  p.moveSpeed = 0;
  p.targetX = p.x;
  p.targetY = p.y;
  return true;
}

/** See which picture the cursor is showing, so he holds on to that outline and not to thin air. */
function watchCursorShape(j: JetState, host: AnticsHost, ptr: JetPointer, now: number): void {
  if (now - j.shapeAt < 140) return;
  j.shapeAt = now;
  const el = document.elementFromPoint(ptr.x, ptr.y);
  const style = el ? window.getComputedStyle(el) : null;
  const cursor = style?.cursor || 'default';
  const overText = cursor === 'auto' && style?.userSelect !== 'none' && !!host.charAt?.(ptr.x, ptr.y);
  j.shape = cursorShapeFor(cursor, overText);
}

function fly(j: JetState, f: Flight, host: AnticsHost, ptr: JetPointer, fx: JetFx, dt: number, now: number): void {
  const p = host.p;
  const shape = CURSOR_SHAPES[j.shape];
  const target = { x: ptr.x + shape.middle.x, y: ptr.y + shape.middle.y };
  const result = stepFlight(f, target, dt, Math.random);
  follow(p, f);
  p.moveSpeed = Math.min(420, Math.hypot(f.vx, f.vy));
  j.lookAt = target;
  const fuel = flightFuel(f);
  // It coughs now and then, and the last drops come through in spurts.
  j.thrust = isCoughing(f) ? 0.08 : fuel > 0.14 ? 0.85 + 0.15 * Math.sin(j.t * 23) : Math.sin(j.t * 48) > 0 ? 0.6 : 0.1;
  const rad = (f.angle * Math.PI) / 180;
  const tail = { x: p.x - Math.sin(rad) * 14, y: p.y + Math.cos(rad) * 14 };
  if (Math.random() < dt * 60) {
    fx.spawn(tail.x, tail.y, -Math.sin(rad) * 120 + (Math.random() - 0.5) * 50, Math.cos(rad) * 120 + (Math.random() - 0.5) * 50, 0.45 + Math.random() * 0.35, 1.5, 'foam');
  }
  if (Math.random() < dt * 40) {
    fx.spawn(tail.x, tail.y, -Math.sin(rad) * 190 + (Math.random() - 0.5) * 90, Math.cos(rad) * 190 + (Math.random() - 0.5) * 90, 0.3 + Math.random() * 0.3, 1.6, 'ember');
  }

  if (result === 'missed') {
    // Whoops. Round again.
    host.emote('startled', 420);
    j.mood = 'scared';
    j.moodAt = now;
  } else if (j.mood && now - j.moodAt > 420) {
    j.mood = null;
    host.emote(f.misses > 1 ? 'focused' : 'happy', 5000);
  }

  if (result === 'caught') {
    j.flight = null;
    j.ride = createRide(ptr, shape, f, Math.random);
    j.eaten = [];
    j.lastRideAt = now;
    j.lastCursorAt = now;
    j.mood = null;
    j.showUntil = now + 1600;
    fx.burst(target.x, target.y, 14, 'blue', 170, 20);
    fx.burst(target.x, target.y, 6, 'foam', 70, 0);
  } else if (result === 'empty' || j.goneFor > 0.5) {
    // Out of fuel, or nobody left to land on.
    j.flight = null;
    j.eaten = [];
    j.lastRideAt = now;
    j.showUntil = now + 900;
    host.emote('startled', 1600);
    fx.burst(tail.x, tail.y, 6, 'foam', 60, 0);
    letGo(host, f.vx * 0.5, f.vy * 0.5, f.vx * 0.4);
  }
}

const MOOD_FACE: Record<RideMood, SpiderEmotion> = {
  thrilled: 'happy',
  scared: 'startled',
  braced: 'focused',
  content: 'smug',
  sleepy: 'sleepy',
};

function ride(j: JetState, r: Ride, host: AnticsHost, ptr: JetPointer, fx: JetFx, dt: number, now: number): void {
  const p = host.p;
  const held = r.legs.map((l) => l.state !== 'loose');
  const result = stepRide(r, ptr, CURSOR_SHAPES[j.shape], dt, (now - j.lastCursorAt) / 1000, Math.random);
  j.lastCursorAt = now;
  follow(p, r);
  p.moveSpeed = 0;
  p.sleeping = false;
  j.lookAt = r.load > 0.5 ? { x: r.cx + r.cvx, y: r.cy + r.cvy } : { x: r.cx + r.mid.x, y: r.cy + r.mid.y };
  r.legs.forEach((l, i) => {
    // A foot torn loose, with a spark.
    if (held[i] && l.state === 'loose') fx.burst(r.cx + l.x, r.cy + l.y, 3, 'blue', 90, 10);
  });

  const mood = rideMood(r);
  if (mood !== j.mood || now - j.moodAt > 4000) {
    j.mood = mood;
    j.moodAt = now;
    host.emote(MOOD_FACE[mood], 5000);
  }

  if (result === 'thrown') {
    const v = throwVelocity(r);
    j.ride = null;
    host.emote('startled', 1500);
    fx.burst(p.x, p.y, 10, 'blue', 160, 10);
    letGo(host, v.vx, v.vy, v.spin);
  } else if (result === 'bored' || j.goneFor > 0.35) {
    // Seen enough, or the cursor left without him.
    j.ride = null;
    host.emote(result === 'bored' ? 'happy' : 'startled', 1400);
    letGo(host, r.vx * 0.3 + (Math.random() - 0.5) * 120, result === 'bored' ? -190 : 0, 0);
  } else {
    return;
  }
  j.lastRideAt = now;
  p.nextDecisionAt = Date.now() + 4000;
}

function follow(p: AnticsPhys, b: { x: number; y: number; vx: number; vy: number; angle: number }): void {
  p.x = b.x;
  p.y = b.y;
  p.vx = b.vx;
  p.vy = b.vy;
  p.angle = b.angle;
  p.angVel = 0;
  p.surface = 'web';
  p.currentPlatform = null;
  p.lastActivityAt = Date.now();
  p.nextDecisionAt = Date.now() + 1500;
}

/** Back to the ordinary physics: tumbling if he left fast, falling if not. */
function letGo(host: AnticsHost, vx: number, vy: number, spin: number): void {
  const p = host.p;
  if (host.fling && Math.hypot(vx, vy) > 200) {
    host.fling(vx, vy, spin);
    return;
  }
  p.vx = vx;
  p.vy = vy;
  p.angVel = 0;
  p.surface = 'air';
  p.currentPlatform = null;
  p.fallStartY = p.y;
  p.fallCatchAttempted = false;
}

// ------------------------------------------------------------------------------------------------
// Pose and drawing
// ------------------------------------------------------------------------------------------------

/** Where his feet go (null = leave that leg alone) and how wide his jaws are open. */
export function jetPose(j: JetState, p: AnticsPhys): { feet: (FootPose | null)[]; jaw: number } | null {
  if (j.flight) return { feet: splayedLegs(p.x, p.y, p.angle, j.t, Math.min(1, j.flight.t / 0.18)), jaw: 0.95 };
  if (j.ride) {
    const jaw = j.mood === 'thrilled' ? 0.8 : j.mood === 'scared' ? 0.55 + 0.35 * Math.sin(j.t * 31) : 0;
    return { feet: ridingLegs(j.ride), jaw };
  }
  const s = j.snack;
  if (s?.phase !== 'eat' || s.t < 0 || s.t > EAT.gulp) return null;
  // One front leg reaches down for the letter and brings it up to his mouth.
  const m = morselAt(s, p);
  const chewing = s.t > EAT.lifted;
  const feet: (Vec | null)[] = [null, null, null, null, null, null, null, null];
  feet[s.side === -1 ? 6 : 7] = { x: m.x, y: m.y + 2 };
  return { feet, jaw: chewing ? 0.35 + 0.35 * Math.sin(j.t * 26) : 0.2 };
}

export function drawJet(j: JetState, ctx: CanvasRenderingContext2D, host: AnticsHost, now: number): void {
  const p = host.p;
  const heal = healAfter(host);
  for (const g of j.gaps) drawLetterGap(ctx, g.hit.rect, g.background, 1 - Math.max(0, g.age - heal) / 0.7);

  if (j.show > 0) {
    const fuel = j.flight ? flightFuel(j.flight) * LETTERS_PER_BOOST : j.eaten.length;
    drawJetpack(ctx, p.x, p.y, p.angle, { show: j.show, fuel, thrust: j.thrust, t: j.t });
  }
  const s = j.snack;
  if (s?.phase === 'eat' && s.t >= EAT.grab) {
    const m = morselAt(s, p);
    const art: GlyphArt = { glyph: s.hit.glyph, font: s.hit.font, color: s.hit.textColor };
    drawMorsel(ctx, art, m.x, m.y, m.rot, m.scale, s.t >= EAT.gulp ? 4 : s.bites);
  }
  if (!jetAirborne(j) && j.eaten.length > 0) {
    const left = j.ignite !== null ? 1 : Math.max(0, Math.min(1, (j.showUntil - now) / 350));
    drawTankLetters(ctx, p.x, p.y - 36, j.eaten.map((e) => e.glyph), left, j.t);
  }
}

export function jetSummary(j: JetState): Record<string, unknown> {
  return {
    tank: j.eaten.map((e) => e.glyph).join(''),
    snack: j.snack?.phase ?? null,
    ignite: j.ignite,
    flying: j.flight ? +j.flight.t.toFixed(2) : null,
    riding: j.ride ? +j.ride.t.toFixed(2) : null,
    legs: j.ride ? legsHolding(j.ride) : null,
    flightMisses: j.flight?.misses ?? null,
    shape: j.shape,
    load: j.ride ? +j.ride.load.toFixed(2) : null,
    mood: j.mood,
    gaps: j.gaps.length,
    eager: j.eager,
    misses: j.misses,
  };
}
