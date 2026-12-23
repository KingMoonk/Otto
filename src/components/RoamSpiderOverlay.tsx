import { createCalmGate, getCalmLevel } from '../lib/calm';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { SpiderActionStep, SpiderEmotion } from '../../shared/types';
import { useApp } from '../context/AppContext';
import {
  OmniMechMascot,
  SPIDER_LEG_SPECS,
  type OmniMechState,
  type SpiderBraceState,
  type SpiderFootTarget,
  type SpiderKinematics,
} from './OmniMechMascot';
import {
  VolumetricFireCanvas,
  type DividerBreachVisual,
  type ExcavationMethod,
  type FireEmitterState,
  type FractureImpulse,
  type TunnelVisual,
  type BlastRequest,
} from './VolumetricFireCanvas';
import {
  SpiderBrain,
  perceiveEnvironment,
  type SightRayHit,
  type SpiderSkillId,
} from '../lib/spiderBrain';
import {
  SpiderStoryDirector,
  computeFeetDrivenBodyDynamics,
  stepAdaptiveSpiderGait,
  type LivePlantedFoot,
} from '../lib/spiderStoryDirector';
import {
  createRipChunk,
  relaxRip,
  ripFinished,
  ropeTension,
  stepRipChunk,
  strainRip,
  tearRip,
  wiresHolding,
  type RipChunk,
  type RipDebris,
  type RipSurface,
} from '../lib/terrainRip';
import {
  describeWork,
  latestRunningTool,
  reactToToolResult,
  type SpiderWorkFocus,
} from '../lib/spiderWorkAwareness';
import {
  MAX_DRONES,
  blastLaunch,
  createDrone,
  makeRayHit,
  raycastRects,
  selectBlastVictims,
  stepDrone,
  type DroneRect,
  type DroneRectKind,
  type DroneWorld,
  type SpiderDrone,
} from '../lib/spiderDrones';
import {
  extractSolidDividers,
  isBreachPassableAt,
  pruneOrphanedBreaches,
  resolveDividerPenetration,
  resolveHorizontalDividerPenetration,
  segmentCrossesHorizontalDivider,
  segmentCrossesSolidDivider,
  type HorizontalDividerSpan,
  type SolidDividerSpan,
} from '../lib/spiderDividers';
import {
  findFloorSupport,
  findMatchingLivePlatform,
  hasVisibleBorder,
  hasVisibleColor,
  intersectClipBounds,
  isWalkableUiControl,
  pickSupportedTunnelTarget,
  shiftPlatformsOnScroll,
  type ClipBounds,
} from '../lib/spiderSurface';

import {
  anticsBusy,
  anticsAboveLayout,
  anticsClickThrough,
  anticsKinematic,
  disposeAntics,
  debugBlow,
  anticsOwnsSpider,
  anticsPose,
  applyAnticsLook,
  attachPointerTracker,
  cancelAntics,
  createAntics,
  debugAntic,
  debugAnticsSummary,
  drawAntics,
  pickAntic,
  stepAntics,
  zapTypedGlyph,
  type AnticsHost,
  type AnticsState,
  type DebugAntic,
  startJetpack,
} from './spiderAnticsController';
import { toMascotSpace } from '../lib/spiderJetpack';
import { editableGlyph, textFieldGlyph } from '../lib/caretRect';

interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  kind: 'panel' | 'text' | 'ledge';
  /** Real sampled DOM content & styling for authentic live text/UI cell-fracture destruction */
  text?: string;
  font?: string;
  textColor?: string;
  bgColor?: string;
  borderColor?: string;
  /** Scroll container owning this element + its visible vertical clip window (for zero-reflow scroll sync) */
  scrollContainer?: HTMLElement | null;
  clipTop?: number;
  clipBottom?: number;
}

interface VerticalWall {
  x: number;
  top: number;
  bottom: number;
  /** Outward surface normal (+1 = spider walks on RIGHT side of wall; -1 = LEFT side) */
  nx: -1 | 1;
  isDivider: boolean;
}

interface ActiveDividerBreach {
  id: number;
  x: number;
  y: number;
  maxHalfHeight: number;
  startedAt: number;
  openedAt: number;
  sealingAt: number;
  expiresAt: number;
  method: ExcavationMethod;
  bgColor: string;
  orientation?: 'vertical' | 'horizontal';
}

interface ActiveTunnel {
  id: number;
  method: ExcavationMethod;
  entryX: number;
  entryY: number;
  ctrl1X: number;
  ctrl1Y: number;
  ctrl2X: number;
  ctrl2Y: number;
  exitX: number;
  exitY: number;
  progress: number;
  entryOpen: number;
  exitOpen: number;
  headX: number;
  headY: number;
  stage: TunnelVisual['stage'];
  startedAt: number;
  healStartedAt: number;
  expiresAt: number;
  bgColor: string;
}

interface BreachTask {
  kind: 'divider' | 'outerWall' | 'tunnel';
  /** Tunnel combo: come up under a word and burst out through it. */
  burst?: boolean;
  phase:
    | 'approaching'
    | 'burning'
    | 'hesitating'
    | 'sprinting'
    | 'digging_entry'
    | 'diving'
    | 'tunneling'
    | 'emerging';
  method: ExcavationMethod;
  wallX: number;
  wallY: number;
  approachSide: -1 | 1;
  destX: number;
  destY: number;
  breachId: number | null;
  tunnelId: number | null;
  phaseStartedAt: number;
  burnDurationMs: number;
  tunnelDurationMs: number;
  hesitateUntil: number;
  lastProgressX: number;
  lastProgressY: number;
  lastProgressAt: number;
}

interface NotificationAction {
  id: string;
  label: string;
  accent?: 'cyan' | 'emerald' | 'rose';
  onClick: () => void;
}

interface VerletNode {
  x: number;
  y: number;
  ox: number;
  oy: number;
}

interface ActiveSilk {
  mode: 'swing' | 'grabRescue' | 'fallCatch' | 'laptopPull' | 'webYank' | 'webPull';
  nodes: VerletNode[];
  restLen: number;
  anchorX: number;
  anchorY: number;
  startedAt: number;
  maxDurationMs: number;
  strain: number;
  breakStrain: number;
  catchSpeed: number;
  swungChains: number;
  yankMaterial?: 'divider' | 'text' | 'wall';
  /** A climb from the ground: Otto reels the line in to get up off the floor, and sometimes reels it back out. */
  reel?: SilkReel;
}

interface SilkReel {
  /** in: hauling itself up; hang: dangling on a short line; out: paying out line to lower itself. */
  phase: 'in' | 'hang' | 'out';
  /** What Otto climbs onto when it reaches the anchor (none = hang, then lower back down). */
  mount: 'platform' | 'ceiling' | 'none';
  platform: RectBox | null;
  /** Line length to stop at before hanging (only for mount 'none'). */
  hangLen: number;
  hangUntil: number;
  /** The height Otto started from: lowering stops once it is back down there. */
  startY: number;
}

interface SnappedSilkHalf {
  nodes: VerletNode[];
  segLen: number;
  pinFirst: boolean;
  age: number;
  life: number;
}

interface SilkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  age: number;
  life: number;
  color: string;
  kind: 'spark' | 'fiber' | 'ditherDot';
}

interface DetachedDeskProp {
  x: number;
  y: number;
  age: number;
  life: number;
  dithering: boolean;
  ditherAge: number;
  ditherLife: number;
}

interface DetachedLaptopProp {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  state: 'onDesk' | 'pulling' | 'caught';
  spawnedAt: number;
}

type PlantedFoot = LivePlantedFoot;

type SurfaceMode = 'air' | 'floor' | 'leftWall' | 'rightWall' | 'ceiling' | 'web' | 'ragdoll';

// Sleek miniature companion scale (~44px) with exact uniform SVG pivot alignment
const SPIDER_SIZE = 44;
const HALF = SPIDER_SIZE / 2;
const VIEWBOX_W = 148;
const VIEWBOX_H = 122;
const PX_PER_SVG = SPIDER_SIZE / VIEWBOX_W;
const PIVOT_OFFSET_Y = (SPIDER_SIZE - VIEWBOX_H * PX_PER_SVG) * 0.5 + (56 - -12) * PX_PER_SVG;
const FOOT_OFFSET = 11.6;
const BODY_COLLIDE_R = 13;
const CEILING_Y = 44;
const GRAVITY = 1260;
const ROPE_SEGMENTS = 14;
/** Reeling a climb line in and out, in px per second. */
const REEL_IN_SPEED = 175;
const REEL_OUT_SPEED = 105;
const WEB_SWING_COOLDOWN_MS = 11_000;
const FIRE_COOLDOWN_MS = 15_500; // Playfully mischievous arsonist frequency!
const YANK_COOLDOWN_MS = 13_500;
const BREACH_COOLDOWN_MS = 14_500;
const TUNNEL_COOLDOWN_MS = 16_000;
const OUTER_PROBE_COOLDOWN_MS = 38_000;
const DESK_COOLDOWN_MS = 28_000;
const DRONE_COOLDOWN_MS = 30_000;
/** Torn chunks alive at once (a blast can add several). */
const MAX_RIPS = 18;
/** Bullet tracers in flight at once (pool size). */
const MAX_TRACERS = 24;
const TRACER_SPEED = 1700;
const SLEEP_AFTER_MS = 34_000;

/**
 * Solid panel dividers from walls, so every move follows the same "no divider without a laser hole" rule (the old local copy let silk anchor on a
 * divider's FAR face, i.e. straight through it).
 */
const getUniqueDividers = (walls: VerticalWall[]): SolidDividerSpan[] => extractSolidDividers(walls);

/**
 * Two-tier DOM geometry sampling so UI wall changes react immediately (<0.2ms) while chat
 * scrolling & token streaming NEVER stutter from heavy Range.getClientRects() reflows:
 * - Tier 1 (`sampleStructuralGeometry`): panels, split separators (`[role="separator"]`), outer walls.
 * - Tier 2 (`sampleTextAndUiPlatforms`): pixel-exact text lines & buttons, paused while scrolling
 *   (`SCROLL_QUIET_MS`) and heavily throttled during streaming (`WORLD_SAMPLE_STREAMING_GAP_MS`).
 */
const WORLD_SAMPLE_FALLBACK_MS = 15000;
const WORLD_SAMPLE_MIN_GAP_MS = 320;
const WORLD_SAMPLE_STREAMING_GAP_MS = 750;
const WORLD_SAMPLE_WALLS_GAP_MS = 48;
const WORLD_SAMPLE_STREAM_BOX_GAP_MS = 240;
const SCROLL_QUIET_MS = 240;
const TEXT_SAMPLE_BUDGET_MS = 4;

// 4x4 Bayer ordered dithering matrix for crisp green dotted desk disintegration
const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  let d = ((toDeg - fromDeg + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

function sampleStreamingBoxOnly(): { left: number; top: number; right: number; bottom: number } | null {
  const vh = window.innerHeight;
  const streamEl = document.querySelector<HTMLElement>('[data-streaming-bubble="true"]');
  if (!streamEl) return null;
  const sr = streamEl.getBoundingClientRect();
  if (sr.width >= 20 && sr.height >= 16 && sr.bottom > CEILING_Y && sr.top < vh) {
    return { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom };
  }
  return null;
}

function buildDomVisibilityContext(vw: number, vh: number) {
  const fullClip: ClipBounds = { left: 4, top: CEILING_Y + 2, right: vw - 4, bottom: vh - 4 };
  const visCache = new Map<Element, boolean>();
  const clipCache = new Map<Element, { clip: ClipBounds; scrollContainer: HTMLElement | null }>();

  const isVisiblyRendered = (el: Element | null): boolean => {
    if (!el || el === document.documentElement || el === document.body) return true;
    const cached = visCache.get(el);
    if (cached !== undefined) return cached;
    const cs = window.getComputedStyle(el);
    const opacity = parseFloat(cs.opacity || '1');
    const selfOk =
      cs.display !== 'none' &&
      cs.visibility !== 'hidden' &&
      cs.visibility !== 'collapse' &&
      opacity >= 0.15 &&
      cs.clipPath !== 'inset(100%)';
    const ok = selfOk && isVisiblyRendered(el.parentElement);
    visCache.set(el, ok);
    return ok;
  };

  const getAncestorClip = (el: Element | null): { clip: ClipBounds; scrollContainer: HTMLElement | null } => {
    if (!el || el === document.documentElement || el === document.body) {
      return { clip: fullClip, scrollContainer: null };
    }
    const cached = clipCache.get(el);
    if (cached) return cached;
    const parentRes = getAncestorClip(el.parentElement);
    const cs = window.getComputedStyle(el);
    const ox = cs.overflowX;
    const oy = cs.overflowY;
    let clip = parentRes.clip;
    let scrollContainer = parentRes.scrollContainer;
    if (ox !== 'visible' || oy !== 'visible') {
      const r = el.getBoundingClientRect();
      clip = {
        left: ox !== 'visible' ? Math.max(clip.left, r.left) : clip.left,
        right: ox !== 'visible' ? Math.min(clip.right, r.right) : clip.right,
        top: oy !== 'visible' ? Math.max(clip.top, r.top) : clip.top,
        bottom: oy !== 'visible' ? Math.min(clip.bottom, r.bottom) : clip.bottom,
      };
      if (!scrollContainer && (oy === 'auto' || oy === 'scroll') && el instanceof HTMLElement) {
        scrollContainer = el;
      }
    }
    const out = { clip, scrollContainer };
    clipCache.set(el, out);
    return out;
  };

  return { isVisiblyRendered, getAncestorClip };
}

/**
 * Tier 1: Ultra-fast (<0.2ms) structural panel & divider wall pass.
 * Samples explicit `[role="separator"]` split handles PLUS structural panel edges (`[data-panel-wall]`,
 * `[data-dock-panel]`, `.cm-editor`, `aside`) so resizing, mode switches, and narrow sidebars ALWAYS
 * produce exact solid vertical & horizontal walls with zero gaps.
 */
function sampleStructuralGeometry(): {
  panels: RectBox[];
  structuralPlatforms: RectBox[];
  walls: VerticalWall[];
  horizontalDividers: HorizontalDividerSpan[];
  streamingBox: { left: number; top: number; right: number; bottom: number } | null;
} {
  const panels: RectBox[] = [];
  const structuralPlatforms: RectBox[] = [];
  const rawDividerXs: { x: number; top: number; bottom: number }[] = [];
  const rawDividerYs: { y: number; left: number; right: number }[] = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const streamingBox = sampleStreamingBoxOnly();

  // 1a. Explicit split-pane dividers (`role="separator"` in DockLayout & CodeIdeView)
  document.querySelectorAll<HTMLElement>('[role="separator"]').forEach((el) => {
    if (el.closest('[data-spider-ui="true"]')) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= CEILING_Y || r.top >= vh) return;
    const orient = el.getAttribute('aria-orientation');
    const isVert = orient === 'vertical' || (orient !== 'horizontal' && r.height >= r.width * 2);
    if (isVert) {
      if (r.height < 60) return;
      const cx = (r.left + r.right) * 0.5;
      if (cx <= 28 || cx >= vw - 28) return;
      // Snap full-height vertical splitters that begin just under a pane tab bar cleanly up to CEILING_Y
      const top = r.top <= CEILING_Y + 48 ? CEILING_Y : Math.max(CEILING_Y, r.top);
      const bottom = Math.min(vh - 4, r.bottom);
      rawDividerXs.push({ x: cx, top, bottom });
    } else {
      if (r.width < 60) return;
      const cy = (r.top + r.bottom) * 0.5;
      if (cy <= CEILING_Y + 24 || cy >= vh - 24) return;
      const left = Math.max(4, r.left);
      const right = Math.min(vw - 4, r.right);
      rawDividerYs.push({ y: cy, left, right });
      structuralPlatforms.push({
        left,
        top: cy - 3,
        right,
        bottom: cy + 5,
        width: right - left,
        height: 8,
        kind: 'ledge',
      });
    }
  });

  // 1b. Structural panels & docked IDE panes (supports narrow sidebars down to 90px)
  document
    .querySelectorAll<HTMLElement>('[data-panel-wall], [data-dock-panel], .cm-editor, aside')
    .forEach((el) => {
      if (el.closest('[data-spider-ui="true"]')) return;
      const r = el.getBoundingClientRect();
      if (r.width < 90 || r.height < 80 || r.bottom <= CEILING_Y || r.top >= vh) return;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.1) return;
      const box: RectBox = {
        left: Math.max(4, r.left),
        top: Math.max(CEILING_Y, r.top),
        right: Math.min(vw - 4, r.right),
        bottom: Math.min(vh - 4, r.bottom),
        width: r.width,
        height: r.height,
        kind: 'panel',
      };
      panels.push(box);
      // Only create a walkable floor ledge for panels whose top sits below the ceiling bar
      // (top-of-window panels share the ceiling and must not create a phantom upright floor at CEILING_Y).
      if (box.top > CEILING_Y + 14) {
        structuralPlatforms.push({
          left: box.left,
          top: box.top,
          right: box.right,
          bottom: box.top + 8,
          width: box.width,
          height: 8,
          kind: 'ledge',
        });
      }

      if (box.height >= 120) {
        const snapTop = box.top <= CEILING_Y + 48 ? CEILING_Y : box.top;
        if (box.left > 36 && box.left < vw - 36) {
          rawDividerXs.push({ x: box.left, top: snapTop, bottom: box.bottom });
        }
        if (box.right > 36 && box.right < vw - 36) {
          rawDividerXs.push({ x: box.right, top: snapTop, bottom: box.bottom });
        }
      }
    });

  // Top ledge of visible chat/shell composer forms (walkable platform only when visibly bordered/filled)
  const visCtx = buildDomVisibilityContext(vw, vh);
  document.querySelectorAll<HTMLElement>('form').forEach((el) => {
    if (el.closest('[data-spider-ui="true"]')) return;
    if (!visCtx.isVisiblyRendered(el)) return;
    const cs = window.getComputedStyle(el);
    const hasTopEdge =
      hasVisibleBorder(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor) ||
      hasVisibleColor(cs.backgroundColor);
    if (!hasTopEdge) return;
    const r = el.getBoundingClientRect();
    const { clip } = visCtx.getAncestorClip(el.parentElement);
    const clipped = intersectClipBounds(r, clip, { width: vw, height: vh, ceilingY: CEILING_Y }, 120, 24);
    if (clipped && clipped.top > CEILING_Y + 20 && clipped.top < vh - 8) {
      structuralPlatforms.push({
        left: Math.max(6, clipped.left),
        top: clipped.top,
        right: Math.min(vw - 6, clipped.right),
        bottom: clipped.top + 8,
        width: clipped.right - clipped.left,
        height: 8,
        kind: 'ledge',
      });
    }
  });

  const walls: VerticalWall[] = [
    { x: 4, top: CEILING_Y, bottom: vh - 4, nx: 1, isDivider: false },
    { x: vw - 4, top: CEILING_Y, bottom: vh - 4, nx: -1, isDivider: false },
  ];

  const mergedDividers: { x: number; top: number; bottom: number; count: number }[] = [];
  for (const d of rawDividerXs) {
    const existing = mergedDividers.find(
      (m) => Math.abs(m.x - d.x) <= 18 && Math.min(m.bottom, d.bottom) - Math.max(m.top, d.top) > 40
    );
    if (existing) {
      existing.x = (existing.x * existing.count + d.x) / (existing.count + 1);
      existing.top = Math.min(existing.top, d.top);
      existing.bottom = Math.max(existing.bottom, d.bottom);
      existing.count++;
    } else {
      mergedDividers.push({ x: d.x, top: d.top, bottom: d.bottom, count: 1 });
    }
  }
  for (const div of mergedDividers) {
    walls.push({ x: div.x - 2, top: div.top, bottom: div.bottom, nx: -1, isDivider: true });
    walls.push({ x: div.x + 2, top: div.top, bottom: div.bottom, nx: 1, isDivider: true });
  }

  const horizontalDividers: HorizontalDividerSpan[] = [];
  for (const h of rawDividerYs) {
    const existing = horizontalDividers.find(
      (m) => Math.abs(m.y - h.y) <= 14 && Math.min(m.right, h.right) - Math.max(m.left, h.left) > 40
    );
    if (existing) {
      existing.y = (existing.y + h.y) * 0.5;
      existing.left = Math.min(existing.left, h.left);
      existing.right = Math.max(existing.right, h.right);
    } else {
      horizontalDividers.push({ y: h.y, left: h.left, right: h.right });
    }
  }

  // Bridge tiny horizontal gaps between same-height panel ledges
  const ledgePlats = structuralPlatforms.filter((p) => p.kind === 'ledge');
  for (let i = 0; i < ledgePlats.length; i++) {
    for (let j = i + 1; j < ledgePlats.length; j++) {
      const a = ledgePlats[i];
      const b = ledgePlats[j];
      if (Math.abs(a.top - b.top) <= 10) {
        const gap = Math.max(b.left - a.right, a.left - b.right);
        if (gap >= -4 && gap <= 24) {
          const left = Math.min(a.right, b.right) - 4;
          const right = Math.max(a.left, b.left) + 4;
          const top = (a.top + b.top) * 0.5;
          structuralPlatforms.push({
            left,
            top,
            right,
            bottom: top + 8,
            width: Math.max(8, right - left),
            height: 8,
            kind: 'ledge',
          });
        }
      }
    }
  }

  // Solid bottom window floor
  structuralPlatforms.push({
    left: 0,
    top: vh - 4,
    right: vw,
    bottom: vh + 24,
    width: vw,
    height: 28,
    kind: 'ledge',
  });

  if (panels.length === 0) {
    panels.push({
      left: 4,
      top: CEILING_Y,
      right: vw - 4,
      bottom: vh - 4,
      width: vw - 8,
      height: vh - CEILING_Y - 4,
      kind: 'panel',
    });
  }

  return { panels, structuralPlatforms, walls, horizontalDividers, streamingBox };
}

/**
 * Tier 2: Pixel-exact rendered text lines & interactive UI widgets (buttons/inputs).
 * Enforces a strict time budget (`TEXT_SAMPLE_BUDGET_MS`) so long chats or code files never jank frames.
 */
function sampleTextAndUiPlatforms(): RectBox[] {
  const out: RectBox[] = [];
  const rawTextRects: RectBox[] = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const viewport = { width: vw, height: vh, ceilingY: CEILING_Y };
  const tStart = performance.now();
  const { isVisiblyRendered, getAncestorClip } = buildDomVisibilityContext(vw, vh);

  const range = document.createRange();
  const textContainers = document.querySelectorAll<HTMLElement>(
    '.md-body p, .md-body li, .md-body pre, .md-body h1, .md-body h2, .md-body h3, .cm-line, pre, code, [data-panel-wall] p, [data-spider-text="true"]'
  );
  let textCount = 0;
  const seenTextNodes = new Set<Node>();
  const styleCache = new Map<Element, { textColor: string; font: string; bgColor: string }>();
  for (let i = 0; i < textContainers.length && textCount < 100; i++) {
    if ((i & 7) === 7 && performance.now() - tStart > TEXT_SAMPLE_BUDGET_MS) break;
    const el = textContainers[i];
    if (el.closest('[data-spider-ui="true"]')) continue;
    if (!isVisiblyRendered(el)) continue;
    const containerRect = el.getBoundingClientRect();
    if (containerRect.bottom < CEILING_Y + 4 || containerRect.top > vh - 8 || containerRect.width < 16) continue;
    const { clip: containerClip, scrollContainer } = getAncestorClip(el.parentElement);
    if (containerClip.bottom <= containerClip.top + 6 || containerClip.right <= containerClip.left + 12) continue;

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode()) && textCount < 115) {
      if (seenTextNodes.has(node)) continue;
      seenTextNodes.add(node);
      const rawTxt = node.nodeValue || '';
      if (!rawTxt.trim()) continue;
      const parentEl = node.parentElement || el;
      if (parentEl !== el && !isVisiblyRendered(parentEl)) continue;
      let style = styleCache.get(parentEl);
      if (!style) {
        const cs = window.getComputedStyle(parentEl);
        style = {
          textColor: cs.color || '#e4e4e7',
          font: `${cs.fontWeight || '400'} ${cs.fontSize || '12px'} ${cs.fontFamily || 'monospace'}`,
          bgColor:
            cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent'
              ? cs.backgroundColor
              : '#0b0f18',
        };
        styleCache.set(parentEl, style);
      }
      const { textColor, font, bgColor } = style;
      const nodeClipInfo = parentEl === el ? { clip: containerClip, scrollContainer } : getAncestorClip(parentEl);
      try {
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        const trimmedTxt = rawTxt.replace(/\s+/g, ' ').trim();
        for (let ri = 0; ri < rects.length && textCount < 115; ri++) {
          const r = rects[ri];
          if (r.width < 12 || r.height < 7 || r.height > 44) continue;
          const clipped = intersectClipBounds(r, nodeClipInfo.clip, viewport, 12, 7);
          if (!clipped) continue;
          rawTextRects.push({
            left: Math.max(6, clipped.left),
            top: clipped.top,
            right: Math.min(vw - 6, clipped.right),
            bottom: clipped.bottom,
            width: Math.min(vw - 6, clipped.right) - Math.max(6, clipped.left),
            height: clipped.bottom - clipped.top,
            kind: 'text',
            text: trimmedTxt,
            font,
            textColor,
            bgColor,
            scrollContainer: nodeClipInfo.scrollContainer,
            clipTop: Math.max(CEILING_Y + 2, nodeClipInfo.clip.top),
            clipBottom: Math.min(vh - 4, nodeClipInfo.clip.bottom),
          });
          textCount++;
        }
      } catch {
        // ignore detached text nodes
      }
    }
  }
  range.detach?.();

  rawTextRects.sort((a, b) => (Math.abs(a.top - b.top) <= 5 ? a.left - b.left : a.top - b.top));
  for (const r of rawTextRects) {
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (
      prev &&
      prev.kind === 'text' &&
      prev.scrollContainer === r.scrollContainer &&
      Math.abs(prev.top - r.top) <= 5 &&
      r.left <= prev.right + 14 &&
      r.right >= prev.left - 4
    ) {
      prev.left = Math.min(prev.left, r.left);
      prev.right = Math.max(prev.right, r.right);
      prev.top = Math.min(prev.top, r.top);
      prev.bottom = Math.max(prev.bottom, r.bottom);
      prev.width = prev.right - prev.left;
      prev.height = prev.bottom - prev.top;
      if (r.text) prev.text = prev.text ? `${prev.text} ${r.text}`.slice(0, 120) : r.text;
    } else if (r.width >= 18) {
      out.push({ ...r });
    }
  }

  // Visible, unclipped interactive UI controls (rejects opacity-0 hover bars, scrolled-off buttons,
  // and borderless transparent textarea/input interiors so Otto never walks on empty space!)
  if (performance.now() - tStart <= TEXT_SAMPLE_BUDGET_MS + 1.5) {
    const uiEls = document.querySelectorAll<HTMLElement>('button, textarea, input');
    let uiCount = 0;
    for (let i = 0; i < uiEls.length && uiCount < 40; i++) {
      const el = uiEls[i];
      if (el.closest('[data-spider-ui="true"]')) continue;
      if (!isVisiblyRendered(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12 || r.bottom < CEILING_Y + 6 || r.top > vh - 8) continue;
      const { clip, scrollContainer } = getAncestorClip(el.parentElement);
      const clipped = intersectClipBounds(r, clip, viewport, 20, 12);
      if (!clipped) continue;
      const cs = window.getComputedStyle(el);
      const cw = clipped.right - clipped.left;
      const ch = clipped.bottom - clipped.top;
      const hasVisibleBg = hasVisibleColor(cs.backgroundColor);
      const hasBorder =
        hasVisibleBorder(cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor) ||
        hasVisibleBorder(cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor);
      const textStr = (el.textContent || '').trim();
      const walkable = isWalkableUiControl({
        tagName: el.tagName,
        inputType: el instanceof HTMLInputElement ? el.type : undefined,
        width: cw,
        height: ch,
        opacity: parseFloat(cs.opacity || '1'),
        hasText: textStr.length > 0,
        hasIcon: Boolean(el.querySelector('svg, img')),
        hasVisibleBg,
        hasVisibleBorder: hasBorder,
      });
      if (!walkable) continue;
      out.push({
        left: Math.max(6, clipped.left),
        top: clipped.top,
        right: Math.min(vw - 6, clipped.right),
        bottom: clipped.bottom,
        width: Math.min(vw - 6, clipped.right) - Math.max(6, clipped.left),
        height: ch,
        kind: 'text',
        text: (textStr || (el as HTMLInputElement).placeholder || '').trim().slice(0, 48),
        font: `${cs.fontWeight || '500'} ${cs.fontSize || '12px'} ${cs.fontFamily || 'Inter, sans-serif'}`,
        textColor: cs.color || '#e4e4e7',
        bgColor: hasVisibleBg ? cs.backgroundColor : '#111622',
        borderColor: cs.borderColor || '#334155',
        scrollContainer,
        clipTop: Math.max(CEILING_Y + 2, clip.top),
        clipBottom: Math.min(vh - 4, clip.bottom),
      });
      uiCount++;
    }
  }
  return out;
}

function sampleWorldGeometry(): {
  panels: RectBox[];
  platforms: RectBox[];
  structuralPlatforms: RectBox[];
  textPlatforms: RectBox[];
  walls: VerticalWall[];
  horizontalDividers: HorizontalDividerSpan[];
  streamingBox: { left: number; top: number; right: number; bottom: number } | null;
} {
  const s = sampleStructuralGeometry();
  const textPlatforms = sampleTextAndUiPlatforms();
  return {
    panels: s.panels,
    structuralPlatforms: s.structuralPlatforms,
    textPlatforms,
    platforms: [...s.structuralPlatforms, ...textPlatforms],
    walls: s.walls,
    horizontalDividers: s.horizontalDividers,
    streamingBox: s.streamingBox,
  };
}

function findContainingPanel(x: number, y: number, panels: RectBox[]): RectBox {
  const hits = panels.filter((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
  if (hits.length > 0) {
    hits.sort((a, b) => a.width * a.height - b.width * b.height);
    return hits[0];
  }
  return {
    left: 4,
    top: CEILING_Y,
    right: window.innerWidth - 4,
    bottom: window.innerHeight - 4,
    width: window.innerWidth - 8,
    height: window.innerHeight - CEILING_Y - 4,
    kind: 'panel',
  };
}

/**
 * Find a REAL SOLID web anchor point — STRICTLY on visible text, UI elements, panel dividers, walls, or top bar!
 * NEVER returns a blank background coordinate!
 */
function findSolidWebAnchor(params: {
  x: number;
  y: number;
  platforms: RectBox[];
  walls: VerticalWall[];
  horizontalDividers?: HorizontalDividerSpan[];
  minDist?: number;
  maxDist?: number;
  preferAbove?: boolean;
  preferDirX?: number;
  isBreachedAt?: (divX: number, y: number) => boolean;
  isHorizontalBreachedAt?: (divY: number, x: number) => boolean;
}): { x: number; y: number } | null {
  const {
    x,
    y,
    platforms,
    walls,
    horizontalDividers = [],
    minDist = 34,
    maxDist = 360,
    preferAbove = false,
    preferDirX = 0,
    isBreachedAt,
    isHorizontalBreachedAt,
  } = params;

  const solidDividers = getUniqueDividers(walls);
  const crossesAnyDivider = (ax: number, ay: number) =>
    segmentCrossesSolidDivider(x, y, ax, ay, solidDividers, isBreachedAt) ||
    (horizontalDividers.length > 0 &&
      segmentCrossesHorizontalDivider(x, y, ax, ay, horizontalDividers, isHorizontalBreachedAt));
  const candidates: { x: number; y: number; score: number }[] = [];

  // 1. Rendered text lines, buttons, inputs & panel ledges (never shoot through solid dividers!)
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (pl.top >= window.innerHeight - 12) continue; // Don't grapple down to the bottom floor
    const ax = Math.max(pl.left + 4, Math.min(pl.right - 4, x + preferDirX * 95));
    const ay = pl.top + Math.min(4, pl.height * 0.35);
    const d = Math.hypot(ax - x, ay - y);
    if (d < minDist || d > maxDist) continue;
    if (preferAbove && ay > y - 24) continue;
    if (crossesAnyDivider(ax, ay)) continue;

    let score = 100 - Math.abs(d - (preferAbove ? 185 : 115)) * 0.35;
    if (pl.kind === 'text') score += 26;
    if (preferAbove && ay < y - 60) score += 32;
    if (preferDirX !== 0 && Math.sign(ax - x) === Math.sign(preferDirX)) score += 28;
    candidates.push({ x: ax, y: ay, score });
  }

  // 2. Panel dividers & outer walls (line-of-sight only)
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const ay = Math.max(
      w.top + 10,
      Math.min(w.bottom - 18, preferAbove ? y - 95 - Math.random() * 80 : y - 25 + (Math.random() - 0.5) * 90)
    );
    const d = Math.hypot(w.x - x, ay - y);
    if (d < minDist || d > maxDist) continue;
    if (preferAbove && ay > y - 20) continue;
    if (crossesAnyDivider(w.x, ay)) continue;

    let score = 105 - Math.abs(d - 160) * 0.32;
    if (w.isDivider) score += 30;
    if (preferDirX !== 0 && Math.sign(w.x - x) === Math.sign(preferDirX)) score += 24;
    candidates.push({ x: w.x, y: ay, score });
  }

  // 3. Top titlebar edge (solid structural ceiling beam, staying in same section!)
  const ceilAx = Math.max(24, Math.min(window.innerWidth - 24, x + (preferDirX !== 0 ? preferDirX * 120 : (Math.random() - 0.5) * 180)));
  const ceilD = Math.hypot(ceilAx - x, CEILING_Y - y);
  if (
    ceilD >= minDist &&
    ceilD <= maxDist &&
    (!preferAbove || CEILING_Y < y - 24) &&
    !crossesAnyDivider(ceilAx, CEILING_Y)
  ) {
    candidates.push({ x: ceilAx, y: CEILING_Y, score: 88 - Math.abs(ceilD - 200) * 0.25 });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  const topPool = candidates.slice(0, Math.min(4, candidates.length));
  const pick = topPool[Math.floor(Math.random() * topPool.length)];
  return { x: pick.x, y: pick.y };
}

/**
 * Calculated fall-arrestor anchor finder: predicts Otto's landing zone along its fall vector
 * and picks a real solid text/button/divider/wall anchor positioned to cleanly brake its descent!
 */
function findCalculatedFallAnchor(params: {
  x: number;
  y: number;
  vx: number;
  vy: number;
  platforms: RectBox[];
  walls: VerticalWall[];
  horizontalDividers?: HorizontalDividerSpan[];
  isBreachedAt?: (divX: number, y: number) => boolean;
  isHorizontalBreachedAt?: (divY: number, x: number) => boolean;
}): { x: number; y: number } | null {
  const { x, y, vx, vy, platforms, walls, horizontalDividers = [], isBreachedAt, isHorizontalBreachedAt } = params;
  // A fall-catch dragline may never be shot through (or reel Otto against) an unbreached divider.
  const solidDividers = getUniqueDividers(walls);
  const crossesAnyDivider = (ax: number, ay: number) =>
    segmentCrossesSolidDivider(x, y, ax, ay, solidDividers, isBreachedAt) ||
    (horizontalDividers.length > 0 &&
      segmentCrossesHorizontalDivider(x, y, ax, ay, horizontalDividers, isHorizontalBreachedAt));
  // Predict approximate landing point
  let landY = window.innerHeight - FOOT_OFFSET - 4;
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (pl.top > y + FOOT_OFFSET + 20 && pl.top < landY && x + vx * 0.25 >= pl.left - 35 && x + vx * 0.25 <= pl.right + 35) {
      landY = pl.top;
    }
  }
  const timeToLand = Math.max(0.12, Math.min(0.6, (landY - y) / Math.max(180, vy)));
  const landX = x + vx * timeToLand;

  // Prefer solid anchors near the descent path & slightly above the landing zone (ideal dragline braking angle!)
  const candidates: { x: number; y: number; score: number }[] = [];
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (pl.top >= window.innerHeight - 16) continue;
    const ax = Math.max(pl.left + 4, Math.min(pl.right - 4, (x + landX) * 0.5));
    const ay = pl.top + 2;
    if (ay > y + 24) continue; // Anchor must be above or level with Otto to brake its fall!
    const dist = Math.hypot(ax - x, ay - y);
    if (dist < 28 || dist > 270) continue;
    if (crossesAnyDivider(ax, ay)) continue;
    const horizToLanding = Math.abs(ax - landX);
    const score = 120 - dist * 0.28 - horizToLanding * 0.3 + (pl.kind === 'text' ? 24 : 0);
    candidates.push({ x: ax, y: ay, score });
  }
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const ay = Math.max(w.top + 8, Math.min(w.bottom - 18, y - 48));
    const dist = Math.hypot(w.x - x, ay - y);
    if (dist < 28 || dist > 270) continue;
    if (crossesAnyDivider(w.x, ay)) continue;
    const score = 118 - dist * 0.26 - Math.abs(w.x - landX) * 0.28 + (w.isDivider ? 26 : 0);
    candidates.push({ x: w.x, y: ay, score });
  }
  if (candidates.length === 0) {
    return findSolidWebAnchor({
      x,
      y,
      platforms,
      walls,
      horizontalDividers,
      minDist: 28,
      maxDist: 290,
      preferAbove: true,
      isBreachedAt,
      isHorizontalBreachedAt,
    });
  }
  candidates.sort((a, b) => b.score - a.score);
  return { x: candidates[0].x, y: candidates[0].y };
}

/** A web-pull in progress: Otto walks away from a gripped chunk until it tears out, then drags it. */
interface RipPullTask {
  chunk: RipChunk;
  walkDir: -1 | 1;
  flipped: boolean;
  startedAt: number;
  phase: 'pull' | 'drag';
  tornAt: number;
  /** Extra tension from heaving in place when the way is blocked. */
  heave: number;
  /** Current rope length (Otto reels in slack as it walks). */
  ropeLen: number;
  /** Combo: once torn, throw the chunk at nearby text (it smashes it) instead of dropping it. */
  fling?: boolean;
}

/** A thrown chunk that smashes whatever text it hits. */
interface RipProjectile {
  chunk: RipChunk;
  since: number;
  until: number;
}

/** A bullet tracer in flight (pooled); its hit lands when the streak reaches the end. */
interface DroneTracer {
  active: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  dist: number;
  age: number;
  hit: boolean;
  kind: DroneRectKind | 'none';
  nx: number;
  ny: number;
}

/** First non-transparent background color under (x, y), skipping Otto's own overlay layers. */
function sampleBgAt(x: number, y: number, fallback = '#0b0f18'): string {
  try {
    const els = document.elementsFromPoint(x, y);
    for (const el of els) {
      if (el instanceof HTMLCanvasElement || el.closest('[data-spider-ui="true"]')) continue;
      let cur: Element | null = el;
      while (cur) {
        const bg = window.getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'transparent' && !/^rgba\([^)]*,\s*0\)$/.test(bg)) return bg;
        cur = cur.parentElement;
      }
      break;
    }
  } catch {
    // ignore
  }
  return fallback;
}

/** The exact single character rendered at (x, y), with its box and style (null if none). */
function findCharAt(
  x: number,
  y: number
): { glyph: string; rect: { left: number; top: number; right: number; bottom: number }; font: string; textColor: string; bgColor: string } | null {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  let caret: Range | null = null;
  try {
    caret = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null;
  } catch {
    caret = null;
  }
  if (!caret) return null;
  const node = caret.startContainer;
  if (node.nodeType !== Node.TEXT_NODE) return null;
  const parent = node.parentElement;
  if (!parent || parent.closest('[data-spider-ui="true"]')) return null;
  const txt = node.nodeValue || '';
  const base = caret.startOffset;
  for (const off of [base, base - 1, base + 1, base - 2, base + 2]) {
    if (off < 0 || off >= txt.length || !txt[off].trim()) continue;
    const r = document.createRange();
    r.setStart(node, off);
    r.setEnd(node, off + 1);
    const b = r.getBoundingClientRect();
    if (b.width < 2 || b.height < 6) continue;
    if (x < b.left - 8 || x > b.right + 8 || y < b.top - 6 || y > b.bottom + 6) continue;
    const cs = window.getComputedStyle(parent);
    return {
      glyph: txt[off],
      rect: { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
      font: `${cs.fontStyle === 'italic' ? 'italic ' : ''}${cs.fontWeight || '400'} ${cs.fontSize || '12px'} ${cs.fontFamily || 'monospace'}`,
      textColor: cs.color || '#e2e8f0',
      bgColor: sampleBgAt(b.left + b.width / 2, b.top + b.height / 2),
    };
  }
  return null;
}

function raycastTerrainForFoot(
  rx: number,
  ry: number,
  surface: SurfaceMode,
  platforms: RectBox[],
  currentWall: VerticalWall | null
): { x: number; y: number } {
  if ((surface === 'leftWall' || surface === 'rightWall') && currentWall) {
    const clampedY = Math.max(currentWall.top + 2, Math.min(currentWall.bottom - 2, ry));
    return { x: currentWall.x, y: clampedY };
  }
  if (surface === 'ceiling') {
    return { x: rx, y: CEILING_Y };
  }
  let bestY = ry;
  let bestDist = Infinity;
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (rx >= pl.left + 1 && rx <= pl.right - 1) {
      const dy = pl.top - ry;
      if (dy >= -18 && dy <= 28 && Math.abs(dy) < bestDist) {
        bestDist = Math.abs(dy);
        bestY = pl.top;
      }
    }
  }
  return { x: rx, y: bestY };
}

function computeImpactAnticipation(
  x: number,
  y: number,
  vx: number,
  vy: number,
  platforms: RectBox[],
  walls: VerticalWall[],
  throwWall: RectBox | null
): { anticipation: number; worldDirX: number; worldDirY: number } {
  const speed = Math.hypot(vx, vy);
  if (speed < 95) return { anticipation: 0, worldDirX: 0, worldDirY: 1 };

  let minTti = 0.3;
  let hitDirX = 0;
  let hitDirY = 1;

  if (vy > 70) {
    const footY = y + FOOT_OFFSET;
    for (let i = 0; i < platforms.length; i++) {
      const pl = platforms[i];
      const distY = pl.top - footY;
      if (distY >= -2 && distY < 130) {
        const tti = distY / vy;
        if (tti >= 0 && tti < minTti) {
          const predX = x + vx * tti;
          if (predX >= pl.left - 8 && predX <= pl.right + 8) {
            minTti = tti;
            hitDirX = 0;
            hitDirY = 1;
          }
        }
      }
    }
  }

  if (vy < -70) {
    const topLimit = throwWall ? throwWall.top : CEILING_Y;
    const distY = y - HALF - topLimit;
    if (distY >= -2 && distY < 120) {
      const tti = distY / -vy;
      if (tti >= 0 && tti < minTti) {
        minTti = tti;
        hitDirX = 0;
        hitDirY = -1;
      }
    }
  }

  if (Math.abs(vx) > 85) {
    const checkWall = (wx: number, normalX: number, top: number, bottom: number) => {
      if (vx * normalX >= 0) return;
      const distX = normalX > 0 ? x - FOOT_OFFSET - wx : wx - (x + FOOT_OFFSET);
      if (distX >= -2 && distX < 120) {
        const tti = distX / Math.abs(vx);
        if (tti >= 0 && tti < minTti) {
          const predY = y + vy * tti;
          if (predY >= top - 10 && predY <= bottom + 10) {
            minTti = tti;
            hitDirX = -normalX;
            hitDirY = 0;
          }
        }
      }
    };

    if (throwWall) {
      checkWall(throwWall.left, 1, throwWall.top, throwWall.bottom);
      checkWall(throwWall.right, -1, throwWall.top, throwWall.bottom);
    } else {
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        checkWall(w.x, w.nx, w.top, w.bottom);
      }
    }
  }

  if (minTti >= 0.29) return { anticipation: 0, worldDirX: 0, worldDirY: 1 };
  const proximity = Math.max(0, Math.min(1, 1 - minTti / 0.28));
  const speedWeight = Math.min(1, (speed - 85) / 340);
  return {
    anticipation: Math.min(1, proximity * (0.45 + 0.55 * speedWeight)),
    worldDirX: hitDirX,
    worldDirY: hitDirY,
  };
}

/**
 * RoamSpiderOverlay — Otto's Acrobatic, Curious, Interactive Titanium Spider Companion!
 *
 * - Pixel-exact Range.getClientRects() text-line collision (falls cleanly into empty background air!)
 * - Solid-only web anchors (text, UI buttons, panel dividers, walls, ceiling — NEVER blank background!)
 * - Web pendulum grapple + apex vaults + Verlet rope stretch, stress vibration, sparks & two-half SNAP!
 * - Interactive grab-rescue webs when dragged, last-second fall-catch weight-snap,
 *   and persistent detached mini-desk + laptop web-pull + green dotted dither vanish when dragged off its computer!
 */
export const RoamSpiderOverlay: React.FC = () => {
  const {
    config,
    viewMode,
    streaming,
    awareness,
    pendingQuestion,
    resolveQuestion,
    pendingApproval,
    resolveApproval,
    spiderCommand,
    clearSpiderCommand,
  } = useApp();

  const enabled = config?.spiderEnabled !== false;
  const assistantNick = config?.assistantNickname || 'Otto';
  const healSeconds = config?.spiderHealSeconds ?? 2.5;
  const healSecondsRef = useRef(healSeconds);
  healSecondsRef.current = healSeconds;

  const brainRef = useRef<SpiderBrain | null>(null);
  if (!brainRef.current) {
    brainRef.current = new SpiderBrain();
  }
  const storyDirectorRef = useRef<SpiderStoryDirector | null>(null);
  if (!storyDirectorRef.current) {
    storyDirectorRef.current = new SpiderStoryDirector(performance.now());
  }
  const lastStoryTickRef = useRef(0);
  const stalkingModeRef = useRef(false);
  const lastAnyLiftAtRef = useRef<{ value: number }>({ value: 0 });
  const prevStreamBoxRef = useRef<{ left: number; top: number; right: number; bottom: number } | null>(null);
  const scanVisualRef = useRef<{ rays: SightRayHit[]; until: number; originX: number; originY: number }>({
    rays: [],
    until: 0,
    originX: 0,
    originY: 0,
  });

  const spiderElRef = useRef<HTMLDivElement>(null);
  const notifAnchorRef = useRef<HTMLDivElement>(null);
  const captionAnchorRef = useRef<HTMLDivElement>(null);
  const silkCanvasRef = useRef<HTMLCanvasElement>(null);
  const [visorCaption, setVisorCaption] = useState<string>('');
  const captionUntilRef = useRef(0);

  // Active agent-choreographed multi-step sequence queue + kinetic game-feel timers
  const choreoQueueRef = useRef<{
    steps: SpiderActionStep[];
    current: SpiderActionStep | null;
    stepStartedAt: number;
    waitUntil: number;
  }>({ steps: [], current: null, stepStartedAt: 0, waitUntil: 0 });

  const juiceRef = useRef<{
    emotion: SpiderEmotion;
    emotionUntil: number;
    groomUntil: number;
    crouchUntil: number;
    tuckUntil: number;
    scanUntil: number;
    afterimages: { x: number; y: number; angle: number; age: number; life: number; color: string }[];
    lastAfterimageAt: number;
  }>({
    emotion: 'normal',
    emotionUntil: 0,
    groomUntil: 0,
    crouchUntil: 0,
    tuckUntil: 0,
    scanUntil: 0,
    afterimages: [],
    lastAfterimageAt: 0,
  });

  const setTemporaryEmotion = useCallback((emotion: SpiderEmotion, durationMs: number, caption?: string) => {
    const now = performance.now();
    juiceRef.current.emotion = emotion;
    juiceRef.current.emotionUntil = now + durationMs;
    if (caption) {
      setVisorCaption(caption.slice(0, 48));
      captionUntilRef.current = now + Math.max(durationMs, 2400);
    }
  }, []);

  const footTargetsRef = useRef<SpiderFootTarget[] | null>(null);
  const plantedFeetRef = useRef<PlantedFoot[]>([]);
  const braceRef = useRef<SpiderBraceState>({
    anticipation: 0,
    impactShock: 0,
    impactDirX: 0,
    impactDirY: 1,
    curiousTilt: 0,
    curiosity: 0,
    probeSide: 0,
    grappleActive: 0,
    grappleDirX: 0,
    grappleDirY: -1,
  });

  const fireEmitterRef = useRef<FireEmitterState>({
    active: false,
    beamMode: 'flame',
    x: 0,
    y: 0,
    dirX: 0,
    dirY: -1,
    healSeconds: 2.5,
    domain: null,
    obstacles: [],
    pendingImpulses: [],
    breaches: [],
    tunnels: [],
  });

  // Temporary excavated divider breaches + subterranean tunnels + active excavation mission
  const breachesRef = useRef<ActiveDividerBreach[]>([]);
  const tunnelsRef = useRef<ActiveTunnel[]>([]);
  const nextBreachIdRef = useRef(1);
  const breachTaskRef = useRef<BreachTask | null>(null);
  const ripTaskRef = useRef<RipPullTask | null>(null);
  // Chunks thrown at text (they smash what they hit).
  const projectilesRef = useRef<RipProjectile[]>([]);

  // Drones: the fleet, a fixed pool of bullet tracers, cached hit rects, and throttles.
  const dronesRef = useRef<{
    list: SpiderDrone[];
    tracers: DroneTracer[];
    rects: DroneRect[];
    rectsAt: number;
    lastGlyphKnockAt: number;
    lastLaunchAt: number;
  }>({
    list: [],
    tracers: Array.from({ length: MAX_TRACERS }, () => ({
      active: false,
      x0: 0,
      y0: 0,
      x1: 0,
      y1: 0,
      dist: 0,
      age: 0,
      hit: false,
      kind: 'none' as DroneRectKind | 'none',
      nx: 0,
      ny: 0,
    })),
    rects: [],
    rectsAt: -1,
    lastGlyphKnockAt: 0,
    lastLaunchAt: 0,
  });
  const droneRayRef = useRef(makeRayHit());

  // Verlet Silk (primary swing/fallCatch/laptopPull + MULTI-STRAND grab-rescue tug-of-war!) + Snap Halves + Stress Particles + Detached Desk/Laptop Props
  const silkStateRef = useRef<{
    active: ActiveSilk | null;
    rescueStrands: ActiveSilk[];
    snapped: SnappedSilkHalf[];
    particles: SilkParticle[];
    desk: DetachedDeskProp | null;
    laptop: DetachedLaptopProp | null;
    nextGrabRescueAt: number;
    pointerTargetX: number;
    pointerTargetY: number;
  }>({
    active: null,
    rescueStrands: [],
    snapped: [],
    particles: [],
    desk: null,
    laptop: null,
    nextGrabRescueAt: 0,
    pointerTargetX: 0,
    pointerTargetY: 0,
  });

  const worldRef = useRef<{
    panels: RectBox[];
    platforms: RectBox[];
    structuralPlatforms: RectBox[];
    textPlatforms: RectBox[];
    walls: VerticalWall[];
    horizontalDividers: HorizontalDividerSpan[];
    streamingBox: { left: number; top: number; right: number; bottom: number } | null;
    updatedAt: number;
    wallsUpdatedAt: number;
    streamBoxUpdatedAt: number;
  }>({
    panels: [],
    platforms: [],
    structuralPlatforms: [],
    textPlatforms: [],
    walls: [],
    horizontalDividers: [],
    streamingBox: null,
    updatedAt: 0,
    wallsUpdatedAt: 0,
    streamBoxUpdatedAt: 0,
  });

  const physRef = useRef({
    x: typeof window !== 'undefined' ? Math.max(120, window.innerWidth - 160) : 600,
    y: typeof window !== 'undefined' ? Math.max(120, window.innerHeight - 130) : 400,
    vx: 0,
    vy: 0,
    angle: 0,
    angVel: 0,
    surface: 'air' as SurfaceMode,
    currentPlatform: null as RectBox | null,
    currentWall: null as VerticalWall | null,
    desiredWall: null as VerticalWall | null,
    wallTargetY: 200,
    wallDetachUntil: 0,
    fallStartY: 0,
    fallCatchAttempted: false,
    targetX: typeof window !== 'undefined' ? Math.max(120, window.innerWidth - 160) : 600,
    targetY: typeof window !== 'undefined' ? Math.max(120, window.innerHeight - 130) : 400,
    energy: 1.0,
    curiousUntil: 0,
    curiousTiltTarget: 0,
    probeSide: 0 as -1 | 0 | 1,
    shockPos: 0,
    shockVel: 0,
    lastImpactLocalX: 0,
    lastImpactLocalY: 1,
    deskUntil: 0,
    lastDeskAt: Date.now() - 14_000,
    fireUntil: 0,
    fireStartedAt: 0,
    fireDurationMs: 3000,
    fireAngleStart: -Math.PI * 0.5,
    fireAngleEnd: -Math.PI * 0.5,
    fireDirX: 0,
    fireDirY: -1,
    lastFireAt: Date.now() - 8_000,
    lastYankAt: Date.now() - 7_000,
    lastBreachAt: Date.now() - 8_000,
    lastTunnelAt: Date.now() - 9_000,
    lastOuterProbeAt: Date.now() - 22_000,
    lastWebAt: Date.now() - 8_000,
    nextDecisionAt: Date.now() + 2400,
    lastActivityAt: Date.now(),
    grabbed: false,
    sleeping: false,
    bounceImpact: 0,
    dragStartX: 0,
    dragStartY: 0,
    grabOffsetX: 0,
    grabOffsetY: 0,
    dragMoved: false,
    throwWall: null as RectBox | null,
    pointerSamples: [] as { x: number; y: number; t: number }[],
    lastPointerX: 0,
    lastPointerY: 0,
    lookX: 0,
    lookY: 0,
    moveSpeed: 0,
  });

  const [mechState, setMechState] = useState<OmniMechState>('idle');
  const kinematicsRef = useRef<SpiderKinematics>({
    speed: 0,
    lookX: 0,
    lookY: 0,
    impact: 0,
    angle: 0,
  });
  const [notifDismissedId, setNotifDismissedId] = useState<string>('');

  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const awarenessRef = useRef(awareness);
  awarenessRef.current = awareness;
  const pendingQRef = useRef(pendingQuestion);
  pendingQRef.current = pendingQuestion;
  const pendingAppRef = useRef(pendingApproval);
  pendingAppRef.current = pendingApproval;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  // OS "reduce motion": Otto stays calm — no autonomous swings, lasers, tunnels,
  // breaches, startled leaps or speed smears. Explicit /spider commands still run when asked.
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Deferred one-shot timers and an in-progress drag's window listeners must not outlive the overlay.
  const pendingTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const timers = pendingTimersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);
  const scheduleTimer = useCallback((fn: () => void, ms: number) => {
    const timers = pendingTimersRef.current;
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  }, []);

  // Last position known to be legal w.r.t. solid dividers (decides which side Otto belongs on).
  const lastLegalPosRef = useRef<{ x: number; y: number } | null>(null);

  const applyImpactShock = useCallback((intensity: number, worldNormalX: number, worldNormalY: number) => {
    const p = physRef.current;
    const clamped = Math.max(0.2, Math.min(1, intensity));
    p.bounceImpact = Math.max(p.bounceImpact, clamped);
    p.shockPos = Math.max(p.shockPos, clamped * 0.72);
    p.shockVel = Math.max(p.shockVel, clamped * 6.5);

    const rad = (p.angle * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const vx = -Math.sin(rad);
    const vy = Math.cos(rad);
    const inX = -worldNormalX;
    const inY = -worldNormalY;
    p.lastImpactLocalX = inX * ux + inY * uy;
    p.lastImpactLocalY = inX * vx + inY * vy;
  }, []);

  const startCuriousPause = useCallback((durationMs: number, probe: -1 | 0 | 1 = 0) => {
    const p = physRef.current;
    p.curiousUntil = performance.now() + durationMs;
    p.curiousTiltTarget = (Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 6.5);
    p.probeSide = probe;
  }, []);

  /** Build a Verlet silk strand object anchored strictly to a solid point (or left-behind laptop) */
  const buildSilkStrand = useCallback(
    (
      mode: ActiveSilk['mode'],
      ax: number,
      ay: number,
      opts?: {
        restLen?: number;
        maxDurationMs?: number;
        breakStrain?: number;
        catchSpeed?: number;
        chains?: number;
        yankMaterial?: 'divider' | 'text' | 'wall';
      }
    ): ActiveSilk | null => {
      const p = physRef.current;
      const dist = Math.hypot(ax - p.x, ay - p.y);
      if (dist < 22) return null;
      const nodes: VerletNode[] = [];
      for (let i = 0; i <= ROPE_SEGMENTS; i++) {
        const t = i / ROPE_SEGMENTS;
        const nx = ax + (p.x - ax) * t;
        const ny = ay + (p.y - ay) * t;
        nodes.push({ x: nx, y: ny, ox: nx, oy: ny });
      }
      for (let k = 0; k < 5; k++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 25 + Math.random() * 55;
        silkStateRef.current.particles.push({
          x: ax,
          y: ay,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          size: 1.5 + Math.random() * 1.4,
          age: 0,
          life: 0.25 + Math.random() * 0.2,
          color: '#E0FBFF',
          kind: 'spark',
        });
      }
      return {
        mode,
        nodes,
        restLen: opts?.restLen ?? dist,
        anchorX: ax,
        anchorY: ay,
        startedAt: performance.now(),
        maxDurationMs: opts?.maxDurationMs ?? 1900,
        strain: 1,
        breakStrain: opts?.breakStrain ?? 1.38,
        catchSpeed: opts?.catchSpeed ?? 0,
        swungChains: opts?.chains ?? 0,
        yankMaterial: opts?.yankMaterial,
      };
    },
    []
  );

  const createSilkStrand = useCallback(
    (
      mode: ActiveSilk['mode'],
      ax: number,
      ay: number,
      opts?: {
        restLen?: number;
        maxDurationMs?: number;
        breakStrain?: number;
        catchSpeed?: number;
        chains?: number;
        yankMaterial?: 'divider' | 'text' | 'wall';
      }
    ) => {
      const strand = buildSilkStrand(mode, ax, ay, opts);
      if (!strand) return false;
      silkStateRef.current.active = strand;
      return true;
    },
    [buildSilkStrand]
  );

  /** Snap any given silk strand into TWO recoiling Verlet whips + stress snap particle burst! */
  const snapSilkStrand = useCallback((silk: ActiveSilk, withRecoilImpulse = true) => {
    const st = silkStateRef.current;
    const nodes = silk.nodes;
    const mid = Math.max(2, Math.min(nodes.length - 3, Math.floor(nodes.length * (0.4 + Math.random() * 0.25))));
    const breakPt = nodes[mid];
    const segLen = Math.max(4, silk.restLen / ROPE_SEGMENTS);

    const halfA = nodes.slice(0, mid + 1).map((n) => ({ ...n }));
    const tipA = halfA[halfA.length - 1];
    tipA.ox = tipA.x - (silk.anchorX - breakPt.x) * 0.08;
    tipA.oy = tipA.y - (silk.anchorY - breakPt.y) * 0.08;
    st.snapped.push({ nodes: halfA, segLen: segLen * 0.85, pinFirst: true, age: 0, life: 0.65 });

    const halfB = nodes.slice(mid).map((n) => ({ ...n }));
    const tipB = halfB[0];
    const p = physRef.current;
    tipB.ox = tipB.x - (p.x - breakPt.x) * 0.08;
    tipB.oy = tipB.y - (p.y - breakPt.y) * 0.08;
    st.snapped.push({ nodes: halfB, segLen: segLen * 0.85, pinFirst: false, age: 0, life: 0.65 });

    for (let k = 0; k < 18; k++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 145;
      st.particles.push({
        x: breakPt.x + (Math.random() - 0.5) * 6,
        y: breakPt.y + (Math.random() - 0.5) * 6,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 20,
        size: k < 8 ? 2.1 + Math.random() * 1.5 : 3.2 + Math.random() * 2.8,
        age: 0,
        life: 0.35 + Math.random() * 0.45,
        color: k < 5 ? '#FFF8D6' : k < 12 ? '#7DF9FF' : '#E0FBFF',
        kind: k < 11 ? 'spark' : 'fiber',
      });
    }

    if (withRecoilImpulse && !p.grabbed) {
      p.angVel += (Math.random() < 0.5 ? -1 : 1) * (240 + Math.random() * 180);
      p.bounceImpact = Math.max(p.bounceImpact, 0.45);
    }
  }, []);

  const snapActiveSilk = useCallback(
    (withRecoilImpulse = true) => {
      const st = silkStateRef.current;
      if (!st.active) return;
      const s = st.active;
      st.active = null;
      snapSilkStrand(s, withRecoilImpulse);
    },
    [snapSilkStrand]
  );

  /** Check if a temporary laser-burned breach hole is currently open & passable at vertical divider (divX, y) */
  const isDividerBreachedAt = useCallback((divX: number, y: number, nowPerf = performance.now()): boolean => {
    return isBreachPassableAt({
      breaches: breachesRef.current,
      orientation: 'vertical',
      wallPos: divX,
      along: y,
      nowPerf,
    });
  }, []);

  /** Check if a temporary laser-burned breach hole is currently open & passable at horizontal divider (divY, x) */
  const isHorizontalDividerBreachedAt = useCallback((divY: number, x: number, nowPerf = performance.now()): boolean => {
    return isBreachPassableAt({
      breaches: breachesRef.current,
      orientation: 'horizontal',
      wallPos: divY,
      along: x,
      nowPerf,
    });
  }, []);

  /** Launch an acrobatic web pendulum swing to a real solid UI/text/divider anchor (never shooting through solid dividers!) */
  const launchAcrobaticSwing = useCallback(
    (preferDirX = 0, chains = 0): boolean => {
      const p = physRef.current;
      const { platforms, walls, horizontalDividers } = worldRef.current;
      const nowPerf = performance.now();
      const pick = () =>
        findSolidWebAnchor({
          x: p.x,
          y: p.y,
          platforms,
          walls,
          horizontalDividers,
          minDist: 75,
          maxDist: 380,
          preferAbove: true,
          preferDirX,
          isBreachedAt: (dx, hy) => isDividerBreachedAt(dx, hy, nowPerf),
          isHorizontalBreachedAt: (dy, hx) => isHorizontalDividerBreachedAt(dy, hx, nowPerf),
        });
      let anchor = pick();
      // On the ground, a line to something barely overhead only drags Otto along the floor: look for a higher one.
      for (let tries = 0; tries < 5 && anchor && p.surface === 'floor' && anchor.y > p.y - 110; tries++) {
        const again = pick();
        if (again && again.y < anchor.y) anchor = again;
      }
      if (!anchor) return false;

      const dist = Math.hypot(anchor.x - p.x, anchor.y - p.y);
      // From the ground to something well overhead, a swing just arcs back down a few feet away.
      // Climb the line instead: reel in to get up there, or hang a while and lower back down.
      const climb = chains === 0 && p.surface === 'floor' && anchor.y < p.y - 110;
      let reel: SilkReel | undefined;
      if (climb) {
        const platform =
          platforms.find(
            (pl) =>
              anchor.x >= pl.left &&
              anchor.x <= pl.right &&
              Math.abs(pl.top + Math.min(4, pl.height * 0.35) - anchor.y) < 0.5
          ) ?? null;
        const canMount = platform ? 'platform' : anchor.y === CEILING_Y ? 'ceiling' : 'none';
        const mount = canMount !== 'none' && Math.random() < 0.72 ? canMount : 'none';
        reel = {
          phase: 'in',
          mount,
          platform: mount === 'platform' ? platform : null,
          // Short enough that it really dangles clear of the floor, under the anchor.
          hangLen: Math.max(40, (p.y - anchor.y) * (0.35 + Math.random() * 0.25)),
          hangUntil: 0,
          startY: p.y,
        };
      }
      const ok = createSilkStrand('swing', anchor.x, anchor.y, {
        restLen: climb ? dist : dist * 0.96,
        maxDurationMs: climb ? 12_000 : Math.min(1800, Math.max(850, dist * 4.5)),
        breakStrain: climb ? 2.4 : 1.75,
        chains,
      });
      if (!ok) return false;
      if (reel && silkStateRef.current.active) silkStateRef.current.active.reel = reel;

      p.sleeping = false;
      p.deskUntil = 0;
      p.curiousUntil = 0;
      p.surface = 'web';
      p.currentPlatform = null;
      p.currentWall = null;
      p.desiredWall = null;
      p.lastWebAt = Date.now();
      if (climb) {
        // A small hop to get its feet off the ground; the reel does the rest.
        p.vx = Math.sign(anchor.x - p.x) * 30;
        p.vy = -90;
        return true;
      }
      // Give Otto an acrobatic vault kick perpendicular to the silk for a wide pendulum swing!
      const dx = anchor.x - p.x;
      const swingSide = Math.sign(dx) || (preferDirX || (Math.random() < 0.5 ? 1 : -1));
      p.vx = swingSide * (175 + Math.random() * 110);
      p.vy = Math.min(p.vy, -120);
      return true;
    },
    [createSilkStrand, isDividerBreachedAt, isHorizontalDividerBreachedAt]
  );

  /** Trigger omnidirectional sweeping (or pinpoint focused) Plasma Fire OR Chain-Lightning Tazer Laser */
  const triggerFireBreath = useCallback(
    (
      durationMs = 2600,
      aimAt?: { x: number; y: number },
      opts?: { focused?: boolean; recordArson?: boolean; beamMode?: 'flame' | 'tazer' }
    ) => {
    const p = physRef.current;
    const now = performance.now();
    // Reuse fresh world geometry (<300ms) to avoid forcing synchronous reflows mid-scroll/stream
    let geo = worldRef.current;
    if (!geo.updatedAt || now - geo.updatedAt > 300) {
      const sampled = sampleWorldGeometry();
      geo = { ...sampled, updatedAt: now, wallsUpdatedAt: now, streamBoxUpdatedAt: now };
      worldRef.current = geo;
    }
    const arsonMastery = brainRef.current?.getMastery('arson_laser') ?? 0.2;

    const fullDomain = {
      left: 4,
      top: CEILING_Y,
      right: window.innerWidth - 4,
      bottom: window.innerHeight - 4,
      width: window.innerWidth - 8,
      height: window.innerHeight - CEILING_Y - 4,
    };

    const dividerObstacles = geo.walls
      .filter((w) => w.isDivider && w.nx === 1)
      .map((w) => ({
        left: w.x - 5,
        top: w.top,
        right: w.x + 5,
        bottom: w.bottom,
        kind: 'divider' as const,
        bgColor: '#0b0f18',
        borderColor: '#1e3a5f',
        textColor: '#38bdf8',
      }));

    const textObstacles = geo.platforms
      .filter((pl) => pl.kind === 'text')
      .map((pl) => ({
        left: pl.left,
        top: pl.top,
        right: pl.right,
        bottom: pl.bottom,
        kind: 'text' as const,
        text: pl.text,
        font: pl.font,
        textColor: pl.textColor,
        bgColor: pl.bgColor,
        borderColor: pl.borderColor,
      }));

    // Ledges (panel edges, toolbars) are "ground" the laser can chew a channel into.
    const groundObstacles = geo.platforms
      .filter((pl) => pl.kind === 'ledge' && pl.width > 30 && pl.height <= 16)
      .map((pl) => ({
        left: pl.left,
        top: pl.top,
        right: pl.right,
        bottom: pl.bottom,
        kind: 'text' as const,
        bgColor: pl.bgColor,
        borderColor: pl.borderColor,
        textColor: pl.borderColor || '#475569',
      }));

    const allTargets = [...dividerObstacles, ...textObstacles, ...groundObstacles];

    let baseAngle: number | null = aimAt ? Math.atan2(aimAt.y - p.y, aimAt.x - p.x) : null;
    if (baseAngle === null && Math.random() < 0.78 && allTargets.length > 0) {
      const candidates = allTargets
        .map((ob) => {
          const cx = (ob.left + ob.right) * 0.5;
          const cy = Math.max(ob.top + 12, Math.min(ob.bottom - 12, p.y + (Math.random() - 0.5) * 180));
          const dist = Math.hypot(cx - p.x, cy - p.y);
          return { ob, cx, cy, dist };
        })
        .filter((c) => c.dist >= 36 && c.dist <= 440);

      if (candidates.length > 0) {
        const pick = candidates[Math.floor(Math.random() * Math.min(candidates.length, 10))];
        baseAngle = Math.atan2(pick.cy - p.y, pick.cx - p.x);
      }
    }

    if (baseAngle === null) {
      if (p.surface === 'leftWall') {
        baseAngle = (Math.random() - 0.5) * 1.4;
      } else if (p.surface === 'rightWall') {
        baseAngle = Math.PI + (Math.random() - 0.5) * 1.4;
      } else if (p.surface === 'ceiling') {
        baseAngle = Math.PI * 0.5 + (Math.random() - 0.5) * 1.5;
      } else {
        const dirs = [-Math.PI * 0.5, -Math.PI * 0.78, -Math.PI * 0.22, Math.PI * 0.94, 0.06];
        baseAngle = dirs[Math.floor(Math.random() * dirs.length)];
      }
    }

    const sweepDir = Math.random() < 0.5 ? 1 : -1;
    const sweepSpan = opts?.focused
      ? (0.07 + Math.random() * 0.05) * sweepDir
      : (0.34 + arsonMastery * 0.34 + Math.random() * 0.28) * sweepDir;
    const startAngle = baseAngle - sweepSpan * 0.5;
    const endAngle = baseAngle + sweepSpan * 0.5;

    p.sleeping = false;
    p.deskUntil = 0;
    p.curiousUntil = 0;
    p.lastActivityAt = Date.now();
    p.lastFireAt = Date.now();
    p.fireStartedAt = now;
    p.fireDurationMs = durationMs;
    p.fireAngleStart = startAngle;
    p.fireAngleEnd = endAngle;
    p.fireDirX = Math.cos(startAngle);
    p.fireDirY = Math.sin(startAngle);
    p.lookX = Math.max(-1, Math.min(1, p.fireDirX));
    p.lookY = Math.max(-1, Math.min(1, p.fireDirY));
    p.fireUntil = now + durationMs;

    const existingImpulses = fireEmitterRef.current.pendingImpulses || [];
    const existingBreaches = fireEmitterRef.current.breaches || [];
    const existingTunnels = fireEmitterRef.current.tunnels || [];
    const beamMode = opts?.beamMode || 'flame';
    const prevEm = fireEmitterRef.current;
    fireEmitterRef.current = {
      // Keep torn chunks, their crumbs and queued blasts alive across a new beam.
      rips: prevEm.rips,
      pendingDebris: prevEm.pendingDebris,
      pendingBlasts: prevEm.pendingBlasts,
      pendingFires: prevEm.pendingFires,
      pendingDouses: prevEm.pendingDouses,
      active: true,
      beamMode,
      x: p.x + p.fireDirX * 5.5,
      y: p.y + p.fireDirY * 5.5 + (p.surface === 'floor' ? 2.2 : 0),
      dirX: p.fireDirX,
      dirY: p.fireDirY,
      healSeconds: healSecondsRef.current,
      domain: fullDomain,
      obstacles: allTargets,
      pendingImpulses: existingImpulses,
      breaches: existingBreaches,
      tunnels: existingTunnels,
    };
    if (opts?.recordArson !== false) {
      brainRef.current?.recordSkillOutcome(beamMode === 'tazer' ? 'tazer_chain' : 'arson_laser', 0.9);
    }
  }, []);

  /** Ground-Anchored Destructive Web-Yank: grips surface with all 8 feet & rips a small self-healing chunk off a target! */
  const launchWebYank = useCallback(
    (target: { x: number; y: number; material: 'divider' | 'text' | 'wall' }): boolean => {
      const p = physRef.current;
      const dist = Math.hypot(target.x - p.x, target.y - p.y);
      if (dist < 30 || dist > 220) return false;
      // Silk never threads through an unbreached divider (a divider target counts on its near face only).
      const nowPerf = performance.now();
      if (
        segmentCrossesSolidDivider(p.x, p.y, target.x, target.y, getUniqueDividers(worldRef.current.walls), (dx, hy) =>
          isDividerBreachedAt(dx, hy, nowPerf)
        )
      ) {
        return false;
      }
      const ok = createSilkStrand('webYank', target.x, target.y, {
        restLen: dist * 0.88,
        maxDurationMs: 820,
        breakStrain: 1.5,
        yankMaterial: target.material,
      });
      if (!ok) return false;
      p.sleeping = false;
      p.deskUntil = 0;
      p.curiousUntil = 0;
      p.lastYankAt = Date.now();
      p.vx = 0;
      p.vy = 0;
      return true;
    },
    [createSilkStrand, isDividerBreachedAt]
  );

  // ---------------- WEB RIPS: tear chunks of text / ground out with silk tension ----------------

  const emitRipDebris = useCallback((d: RipDebris) => {
    const em = fireEmitterRef.current;
    if (!em.pendingDebris) em.pendingDebris = [];
    if (em.pendingDebris.length < 300) em.pendingDebris.push(d);
  }, []);

  const ensureFireDomain = useCallback(() => {
    if (fireEmitterRef.current.domain) return;
    fireEmitterRef.current.domain = {
      left: 4,
      top: CEILING_Y,
      right: window.innerWidth - 4,
      bottom: window.innerHeight - 4,
      width: window.innerWidth - 8,
      height: window.innerHeight - CEILING_Y - 4,
    };
  }, []);

  /**
   * Build a rip chunk at a web anchor point: a single character if it's text, otherwise a mound of
   * "ground" (divider, ceiling, panel ledge, window edge). Null where there's nothing to rip.
   */
  const buildRipAt = useCallback(
    (ax: number, ay: number, fromX: number, fromY: number, size = 15): RipChunk | null => {
      const { platforms, walls } = worldRef.current;
      const vh = window.innerHeight;
      if (ay >= vh - 10) return null; // the window floor has no material showing
      const heal = healSecondsRef.current;
      let surface: RipSurface | null = null;
      let inX = 0;
      let inY = 0;
      let bg = '#0b0f18';
      let surfaceColor = '#3f3f46';
      const textPl = platforms.find(
        (pl) => pl.kind === 'text' && ax >= pl.left - 2 && ax <= pl.right + 2 && ay >= pl.top - 4 && ay <= pl.bottom + 4
      );
      if (textPl) {
        const midY = (textPl.top + textPl.bottom) / 2;
        const ch = findCharAt(ax, Math.max(textPl.top + 2, Math.min(textPl.bottom - 2, ay))) || findCharAt(ax, midY);
        if (ch) {
          const gx = (ch.rect.left + ch.rect.right) / 2;
          const gy = (ch.rect.top + ch.rect.bottom) / 2;
          return createRipChunk({
            surface: 'text',
            x: gx,
            y: gy,
            inwardX: gx - fromX,
            inwardY: gy - fromY,
            glyph: ch.glyph,
            font: ch.font,
            textColor: ch.textColor,
            bgColor: ch.bgColor,
            glyphRect: ch.rect,
            healSeconds: heal,
          });
        }
      }
      if (Math.abs(ay - CEILING_Y) <= 5) {
        surface = 'ceiling';
        inY = -1;
        bg = sampleBgAt(ax, CEILING_Y - 10, '#0d111a');
        surfaceColor = '#27272a';
      } else {
        const w = walls.find((wl) => Math.abs(wl.x - ax) <= 5 && ay >= wl.top - 2 && ay <= wl.bottom + 2);
        if (w) {
          surface = w.isDivider ? 'divider' : 'wall';
          inX = Math.sign(ax - fromX) || -w.nx;
          bg = sampleBgAt(ax - inX * 8, ay);
          surfaceColor = w.isDivider ? '#3f3f46' : '#27272a';
        } else {
          const ledge = platforms.find(
            (pl) => pl.kind === 'ledge' && pl.top < vh - 10 && ax >= pl.left && ax <= pl.right && Math.abs(ay - pl.top) <= 7
          );
          if (ledge) {
            surface = 'ledge';
            inY = 1;
            bg = sampleBgAt(ax, ledge.top + 10);
          }
        }
      }
      if (!surface) return null;
      // Walls and dividers carry wiring; ledges and the ceiling sometimes do.
      const wired = surface === 'divider' || surface === 'wall' ? Math.random() < 0.9 : Math.random() < 0.6;
      return createRipChunk({
        surface,
        x: ax,
        y: surface === 'ceiling' ? CEILING_Y : ay,
        inwardX: inX,
        inwardY: inY,
        radius: size,
        bgColor: bg,
        surfaceColor,
        healSeconds: heal,
        wireCount: wired ? 2 + Math.floor(Math.random() * 3) : 0,
      });
    },
    []
  );

  /** Add a chunk to the world (the effects canvas draws it). */
  const addRip = useCallback(
    (chunk: RipChunk) => {
      ensureFireDomain();
      fireEmitterRef.current.healSeconds = healSecondsRef.current;
      if (!fireEmitterRef.current.rips) fireEmitterRef.current.rips = [];
      const rips = fireEmitterRef.current.rips;
      // Keep it bounded: the oldest loose chunk goes first.
      if (rips.length >= MAX_RIPS) {
        const idx = rips.findIndex((r) => r.stage !== 'straining' && !r.attached);
        rips.splice(idx >= 0 ? idx : 0, 1);
      }
      rips.push(chunk);
    },
    [ensureFireDomain]
  );

  /** Tension snapped the anchor instead of the silk: rip the anchor out and fling it at (towardX, towardY). */
  const ripAnchorOut = useCallback(
    (ax: number, ay: number, towardX: number, towardY: number, speed = 240): boolean => {
      const chunk = buildRipAt(ax, ay, towardX, towardY, 11 + Math.random() * 6);
      if (!chunk) return false;
      addRip(chunk);
      tearRip(chunk, towardX - chunk.x, towardY - chunk.y, speed, emitRipDebris);
      brainRef.current?.recordSkillOutcome('web_yank_rip', 0.85);
      return true;
    },
    [addRip, buildRipAt, emitRipDebris]
  );

  /** Choose something to rip near Otto: a character of text, a divider, a ledge, the ceiling or a window edge. */
  const pickRipTarget = useCallback(
    (px: number, py: number, near?: { x: number; y: number }): RipChunk | null => {
      const { platforms, walls } = worldRef.current;
      const nowPerf = performance.now();
      const dividers = getUniqueDividers(walls);
      const clear = (tx: number, ty: number) =>
        !segmentCrossesSolidDivider(px, py, tx, ty, dividers, (dx, hy) => isDividerBreachedAt(dx, hy, nowPerf));
      if (near) {
        // Aimed: grip right there (or just beside it) if it's in reach.
        for (let k = 0; k < 6; k++) {
          const jx = near.x + (k === 0 ? 0 : (Math.random() - 0.5) * 18);
          const jy = near.y + (k === 0 ? 0 : (Math.random() - 0.5) * 8);
          const d = Math.hypot(jx - px, jy - py);
          if (d < 36 || d > 290 || !clear(jx, jy)) continue;
          const chunk = buildRipAt(jx, jy, px, py, 14 + Math.random() * 8);
          if (chunk) return chunk;
        }
      }
      const cands: { x: number; y: number; w: number }[] = [];
      const cur = physRef.current.currentPlatform;
      for (const pl of platforms) {
        if (pl === cur) continue;
        if (pl.kind === 'text') {
          const cy = (pl.top + pl.bottom) / 2;
          const x = pl.left + 4 + Math.random() * Math.max(1, pl.width - 8);
          const d = Math.hypot(x - px, cy - py);
          if (d >= 60 && d <= 230 && clear(x, cy)) cands.push({ x, y: cy, w: 1.3 });
        } else if (pl.kind === 'ledge' && pl.top < window.innerHeight - 10 && pl.top < py - 30) {
          const x = Math.max(pl.left + 10, Math.min(pl.right - 10, px + (Math.random() - 0.5) * 220));
          const d = Math.hypot(x - px, pl.top - py);
          if (d >= 60 && d <= 230 && clear(x, pl.top)) cands.push({ x, y: pl.top, w: 0.7 });
        }
      }
      for (const div of dividers) {
        const side = px < div.x ? -1 : 1;
        const y = Math.max(div.top + 20, Math.min(div.bottom - 20, py - 20 - Math.random() * 90));
        const d = Math.hypot(div.x - px, y - py);
        if (d >= 50 && d <= 230 && clear(div.x + side * 3, y)) cands.push({ x: div.x + side * 2, y, w: 1 });
      }
      if (py - CEILING_Y >= 60 && py - CEILING_Y <= 240) {
        const x = Math.max(20, Math.min(window.innerWidth - 20, px + (Math.random() - 0.5) * 170));
        if (clear(x, CEILING_Y)) cands.push({ x, y: CEILING_Y, w: 0.8 });
      }
      for (const wx of [4, window.innerWidth - 4]) {
        const y = py - 20 - Math.random() * 80;
        const d = Math.hypot(wx - px, y - py);
        if (d >= 50 && d <= 220 && y > CEILING_Y + 20 && clear(wx, y)) cands.push({ x: wx, y, w: 0.5 });
      }
      for (let tries = 0; tries < 6 && cands.length > 0; tries++) {
        const total = cands.reduce((a, c) => a + c.w, 0);
        let roll = Math.random() * total;
        let idx = 0;
        while (idx < cands.length - 1 && roll > cands[idx].w) {
          roll -= cands[idx].w;
          idx++;
        }
        const c = cands.splice(idx, 1)[0];
        const chunk = buildRipAt(c.x, c.y, px, py, 13 + Math.random() * 9);
        if (chunk) return chunk;
      }
      return null;
    },
    [buildRipAt, isDividerBreachedAt]
  );

  /**
   * Mischief: web a chunk of text / ground, then walk the other way until it tears out.
   * Walks away from the target if that way is clear, otherwise the other way.
   */
  const launchWebPull = useCallback((near?: { x: number; y: number }, opts?: { fling?: boolean }): boolean => {
    const p = physRef.current;
    if (p.surface !== 'floor' || !p.currentPlatform || ripTaskRef.current || silkStateRef.current.active) return false;
    const chunk = pickRipTarget(p.x, p.y, near);
    if (!chunk) return false;
    const dist = Math.hypot(chunk.x - p.x, chunk.y - p.y);
    if (!createSilkStrand('webPull', chunk.x, chunk.y, { restLen: dist, maxDurationMs: 12_000, breakStrain: 99 })) return false;
    addRip(chunk);
    const away: -1 | 1 = p.x >= chunk.x ? 1 : -1;
    ripTaskRef.current = {
      chunk,
      walkDir: away,
      flipped: false,
      startedAt: performance.now(),
      phase: 'pull',
      tornAt: 0,
      heave: 0,
      ropeLen: dist,
      fling: Boolean(opts?.fling),
    };
    p.sleeping = false;
    p.deskUntil = 0;
    p.curiousUntil = 0;
    p.lastYankAt = Date.now();
    p.vx = 0;
    p.vy = 0;
    return true;
  }, [addRip, createSilkStrand, pickRipTarget]);

  // ---------------- BLASTS, DRONES & COMBOS ----------------

  /** Make sure the effects canvas knows the live text / divider rects (for shard glyphs and cavity colors). */
  const syncFireObstacles = useCallback(() => {
    const em = fireEmitterRef.current;
    const { platforms, walls, updatedAt } = worldRef.current;
    const stamp = (em as FireEmitterState & { obstaclesAt?: number }).obstaclesAt;
    if (em.active || (stamp === updatedAt && em.obstacles.length > 0)) return;
    const obs: FireEmitterState['obstacles'] = [];
    for (const w of walls) {
      if (!w.isDivider || w.nx !== 1) continue;
      obs.push({ left: w.x - 5, top: w.top, right: w.x + 5, bottom: w.bottom, kind: 'divider', bgColor: '#0b0f18', borderColor: '#1e3a5f', textColor: '#38bdf8' });
    }
    for (const pl of platforms) {
      if (pl.kind !== 'text') continue;
      obs.push({
        left: pl.left,
        top: pl.top,
        right: pl.right,
        bottom: pl.bottom,
        kind: 'text',
        text: pl.text,
        font: pl.font,
        textColor: pl.textColor,
        bgColor: pl.bgColor,
        borderColor: pl.borderColor,
      });
    }
    em.obstacles = obs;
    (em as FireEmitterState & { obstaclesAt?: number }).obstaclesAt = updatedAt;
  }, []);

  /** Knock the character at (x, y) clean out of its line and send it flying. */
  const knockGlyphOut = useCallback(
    (x: number, y: number, vx: number, vy: number): boolean => {
      const ch = findCharAt(x, y);
      if (!ch) return false;
      const gx = (ch.rect.left + ch.rect.right) / 2;
      const gy = (ch.rect.top + ch.rect.bottom) / 2;
      const rips = fireEmitterRef.current.rips;
      // Already torn out (its cavity is still open): leave it.
      if (rips && rips.some((r) => r.surface === 'text' && Math.abs(r.originX - gx) < 1 && Math.abs(r.originY - gy) < 1)) return false;
      const chunk = createRipChunk({
        surface: 'text',
        x: gx,
        y: gy,
        inwardX: vx,
        inwardY: vy,
        glyph: ch.glyph,
        font: ch.font,
        textColor: ch.textColor,
        bgColor: ch.bgColor,
        glyphRect: ch.rect,
        healSeconds: healSecondsRef.current,
      });
      addRip(chunk);
      const sp = Math.hypot(vx, vy) || 1;
      tearRip(chunk, vx / sp, vy / sp, sp, emitRipDebris);
      chunk.spin = (Math.random() - 0.5) * 14;
      return true;
    },
    [addRip, emitRipDebris]
  );

  /**
   * Smash everything within `radius` of (cx, cy): characters are knocked out of their lines and
   * flung outward, ground (dividers, ledges, ceiling, window edge) tears out as dirt chunks with
   * their wiring, and the effects canvas adds the fireball (or just a dust burst), shards and
   * cavities. All of it heals at the usual rate.
   */
  const blastTerrain = useCallback(
    (
      cx: number,
      cy: number,
      radius: number,
      opts: { fire: boolean; power?: number; maxGlyphs?: number; maxGround?: number; quiet?: boolean }
    ) => {
      ensureFireDomain();
      syncFireObstacles();
      const { platforms, walls } = worldRef.current;
      const power = opts.power ?? 1;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      // Characters: sample along every text line the blast covers.
      const textCands: { x: number; y: number }[] = [];
      for (let i = 0; i < platforms.length && textCands.length < 80; i++) {
        const pl = platforms[i];
        if (pl.kind !== 'text' || pl.bottom < cy - radius || pl.top > cy + radius) continue;
        const y = (pl.top + pl.bottom) / 2;
        const x0 = Math.max(pl.left + 3, cx - radius);
        const x1 = Math.min(pl.right - 3, cx + radius);
        for (let x = x0; x <= x1 && textCands.length < 80; x += 7) textCands.push({ x, y });
      }
      const textHits = selectBlastVictims(textCands, cx, cy, radius, 14, 6);
      const fractures: NonNullable<BlastRequest['fractures']> = [];
      let glyphs = 0;
      const maxGlyphs = opts.maxGlyphs ?? 6;
      for (const v of textHits) {
        const launch = blastLaunch(v, 380 * power);
        if (glyphs < maxGlyphs && knockGlyphOut(v.item.x, v.item.y, launch.vx, launch.vy)) glyphs++;
        else if (fractures.length < 6) fractures.push({ x: v.item.x, y: v.item.y, material: 'text' });
      }

      // Ground: the nearest point of each divider, ledge, the ceiling and the window edges.
      const groundCands: { x: number; y: number }[] = [];
      for (const div of getUniqueDividers(walls)) {
        if (cy < div.top - radius || cy > div.bottom + radius) continue;
        const side = cx < div.x ? -1 : 1;
        groundCands.push({ x: div.x + side * 2, y: Math.max(div.top + 6, Math.min(div.bottom - 6, cy)) });
      }
      for (const pl of platforms) {
        if (pl.kind !== 'ledge' || pl.top >= vh - 10) continue;
        groundCands.push({ x: Math.max(pl.left + 8, Math.min(pl.right - 8, cx)), y: pl.top });
      }
      groundCands.push({ x: cx, y: CEILING_Y }, { x: 4, y: cy }, { x: vw - 4, y: cy });
      const groundHits = selectBlastVictims(groundCands, cx, cy, radius * 1.05, opts.maxGround ?? 2, 20);
      for (const v of groundHits) {
        const chunk = buildRipAt(v.item.x, v.item.y, cx, cy, 10 + v.falloff * 9);
        if (!chunk) continue;
        addRip(chunk);
        const launch = blastLaunch(v, 300 * power);
        const sp = Math.hypot(launch.vx, launch.vy) || 1;
        tearRip(chunk, launch.vx / sp, launch.vy / sp, sp, emitRipDebris);
        chunk.spin = (Math.random() - 0.5) * 10;
        // Dirt, stones and dust thrown off the wall.
        for (let k = 0; k < 18; k++) {
          const ang = Math.atan2(v.dirY, v.dirX) + (Math.random() - 0.5) * 1.8;
          const spd = 60 + Math.random() * 220 * power;
          const roll = Math.random();
          emitRipDebris({
            x: v.item.x + (Math.random() - 0.5) * 8,
            y: v.item.y + (Math.random() - 0.5) * 8,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 60,
            size: roll < 0.2 ? 2 + Math.random() * 1.5 : roll < 0.35 ? 5 + Math.random() * 5 : 1 + Math.random() * 1.4,
            color: roll < 0.2 ? '#57534e' : roll < 0.35 ? '#57534e' : '#3a2f28',
            kind: roll < 0.2 ? 'pebble' : roll < 0.35 ? 'dust' : 'dirt',
          });
        }
        if (chunk.surface === 'divider' && fractures.length < 8) fractures.push({ x: v.item.x, y: v.item.y, material: 'divider' });
      }

      const em = fireEmitterRef.current;
      if (!em.pendingBlasts) em.pendingBlasts = [];
      if (em.pendingBlasts.length < 6) em.pendingBlasts.push({ x: cx, y: cy, radius, fire: opts.fire, fractures });
      em.healSeconds = healSecondsRef.current;

      // Otto loves a good bang (and flinches if it's close).
      if (opts.quiet) return;
      const p = physRef.current;
      const near = Math.hypot(p.x - cx, p.y - cy) < radius * 1.8;
      setTemporaryEmotion(near ? 'startled' : Math.random() < 0.5 ? 'happy' : 'smug', 1400);
      if (near) applyImpactShock(0.5, Math.sign(p.x - cx) || 1, 0);
    },
    [addRip, applyImpactShock, buildRipAt, emitRipDebris, ensureFireDomain, knockGlyphOut, setTemporaryEmotion, syncFireObstacles]
  );

  /** Somewhere worth shooting: a spot on a nearby text line (mostly), a divider face or a ledge. */
  const pickDroneTarget = useCallback((fromX: number, fromY: number): { x: number; y: number } | null => {
    const { platforms, walls } = worldRef.current;
    const p = physRef.current;
    const vh = window.innerHeight;
    const roll = Math.random();
    if (roll < 0.18) {
      const divs = getUniqueDividers(walls).filter((d) => Math.abs(d.x - p.x) < 520);
      if (divs.length > 0) {
        const d = divs[Math.floor(Math.random() * divs.length)];
        const side = fromX < d.x ? -1 : 1;
        return { x: d.x + side * 2, y: Math.max(d.top + 30, Math.min(d.bottom - 30, fromY + (Math.random() - 0.5) * 160)) };
      }
    }
    // Near the asking point (the spider at launch, the drone itself when it picks a new mark).
    const texts = platforms.filter(
      (pl) =>
        (pl.kind === 'text' || (roll > 0.85 && pl.kind === 'ledge' && pl.top < vh - 10)) &&
        pl.width > 14 &&
        pl.top > CEILING_Y + 10 &&
        Math.hypot(Math.max(pl.left, Math.min(pl.right, fromX)) - fromX, pl.top - fromY) < 380 &&
        Math.hypot((pl.left + pl.right) / 2 - p.x, pl.top - p.y) < 900
    );
    if (texts.length === 0) return null;
    const pl = texts[Math.floor(Math.random() * texts.length)];
    const x = pl.left + 4 + Math.random() * Math.max(1, pl.width - 8);
    return { x, y: pl.kind === 'ledge' ? pl.top + 1 : (pl.top + pl.bottom) / 2 };
  }, []);

  const droneWorldRef = useRef<DroneWorld | null>(null);

  /** Send out a few drones from Otto's back. Returns how many launched. */
  const launchDrones = useCallback(
    (count = 2 + Math.floor(Math.random() * 3), opts?: { target?: { x: number; y: number }; kamikazeChance?: number }): number => {
      const fleet = dronesRef.current;
      const p = physRef.current;
      const room = Math.max(0, MAX_DRONES - fleet.list.length);
      const n = Math.min(room, Math.max(1, count));
      let launched = 0;
      for (let i = 0; i < n; i++) {
        const t = opts?.target || pickDroneTarget(p.x, p.y);
        if (!t) break;
        fleet.list.push(
          createDrone({ x: p.x + (Math.random() - 0.5) * 8, y: p.y - 6, targetX: t.x, targetY: t.y, kamikazeChance: opts?.kamikazeChance })
        );
        launched++;
      }
      if (launched > 0) {
        ensureFireDomain();
        syncFireObstacles();
        fleet.lastLaunchAt = Date.now();
        p.sleeping = false;
        p.lastActivityAt = Date.now();
        juiceRef.current.crouchUntil = performance.now() + 120;
        setTemporaryEmotion('smug', 1800, launched > 1 ? 'Drones out!' : 'Drone out!');
      }
      return launched;
    },
    [ensureFireDomain, pickDroneTarget, setTemporaryEmotion, syncFireObstacles]
  );

  /** A drone's round: hitscan from the muzzle, a tracer in flight, a casing out the side. */
  const fireDroneRound = useCallback((d: SpiderDrone) => {
    const fleet = dronesRef.current;
    const world = worldRef.current;
    if (fleet.rectsAt !== world.updatedAt) {
      // Rebuild hit rects only when the world was re-sampled (reused array, no per-shot allocation).
      const rects = fleet.rects;
      rects.length = 0;
      for (const pl of world.platforms) {
        if (pl.kind === 'text') rects.push({ left: pl.left, top: pl.top, right: pl.right, bottom: pl.bottom, kind: 'text' });
        else if (pl.kind === 'ledge' && pl.top < window.innerHeight - 10) rects.push({ left: pl.left, top: pl.top, right: pl.right, bottom: pl.top + 3, kind: 'ledge' });
      }
      for (const div of getUniqueDividers(world.walls)) rects.push({ left: div.x - 2, top: div.top, right: div.x + 2, bottom: div.bottom, kind: 'divider' });
      fleet.rectsAt = world.updatedAt;
    }
    let ax = d.targetX - d.x;
    let ay = d.targetY - d.y;
    const m = Math.hypot(ax, ay) || 1;
    const spread = (Math.random() - 0.5) * 0.1;
    const c = Math.cos(spread);
    const s = Math.sin(spread);
    const ux = ax / m;
    const uy = ay / m;
    ax = ux * c - uy * s;
    ay = ux * s + uy * c;
    const mx = d.x + ax * 6;
    const my = d.y + 2 + ay * 6;
    const hit = droneRayRef.current;
    raycastRects(mx, my, ax, ay, fleet.rects, 480, hit);
    let tr: DroneTracer | null = null;
    for (let i = 0; i < fleet.tracers.length; i++) {
      if (!fleet.tracers[i].active) {
        tr = fleet.tracers[i];
        break;
      }
    }
    if (tr) {
      tr.active = true;
      tr.x0 = mx;
      tr.y0 = my;
      tr.x1 = hit.x;
      tr.y1 = hit.y;
      tr.dist = hit.dist;
      tr.age = 0;
      tr.hit = hit.hit;
      tr.kind = hit.kind;
      tr.nx = hit.nx;
      tr.ny = hit.ny;
    }
    // Brass casing flicked out the side.
    if (Math.random() < 0.6) {
      emitRipDebris({ x: d.x, y: d.y + 2, vx: -ay * 60 + (Math.random() - 0.5) * 30, vy: ax * 60 - 40, size: 1, color: '#d4a017', kind: 'pcb' });
    }
  }, [emitRipDebris]);

  /** A round lands: chip the text or wall, sparks, and now and then knock a whole character out. */
  const landDroneRound = useCallback(
    (tr: DroneTracer) => {
      if (!tr.hit) return;
      const em = fireEmitterRef.current;
      const dx = (tr.x1 - tr.x0) / (tr.dist || 1);
      const dy = (tr.y1 - tr.y0) / (tr.dist || 1);
      const material: FractureImpulse['material'] = tr.kind === 'divider' ? 'divider' : tr.kind === 'ledge' ? 'wall' : 'text';
      const now = performance.now();
      const fleet = dronesRef.current;
      if (tr.kind === 'text' && now - fleet.lastGlyphKnockAt > 220 && Math.random() < 0.16) {
        // Bullet passes into the line: sample a touch past the surface so we land on the glyph.
        if (knockGlyphOut(tr.x1 + dx * 3, tr.y1 + dy * 3, dx * 140 + tr.nx * 60, dy * 140 + tr.ny * 60 - 60)) {
          fleet.lastGlyphKnockAt = now;
          return;
        }
      }
      if (!em.pendingImpulses) em.pendingImpulses = [];
      if (em.pendingImpulses.length < 24 && Math.random() < 0.7) {
        em.pendingImpulses.push({
          x: tr.x1,
          y: tr.y1,
          pullDirX: tr.nx,
          pullDirY: tr.ny,
          material,
          radius: 4.5,
          shardCount: 2,
          grainCount: 5,
        });
      }
      // Ricochet sparks; dirt off walls and ledges.
      for (let k = 0; k < 3; k++) {
        const ang = Math.atan2(tr.ny, tr.nx) + (Math.random() - 0.5) * 1.6;
        const spd = 80 + Math.random() * 180;
        emitRipDebris({ x: tr.x1, y: tr.y1, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 30, size: 0.9, color: '#FFC26B', kind: 'spark' });
      }
      if (material !== 'text') {
        for (let k = 0; k < 3; k++) {
          const ang = Math.atan2(tr.ny, tr.nx) + (Math.random() - 0.5) * 1.4;
          const spd = 40 + Math.random() * 110;
          emitRipDebris({
            x: tr.x1,
            y: tr.y1,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 40,
            size: k === 0 ? 4 + Math.random() * 3 : 1 + Math.random(),
            color: k === 0 ? '#57534e' : '#3a2f28',
            kind: k === 0 ? 'dust' : 'dirt',
          });
        }
      }
    },
    [emitRipDebris, knockGlyphOut]
  );

  /** Step the drone fleet and its tracers (called every frame from the main loop). */
  const updateDrones = useCallback(
    (dt: number) => {
      const fleet = dronesRef.current;
      const tracers = fleet.tracers;
      for (let i = 0; i < tracers.length; i++) {
        const tr = tracers[i];
        if (!tr.active) continue;
        const prevHead = tr.age * TRACER_SPEED;
        tr.age += dt;
        const head = tr.age * TRACER_SPEED;
        if (prevHead < tr.dist && head >= tr.dist) landDroneRound(tr);
        if (head - 28 > tr.dist) tr.active = false;
      }
      if (fleet.list.length === 0) return;
      const p = physRef.current;
      let w = droneWorldRef.current;
      if (!w) {
        w = {
          left: 4,
          right: window.innerWidth - 4,
          top: CEILING_Y,
          bottom: window.innerHeight - 4,
          homeX: p.x,
          homeY: p.y,
          pickTarget: (d) => pickDroneTarget(d.x, d.y),
        };
        droneWorldRef.current = w;
      }
      w.right = window.innerWidth - 4;
      w.bottom = window.innerHeight - 4;
      w.homeX = p.x;
      w.homeY = p.y;
      for (let i = fleet.list.length - 1; i >= 0; i--) {
        const d = fleet.list[i];
        const ev = stepDrone(d, dt, w);
        if (ev === 'shot') fireDroneRound(d);
        else if (ev === 'explode') blastTerrain(d.x, d.y, 44, { fire: true, power: 1 });
        if (d.phase === 'gone') fleet.list.splice(i, 1);
      }
    },
    [blastTerrain, fireDroneRound, landDroneRound, pickDroneTarget]
  );

  // Brushed-metal drone body, baked once (3x) to match Otto's chrome chassis.
  const droneSpriteRef = useRef<HTMLCanvasElement | null>(null);
  const getDroneSprite = useCallback((): HTMLCanvasElement | null => {
    if (droneSpriteRef.current) return droneSpriteRef.current;
    const S = 3;
    const c = document.createElement('canvas');
    c.width = 20 * S;
    c.height = 12 * S;
    const g = c.getContext('2d');
    if (!g) return null;
    g.scale(S, S);
    g.translate(10, 6);
    // Arms out to the rotor hubs.
    g.strokeStyle = '#475569';
    g.lineWidth = 1.2;
    g.beginPath();
    g.moveTo(-8, -1.5);
    g.lineTo(8, -1.5);
    g.stroke();
    g.fillStyle = '#94A3B8';
    g.fillRect(-9, -2.6, 2, 2);
    g.fillRect(7, -2.6, 2, 2);
    // Chrome hull.
    const grad = g.createLinearGradient(-5, -4, 5, 4);
    grad.addColorStop(0, '#FFFFFF');
    grad.addColorStop(0.25, '#E2E8F0');
    grad.addColorStop(0.5, '#94A3B8');
    grad.addColorStop(0.72, '#CBD5E1');
    grad.addColorStop(1, '#334155');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(-5.5, -1);
    g.quadraticCurveTo(-5.5, -3.6, -2, -3.6);
    g.lineTo(2, -3.6);
    g.quadraticCurveTo(5.5, -3.6, 5.5, -1);
    g.lineTo(4.5, 2.4);
    g.quadraticCurveTo(0, 4, -4.5, 2.4);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(15, 23, 42, 0.9)';
    g.lineWidth = 0.5;
    g.stroke();
    // Brushed streaks.
    g.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    g.lineWidth = 0.25;
    for (let k = -3; k <= 3; k += 1.5) {
      g.beginPath();
      g.moveTo(-4, k * 0.5 - 1.6);
      g.lineTo(4, k * 0.5 - 1.6);
      g.stroke();
    }
    // Dark visor band.
    g.fillStyle = '#050810';
    g.beginPath();
    g.moveTo(-4, -0.6);
    g.lineTo(4, -0.6);
    g.lineTo(3.4, 1.2);
    g.lineTo(-3.4, 1.2);
    g.closePath();
    g.fill();
    droneSpriteRef.current = c;
    return c;
  }, []);

  /** Draw drones and their tracers onto the silk canvas. */
  const drawDrones = useCallback(
    (ctx: CanvasRenderingContext2D, now: number) => {
      const fleet = dronesRef.current;
      const tSec = now * 0.001;
      ctx.save();
      ctx.lineCap = 'round';
      // Tracers: a short hot streak racing to the hit.
      for (let i = 0; i < fleet.tracers.length; i++) {
        const tr = fleet.tracers[i];
        if (!tr.active || tr.dist <= 0) continue;
        const head = Math.min(tr.dist, tr.age * TRACER_SPEED);
        const tail = Math.max(0, head - 26);
        const ux = (tr.x1 - tr.x0) / tr.dist;
        const uy = (tr.y1 - tr.y0) / tr.dist;
        ctx.beginPath();
        ctx.moveTo(tr.x0 + ux * tail, tr.y0 + uy * tail);
        ctx.lineTo(tr.x0 + ux * head, tr.y0 + uy * head);
        ctx.strokeStyle = 'rgba(255, 170, 70, 0.55)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 248, 220, 0.95)';
        ctx.lineWidth = 0.6;
        ctx.stroke();
      }
      const sprite = getDroneSprite();
      for (let i = 0; i < fleet.list.length; i++) {
        const d = fleet.list[i];
        const aimRight = d.targetX >= d.x;
        ctx.save();
        ctx.translate(d.x, d.y);
        // Dive: an engine streak behind it.
        if (d.phase === 'dive') {
          const sp = Math.hypot(d.vx, d.vy) || 1;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo((-d.vx / sp) * 16, (-d.vy / sp) * 16);
          ctx.strokeStyle = 'rgba(255, 120, 60, 0.55)';
          ctx.lineWidth = 2.4;
          ctx.stroke();
          ctx.strokeStyle = 'rgba(125, 249, 255, 0.8)';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
        ctx.rotate(d.tilt);
        ctx.scale(1.4, 1.4);
        // Faint cyan underglow so the little chrome hull reads on dark panels.
        ctx.beginPath();
        ctx.ellipse(0, 1, 9, 5, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(0, 229, 255, 0.12)';
        ctx.fill();
        // Rotor discs (motion-blurred) with a glint sweeping round.
        for (const rx of [-8, 8]) {
          ctx.beginPath();
          ctx.ellipse(rx, -3, 4.6, 1.1, 0, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(203, 213, 225, 0.28)';
          ctx.fill();
          const gl = Math.cos(d.rotor + rx) * 4;
          ctx.beginPath();
          ctx.moveTo(rx - gl, -3.2);
          ctx.lineTo(rx + gl, -2.8);
          ctx.strokeStyle = 'rgba(241, 245, 249, 0.7)';
          ctx.lineWidth = 0.5;
          ctx.stroke();
        }
        if (sprite) ctx.drawImage(sprite, -10, -6, 20, 12);
        // Gun under the hull, toward the mark.
        const gx = aimRight ? 1 : -1;
        ctx.beginPath();
        ctx.moveTo(0, 2.6);
        ctx.lineTo(gx * 5, 3.4);
        ctx.strokeStyle = '#1E293B';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        if (d.muzzle > 0) {
          const k = d.muzzle / 0.045;
          ctx.beginPath();
          ctx.arc(gx * 6.2, 3.5, 1.6 + k * 1.8, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(255, 214, 120, ${(0.9 * k).toFixed(2)})`;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(gx * 6.2, 3.5, 0.9, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFBEA';
          ctx.fill();
        }
        // Optic: cyan like Otto's, blinking red when it commits to a dive.
        const hostile = d.phase === 'windup' || d.phase === 'dive';
        const blink = hostile ? (Math.sin(tSec * 40) > 0 ? 1 : 0.35) : 0.85 + Math.sin(tSec * 6 + d.seed) * 0.15;
        ctx.beginPath();
        ctx.arc((aimRight ? 1 : -1) * 1.8, 0.3, 1.1, 0, Math.PI * 2);
        ctx.fillStyle = hostile ? `rgba(255, 59, 59, ${blink.toFixed(2)})` : `rgba(0, 229, 255, ${blink.toFixed(2)})`;
        ctx.fill();
        ctx.globalAlpha = 0.35 * blink;
        ctx.beginPath();
        ctx.arc((aimRight ? 1 : -1) * 1.8, 0.3, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    },
    [getDroneSprite]
  );

  /** True while drones or their tracers need drawing. */
  const dronesBusy = useCallback((): boolean => {
    const fleet = dronesRef.current;
    if (fleet.list.length > 0) return true;
    for (let i = 0; i < fleet.tracers.length; i++) if (fleet.tracers[i].active) return true;
    return false;
  }, []);

  /** A nearby spot on a text line or ledge to laser-cut and then web out. */
  const pickCutTarget = useCallback((px: number, py: number): { x: number; y: number } | null => {
    const { platforms, walls } = worldRef.current;
    const dividers = getUniqueDividers(walls);
    const nowPerf = performance.now();
    const cur = physRef.current.currentPlatform;
    const cands: { x: number; y: number }[] = [];
    for (const pl of platforms) {
      if (pl === cur || pl.width < 16) continue;
      const isText = pl.kind === 'text';
      if (!isText && !(pl.kind === 'ledge' && pl.top < window.innerHeight - 10 && pl.top < py - 30)) continue;
      const x = pl.left + 6 + Math.random() * Math.max(1, pl.width - 12);
      const y = isText ? (pl.top + pl.bottom) / 2 : pl.top;
      const d = Math.hypot(x - px, y - py);
      if (d < 70 || d > 230) continue;
      if (segmentCrossesSolidDivider(px, py, x, y, dividers, (dx, hy) => isDividerBreachedAt(dx, hy, nowPerf))) continue;
      cands.push({ x, y });
    }
    return cands.length > 0 ? cands[Math.floor(Math.random() * cands.length)] : null;
  }, [isDividerBreachedAt]);

  // Combo in progress: laser-cut a spot, then web-pull the cut piece out once the beam stops.
  const comboRef = useRef<{ kind: 'laserPull'; x: number; y: number; at: number; until: number } | null>(null);
  // Antics (zips, dangles, cursor hunts, desk scenes, typed-letter zaps) and maintenance mode.
  const anticsRef = useRef<AnticsState | null>(null);
  if (!anticsRef.current) anticsRef.current = createAntics();
  const anticsHostRef = useRef<AnticsHost | null>(null);

  // Dev-only hook for testing the rip behaviors from DevTools.
  useEffect(() => {
    if (window.location.protocol === 'file:' && localStorage.getItem('otto.debugSpider') !== '1') return; // dev server or opt-in flag only
    const w = window as unknown as { __ottoSpider?: unknown };
    w.__ottoSpider = {
      antics: () => (anticsRef.current ? debugAnticsSummary(anticsRef.current, physRef.current) : null),
      antic: (kind: DebugAntic) =>
        anticsRef.current && anticsHostRef.current ? debugAntic(anticsRef.current, anticsHostRef.current, kind) : false,
      /** Blow a closed maintenance plate open now. */
      blow: () => (anticsRef.current && anticsHostRef.current ? debugBlow(anticsRef.current, anticsHostRef.current) : false),
      /** Force maintenance mode on/off without a model turn. */
      work: (on = true) => {
        (window as unknown as { __ottoSpiderWorking?: boolean }).__ottoSpiderWorking = on;
      },
      pull: (x?: number, y?: number, fling?: boolean) =>
        launchWebPull(typeof x === 'number' && typeof y === 'number' ? { x, y } : undefined, { fling: Boolean(fling) }),
      task: () => {
        const t = ripTaskRef.current;
        return t
          ? {
              phase: t.phase,
              walkDir: t.walkDir,
              ropeLen: Math.round(t.ropeLen),
              surface: t.chunk.surface,
              glyph: t.chunk.glyph,
              tension: t.chunk.tension,
              stage: t.chunk.stage,
              mound: t.chunk.mound,
              neck: t.chunk.neck,
              wires: t.chunk.wires.length,
              wiresHolding: wiresHolding(t.chunk),
            }
          : null;
      },
      rips: () => (fireEmitterRef.current.rips || []).map((r) => ({ surface: r.surface, stage: r.stage, glyph: r.glyph, x: Math.round(r.x), y: Math.round(r.y), tension: r.tension, wires: r.wires.length })),
      phys: () => ({ x: Math.round(physRef.current.x), y: Math.round(physRef.current.y), surface: physRef.current.surface, bt: breachTaskRef.current ? breachTaskRef.current.kind + ':' + breachTaskRef.current.phase : null, silk: silkStateRef.current.active?.mode ?? null, reel: silkStateRef.current.active?.reel ? silkStateRef.current.active.reel.phase + ':' + silkStateRef.current.active.reel.mount : null, grabbed: physRef.current.grabbed }),
      /** Fire a web swing now (from the floor, a climb that reels in or out). */
      swing: (dir = 1) => launchAcrobaticSwing(dir, 0),
      /** Drop Otto at (x, y) (e.g. into another pane) to test travel. */
      place: (x: number, y: number) => {
        const p = physRef.current;
        p.x = x;
        p.y = y;
        p.vx = 0;
        p.vy = 0;
        p.surface = 'air';
        p.currentPlatform = null;
        p.currentWall = null;
        p.fallStartY = y;
        p.targetX = x;
        p.targetY = y;
        if (lastLegalPosRef.current) lastLegalPosRef.current = { x, y };
      },
      breaches: () => breachesRef.current.map((b) => ({ x: Math.round(b.x), y: Math.round(b.y), open: performance.now() >= b.openedAt && performance.now() < b.expiresAt })),
      drones: (n?: number, x?: number, y?: number, kamikazeChance?: number) =>
        launchDrones(n, typeof x === 'number' && typeof y === 'number' ? { target: { x, y }, kamikazeChance } : { kamikazeChance }),
      fleet: () => dronesRef.current.list.map((d) => ({ id: d.id, phase: d.phase, x: Math.round(d.x), y: Math.round(d.y), kamikaze: d.kamikaze })),
      blast: (x: number, y: number, r = 44, fire = true) => blastTerrain(x, y, r, { fire }),
      thrown: () => projectilesRef.current.length,
      laserPull: () => {
        const p = physRef.current;
        const cut = pickCutTarget(p.x, p.y);
        if (!cut || p.surface !== 'floor') return null;
        triggerFireBreath(1300, cut, { focused: true, beamMode: 'flame', recordArson: false });
        const now = performance.now();
        comboRef.current = { kind: 'laserPull', x: cut.x, y: cut.y, at: now + 250, until: now + 6000 };
        return cut;
      },
    };
    return () => {
      delete w.__ottoSpider;
    };
  }, [launchWebPull, launchDrones, blastTerrain, pickCutTarget, triggerFireBreath, launchAcrobaticSwing]);

  // Sync Otto Spider calmly with Lead Otto's live work
  useEffect(() => {
    if (!enabled) return;
    if (streaming.active || awareness?.active) {
      const p = physRef.current;
      p.sleeping = false;
      p.lastActivityAt = Date.now();
      p.energy = Math.min(1, p.energy + 0.14);

      const targetEl =
        document.querySelector<HTMLElement>(viewMode === 'code' ? '.cm-editor' : '[data-panel-wall="chat"]') ||
        document.querySelector<HTMLElement>('[data-panel-wall]');
      if (targetEl) {
        const r = targetEl.getBoundingClientRect();
        p.targetX = Math.max(HALF + 20, Math.min(window.innerWidth - HALF - 20, r.right - 64));
        p.targetY = Math.max(CEILING_Y + HALF + 8, Math.min(window.innerHeight - 130, r.bottom - 32));
        p.desiredWall = null;
      }
      if (p.surface === 'floor' && performance.now() > p.fireUntil) {
        p.deskUntil = performance.now() + 5600;
      }
    }
  }, [enabled, streaming.active, awareness?.active, viewMode]);

  // Native Agent ↔ Spider Choreography: ingest multi-step sequences from Chat/Code agents or /spider commands!
  useEffect(() => {
    if (!enabled || !spiderCommand || spiderCommand.steps.length === 0) return;
    const q = choreoQueueRef.current;
    if (spiderCommand.interrupt !== false) {
      q.steps = [...spiderCommand.steps];
      q.current = null;
      q.waitUntil = 0;
      breachTaskRef.current = null;
      const p = physRef.current;
      p.sleeping = false;
      p.curiousUntil = 0;
      p.deskUntil = 0;
    } else {
      q.steps.push(...spiderCommand.steps);
    }
    clearSpiderCommand();
  }, [enabled, spiderCommand, clearSpiderCommand]);

  // Native Agent Reactivity: happy celebration when Chat/Code agent finishes a turn & visor scan on live code edits!
  const prevStreamingActiveRef = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    const wasActive = prevStreamingActiveRef.current;
    prevStreamingActiveRef.current = streaming.active;
    if (wasActive && !streaming.active) {
      const p = physRef.current;
      if (!p.grabbed && !choreoQueueRef.current.current && choreoQueueRef.current.steps.length === 0) {
        setTemporaryEmotion('happy', 1900);
        if (p.surface === 'floor' && !p.sleeping) {
          p.vy = -120;
          p.surface = 'air';
          p.fallStartY = p.y;
          p.fallCatchAttempted = false;
        }
      }
    }
  }, [enabled, streaming.active, setTemporaryEmotion]);

  useEffect(() => {
    if (!enabled || !awareness?.active) return;
    juiceRef.current.scanUntil = performance.now() + 1800;
  }, [enabled, awareness]);

  // Work-aware spider: go to the exact line Otto is reading/editing (or that file's tab, or the
  // terminal), say what it is doing on the visor, and react to how each tool call turns out.
  const toolCallsRef = useRef(streaming.toolCalls);
  toolCallsRef.current = streaming.toolCalls;
  const workKeyRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  useEffect(() => {
    if (!enabled || !streaming.active) {
      workKeyRef.current = { key: '', at: 0 };
      return;
    }
    const sameFile = (a: string, b: string) => {
      const x = a.replace(/\\/g, '/').toLowerCase();
      const y = b.replace(/\\/g, '/').toLowerCase();
      return x === y || x.endsWith(`/${y}`) || y.endsWith(`/${x}`);
    };
    const visible = (r: DOMRect) => r.width > 4 && r.height > 4 && r.bottom > CEILING_Y + 20 && r.top < window.innerHeight - 20;
    const findAnchor = (focus: SpiderWorkFocus): { x: number; y: number } | null => {
      if ((focus.kind === 'edit' || focus.kind === 'read') && focus.file) {
        const activeTab = document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"][title]');
        const editor = document.querySelector<HTMLElement>('.cm-editor');
        if (editor && activeTab && sameFile(activeTab.title, focus.file)) {
          const er = editor.getBoundingClientRect();
          if (focus.line) {
            for (const g of editor.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')) {
              if (g.textContent?.trim() !== String(focus.line)) continue;
              const gr = g.getBoundingClientRect();
              if (gr.top >= er.top && gr.bottom <= er.bottom && visible(gr)) {
                return { x: Math.min(er.right - HALF - 12, er.left + 150), y: gr.top - FOOT_OFFSET };
              }
            }
          }
          if (visible(er)) return { x: Math.min(er.right - HALF - 12, er.left + 150), y: er.top + 28 - FOOT_OFFSET };
        }
        for (const t of document.querySelectorAll<HTMLElement>('[role="tab"][title]')) {
          if (!sameFile(t.title, focus.file)) continue;
          const tr = t.getBoundingClientRect();
          if (visible(tr)) return { x: tr.left + tr.width / 2, y: tr.top - FOOT_OFFSET };
        }
      }
      if (focus.kind === 'shell') {
        const sh = document.querySelector<HTMLElement>('.xterm, [data-panel-id="shell"]');
        const r = sh?.getBoundingClientRect();
        if (r && visible(r)) return { x: r.left + Math.min(r.width - 40, 120), y: r.top - FOOT_OFFSET };
      }
      if (focus.kind === 'search' || focus.kind === 'web' || focus.kind === 'think' || focus.kind === 'read') {
        const bubble = document.querySelector<HTMLElement>('[data-streaming-bubble="true"]');
        const r = bubble?.getBoundingClientRect();
        if (r && visible(r)) return { x: r.right - 48, y: r.top - FOOT_OFFSET };
      }
      return null;
    };

    const tick = () => {
      const p = physRef.current;
      const q = choreoQueueRef.current;
      if (p.grabbed || p.surface === 'ragdoll' || silkStateRef.current.active || breachTaskRef.current || q.current || q.steps.length > 0) return;
      const focus = describeWork(awarenessRef.current, latestRunningTool(toolCallsRef.current));
      if (!focus) return;
      const key = `${focus.kind}|${focus.file || ''}|${focus.line || ''}`;
      const now = performance.now();
      if (key !== workKeyRef.current.key) {
        workKeyRef.current = { key, at: now };
        setTemporaryEmotion(focus.kind === 'edit' || focus.kind === 'read' ? 'focused' : 'curious', 2600, focus.caption);
        if (focus.kind === 'read' || focus.kind === 'search' || focus.kind === 'web') {
          juiceRef.current.scanUntil = now + 1600;
        }
      }
      if (focus.kind === 'think') return;
      // Re-aim every tick: the line moves when the editor scrolls or the edit streams in.
      const spot = findAnchor(focus);
      if (!spot) return;
      p.sleeping = false;
      p.lastActivityAt = Date.now();
      p.deskUntil = 0;
      p.curiousUntil = 0;
      p.desiredWall = null;
      p.targetX = Math.max(HALF + 16, Math.min(window.innerWidth - HALF - 16, spot.x));
      p.targetY = Math.max(CEILING_Y + HALF + 4, Math.min(window.innerHeight - FOOT_OFFSET - 8, spot.y));
      p.nextDecisionAt = Date.now() + 2500;
    };
    tick();
    const id = window.setInterval(tick, 650);
    return () => window.clearInterval(id);
  }, [enabled, streaming.active, setTemporaryEmotion]);

  // React to each tool call as it finishes (tests pass -> hop, failures -> startled, saves -> smug).
  const seenToolStatusRef = useRef(new Map<string, string>());
  useEffect(() => {
    if (!enabled) return;
    const seen = seenToolStatusRef.current;
    if (!streaming.active && streaming.toolCalls.length === 0) {
      seen.clear();
      return;
    }
    for (const rec of streaming.toolCalls) {
      const prev = seen.get(rec.id);
      if (prev === rec.status) continue;
      seen.set(rec.id, rec.status);
      if (rec.status !== 'completed' && rec.status !== 'error') continue;
      const reaction = reactToToolResult(rec);
      if (!reaction) continue;
      setTemporaryEmotion(reaction.emotion, 2400, reaction.caption);
      const p = physRef.current;
      if (reaction.hop && p.surface === 'floor' && !p.grabbed && !p.sleeping) {
        p.vy = -150;
        p.surface = 'air';
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
      }
    }
  }, [enabled, streaming.active, streaming.toolCalls, setTemporaryEmotion]);

  // Passive listeners for curious quiet gaze, typing interest, and fire/tazer keyword trigger
  useEffect(() => {
    if (!enabled) return;

    let lastMouseAt = 0;
    const onMouseMove = (e: MouseEvent) => {
      const now = performance.now();
      if (now - lastMouseAt < 50) return;
      lastMouseAt = now;
      const p = physRef.current;
      p.lastPointerX = e.clientX;
      p.lastPointerY = e.clientY;
      if (p.grabbed || p.surface === 'ragdoll') return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      const dist = Math.hypot(dx, dy) || 1;
      const rad = (p.angle * Math.PI) / 180;
      const ux = Math.cos(rad);
      const uy = Math.sin(rad);
      const vx = -Math.sin(rad);
      const vy = Math.cos(rad);
      const norm = Math.min(240, dist);
      p.lookX = Math.max(-1, Math.min(1, (dx * ux + dy * uy) / norm));
      p.lookY = Math.max(-1, Math.min(1, (dx * vx + dy * vy) / norm));
    };

    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-spider-ui="true"]')) return;
      const p = physRef.current;
      if (p.grabbed || p.surface === 'ragdoll' || silkStateRef.current.active) return;
      p.lastActivityAt = Date.now();
      p.energy = Math.min(1, p.energy + 0.07);
      if (p.sleeping) p.sleeping = false;

      if (Math.random() < 0.34 && performance.now() > p.deskUntil) {
        const offsetX = e.clientX > window.innerWidth * 0.5 ? -84 : 84;
        p.targetX = Math.max(HALF + 18, Math.min(window.innerWidth - HALF - 18, e.clientX + offsetX));
        p.targetY = Math.max(CEILING_Y + HALF + 8, Math.min(window.innerHeight - FOOT_OFFSET - 8, e.clientY));
        p.desiredWall = null;
        p.curiousUntil = 0;
        p.nextDecisionAt = Date.now() + 7200;
      }
    };

    let fireKeywordDebounce: ReturnType<typeof setTimeout> | null = null;
    const onDocInput = (e: Event) => {
      const el = e.target as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el || el.closest('[data-spider-ui="true"]')) return;
      // Now and then a static shock jumps to the letter just typed (drawn only; the text is untouched).
      const zapHost = anticsHostRef.current;
      const zapState = anticsRef.current;
      if (zapHost && zapState) {
        zapTypedGlyph(zapState, zapHost, performance.now(), () =>
          el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && /^(text|search|url|email)$/.test(el.type))
            ? textFieldGlyph(el)
            : (el as unknown as HTMLElement).isContentEditable
              ? editableGlyph()
              : null
        );
      }
      const val = (el.value || '').trim();
      const p = physRef.current;
      p.lastActivityAt = Date.now();
      p.sleeping = false;
      p.deskUntil = 0;
      p.energy = Math.min(1, p.energy + 0.04);
      if (p.grabbed || p.surface === 'ragdoll' || silkStateRef.current.active) return;

      const r = el.getBoundingClientRect();
      if (r.width > 80 && r.height > 18) {
        const approxX = Math.min(r.right - 44, r.left + 44 + Math.min(r.width - 88, val.length * 7.2));
        p.targetX = Math.max(HALF + 16, Math.min(window.innerWidth - HALF - 16, approxX));
        p.targetY = Math.max(CEILING_Y + HALF, r.top - FOOT_OFFSET);
        p.desiredWall = null;
        p.curiousUntil = 0;
        p.nextDecisionAt = Date.now() + 7800;
      }

      if (fireKeywordDebounce) clearTimeout(fireKeywordDebounce);
      fireKeywordDebounce = setTimeout(() => {
        fireKeywordDebounce = null;
        if (reducedMotionRef.current) return;
        if (
          /\b(tazer|taser|zap|shock|electrocute|lightning)\b/i.test(val) &&
          Date.now() - p.lastFireAt > 6500
        ) {
          triggerFireBreath(2600, undefined, { beamMode: 'tazer' });
        } else if (
          /\b(fire|flame|laser|beam|melt|blast|dragon|burn|torch|blaze|roast)\b/i.test(val) &&
          Date.now() - p.lastFireAt > 6500
        ) {
          triggerFireBreath(3000, undefined, { beamMode: 'flame' });
        }
      }, 500);
    };

    window.addEventListener('mousemove', onMouseMove, { passive: true });
    window.addEventListener('click', onDocClick, true);
    document.addEventListener('input', onDocInput, true);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('click', onDocClick, true);
      document.removeEventListener('input', onDocInput, true);
      if (fireKeywordDebounce) clearTimeout(fireKeywordDebounce);
    };
  }, [enabled, triggerFireBreath]);

  // =========================================================================
  // MAIN 60FPS PHYSICS + ACROBATIC GRAPPLE + STRETCH/SNAP SILK + DESK/LAPTOP PROP ENGINE
  // =========================================================================
  useEffect(() => {
    if (!enabled) return;
    let rafId = 0;
    let lastTs = performance.now();
    let lastUiSync = 0;
    let lastClickThrough = false;

    const initFeet = (cx: number, cy: number) => {
      plantedFeetRef.current = SPIDER_LEG_SPECS.map((leg, idx) => {
        const wx = cx + (leg.restFootX - 50) * PX_PER_SVG;
        const wy = cy + (leg.restFootY - 56) * PX_PER_SVG;
        return {
          wx,
          wy,
          startWx: wx,
          startWy: wy,
          targetWx: wx,
          targetWy: wy,
          stepProgress: 1,
          lastLiftAt: 0,
          jitterSeed: ((idx * 37) % 100) / 100,
        };
      });
    };
    initFeet(physRef.current.x, physRef.current.y);

    const ants = anticsRef.current!;
    const anticsHost: AnticsHost = {
      p: physRef.current,
      ceilingY: CEILING_Y,
      foot: FOOT_OFFSET,
      platforms: () => worldRef.current.platforms,
      calm: () => reducedMotionRef.current,
      // Maintenance mode follows the input box's own busy state (see findBusyBox); this is only the
      // dev override. (Awareness events can be left "active" by background tools, so they don't count.)
      working: () => (window as unknown as { __ottoSpiderWorking?: boolean }).__ottoSpiderWorking === true,
      othersBusy: () =>
        Boolean(breachTaskRef.current || ripTaskRef.current || silkStateRef.current.active || choreoQueueRef.current.current),
      interrupt: (force: boolean) => {
        const p = physRef.current;
        const tNow = performance.now();
        if (p.fireUntil > tNow) p.fireUntil = tNow;
        comboRef.current = null;
        const q = choreoQueueRef.current;
        q.steps = [];
        q.current = null;
        p.deskUntil = 0;
        p.curiousUntil = 0;
        p.sleeping = false;
        if (force) {
          breachTaskRef.current = null;
          const st = silkStateRef.current;
          if (st.active && st.active.mode !== 'laptopPull' && st.active.mode !== 'webPull') st.active = null;
        }
      },
      healSeconds: () => healSecondsRef.current,
      pushFire: (r) => {
        ensureFireDomain();
        const em = fireEmitterRef.current;
        if (!em.pendingFires) em.pendingFires = [];
        if (em.pendingFires.length < 8) em.pendingFires.push(r);
      },
      pushDouse: (x, y, r) => {
        const em = fireEmitterRef.current;
        if (!em.pendingDouses) em.pendingDouses = [];
        if (em.pendingDouses.length < 16) em.pendingDouses.push({ x, y, r });
      },
      droneSprite: getDroneSprite,
      emote: (emo, ms) => setTemporaryEmotion(emo, ms),
      crouch: (ms) => {
        const j = juiceRef.current;
        j.crouchUntil = Math.max(j.crouchUntil, performance.now() + ms);
      },
      dividerCrossings: (x0, y0, cx, cy, x1, y1) => {
        const divs = getUniqueDividers(worldRef.current.walls);
        const hDivs = worldRef.current.horizontalDividers;
        const out: { x: number; y: number }[] = [];
        if (divs.length === 0 && hDivs.length === 0) return out;
        const tNow = performance.now();
        let px = x0;
        let py = y0;
        for (let k = 1; k <= 64; k++) {
          const u = k / 64;
          const a = (1 - u) * (1 - u);
          const b = 2 * (1 - u) * u;
          const c = u * u;
          const nx = a * x0 + b * cx + c * x1;
          const ny = a * y0 + b * cy + c * y1;
          for (let i = 0; i < divs.length; i++) {
            const d = divs[i];
            if ((px - d.x) * (nx - d.x) > 0 || px === nx) continue;
            const f = (d.x - px) / (nx - px);
            const hy = py + (ny - py) * f;
            if (hy < d.top - 4 || hy > d.bottom + 4) continue;
            if (isDividerBreachedAt(d.x, hy, tNow)) continue;
            if (!out.some((h) => Math.abs(h.x - d.x) < 8 && Math.abs(h.y - hy) < 16)) out.push({ x: d.x, y: hy });
          }
          for (let i = 0; i < hDivs.length; i++) {
            const d = hDivs[i];
            if ((py - d.y) * (ny - d.y) > 0 || py === ny) continue;
            const f = (d.y - py) / (ny - py);
            const hx = px + (nx - px) * f;
            if (hx < d.left - 4 || hx > d.right + 4) continue;
            if (isHorizontalDividerBreachedAt(d.y, hx, tNow)) continue;
            if (!out.some((h) => Math.abs(h.y - d.y) < 8 && Math.abs(h.x - hx) < 16)) out.push({ x: hx, y: d.y });
          }
          px = nx;
          py = ny;
        }
        return out;
      },
      charAt: findCharAt,
      fling: (vx, vy, spin) => {
        const p = physRef.current;
        p.throwWall = findContainingPanel(p.x, p.y, sampleWorldGeometry().panels);
        p.vx = vx;
        p.vy = vy;
        p.angVel = spin;
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
        p.surface = 'ragdoll';
        p.currentPlatform = null;
        p.currentWall = null;
        p.desiredWall = null;
      },
      blastSmall: (x, y, r, clip) => {
        ensureFireDomain();
        const em = fireEmitterRef.current;
        if (!em.pendingBlasts) em.pendingBlasts = [];
        if (em.pendingBlasts.length < 6) em.pendingBlasts.push({ x, y, radius: r, fire: true, small: true, clip });
        em.healSeconds = healSecondsRef.current;
      },
      burnHole: (x, y, burnMs) => {
        const tNow = performance.now();
        // Tight passable window so holes seal right after zipping through instead of lingering open
        const openWindowMs = 2200;
        const openedAt = tNow + burnMs * 0.72;
        const isHoriz = worldRef.current.horizontalDividers.some(
          (d) => Math.abs(d.y - y) <= 10 && x >= d.left - 8 && x <= d.right + 8
        ) && !getUniqueDividers(worldRef.current.walls).some(
          (d) => Math.abs(d.x - x) <= 10 && y >= d.top - 8 && y <= d.bottom + 8
        );
        breachesRef.current.push({
          id: nextBreachIdRef.current++,
          x,
          y,
          maxHalfHeight: 20,
          startedAt: tNow,
          openedAt,
          sealingAt: openedAt + openWindowMs * 0.52,
          expiresAt: openedAt + openWindowMs,
          method: 'burn',
          bgColor: '#070b13',
          orientation: isHoriz ? 'horizontal' : 'vertical',
        });
        triggerFireBreath(burnMs, { x, y }, { focused: true, recordArson: false, beamMode: 'flame' });
      },
    };
    anticsHostRef.current = anticsHost;
    const detachPointerTracker = attachPointerTracker(ants);

    // Two-tier dirty tracking:
    // - `wallsDirty`: structural panel splits / resizes / mode changes (<0.2ms pass, updates immediately!)
    // - `platformsDirty`: text lines & buttons (NEVER runs during active scrolling; throttled during streaming!)
    let wallsDirty = true;
    let platformsDirty = true;
    let scrollQuietUntil = 0;

    const markStructureDirty = () => {
      wallsDirty = true;
      platformsDirty = true;
    };
    const scrollTopByTarget = new WeakMap<HTMLElement, number>();
    const onScrollPassive = (ev: Event) => {
      // Scrolling inside Chat / Code view NEVER moves structural dividers, and must NEVER stall on
      // Range.getClientRects() mid-scroll: pause full text remeshing until 240ms after scrolling settles,
      // while applying a zero-reflow delta shift so Otto never floats in empty space while you scroll!
      scrollQuietUntil = performance.now() + SCROLL_QUIET_MS;
      platformsDirty = true;
      const target = ev.target;
      if (!(target instanceof HTMLElement)) return;
      const curTop = target.scrollTop;
      const prevTop = scrollTopByTarget.get(target);
      scrollTopByTarget.set(target, curTop);
      if (prevTop === undefined) return;
      const deltaY = curTop - prevTop;
      if (Math.abs(deltaY) < 0.5) return;

      const w = worldRef.current;
      const { next, removed } = shiftPlatformsOnScroll(w.textPlatforms, target, deltaY);
      w.textPlatforms = next;
      w.platforms = [...w.structuralPlatforms, ...next];
      worldGeoVersion++;

      const pCur = physRef.current;
      if (
        !pCur.grabbed &&
        pCur.surface === 'floor' &&
        pCur.currentPlatform &&
        pCur.currentPlatform.scrollContainer === target
      ) {
        if (!removed.has(pCur.currentPlatform) && Math.abs(deltaY) <= 18) {
          // Gentle scroll: ride smoothly with the text line as it moves.
          pCur.y = Math.max(CEILING_Y + FOOT_OFFSET, Math.min(window.innerHeight - FOOT_OFFSET - 2, pCur.y - deltaY));
        } else {
          // Fast scroll or text scrolled out of view: lose footing and fall naturally instead of hovering!
          pCur.surface = 'air';
          pCur.currentPlatform = null;
          pCur.sleeping = false;
          pCur.deskUntil = 0;
          pCur.fireUntil = 0;
          pCur.fallStartY = pCur.y;
          pCur.fallCatchAttempted = false;
        }
      }
    };

    window.addEventListener('resize', markStructureDirty);
    window.addEventListener('otto:typography-changed', markStructureDirty);
    window.addEventListener('pointerup', markStructureDirty, { passive: true });
    document.addEventListener('scroll', onScrollPassive, { capture: true, passive: true });

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            wallsDirty = true;
            platformsDirty = true;
          })
        : null;
    if (resizeObserver && document.body) {
      resizeObserver.observe(document.body);
    }

    const overlayRoot = spiderElRef.current?.parentElement ?? null;
    const isStructuralEl = (el: Element | null): boolean => {
      if (!el) return false;
      if (
        el.hasAttribute('data-panel-wall') ||
        el.hasAttribute('data-dock-panel') ||
        el.hasAttribute('data-dock-edge') ||
        el.getAttribute('role') === 'separator' ||
        el.tagName === 'ASIDE' ||
        el.tagName === 'MAIN'
      ) {
        return true;
      }
      return Boolean(el.querySelector?.('[role="separator"], [data-panel-wall], [data-dock-panel]'));
    };
    const mutationObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            if (wallsDirty && platformsDirty) return;
            for (let i = 0; i < records.length; i++) {
              const rec = records[i];
              const t = rec.target;
              const el = t.nodeType === 1 ? (t as Element) : t.parentElement;
              // Otto's own per-frame DOM writes & decorative mascots/aura variables must not trigger text remeshing.
              if (
                el &&
                (el === document.documentElement ||
                  el === document.body ||
                  (overlayRoot && overlayRoot.contains(el)) ||
                  el.closest('[data-spider-ui="true"], [data-otto-decor="true"]'))
              ) {
                continue;
              }
              platformsDirty = true;
              if (!wallsDirty && rec.type !== 'characterData') {
                if (isStructuralEl(el)) {
                  wallsDirty = true;
                } else if (rec.type === 'childList') {
                  for (let k = 0; k < rec.addedNodes.length; k++) {
                    const n = rec.addedNodes[k];
                    if (n.nodeType === 1 && isStructuralEl(n as Element)) {
                      wallsDirty = true;
                      break;
                    }
                  }
                  if (!wallsDirty) {
                    for (let k = 0; k < rec.removedNodes.length; k++) {
                      const n = rec.removedNodes[k];
                      if (n.nodeType === 1 && isStructuralEl(n as Element)) {
                        wallsDirty = true;
                        break;
                      }
                    }
                  }
                }
              }
              if (wallsDirty && platformsDirty) return;
            }
          })
        : null;
    mutationObserver?.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['style', 'hidden', 'open', 'data-state', 'data-panel-wall', 'data-dock-panel'],
    });

    let cachedDividerWalls: VerticalWall[] | null = null;
    let worldGeoVersion = 0;
    let lastFootPoseKey = '';
    let cachedDesiredWorldPoints: { x: number; y: number }[] = [];
    let cachedLocalTargets: SpiderFootTarget[] | null = null;
    let cachedDividers: SolidDividerSpan[] = [];

    /** Render live Verlet silk (with stress vibration & glow), snapped recoiling whips, particles, detached desk (green dotted dither!) & flying laptop */
    let silkCtx: CanvasRenderingContext2D | null = null;
    let silkCtxCanvas: HTMLCanvasElement | null = null;
    let silkCanvasDirty = false;
    let silkCanvasVisible = false;
    let silkDpr = 0;
    let lastSpiderTransform = '';
    let lastSpiderOpacity = '';
    let lastCaptionTransform = '';
    let lastNotifTransform = '';
    const renderSilkAndProps = (now: number) => {
      const canvas = silkCanvasRef.current;
      if (!canvas) return;
      if (canvas !== silkCtxCanvas) {
        silkCtxCanvas = canvas;
        silkCtx = canvas.getContext('2d');
        silkDpr = 0;
        silkCanvasDirty = false;
        silkCanvasVisible = false;
        canvas.style.display = 'none';
      }
      const ctx = silkCtx;
      if (!ctx) return;

      const st = silkStateRef.current;
      const scanVis = scanVisualRef.current;
      const hasScan = scanVis.until > now && scanVis.rays.length > 0;
      const afters = juiceRef.current.afterimages;
      if (
        !st.active &&
        st.rescueStrands.length === 0 &&
        st.snapped.length === 0 &&
        st.particles.length === 0 &&
        afters.length === 0 &&
        !st.desk &&
        !st.laptop &&
        !hasScan &&
        !dronesBusy() &&
        !anticsBusy(ants)
      ) {
        // Nothing to draw: wipe once and hide the full-screen canvas so Chromium stops compositing empty pixels.
        if (silkCanvasDirty) {
          ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
          silkCanvasDirty = false;
        }
        if (silkCanvasVisible) {
          canvas.style.display = 'none';
          silkCanvasVisible = false;
        }
        return;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr) || dpr !== silkDpr) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        silkDpr = dpr;
        silkCanvasDirty = false; // resizing the backing store cleared it
      }
      if (!silkCanvasVisible) {
        canvas.style.display = 'block';
        silkCanvasVisible = true;
      }
      // Re-assert every frame while active: the transform is lost on any backing-store resize.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      silkCanvasDirty = true;

      // -1. Sleek Cyan/Silver Speed-Smear Motion Afterimages during high-speed swings, sprints & flips!
      if (afters.length > 0) {
        ctx.save();
        for (let i = 0; i < afters.length; i++) {
          const a = afters[i];
          const fade = Math.max(0, 1 - a.age / a.life);
          if (fade <= 0.03) continue;
          ctx.save();
          ctx.translate(a.x, a.y);
          ctx.rotate((a.angle * Math.PI) / 180);
          ctx.scale(0.78, 0.78);
          ctx.globalAlpha = fade * 0.22;
          ctx.fillStyle = a.color;
          ctx.strokeStyle = '#7DF9FF';
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          // Compact brushed-hex silhouette matching Otto's chassis
          ctx.moveTo(-6, -8);
          ctx.lineTo(6, -8);
          ctx.lineTo(9, -2);
          ctx.lineTo(7, 6);
          ctx.lineTo(2, 8);
          ctx.lineTo(-2, 8);
          ctx.lineTo(-7, 6);
          ctx.lineTo(-9, -2);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
      }

      // 0. Ultra-subtle 280ms Android Visor Sight-Ray Scan Shimmer while Otto sizes up its surroundings!
      if (hasScan) {
        const rem = Math.max(0, Math.min(1, (scanVis.until - now) / 280));
        ctx.save();
        for (let i = 0; i < scanVis.rays.length; i++) {
          const r = scanVis.rays[i];
          const grad = ctx.createLinearGradient(scanVis.originX, scanVis.originY, r.x, r.y);
          grad.addColorStop(0, `rgba(0, 229, 255, ${(0.14 * rem).toFixed(3)})`);
          grad.addColorStop(1, `rgba(0, 229, 255, ${(0.02 * rem).toFixed(3)})`);
          ctx.strokeStyle = grad;
          ctx.lineWidth = 0.65;
          ctx.setLineDash([2.5, 4]);
          ctx.beginPath();
          ctx.moveTo(scanVis.originX, scanVis.originY);
          ctx.lineTo(r.x, r.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = `rgba(125, 249, 255, ${(0.34 * rem).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(r.x, r.y, 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      const tSec = now * 0.001;

      // 1. Detached Mini-Desk (left behind when Otto is grabbed from its computer!) + GREEN DOTTED DITHER VANISH!
      if (st.desk) {
        const d = st.desk;
        const ditherP = d.dithering ? Math.min(1, d.ditherAge / d.ditherLife) : 0;
        const dw = 22;
        const dh = 9;
        const left = Math.round(d.x - dw * 0.5);
        const top = Math.round(d.y - 2);

        if (!d.dithering) {
          // Crisp brushed-steel mini desk left behind
          ctx.save();
          ctx.fillStyle = '#334155';
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(left + 2, top);
          ctx.lineTo(left + dw - 2, top);
          ctx.lineTo(left + dw, top + 4);
          ctx.lineTo(left, top + 4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.strokeStyle = '#64748B';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(left + 3, top + 4);
          ctx.lineTo(left + 2, top + dh);
          ctx.moveTo(left + dw - 3, top + 4);
          ctx.lineTo(left + dw - 2, top + dh);
          ctx.stroke();
          // Tiny glowing keyboard pad
          ctx.fillStyle = 'rgba(0, 229, 255, 0.35)';
          ctx.fillRect(left + 6, top + 1, dw - 12, 2);
          ctx.restore();
        } else {
          // GREEN DOTTED BAYER-ORDERED DITHER DISSOLUTION EFFECT!
          ctx.save();
          const cell = 2;
          for (let gx = 0; gx < dw; gx += cell) {
            for (let gy = 0; gy < dh; gy += cell) {
              // Desk silhouette mask (top bar + 2 legs)
              const inTop = gy <= 4;
              const inLeg = gy > 4 && ((gx >= 1 && gx <= 4) || (gx >= dw - 5 && gx <= dw - 2));
              if (!inTop && !inLeg) continue;

              const bayerVal = BAYER_4X4[(gy >> 1) & 3][(gx >> 1) & 3] / 16;
              // Pixels transition from metallic -> bright green dither dots -> vanished!
              const threshold = ditherP * 1.25;
              if (bayerVal < threshold - 0.38) continue;
              const isGreenPhase = bayerVal < threshold + 0.14;
              ctx.globalAlpha = Math.max(0, 1 - ditherP * 0.9);
              ctx.fillStyle = isGreenPhase
                ? (gx + gy) % 4 === 0
                  ? '#6EE7B7'
                  : '#00F58A'
                : '#475569';
              ctx.fillRect(left + gx, top + gy, cell - 0.35, cell - 0.35);
            }
          }
          ctx.restore();
        }
      }

      // 2. Detached Glowing Mini-Laptop (flies across workspace on Otto's silk web right into Otto's arms!)
      if (st.laptop && st.laptop.state !== 'caught') {
        const lp = st.laptop;
        ctx.save();
        ctx.translate(lp.x, lp.y);
        ctx.rotate(lp.rot);
        // Tiny glowing holographic laptop monitor
        ctx.fillStyle = 'rgba(4, 14, 28, 0.94)';
        ctx.strokeStyle = '#00E5FF';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.roundRect(-7, -5, 14, 9, 1.5);
        ctx.fill();
        ctx.stroke();
        // Tiny scrolling code lines inside laptop screen
        ctx.strokeStyle = '#34D399';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-4.5, -2);
        ctx.lineTo(3.5, -2);
        ctx.moveTo(-4.5, 0.5);
        ctx.lineTo(1.5, 0.5);
        ctx.stroke();
        ctx.restore();
      }

      // 3. Active Verlet Silk Strand (with realistic stress tension vibration & amber-white strain highlight!)
      const drawSilkNodes = (nodes: VerletNode[], strain: number, alpha: number, showAnchor: boolean, ax: number, ay: number) => {
        if (nodes.length < 2 || alpha <= 0.02) return;
        const stress = Math.max(0, Math.min(1, (strain - 1.02) / 0.34));
        const vibAmp = stress * 2.8;

        const pts = nodes.map((n, idx) => {
          if (idx === 0 || idx === nodes.length - 1 || vibAmp < 0.05) return { x: n.x, y: n.y };
          const prev = nodes[idx - 1];
          const next = nodes[idx + 1];
          const tx = next.x - prev.x;
          const ty = next.y - prev.y;
          const tl = Math.hypot(tx, ty) || 1;
          const env = Math.sin((idx / (nodes.length - 1)) * Math.PI);
          const vib = Math.sin(tSec * 92 + idx * 1.9) * vibAmp * env;
          return { x: n.x + (-ty / tl) * vib, y: n.y + (tx / tl) * vib };
        });

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Outer soft sheen
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i].x + pts[i + 1].x) * 0.5;
          const my = (pts[i].y + pts[i + 1].y) * 0.5;
          ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
        }
        ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);

        ctx.globalAlpha = alpha * (0.42 + stress * 0.35);
        ctx.strokeStyle = stress > 0.55 ? '#FBBF24' : '#38E0FF';
        ctx.lineWidth = Math.max(1.2, 2.6 - stress * 0.9);
        ctx.stroke();

        // Crisp gossamer inner silk core (thins & glows brighter white-amber under heavy strain!)
        ctx.globalAlpha = alpha * 0.92;
        ctx.strokeStyle = stress > 0.65 ? '#FFF8D6' : '#E6FAFF';
        ctx.lineWidth = Math.max(0.65, 1.25 - stress * 0.45);
        ctx.stroke();

        // Delicate 3-ray anchor web splat
        if (showAnchor) {
          ctx.translate(ax, ay);
          ctx.globalAlpha = alpha * 0.85;
          ctx.strokeStyle = stress > 0.6 ? '#FDE68A' : 'rgba(224, 247, 255, 0.82)';
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(-5, -2.5);
          ctx.lineTo(5, 2.5);
          ctx.moveTo(-4.5, 3.5);
          ctx.lineTo(4.5, -3.5);
          ctx.moveTo(0, -5);
          ctx.lineTo(0, 5);
          ctx.stroke();
          ctx.fillStyle = '#E0FBFF';
          ctx.beginPath();
          ctx.arc(0, 0, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      };

      if (st.active) {
        drawSilkNodes(st.active.nodes, st.active.strain, 1, st.active.mode !== 'laptopPull', st.active.anchorX, st.active.anchorY);
      }
      for (let i = 0; i < st.rescueStrands.length; i++) {
        const rs = st.rescueStrands[i];
        drawSilkNodes(rs.nodes, rs.strain, 1, true, rs.anchorX, rs.anchorY);
      }

      // 4. Snapped Recoiling Silk Halves
      for (let i = 0; i < st.snapped.length; i++) {
        const sh = st.snapped[i];
        const a = Math.max(0, 1 - sh.age / sh.life);
        drawSilkNodes(sh.nodes, 1, a * 0.85, sh.pinFirst, sh.nodes[0].x, sh.nodes[0].y);
      }

      // 5. Silk Stress Sparks, Recoil Fibers & Green Dither Dissolution Dots
      for (let i = 0; i < st.particles.length; i++) {
        const pt = st.particles[i];
        const a = Math.max(0, 1 - pt.age / pt.life);
        if (a <= 0.02) continue;
        ctx.save();
        ctx.globalAlpha = a;
        if (pt.kind === 'fiber') {
          ctx.strokeStyle = pt.color;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.lineTo(pt.x - pt.vx * 0.03, pt.y - pt.vy * 0.03);
          ctx.stroke();
        } else {
          ctx.fillStyle = pt.color;
          ctx.fillRect(pt.x - pt.size * 0.5, pt.y - pt.size * 0.5, pt.size, pt.size);
        }
        ctx.restore();
      }

      // Drones and their tracers fly over everything else on this layer.
      if (dronesBusy()) drawDrones(ctx, now);
      // Antics and maintenance mode on top.
      if (anticsBusy(ants)) drawAntics(ants, ctx, anticsHost, now);
    };

    const calmGate = createCalmGate();
    let stepSleepTimer: ReturnType<typeof setTimeout> | null = null;
    let stepDisposed = false;
    const cancelStepPending = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (stepSleepTimer !== null) {
        clearTimeout(stepSleepTimer);
        stepSleepTimer = null;
      }
    };
    const scheduleStepNext = (delayMs: number) => {
      if (stepDisposed || document.hidden) return;
      if (delayMs <= 0) {
        rafId = requestAnimationFrame(step);
      } else {
        stepSleepTimer = setTimeout(() => {
          stepSleepTimer = null;
          if (!stepDisposed && !document.hidden && !rafId) {
            rafId = requestAnimationFrame(step);
          }
        }, delayMs);
      }
    };

    const step = (now: number) => {
      rafId = 0;
      if (stepDisposed || document.hidden) return;
      const calmLevel = getCalmLevel();
      if (calmGate(now)) {
        scheduleStepNext(calmLevel === 2 ? 110 : 28);
        return;
      }
      // Arm a fallback timer-free recovery guard via try/finally so an exception never stalls the loop.
      let nextStepDelay = calmLevel === 2 ? 120 : calmLevel === 1 ? 32 : 0;
      try {
      // rAF timestamps can precede the effect's performance.now() on the first frame: never step backwards.
      const dt = Math.max(0, Math.min(0.034, (now - lastTs) / 1000));
      lastTs = now;
      const p = physRef.current;
      const st = silkStateRef.current;
      const brace = braceRef.current;
      const calm = reducedMotionRef.current;

      // Tier 1: Fast (<0.2ms) structural wall/divider refresh whenever the UI layout/panes change
      const sinceWalls = now - worldRef.current.wallsUpdatedAt;
      if (wallsDirty && sinceWalls > WORLD_SAMPLE_WALLS_GAP_MS) {
        wallsDirty = false;
        const s = sampleStructuralGeometry();
        const prevText = worldRef.current.textPlatforms;
        worldRef.current = {
          panels: s.panels,
          structuralPlatforms: s.structuralPlatforms,
          textPlatforms: prevText,
          platforms: [...s.structuralPlatforms, ...prevText],
          walls: s.walls,
          horizontalDividers: s.horizontalDividers,
          streamingBox: s.streamingBox,
          updatedAt: worldRef.current.updatedAt,
          wallsUpdatedAt: now,
          streamBoxUpdatedAt: now,
        };
        cachedDividerWalls = s.walls;
        cachedDividers = getUniqueDividers(s.walls);
        worldGeoVersion++;
        // Immediately drop any old breach holes whose divider moved or disappeared on UI change
        if (breachesRef.current.length > 0) {
          breachesRef.current = pruneOrphanedBreaches(
            breachesRef.current,
            cachedDividers,
            s.horizontalDividers
          );
        }
      }

      // Tier 2: Text/UI platform remeshing — PAUSED during active scrolling so chat/code scroll
      // stays at full native FPS, and heavily throttled during token streaming!
      const isActivelyScrolling = now < scrollQuietUntil;
      const sinceText = now - worldRef.current.updatedAt;
      const textMinGap = streamingRef.current.active
        ? WORLD_SAMPLE_STREAMING_GAP_MS
        : WORLD_SAMPLE_MIN_GAP_MS;
      if (
        !isActivelyScrolling &&
        (sinceText > WORLD_SAMPLE_FALLBACK_MS || (platformsDirty && sinceText > textMinGap))
      ) {
        platformsDirty = false;
        // Also refresh structural geometry if it's older than 800ms
        if (now - worldRef.current.wallsUpdatedAt > 800) {
          const s = sampleStructuralGeometry();
          const textPlatforms = sampleTextAndUiPlatforms();
          worldRef.current = {
            panels: s.panels,
            structuralPlatforms: s.structuralPlatforms,
            textPlatforms,
            platforms: [...s.structuralPlatforms, ...textPlatforms],
            walls: s.walls,
            horizontalDividers: s.horizontalDividers,
            streamingBox: s.streamingBox,
            updatedAt: now,
            wallsUpdatedAt: now,
            streamBoxUpdatedAt: now,
          };
          cachedDividerWalls = s.walls;
          cachedDividers = getUniqueDividers(s.walls);
          worldGeoVersion++;
          if (breachesRef.current.length > 0) {
            breachesRef.current = pruneOrphanedBreaches(
              breachesRef.current,
              cachedDividers,
              s.horizontalDividers
            );
          }
        } else {
          const textPlatforms = sampleTextAndUiPlatforms();
          const cur = worldRef.current;
          worldRef.current = {
            ...cur,
            textPlatforms,
            platforms: [...cur.structuralPlatforms, ...textPlatforms],
            streamingBox: sampleStreamingBoxOnly(),
            updatedAt: now,
            streamBoxUpdatedAt: now,
          };
          worldGeoVersion++;
        }
      } else if (
        streamingRef.current.active &&
        !isActivelyScrolling &&
        now - worldRef.current.streamBoxUpdatedAt > WORLD_SAMPLE_STREAM_BOX_GAP_MS
      ) {
        // Ultra-cheap 1-element streaming bubble check during streaming (no full text scan!)
        worldRef.current.streamingBox = sampleStreamingBoxOnly();
        worldRef.current.streamBoxUpdatedAt = now;
      }

      const { panels, platforms, walls, horizontalDividers, streamingBox } = worldRef.current;
      if (walls !== cachedDividerWalls) {
        cachedDividerWalls = walls;
        cachedDividers = getUniqueDividers(walls);
      }

      // ---- PIXAR 4-ACT STORYLINE DIRECTOR + LIVE STREAMING-TEXT STARTLED FLEE/WATCH ----
      if (
        !p.grabbed &&
        !breachTaskRef.current &&
        !choreoQueueRef.current.current &&
        !anticsOwnsSpider(ants) &&
        p.surface !== 'ragdoll' &&
        p.surface !== 'web' &&
        now - lastStoryTickRef.current > (streamingRef.current.active ? 160 : 420)
      ) {
        lastStoryTickRef.current = now;
        const prevStream = prevStreamBoxRef.current;
        const streamGrew = Boolean(
          streamingBox &&
            (!prevStream ||
              streamingBox.bottom > prevStream.bottom + 3 ||
              streamingBox.right > prevStream.right + 10)
        );
        prevStreamBoxRef.current = streamingBox ? { ...streamingBox } : null;

        // Detect if live streaming text expanded into or within 28px of Otto!
        const streamThreatClose = Boolean(
          streamingBox &&
            (streamGrew || streamingRef.current.active) &&
            p.x >= streamingBox.left - 28 &&
            p.x <= streamingBox.right + 28 &&
            p.y >= streamingBox.top - 24 &&
            p.y <= streamingBox.bottom + 28
        );

        const textPlats = platforms.filter((pl) => pl.kind === 'text' && pl.width >= 36);
        const stableOldPlats = streamingBox
          ? textPlats.filter((pl) => pl.bottom < streamingBox.top - 16)
          : textPlats;
        const pickStable =
          stableOldPlats.length > 0
            ? stableOldPlats[Math.floor((now / 4000) % stableOldPlats.length)]
            : null;
        const pickText =
          textPlats.length > 0
            ? textPlats[Math.floor((now / 5500) % textPlats.length)]
            : null;
        const highPlats = textPlats.filter((pl) => pl.top < p.y - 75);
        const pickHigh =
          highPlats.length > 0 ? highPlats[Math.floor(Math.random() * highPlats.length)] : null;
        const divWalls = walls.filter((w) => w.isDivider);
        const pickDiv = divWalls.length > 0 ? divWalls[0] : null;

        const directive = storyDirectorRef.current!.tick({
          now,
          spiderX: p.x,
          spiderY: p.y,
          isStreaming: streamingRef.current.active,
          streamingBox,
          streamThreatClose,
          stableOldTextTarget: pickStable
            ? { x: (pickStable.left + pickStable.right) * 0.5, y: pickStable.top - FOOT_OFFSET }
            : null,
          interestingTextTarget: pickText
            ? { x: (pickText.left + pickText.right) * 0.5, y: pickText.top - FOOT_OFFSET }
            : null,
          highVoyageTarget: pickHigh
            ? { x: (pickHigh.left + pickHigh.right) * 0.5, y: pickHigh.top - FOOT_OFFSET }
            : null,
          dividerTarget: pickDiv
            ? { x: pickDiv.x + pickDiv.nx * (FOOT_OFFSET + 4), y: Math.max(pickDiv.top + 80, Math.min(pickDiv.bottom - 80, p.y)) }
            : null,
          cursorTarget:
            Date.now() - p.lastActivityAt < 6000 && p.lastPointerX > 20
              ? { x: p.lastPointerX, y: p.lastPointerY }
              : null,
          quietCorner: { x: Math.min(window.innerWidth - 64, Math.max(64, p.x)), y: window.innerHeight - FOOT_OFFSET - 4 },
          energy: p.energy,
        });

        stalkingModeRef.current = directive.stalking;
        if (directive.lookAt) {
          const ldx = directive.lookAt.x - p.x;
          const ldy = directive.lookAt.y - p.y;
          p.lookX = Math.max(-1, Math.min(1, ldx / 180));
          p.lookY = Math.max(-1, Math.min(1, ldy / 160));
        }
        if (directive.moveTo && p.surface === 'floor') {
          p.targetX = directive.moveTo.x;
          p.targetY = directive.moveTo.y;
          p.sleeping = false;
        }
        if (directive.triggerBeat) {
          const nowDateStory = Date.now();
          setTemporaryEmotion(directive.emotion, 2200);
          switch (directive.triggerBeat) {
            case 'flee_stream': {
              // Startled jump/swing away from incoming streaming text onto stable older text!
              p.sleeping = false;
              p.curiousUntil = 0;
              p.deskUntil = 0;
              const fleeDir = directive.moveTo && directive.moveTo.x < p.x ? -1 : 1;
              if (calm) {
                // Reduced motion: no startled leap — just calmly walk to the safe perch.
                if (directive.moveTo && p.surface === 'floor') {
                  p.targetX = directive.moveTo.x;
                  p.targetY = directive.moveTo.y;
                }
              } else if (!launchAcrobaticSwing(fleeDir)) {
                p.vx = fleeDir * (220 + Math.random() * 90);
                p.vy = -290;
                p.surface = 'air';
                p.fallStartY = p.y;
                p.fallCatchAttempted = false;
              }
              break;
            }
            case 'curious_tilt':
              startCuriousPause(1400, Math.random() < 0.5 ? -1 : 1);
              break;
            case 'anticipation_crouch':
              juiceRef.current.crouchUntil = now + 260;
              break;
            case 'front_leg_probe':
              startCuriousPause(2200, Math.random() < 0.5 ? -1 : 1);
              juiceRef.current.scanUntil = now + 1800;
              break;
            case 'silk_swing':
              if (p.surface === 'floor' && !calm) {
                juiceRef.current.crouchUntil = now + 160;
                launchAcrobaticSwing(directive.lookAt && directive.lookAt.x < p.x ? -1 : 1);
              }
              break;
            case 'mini_desk':
              if (p.surface === 'floor' && nowDateStory > p.lastDeskAt + DESK_COOLDOWN_MS) {
                p.deskUntil = now + 6800;
                p.lastDeskAt = nowDateStory;
              }
              break;
            case 'fire_mischief':
              // lastFireAt is a Date.now() stamp (comparing it to performance.now() never cooled down).
              if (!calm && nowDateStory > p.lastFireAt + FIRE_COOLDOWN_MS) {
                triggerFireBreath(2100, undefined, { beamMode: 'flame' });
              }
              break;
            case 'tazer_mischief':
              if (!calm && nowDateStory > p.lastFireAt + FIRE_COOLDOWN_MS) {
                triggerFireBreath(1900, undefined, { beamMode: 'tazer' });
              }
              break;
            case 'visor_groom':
              juiceRef.current.groomUntil = now + 1900;
              break;
            case 'cozy_sleep':
              if (p.surface === 'floor' && !streamingRef.current.active) {
                p.sleeping = true;
              }
              break;
          }
        }
      }

      // Spring-damper physics for impact shock compression & rebound
      if (Math.abs(p.shockPos) > 0.002 || Math.abs(p.shockVel) > 0.002) {
        const acc = -145 * p.shockPos - 15.5 * p.shockVel;
        p.shockVel += acc * dt;
        p.shockPos += p.shockVel * dt;
        if (p.shockPos < -0.16) p.shockPos = -0.16;
        if (Math.abs(p.shockPos) < 0.004 && Math.abs(p.shockVel) < 0.04) {
          p.shockPos = 0;
          p.shockVel = 0;
        }
      }
      if (p.bounceImpact > 0.01) {
        p.bounceImpact = Math.max(0, p.bounceImpact - dt * 3.8);
      }

      // ---- STEP DETACHED DESK (GREEN DOTTED DITHER) & FLYING MINI-LAPTOP ----
      if (st.desk) {
        st.desk.age += dt;
        if (!st.desk.dithering && (st.desk.age > 0.35 || !st.laptop || st.laptop.state !== 'onDesk')) {
          st.desk.dithering = true;
        }
        if (st.desk.dithering) {
          st.desk.ditherAge += dt;
          // Emit tiny green dither dots floating gently up from the dissolving desk!
          if (Math.random() < 0.55) {
            st.particles.push({
              x: st.desk.x + (Math.random() - 0.5) * 20,
              y: st.desk.y + (Math.random() - 0.5) * 6,
              vx: (Math.random() - 0.5) * 18,
              vy: -18 - Math.random() * 28,
              size: 1.8 + Math.random() * 1.2,
              age: 0,
              life: 0.45 + Math.random() * 0.35,
              color: Math.random() < 0.5 ? '#00F58A' : '#6EE7B7',
              kind: 'ditherDot',
            });
          }
          if (st.desk.ditherAge >= st.desk.ditherLife) {
            st.desk = null;
          }
        }
      }

      if (st.laptop && st.laptop.state !== 'caught') {
        const lp = st.laptop;
        const distToOtto = Math.hypot(p.x - lp.x, p.y - lp.y);

        // Once Otto is dragged away (> 34px) or 220ms after detachment, shoot a web to yank its laptop back!
        if (lp.state === 'onDesk' && (distToOtto > 34 || now - lp.spawnedAt > 240)) {
          lp.state = 'pulling';
          createSilkStrand('laptopPull', lp.x, lp.y, {
            restLen: Math.max(24, distToOtto),
            maxDurationMs: 2200,
            breakStrain: 3.0,
          });
        }

        if (lp.state === 'pulling') {
          const dxL = p.x - lp.x;
          const dyL = p.y - lp.y;
          const dL = Math.hypot(dxL, dyL) || 1;
          const pullAccel = 1650;
          lp.vx += (dxL / dL) * pullAccel * dt;
          lp.vy += (dyL / dL) * pullAccel * dt;
          lp.vx *= Math.pow(0.92, dt * 60);
          lp.vy *= Math.pow(0.92, dt * 60);
          lp.x += lp.vx * dt;
          lp.y += lp.vy * dt;
          lp.rot += 8.5 * dt;

          // Keep active laptopPull silk pinned right onto the flying laptop!
          if (st.active && st.active.mode === 'laptopPull') {
            st.active.anchorX = lp.x;
            st.active.anchorY = lp.y;
            st.active.restLen = Math.max(12, dL * 0.92);
          }

          if (dL < 18 || now - lp.spawnedAt > 2600) {
            lp.state = 'caught';
            st.laptop = null;
            if (st.active?.mode === 'laptopPull') st.active = null;
            // Little cyan catch sparkle when Otto reels its mini-computer safely back in!
            for (let k = 0; k < 7; k++) {
              const a = Math.random() * Math.PI * 2;
              st.particles.push({
                x: p.x,
                y: p.y,
                vx: Math.cos(a) * (35 + Math.random() * 45),
                vy: Math.sin(a) * (35 + Math.random() * 45),
                size: 2,
                age: 0,
                life: 0.3,
                color: '#00E5FF',
                kind: 'spark',
              });
            }
          }
        }
      }

      // ---- STEP SNAPPED SILK HALVES & SILK PARTICLES ----
      for (let i = st.snapped.length - 1; i >= 0; i--) {
        const sh = st.snapped[i];
        sh.age += dt;
        if (sh.age >= sh.life) {
          st.snapped.splice(i, 1);
          continue;
        }
        const nodes = sh.nodes;
        for (let ni = sh.pinFirst ? 1 : 0; ni < nodes.length; ni++) {
          const nd = nodes[ni];
          const vx = (nd.x - nd.ox) * 0.94;
          const vy = (nd.y - nd.oy) * 0.94;
          nd.ox = nd.x;
          nd.oy = nd.y;
          nd.x += vx;
          nd.y += vy + GRAVITY * 0.3 * dt * dt;
        }
        for (let iter = 0; iter < 4; iter++) {
          for (let ni = 0; ni < nodes.length - 1; ni++) {
            const a = nodes[ni];
            const b = nodes[ni + 1];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.hypot(dx, dy) || 0.001;
            const diff = (d - sh.segLen) / d;
            if (sh.pinFirst && ni === 0) {
              b.x -= dx * diff;
              b.y -= dy * diff;
            } else {
              a.x += dx * diff * 0.5;
              a.y += dy * diff * 0.5;
              b.x -= dx * diff * 0.5;
              b.y -= dy * diff * 0.5;
            }
          }
        }
      }

      for (let i = st.particles.length - 1; i >= 0; i--) {
        const pt = st.particles[i];
        pt.age += dt;
        if (pt.age >= pt.life) {
          st.particles.splice(i, 1);
          continue;
        }
        pt.vy += (pt.kind === 'ditherDot' ? -20 : 180) * dt;
        pt.vx *= Math.pow(0.95, dt * 60);
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
      }

      // Physically realistic taut-cable + geometric-catenary Verlet silk solver:
      // - Under load (strain >= 0.96): pulls razor-straight along the line of tension (ZERO goofy wet-noodle sag!)
      // - Genuinely slack (strain < 0.96): drapes in an exact Pythagorean catenary bounded by real excess string length
      const relaxActiveSilk = (silk: ActiveSilk, endX: number, endY: number) => {
        const nodes = silk.nodes;
        const lastIdx = nodes.length - 1;
        const dxTot = endX - silk.anchorX;
        const dyTot = endY - silk.anchorY;
        const actualDist = Math.hypot(dxTot, dyTot);
        silk.strain = actualDist / Math.max(12, silk.restLen);

        // Compute physically bounded catenary slack ONLY when actualDist < restLen * 0.97
        const excessSq = Math.max(0, silk.restLen * silk.restLen - actualDist * actualDist);
        const isWeightBearing =
          silk.strain >= 0.96 ||
          silk.mode === 'webYank' ||
          silk.mode === 'laptopPull' ||
          (silk.mode === 'swing' && silk.strain >= 0.92);
        const maxSag = isWeightBearing ? 0 : Math.min(22, Math.sqrt(excessSq) * 0.22);

        // Smoothly pull nodes onto the true taut chord (when loaded) or realistic catenary (when slack)
        const tautSnap = isWeightBearing ? Math.min(1, 0.78 + Math.max(0, silk.strain - 0.96) * 1.4) : 0.36;

        nodes[0].x = silk.anchorX;
        nodes[0].y = silk.anchorY;
        nodes[0].ox = silk.anchorX;
        nodes[0].oy = silk.anchorY;
        nodes[lastIdx].x = endX;
        nodes[lastIdx].y = endY;
        nodes[lastIdx].ox = endX;
        nodes[lastIdx].oy = endY;

        for (let i = 1; i < lastIdx; i++) {
          const t = i / lastIdx;
          const nd = nodes[i];
          const vx = (nd.x - nd.ox) * (isWeightBearing ? 0.65 : 0.88);
          const vy = (nd.y - nd.oy) * (isWeightBearing ? 0.65 : 0.88);
          nd.ox = nd.x;
          nd.oy = nd.y;
          nd.x += vx;
          nd.y += vy;

          const sag = 4 * t * (1 - t) * maxSag;
          const idealX = silk.anchorX + dxTot * t;
          const idealY = silk.anchorY + dyTot * t + sag;
          nd.x += (idealX - nd.x) * tautSnap;
          nd.y += (idealY - nd.y) * tautSnap;
        }

        // 12 crisp distance-constraint passes so segment lengths stay exact
        const segLen = Math.max(2.5, Math.max(silk.restLen, actualDist) / ROPE_SEGMENTS);
        for (let iter = 0; iter < 12; iter++) {
          nodes[0].x = silk.anchorX;
          nodes[0].y = silk.anchorY;
          nodes[lastIdx].x = endX;
          nodes[lastIdx].y = endY;
          for (let i = 0; i < lastIdx; i++) {
            const a = nodes[i];
            const b = nodes[i + 1];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.hypot(dx, dy) || 0.001;
            const diff = (d - segLen) / d;
            if (i === 0) {
              b.x -= dx * diff;
              b.y -= dy * diff;
            } else if (i + 1 === lastIdx) {
              a.x += dx * diff;
              a.y += dy * diff;
            } else {
              a.x += dx * diff * 0.5;
              a.y += dy * diff * 0.5;
              b.x -= dx * diff * 0.5;
              b.y -= dy * diff * 0.5;
            }
          }
        }

        // Emit crisp stress sparks along the taut silk when stretching under load!
        if (silk.strain > 1.07 && Math.random() < (silk.strain - 1.0) * 1.45) {
          const idx = 2 + Math.floor(Math.random() * (nodes.length - 4));
          const nd = nodes[idx];
          st.particles.push({
            x: nd.x,
            y: nd.y,
            vx: (Math.random() - 0.5) * 90,
            vy: (Math.random() - 0.5) * 90,
            size: 1.8 + Math.random() * 1.2,
            age: 0,
            life: 0.24 + Math.random() * 0.18,
            color: silk.strain > 1.24 ? '#FDE047' : '#7DF9FF',
            kind: 'spark',
          });
        }
      };

      const nowDate = Date.now();
      const solidDividers = cachedDividers;
      const isOpenNow = (divX: number, hy: number) => isDividerBreachedAt(divX, hy, now);
      const isHorizOpenNow = (divY: number, hx: number) => isHorizontalDividerBreachedAt(divY, hx, now);

      // Step web-rip chunks (straining ones are driven by the pull below; torn ones fly / drag / crumble).
      const ripList = fireEmitterRef.current.rips;
      if (ripList && ripList.length > 0) {
        const ripEnv = {
          surfaceBelow: (x: number, y: number) => {
            let best: number | null = null;
            for (let i = 0; i < platforms.length; i++) {
              const pl = platforms[i];
              if (x >= pl.left && x <= pl.right && pl.top >= y && (best === null || pl.top < best)) best = pl.top;
            }
            return best;
          },
          floorY: window.innerHeight - 4,
          left: 4,
          right: window.innerWidth - 4,
          top: CEILING_Y - 30,
        };
        let task = ripTaskRef.current;
        // A pull whose silk was taken away (another behavior, a grab) lets go of its chunk.
        if (task && st.active?.mode !== 'webPull') {
          if (task.phase === 'pull') relaxRip(task.chunk);
          else task.chunk.attached = false;
          ripTaskRef.current = null;
          task = null;
        }
        for (let i = ripList.length - 1; i >= 0; i--) {
          const r = ripList[i];
          if (r.stage === 'straining' && (!task || task.chunk !== r)) relaxRip(r);
          const rope = task && task.chunk === r && task.phase === 'drag' ? { x: p.x, y: p.y - 3, len: task.ropeLen } : null;
          stepRipChunk(r, dt, ripEnv, rope, emitRipDebris);
          if (ripFinished(r)) ripList.splice(i, 1);
        }
        if (task && !ripList.includes(task.chunk)) {
          ripTaskRef.current = null;
          if (st.active?.mode === 'webPull') st.active = null;
        }
      }

      // Thrown chunks smash the first text line they hit.
      const projs = projectilesRef.current;
      for (let i = projs.length - 1; i >= 0; i--) {
        const pr = projs[i];
        const c = pr.chunk;
        if (now > pr.until || c.stage === 'gone' || c.stage === 'crumbling' || !(ripList && ripList.includes(c))) {
          projs.splice(i, 1);
          continue;
        }
        if (now - pr.since < 150) continue;
        // The chunk lands on top of lines (they're floors to it), so count anything within its own size.
        const reach = c.size * 0.8 + 3;
        const hitPl = platforms.find(
          (pl) => pl.kind === 'text' && c.x >= pl.left - 3 && c.x <= pl.right + 3 && c.y >= pl.top - reach && c.y <= pl.bottom + reach
        );
        if (hitPl) {
          blastTerrain(c.x, (hitPl.top + hitPl.bottom) / 2, 26, { fire: false, power: 0.7, maxGlyphs: 4, maxGround: 0 });
          c.vx *= -0.25;
          c.vy = -Math.abs(c.vy) * 0.25;
          c.spin = -c.spin * 0.6;
          projs.splice(i, 1);
        }
      }

      // Drones and their bullets.
      updateDrones(dt);

      // Combo: the laser has cut its spot; now web the cut piece out.
      const combo = comboRef.current;
      if (combo && now >= combo.at && now >= p.fireUntil) {
        comboRef.current = null;
        if (!calm && !p.grabbed && now < combo.until) {
          if (!launchWebPull({ x: combo.x, y: combo.y }, { fling: Math.random() < 0.4 })) {
            p.nextDecisionAt = nowDate + 1500;
          }
        }
      }

      // Step temporary laser-burned divider breaches & push live portal visuals to VolumetricFireCanvas
      const breachVisuals: DividerBreachVisual[] = [];
      const bList = breachesRef.current;
      for (let i = bList.length - 1; i >= 0; i--) {
        const b = bList[i];
        if (now >= b.expiresAt) {
          bList.splice(i, 1);
          continue;
        }
        let openFrac = 1;
        let stage: DividerBreachVisual['stage'] = 'open';
        if (now < b.openedAt) {
          openFrac = Math.max(0.12, (now - b.startedAt) / Math.max(80, b.openedAt - b.startedAt));
          stage = 'burning';
        } else if (now > b.sealingAt) {
          openFrac = Math.max(0, (b.expiresAt - now) / Math.max(120, b.expiresAt - b.sealingAt));
          stage = 'sealing';
        }
        const remainingFrac =
          now < b.openedAt
            ? 1
            : Math.max(0, (b.expiresAt - now) / Math.max(200, b.expiresAt - b.openedAt));
        breachVisuals.push({
          id: b.id,
          x: b.x,
          y: b.y,
          maxHalfHeight: b.maxHalfHeight,
          openFrac,
          remainingFrac,
          stage,
          method: b.method,
          bgColor: b.bgColor,
        });
      }
      fireEmitterRef.current.breaches = breachVisuals;

      // Step active subterranean excavation tunnels & push live visuals to VolumetricFireCanvas
      const tunnelVisuals: TunnelVisual[] = [];
      const tList = tunnelsRef.current;
      for (let i = tList.length - 1; i >= 0; i--) {
        const tun = tList[i];
        if (tun.stage !== 'healing' && breachTaskRef.current?.tunnelId !== tun.id) {
          // Its excavation run was cancelled (grabbed, interrupted by a /spider command, ...): heal the
          // hole instead of leaving it open forever (which also kept the fire canvas redrawing nonstop).
          tun.stage = 'healing';
          tun.healStartedAt = now;
          tun.expiresAt = now + Math.max(900, healSecondsRef.current * 1000);
        }
        if (tun.stage === 'healing' && now >= tun.expiresAt) {
          tList.splice(i, 1);
          continue;
        }
        const healFrac =
          tun.stage === 'healing'
            ? Math.max(0, Math.min(1, (now - tun.healStartedAt) / Math.max(250, tun.expiresAt - tun.healStartedAt)))
            : 0;
        tunnelVisuals.push({
          id: tun.id,
          method: tun.method,
          entryX: tun.entryX,
          entryY: tun.entryY,
          ctrl1X: tun.ctrl1X,
          ctrl1Y: tun.ctrl1Y,
          ctrl2X: tun.ctrl2X,
          ctrl2Y: tun.ctrl2Y,
          exitX: tun.exitX,
          exitY: tun.exitY,
          progress: tun.progress,
          entryOpen: tun.entryOpen,
          exitOpen: tun.exitOpen,
          healFrac,
          headX: tun.headX,
          headY: tun.headY,
          stage: tun.stage,
          bgColor: tun.bgColor,
        });
      }
      fireEmitterRef.current.tunnels = tunnelVisuals;

      /** Evaluate a smooth point along a subterranean tunnel's cubic Bezier curve */
      const evalTunnelPoint = (tun: ActiveTunnel, u: number): { x: number; y: number } => {
        const t = Math.max(0, Math.min(1, u));
        const omt = 1 - t;
        return {
          x:
            omt * omt * omt * tun.entryX +
            3 * omt * omt * t * tun.ctrl1X +
            3 * omt * t * t * tun.ctrl2X +
            t * t * t * tun.exitX,
          y:
            omt * omt * omt * tun.entryY +
            3 * omt * omt * t * tun.ctrl1Y +
            3 * omt * t * t * tun.ctrl2Y +
            t * t * t * tun.exitY,
        };
      };

      /** Pick an interesting distant destination strictly on a real walkable surface for subterranean tunneling! */
      const pickCrossSectionTunnelTarget = (): { x: number; y: number } =>
        pickSupportedTunnelTarget({
          platforms,
          dividers: solidDividers,
          originX: p.x,
          originY: p.y,
          vw: window.innerWidth,
          vh: window.innerHeight,
          ceilingY: CEILING_Y,
          footOffset: FOOT_OFFSET,
        });

      /**
       * Launch a full Subterranean Excavation & Tunneling run!
       * Otto digs/pushes dirt, thermally bores, or electrocutes the ground, dives into the borehole,
       * tunnels cleanly under dividers/text/panels to another section/tab, and pops out the other side!
       */
      const startTunnelExcavation = (
        destX: number,
        destY: number,
        methodOverride?: ExcavationMethod
      ) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let clampedDestX = Math.max(36, Math.min(vw - 36, destX));
        const clampedDestY = Math.max(CEILING_Y + 28, Math.min(vh - 22, destY));
        // Never surface inside a solid divider: shift the exit hole clear of the slab.
        for (let di = 0; di < solidDividers.length; di++) {
          const d = solidDividers[di];
          const exitBodyY = clampedDestY + FOOT_OFFSET - 2;
          if (exitBodyY < d.top - 30 || clampedDestY > d.bottom + 4) continue;
          if (Math.abs(clampedDestX - d.x) < BODY_COLLIDE_R + 4) {
            const side = clampedDestX < d.x ? -1 : clampedDestX > d.x ? 1 : p.x < d.x ? -1 : 1;
            clampedDestX = Math.max(36, Math.min(vw - 36, d.x + side * (BODY_COLLIDE_R + 8)));
          }
        }
        const roll = Math.random();
        const method: ExcavationMethod =
          methodOverride || (roll < 0.44 ? 'dig' : roll < 0.74 ? 'burn' : 'tazer');

        const entryX = Math.max(28, Math.min(vw - 28, p.x));
        const entryY = Math.max(CEILING_Y + 22, Math.min(vh - 14, p.y + FOOT_OFFSET - 2));
        const exitX = clampedDestX;
        const exitY = Math.max(CEILING_Y + 24, Math.min(vh - 14, clampedDestY + FOOT_OFFSET - 2));

        const span = Math.hypot(exitX - entryX, exitY - entryY);
        const depthBow = Math.min(82, Math.max(28, span * 0.22));
        const bowSign = Math.max(entryY, exitY) + depthBow > vh - 16 ? -1 : 1;
        const ctrl1X = entryX + (exitX - entryX) * 0.32 + (Math.random() - 0.5) * 28;
        const ctrl1Y = Math.max(CEILING_Y + 18, Math.min(vh - 14, entryY + bowSign * depthBow));
        const ctrl2X = entryX + (exitX - entryX) * 0.68 + (Math.random() - 0.5) * 28;
        const ctrl2Y = Math.max(CEILING_Y + 18, Math.min(vh - 14, exitY + bowSign * depthBow * 0.88));

        const tId = nextBreachIdRef.current++;
        const tunnelMastery = brainRef.current?.getMastery('tunnel_excavate') ?? 0.15;
        const digMs = Math.round((method === 'dig' ? 880 : 760) - tunnelMastery * 220);
        const travelMs = Math.max(850, Math.min(2050, Math.round((span / (195 + tunnelMastery * 85)) * 1000)));

        tunnelsRef.current.push({
          id: tId,
          method,
          entryX,
          entryY,
          ctrl1X,
          ctrl1Y,
          ctrl2X,
          ctrl2Y,
          exitX,
          exitY,
          progress: 0,
          entryOpen: 0.15,
          exitOpen: 0,
          headX: entryX,
          headY: entryY,
          stage: 'digging_entry',
          startedAt: now,
          healStartedAt: 0,
          expiresAt: 0,
          bgColor: '#070b13',
        });

        breachTaskRef.current = {
          kind: 'tunnel',
          phase: 'digging_entry',
          method,
          wallX: entryX,
          wallY: entryY,
          approachSide: exitX >= entryX ? -1 : 1,
          destX: clampedDestX,
          destY: clampedDestY,
          breachId: null,
          tunnelId: tId,
          phaseStartedAt: now,
          burnDurationMs: digMs,
          tunnelDurationMs: travelMs,
          hesitateUntil: 0,
          lastProgressX: p.x,
          lastProgressY: p.y,
          lastProgressAt: now,
        };

        if (!fireEmitterRef.current.domain) {
          fireEmitterRef.current.domain = {
            left: 4,
            top: CEILING_Y,
            right: vw - 4,
            bottom: vh - 4,
            width: vw - 8,
            height: vh - CEILING_Y - 4,
          };
        }

        p.desiredWall = null;
        p.currentWall = null;
        p.curiousUntil = 0;
        p.vx = 0;
        p.vy = 0;
        p.lastTunnelAt = nowDate;
        setTemporaryEmotion('focused', digMs + travelMs + 600);

        if (method === 'burn' || method === 'tazer') {
          triggerFireBreath(
            digMs,
            { x: entryX, y: entryY + 8 },
            { focused: true, recordArson: false, beamMode: method === 'tazer' ? 'tazer' : 'flame' }
          );
        } else {
          if (!fireEmitterRef.current.pendingImpulses) fireEmitterRef.current.pendingImpulses = [];
          fireEmitterRef.current.pendingImpulses.push({
            x: entryX,
            y: entryY,
            pullDirX: 0,
            pullDirY: -1,
            material: 'text',
            radius: 7,
            shardCount: 5,
            grainCount: 16,
          });
        }
      };

      /** Enforce solid vertical panel divider collision — Otto CANNOT phase through unbreached dividers! */
      const resolveSolidDividers = (
        prevX: number,
        bounceCoeff: number
      ): { blocked: boolean; div: SolidDividerSpan | null; side: -1 | 1 } => {
        for (let i = 0; i < solidDividers.length; i++) {
          const div = solidDividers[i];
          if (p.y < div.top - 4 || p.y > div.bottom + 4) continue;
          if (isDividerBreachedAt(div.x, p.y, now)) continue;

          const approachSide: -1 | 1 = prevX <= div.x ? -1 : 1;
          const wallEdge = div.x + approachSide * BODY_COLLIDE_R;
          const crossed =
            (approachSide === -1 && p.x > wallEdge) ||
            (approachSide === 1 && p.x < wallEdge);
          if (crossed) {
            const impactSpd = Math.abs(p.vx);
            p.x = wallEdge;
            if (bounceCoeff > 0) {
              p.vx = approachSide * Math.max(42, impactSpd * bounceCoeff);
              p.angVel = -approachSide * Math.min(340, impactSpd * 1.1);
              if (impactSpd > 55) {
                applyImpactShock(Math.min(1, impactSpd / 400), approachSide, 0);
              }
            } else {
              p.vx = 0;
            }
            return { blocked: true, div, side: approachSide };
          }
        }
        return { blocked: false, div: null, side: -1 };
      };

      /**
       * Web-pull mischief, one frame. Otto walks away from the gripped chunk (slowing as the silk
       * tightens, heaving in place if blocked) until the tension tears it out, then drags it a moment
       * and lets go. While grabbed, the user's drag supplies the tension instead.
       */
      const updateRipPull = (grabbed: boolean) => {
        const task = ripTaskRef.current;
        const silk = st.active;
        if (!task || !silk || silk.mode !== 'webPull') {
          if (task && !silk) {
            relaxRip(task.chunk);
            ripTaskRef.current = null;
          }
          return;
        }
        const chunk = task.chunk;
        silk.anchorX = chunk.x;
        silk.anchorY = chunk.y;
        const dxA = chunk.x - p.x;
        const dyA = chunk.y - p.y;
        const distA = Math.hypot(dxA, dyA) || 1;
        const dirAx = dxA / distA;
        const dirAy = dyA / distA;
        const pullX = -dirAx;
        const pullY = -dirAy;

        // Walk along the current floor; returns false when the way is blocked.
        const walk = (speed: number): boolean => {
          const support = p.currentPlatform;
          if (grabbed || p.surface !== 'floor' || !support) return false;
          const prevX = p.x;
          const nx = p.x + task.walkDir * speed * dt;
          const footY = p.y + FOOT_OFFSET;
          const nextPl =
            nx >= support.left + 1 && nx <= support.right - 1
              ? support
              : platforms.find((pl) => pl !== support && nx >= pl.left + 1 && nx <= pl.right - 1 && Math.abs(footY - pl.top) <= 10);
          if (!nextPl || nx < FOOT_OFFSET + 8 || nx > window.innerWidth - FOOT_OFFSET - 8) {
            p.vx = 0;
            return false;
          }
          p.x = nx;
          if (resolveSolidDividers(prevX, 0).blocked) {
            p.vx = 0;
            return false;
          }
          if (nextPl !== support) {
            p.currentPlatform = nextPl;
            p.y = nextPl.top - FOOT_OFFSET;
          }
          p.vx = task.walkDir * speed;
          return true;
        };

        if (task.phase === 'pull') {
          // Reel in slack whenever Otto is closer than the rope is long.
          if (distA < task.ropeLen) task.ropeLen = Math.max(28, distA);
          // Wired ground gives more (the mound has to come up and the wires stretch before it goes).
          const wired = chunk.wires.length > 0;
          const give = grabbed ? 0.3 : wired ? 0.5 : 0.36;
          const t = Math.min(1, ropeTension(distA, task.ropeLen, give) + task.heave);
          if (!grabbed) {
            const moved = walk(50 * (1 - Math.min(0.85, t * 0.95)));
            if (!moved) {
              if (!task.flipped && t < 0.25) {
                // That way is blocked: go the other way instead.
                task.flipped = true;
                task.walkDir = task.walkDir === 1 ? -1 : 1;
              } else {
                task.heave = Math.min(1, task.heave + dt * 0.38);
              }
            }
            p.moveSpeed = Math.abs(p.vx);
            p.lookX = dirAx;
            p.lookY = dirAy;
            const baseAng = 0;
            const lean = -Math.sign(dirAx || 1) * (6 + t * 22);
            p.angle += shortestAngleDelta(p.angle, baseAng + lean) * Math.min(1, dt * 10);
            p.vy = 0;
          }
          silk.restLen = task.ropeLen;
          relaxActiveSilk(silk, p.x, p.y - 3);
          silk.strain = 1 + t * 0.4;
          const heldBefore = wiresHolding(chunk);
          const tears = strainRip(chunk, t, pullX, pullY, dt, emitRipDebris);
          if (wiresHolding(chunk) < heldBefore) {
            // A strand let go: the line jolts and Otto staggers a step.
            p.bounceImpact = Math.max(p.bounceImpact, 0.18);
            if (!grabbed) p.vx += task.walkDir * 30;
          }
          if (tears) {
            tearRip(chunk, pullX, pullY, (grabbed ? 260 : 170) + Math.random() * 90, emitRipDebris);
            task.phase = 'drag';
            task.tornAt = now;
            task.ropeLen = Math.max(26, distA * 0.8);
            p.bounceImpact = Math.max(p.bounceImpact, 0.3);
            if (!grabbed) p.vx = task.walkDir * 80;
            setTemporaryEmotion('happy', 1800);
          } else if (!grabbed && now - task.startedAt > (wired ? 9500 : 7000)) {
            // Couldn't tear it: give up and let the web go.
            relaxRip(chunk);
            ripTaskRef.current = null;
            st.active = null;
            p.nextDecisionAt = nowDate + 2400;
            startCuriousPause(1400);
          }
        } else {
          // Torn: drag the chunk along a little, then let go (it tumbles and crumbles).
          if (!grabbed) {
            walk(46);
            p.moveSpeed = Math.abs(p.vx);
            p.lookX = dirAx;
            p.lookY = dirAy;
            p.angle += shortestAngleDelta(p.angle, -Math.sign(dirAx || 1) * 8) * Math.min(1, dt * 8);
          }
          silk.restLen = task.ropeLen;
          relaxActiveSilk(silk, p.x, p.y - 3);
          if (now - task.tornAt > (grabbed ? 1700 : 1150)) {
            ripTaskRef.current = null;
            snapActiveSilk(false);
            chunk.attached = false;
            // Combo: hurl the chunk at nearby text instead of just dropping it.
            if (task.fling && !grabbed) {
              const target = pickDroneTarget(p.x, p.y);
              if (target && target.y < chunk.y + 40 && Math.abs(target.x - chunk.x) > 50) {
                const T = Math.max(0.35, Math.min(0.75, Math.hypot(target.x - chunk.x, target.y - chunk.y) / 420));
                chunk.vx = (target.x - chunk.x) / T;
                chunk.vy = (target.y - chunk.y) / T - 0.5 * 1100 * T;
                chunk.spin = (Math.random() - 0.5) * 12;
                projectilesRef.current.push({ chunk, since: now, until: now + T * 1000 + 600 });
                if (projectilesRef.current.length > 4) projectilesRef.current.shift();
                setTemporaryEmotion('smug', 1600, 'Catch!');
              }
            }
            brainRef.current?.recordSkillOutcome('web_yank_rip', 0.95);
            if (!grabbed) {
              p.vx = 0;
              startCuriousPause(1700, task.walkDir === 1 ? -1 : 1);
              p.nextDecisionAt = nowDate + 3200 + Math.random() * 2600;
            }
          }
        }
      };

      /** Launch a Divider Breach mission: approach divider -> dig/burn/zap temporary hole -> sprint cleanly across! */
      const startDividerBreach = (
        div: SolidDividerSpan,
        approachSide: -1 | 1,
        destX: number,
        destY: number,
        methodOverride?: ExcavationMethod
      ) => {
        const breachMastery = brainRef.current?.getMastery('breach_divider') ?? 0.15;
        const burnMs = Math.round(1080 - breachMastery * 440);
        const safeY = Math.max(div.top + 26, Math.min(div.bottom - 26, p.y));
        const roll = Math.random();
        const method: ExcavationMethod =
          methodOverride || (roll < 0.48 ? 'burn' : roll < 0.78 ? 'dig' : 'tazer');

        if (p.surface === 'leftWall' || p.surface === 'rightWall' || p.surface === 'ceiling') {
          const floorBelow = findFloorSupport(p.x, p.y + FOOT_OFFSET, platforms, 11);
          p.surface = floorBelow ? 'floor' : 'air';
          p.currentPlatform = floorBelow;
          p.currentWall = null;
          p.wallDetachUntil = now + 900;
          if (!floorBelow) {
            p.fallStartY = p.y;
            p.fallCatchAttempted = false;
          }
        }

        breachTaskRef.current = {
          kind: 'divider',
          phase: 'approaching',
          method,
          wallX: div.x,
          wallY: safeY,
          approachSide,
          destX,
          destY,
          breachId: null,
          tunnelId: null,
          phaseStartedAt: now,
          burnDurationMs: burnMs,
          tunnelDurationMs: 0,
          hesitateUntil: 0,
          lastProgressX: p.x,
          lastProgressY: p.y,
          lastProgressAt: now,
        };
        p.desiredWall = null;
        p.curiousUntil = 0;
        p.targetX = div.x + approachSide * (BODY_COLLIDE_R + 10);
        p.targetY = safeY;
        p.lastBreachAt = nowDate;
      };

      /** Launch a curious Outer-App-Wall Escape Probe (fails against the reinforced outer hull!) */
      const startOuterWallProbe = (isLeftWall: boolean) => {
        const wallX = isLeftWall ? 4 : window.innerWidth - 4;
        const approachSide: -1 | 1 = isLeftWall ? 1 : -1;
        breachTaskRef.current = {
          kind: 'outerWall',
          phase: 'approaching',
          method: 'burn',
          wallX,
          wallY: p.y,
          approachSide,
          destX: wallX + approachSide * 48,
          destY: p.y,
          breachId: null,
          tunnelId: null,
          phaseStartedAt: now,
          burnDurationMs: 1550,
          tunnelDurationMs: 0,
          hesitateUntil: 0,
          lastProgressX: p.x,
          lastProgressY: p.y,
          lastProgressAt: now,
        };
        p.desiredWall = null;
        p.curiousUntil = 0;
        p.targetX = wallX + approachSide * (BODY_COLLIDE_R + 16);
        p.targetY = p.y;
        p.lastOuterProbeAt = nowDate;
      };

      let predAnticipation = 0;
      let predDirX = p.lastImpactLocalX;
      let predDirY = p.lastImpactLocalY;
      let grappleActive = 0;
      let grappleLocalX = 0;
      let grappleLocalY = -1;

      stepAntics(ants, anticsHost, dt, now);
      // While Otto works inside the input box, clicks go straight through it to the box's controls.
      const clickThrough = anticsClickThrough(ants);
      if (clickThrough !== lastClickThrough && spiderElRef.current) {
        lastClickThrough = clickThrough;
        if (clickThrough) spiderElRef.current.setAttribute('data-otto-click-through', 'true');
        else spiderElRef.current.removeAttribute('data-otto-click-through');
      }

      if (p.grabbed) {
        breachTaskRef.current = null;
        choreoQueueRef.current.steps = [];
        choreoQueueRef.current.current = null;
        setTemporaryEmotion('startled', 450);
        p.moveSpeed = 0;
        p.angVel = 0;

        // MULTI-STRAND INTERACTIVE TUG-OF-WAR WHILE BEING DRAGGED!
        // Otto rapidly fires up to 4 simultaneous rescue webs at distinct nearby text/buttons/dividers to stop you pulling it!
        if (p.dragMoved && !st.laptop && st.rescueStrands.length < 4 && now > st.nextGrabRescueAt) {
          const preferSide = st.rescueStrands.length % 2 === 0 ? -1 : 1;
          const rescueAnchor = findSolidWebAnchor({
            x: p.x,
            y: p.y,
            platforms,
            walls,
            minDist: 28,
            maxDist: 225,
            preferAbove: st.rescueStrands.length >= 2,
            preferDirX: preferSide,
          });
          // Ensure each new strand anchors somewhere visually distinct from existing strands
          const farFromExisting =
            rescueAnchor &&
            st.rescueStrands.every((s) => Math.hypot(s.anchorX - rescueAnchor.x, s.anchorY - rescueAnchor.y) > 36);
          if (rescueAnchor && farFromExisting) {
            const dR = Math.hypot(rescueAnchor.x - p.x, rescueAnchor.y - p.y);
            const strand = buildSilkStrand('grabRescue', rescueAnchor.x, rescueAnchor.y, {
              restLen: Math.max(24, dR * 0.92),
              maxDurationMs: 8000,
              breakStrain: 1.34 + Math.random() * 0.14,
            });
            if (strand) st.rescueStrands.push(strand);
          }
          st.nextGrabRescueAt = now + (st.rescueStrands.length < 2 ? 320 : 580 + Math.random() * 420);
        }

        // Elastic Tug-of-War physics: pointer pulls Otto toward pointerTarget, while all anchored rescue strands pull back!
        let pullBackX = 0;
        let pullBackY = 0;
        for (let i = 0; i < st.rescueStrands.length; i++) {
          const rs = st.rescueStrands[i];
          const dx = rs.anchorX - p.x;
          const dy = rs.anchorY - p.y;
          const dist = Math.hypot(dx, dy) || 1;
          if (dist > rs.restLen) {
            const stretch = dist - rs.restLen;
            pullBackX += (dx / dist) * stretch * 0.42;
            pullBackY += (dy / dist) * stretch * 0.42;
          }
        }
        // A web-pull rope also resists the drag (until its chunk tears out).
        const pullTask = ripTaskRef.current;
        if (pullTask && pullTask.phase === 'pull' && st.active?.mode === 'webPull') {
          const dxP = pullTask.chunk.x - p.x;
          const dyP = pullTask.chunk.y - p.y;
          const dP = Math.hypot(dxP, dyP) || 1;
          if (dP > pullTask.ropeLen) {
            pullBackX += (dxP / dP) * (dP - pullTask.ropeLen) * 0.5;
            pullBackY += (dyP / dP) * (dP - pullTask.ropeLen) * 0.5;
          }
        }
        // More strands holding on = stronger elastic resistance until you yank hard enough to snap them one by one!
        const resistCap = Math.min(74, Math.max(1, st.rescueStrands.length) * 22);
        const pullMag = Math.hypot(pullBackX, pullBackY);
        if (pullMag > resistCap && pullMag > 0.01) {
          pullBackX = (pullBackX / pullMag) * resistCap;
          pullBackY = (pullBackY / pullMag) * resistCap;
        }
        const desiredX = st.pointerTargetX + pullBackX;
        const desiredY = st.pointerTargetY + pullBackY;
        const followRate = Math.max(7, 22 - st.rescueStrands.length * 3.2);
        p.x += (desiredX - p.x) * Math.min(1, dt * followRate);
        p.y += (desiredY - p.y) * Math.min(1, dt * followRate);

        if (st.active?.mode === 'webPull') {
          updateRipPull(true);
        } else if (st.active) {
          relaxActiveSilk(st.active, p.x, p.y - 3);
        }

        // Relax all multi-strand rescue webs & snap any strand whose force exceeds its breakStrain!
        let avgDx = 0;
        let avgDy = 0;
        for (let i = st.rescueStrands.length - 1; i >= 0; i--) {
          const rs = st.rescueStrands[i];
          relaxActiveSilk(rs, p.x, p.y - 3);
          const dxA = rs.anchorX - p.x;
          const dyA = rs.anchorY - p.y;
          const dA = Math.hypot(dxA, dyA) || 1;
          avgDx += dxA / dA;
          avgDy += dyA / dA;
          if (rs.strain >= rs.breakStrain) {
            st.rescueStrands.splice(i, 1);
            // Sometimes the anchor gives way before the silk does: a chunk rips out and flies at Otto.
            if (!calm && Math.random() < 0.5 && ripAnchorOut(rs.anchorX, rs.anchorY, p.x, p.y, 280)) {
              st.particles.push({
                x: rs.anchorX,
                y: rs.anchorY,
                vx: 0,
                vy: 0,
                size: 2.4,
                age: 0,
                life: 0.25,
                color: '#E0FBFF',
                kind: 'spark',
              });
            } else {
              snapSilkStrand(rs, false);
            }
            p.bounceImpact = Math.max(p.bounceImpact, 0.35);
            st.nextGrabRescueAt = now + 450 + Math.random() * 450;
          }
        }

        if (st.rescueStrands.length > 0) {
          const mag = Math.hypot(avgDx, avgDy) || 1;
          p.lookX = avgDx / mag;
          p.lookY = avgDy / mag;
          const clingTilt = Math.max(-32, Math.min(32, (avgDx / mag) * 28));
          p.angle += shortestAngleDelta(p.angle, clingTilt) * Math.min(1, dt * 11);
        } else if (st.active) {
          const dxA = st.active.anchorX - p.x;
          const dyA = st.active.anchorY - p.y;
          const dA = Math.hypot(dxA, dyA) || 1;
          p.lookX = dxA / dA;
          p.lookY = dyA / dA;
        } else {
          p.angle += shortestAngleDelta(p.angle, 0) * Math.min(1, dt * 8);
        }
      } else if (st.active && st.active.mode === 'webPull') {
        updateRipPull(false);
      } else if (st.active && st.active.mode === 'webYank') {
        // ---- GROUND-ANCHORED DESTRUCTIVE WEB-YANK: Grips terrain with all 8 feet & rips a small self-healing chunk! ----
        const silk = st.active;
        const dxA = silk.anchorX - p.x;
        const dyA = silk.anchorY - p.y;
        const distA = Math.hypot(dxA, dyA) || 1;
        const dirAx = dxA / distA;
        const dirAy = dyA / distA;
        const elapsedMs = now - silk.startedAt;
        const prog = Math.min(1, elapsedMs / Math.max(420, silk.maxDurationMs));

        // Stay planted firmly on the floor/wall while leaning HARD backward to heave!
        p.vx = 0;
        p.vy = 0;
        p.moveSpeed = 0;
        p.lookX = dirAx;
        p.lookY = dirAy;
        const baseSurfAngle =
          p.surface === 'leftWall' ? 90 : p.surface === 'rightWall' ? -90 : p.surface === 'ceiling' ? 180 : 0;
        const heaveLean = -Math.sign(dirAx || 1) * (10 + prog * 18);
        p.angle += shortestAngleDelta(p.angle, baseSurfAngle + heaveLean) * Math.min(1, dt * 12);

        // Ramp rope tension visually (tightening + vibrating + stress sparks!)
        silk.restLen = Math.max(18, distA / (1.02 + prog * 0.32));
        relaxActiveSilk(silk, p.x - dirAx * (2 + prog * 4), p.y - 2);

        // Emit tiny pre-fracture dust right at the anchor as Otto heaves!
        if (prog > 0.3 && Math.random() < 0.55) {
          st.particles.push({
            x: silk.anchorX + (Math.random() - 0.5) * 6,
            y: silk.anchorY + (Math.random() - 0.5) * 6,
            vx: -dirAx * (25 + Math.random() * 55) + (Math.random() - 0.5) * 35,
            vy: -dirAy * (25 + Math.random() * 55) - 25,
            size: 1.6 + Math.random() * 1.4,
            age: 0,
            life: 0.35 + Math.random() * 0.25,
            color: Math.random() < 0.5 ? '#64748B' : '#00E5FF',
            kind: 'spark',
          });
        }

        // PEAK TENSION -> RIP A COMPACT SELF-HEALING CELL-FRACTURED CHUNK RIGHT OFF THE TARGET!
        if (prog >= 1 && ripAnchorOut(silk.anchorX, silk.anchorY, p.x, p.y, 230)) {
          snapActiveSilk(false);
          applyImpactShock(0.45, dirAx, dirAy);
          startCuriousPause(1600);
          p.nextDecisionAt = nowDate + 3600 + Math.random() * 3400;
        } else if (prog >= 1) {
          const yankMastery = brainRef.current?.getMastery('web_yank_rip') ?? 0.2;
          const imp: FractureImpulse = {
            x: silk.anchorX,
            y: silk.anchorY,
            pullDirX: -dirAx,
            pullDirY: -dirAy,
            material: silk.yankMaterial || 'text',
            radius: 7.5 + yankMastery * 3.5, // Small tasteful damage that heals in ~2-3s!
            shardCount: Math.round(5 + yankMastery * 5),
            grainCount: Math.round(18 + yankMastery * 16),
          };
          fireEmitterRef.current.healSeconds = healSecondsRef.current;
          fireEmitterRef.current.domain = {
            left: 4,
            top: CEILING_Y,
            right: window.innerWidth - 4,
            bottom: window.innerHeight - 4,
            width: window.innerWidth - 8,
            height: window.innerHeight - CEILING_Y - 4,
          };
          fireEmitterRef.current.obstacles = platforms
            .filter((pl) => pl.kind === 'text')
            .map((pl) => ({
              left: pl.left,
              top: pl.top,
              right: pl.right,
              bottom: pl.bottom,
              kind: 'text' as const,
              text: pl.text,
              font: pl.font,
              textColor: pl.textColor,
              bgColor: pl.bgColor,
              borderColor: pl.borderColor,
            }));
          if (!fireEmitterRef.current.pendingImpulses) fireEmitterRef.current.pendingImpulses = [];
          fireEmitterRef.current.pendingImpulses.push(imp);

          snapActiveSilk(false);
          applyImpactShock(0.45, dirAx, dirAy);
          brainRef.current?.recordSkillOutcome('web_yank_rip', 0.92);
          startCuriousPause(1600);
          p.nextDecisionAt = nowDate + 3600 + Math.random() * 3400;
        }
      } else if (st.active && (st.active.mode === 'swing' || st.active.mode === 'fallCatch')) {
        // ---- ACROBATIC WEB PENDULUM SWING & CALCULATED FALL-CATCH / WEIGHT-SNAP PHYSICS! ----
        const silk = st.active;
        const dxA = silk.anchorX - p.x;
        const dyA = silk.anchorY - p.y;
        const distA = Math.hypot(dxA, dyA) || 1;
        const dirAx = dxA / distA;
        const dirAy = dyA / distA;

        p.vy += GRAVITY * dt;

        const reel = silk.mode === 'swing' ? silk.reel : undefined;
        if (reel) {
          // Climbing the line: haul in, dangle, or pay out. Sway is damped so it climbs instead of arcing.
          const elapsedS = (now - silk.startedAt) / 1000;
          if (reel.phase === 'in') {
            const spin = Math.min(1, elapsedS / 0.3);
            const floorLen = reel.mount === 'none' ? reel.hangLen : 22;
            silk.restLen = Math.max(floorLen, Math.min(silk.restLen, distA + 6) - REEL_IN_SPEED * spin * dt);
            if (reel.mount === 'none' && silk.restLen <= reel.hangLen + 0.5 && distA < reel.hangLen + 8) {
              reel.phase = 'hang';
              reel.hangUntil = now + 1400 + Math.random() * 1600;
            }
          } else if (reel.phase === 'hang') {
            if (now > reel.hangUntil) reel.phase = 'out';
          } else {
            silk.restLen += REEL_OUT_SPEED * dt;
          }
          p.vx *= Math.pow(reel.phase === 'hang' ? 0.985 : 0.95, dt * 60);
          if (reel.phase === 'out') p.vy = Math.min(p.vy, REEL_OUT_SPEED + 20);
        } else if (silk.mode === 'swing') {
          silk.restLen = Math.max(46, silk.restLen - dt * 28);
          const tangX = -dirAy;
          const tangY = dirAx;
          const tangDot = p.vx * tangX + p.vy * tangY;
          const pumpDir = Math.sign(tangDot) || 1;
          p.vx += tangX * pumpDir * 145 * dt;
          p.vy += tangY * pumpDir * 145 * dt;
        } else if (silk.mode === 'fallCatch' && silk.catchSpeed < 460) {
          // Calculated braking descent: gently pay out & damp downward speed for a smooth tactical landing!
          p.vy *= Math.pow(0.92, dt * 60);
          p.vx *= Math.pow(0.95, dt * 60);
        }

        // Stiff realistic cable constraint: supports Otto's actual hanging weight on a crisp taut arc!
        if (distA > silk.restLen) {
          const stretch = distA - silk.restLen;
          const radialVel = p.vx * -dirAx + p.vy * -dirAy; // > 0 when pulling away from anchor
          const kSpring = silk.mode === 'fallCatch' ? 78 : 115;
          const damp = silk.mode === 'fallCatch' ? 16 : 14;
          const tensionAccel = stretch * kSpring + Math.max(0, radialVel) * damp;
          p.vx += dirAx * tensionAccel * dt;
          p.vy += dirAy * tensionAccel * dt;

          // Cancel outward radial velocity on taut swing cable so it swings cleanly like a real pendulum
          if (radialVel > 0) {
            const cancelFactor = silk.mode === 'fallCatch' ? 0.68 : 0.88;
            p.vx += dirAx * radialVel * cancelFactor;
            p.vy += dirAy * radialVel * cancelFactor;
          }
        }

        const swingPrevX = p.x;
        const swingPrevY = p.y;
        p.vx *= Math.pow(0.994, dt * 60);
        p.vy *= Math.pow(0.994, dt * 60);
        p.x += p.vx * dt;
        p.y += p.vy * dt;

        // Hard geometric elasticity limit so the cable never stretches unrealistically like rubber
        const postDx = p.x - silk.anchorX;
        const postDy = p.y - silk.anchorY;
        const postDist = Math.hypot(postDx, postDy) || 1;
        const maxAllowed = silk.restLen * (silk.mode === 'fallCatch' ? 1.25 : 1.07);
        if (postDist > maxAllowed) {
          p.x = silk.anchorX + (postDx / postDist) * maxAllowed;
          p.y = silk.anchorY + (postDy / postDist) * maxAllowed;
        }

        // SOLID COLLISIONS WHILE SWINGING OR REELING: NEVER phase through vertical OR horizontal panel dividers!
        const webDivHit = resolveSolidDividers(swingPrevX, 0.58);
        const webHorizHit =
          horizontalDividers.length > 0
            ? resolveHorizontalDividerPenetration({
                x: p.x,
                prevX: swingPrevX,
                y: p.y,
                prevY: swingPrevY,
                radius: FOOT_OFFSET + 2,
                dividers: horizontalDividers,
                isOpenAt: isHorizOpenNow,
              })
            : { y: p.y, blocked: false, side: -1 as const, div: null };
        if (webHorizHit.blocked) {
          p.y = webHorizHit.y;
          p.vy = webHorizHit.side * Math.max(36, Math.abs(p.vy) * 0.45);
        }

        // If the silk cable itself now cuts across an unbreached vertical/horizontal divider (e.g. swung
        // around a corner or a panel split moved), or Otto slammed into a divider while reeling/swinging,
        // detach cleanly so the web can NEVER pull Otto through a wall without burning a hole!
        const cableCrossesWall =
          segmentCrossesSolidDivider(p.x, p.y, silk.anchorX, silk.anchorY, solidDividers, isOpenNow) ||
          (horizontalDividers.length > 0 &&
            segmentCrossesHorizontalDivider(p.x, p.y, silk.anchorX, silk.anchorY, horizontalDividers, isHorizOpenNow));
        if (cableCrossesWall || (reel && (webDivHit.blocked || webHorizHit.blocked))) {
          snapActiveSilk(false);
          p.surface = 'air';
          p.fallStartY = p.y;
          p.fallCatchAttempted = true;
          p.vx *= 0.45;
          p.vy = Math.max(0, p.vy * 0.35);
        }

        const swingMinX = FOOT_OFFSET + 2;
        const swingMaxX = window.innerWidth - FOOT_OFFSET - 2;
        const swingMinY = CEILING_Y + FOOT_OFFSET;
        const swingMaxY = window.innerHeight - FOOT_OFFSET - 2;
        if (p.x < swingMinX) {
          const imp = Math.abs(p.vx);
          p.x = swingMinX;
          p.vx = Math.max(40, imp * 0.56);
          if (imp > 65) applyImpactShock(Math.min(1, imp / 420), 1, 0);
        } else if (p.x > swingMaxX) {
          const imp = Math.abs(p.vx);
          p.x = swingMaxX;
          p.vx = -Math.max(40, imp * 0.56);
          if (imp > 65) applyImpactShock(Math.min(1, imp / 420), -1, 0);
        }
        if (p.y < swingMinY) {
          p.y = swingMinY;
          p.vy = Math.abs(p.vy) * 0.45;
        } else if (p.y > swingMaxY) {
          const imp = Math.abs(p.vy);
          p.y = swingMaxY;
          p.vy = -Math.abs(p.vy) * 0.4;
          p.vx *= 0.82;
          if (imp > 95) applyImpactShock(Math.min(1, imp / 420), 0, -1);
        }

        // Deflect cleanly off substantial solid UI blocks & horizontal panel dividers while swinging
        // (not while climbing a line: Otto climbs up past blocks it is hanging in front of).
        for (let oi = 0; oi < (reel ? 0 : platforms.length); oi++) {
          const pl = platforms[oi];
          if (pl.kind !== 'ledge' && pl.height < 22) continue;
          const padX = BODY_COLLIDE_R * 0.82;
          const padY = FOOT_OFFSET * 0.85;
          if (p.x + padX > pl.left && p.x - padX < pl.right && p.y + padY > pl.top && p.y - padY < pl.bottom) {
            const fromTop = swingPrevY + padY <= pl.top + 6;
            const fromBot = swingPrevY - padY >= pl.bottom - 6;
            const fromLeft = swingPrevX + padX <= pl.left + 6;
            const fromRight = swingPrevX - padX >= pl.right - 6;
            if (fromTop) {
              p.y = pl.top - padY;
              p.vy = -Math.abs(p.vy) * 0.42;
            } else if (fromBot) {
              p.y = pl.bottom + padY;
              p.vy = Math.abs(p.vy) * 0.42;
            } else if (fromLeft) {
              p.x = pl.left - padX;
              p.vx = -Math.abs(p.vx) * 0.52;
            } else if (fromRight) {
              p.x = pl.right + padX;
              p.vx = Math.abs(p.vx) * 0.52;
            }
            break;
          }
        }

        relaxActiveSilk(silk, p.x, p.y - 4);

        p.moveSpeed = Math.hypot(p.vx, p.vy);
        p.lookX = dirAx;
        p.lookY = dirAy;
        const swingAngle = Math.max(-54, Math.min(54, Math.atan2(dxA, -dyA) * (180 / Math.PI) * 0.65));
        p.angle += shortestAngleDelta(p.angle, swingAngle) * Math.min(1, dt * 11);

        grappleActive = 1;
        const radS = (p.angle * Math.PI) / 180;
        grappleLocalX = dirAx * Math.cos(radS) + dirAy * Math.sin(radS);
        grappleLocalY = dirAx * -Math.sin(radS) + dirAy * Math.cos(radS);

        const elapsedMs = now - silk.startedAt;

        if (silk.mode === 'fallCatch') {
          // Heavy high-speed fall catches full weight -> stretches & SNAPS after arresting most speed!
          const heavySnap =
            (silk.catchSpeed >= 460 && silk.strain > 1.18 && elapsedMs > 165) ||
            (silk.strain >= silk.breakStrain && elapsedMs > 120);
          if (heavySnap) {
            p.vy *= 0.38;
            p.vx += (Math.random() - 0.5) * 85;
            if (!calm && Math.random() < 0.45 && ripAnchorOut(silk.anchorX, silk.anchorY, p.x, p.y, 200)) {
              st.active = null;
            } else {
              snapActiveSilk(true);
            }
            p.surface = 'air';
            brainRef.current?.recordSkillOutcome('web_swing', 0.8);
          } else if (elapsedMs > 780 || (p.vy < 45 && elapsedMs > 280)) {
            // Smooth calculated fall brake complete! Release gracefully onto landing trajectory
            st.active = null;
            p.surface = 'air';
            p.vy = Math.min(p.vy, 95);
            brainRef.current?.recordSkillOutcome('web_swing', 0.9);
          }
        } else if (reel && st.active) {
          const mounted = reel.phase === 'in' && reel.mount !== 'none' && distA < 30;
          const lowered = reel.phase === 'out' && (p.y >= reel.startY - 4 || p.y >= window.innerHeight - FOOT_OFFSET - 6);
          if (mounted) {
            // Up and over: climb onto the ledge (or ceiling) ONLY if no solid divider blocks the mount.
            const targetMountX =
              reel.mount === 'ceiling'
                ? p.x
                : Math.max(reel.platform!.left + 6, Math.min(reel.platform!.right - 6, silk.anchorX));
            const targetMountY =
              reel.mount === 'ceiling' ? CEILING_Y + FOOT_OFFSET : reel.platform!.top - FOOT_OFFSET;
            const mountBlocked =
              segmentCrossesSolidDivider(p.x, p.y, targetMountX, targetMountY, solidDividers, isOpenNow) ||
              (horizontalDividers.length > 0 &&
                segmentCrossesHorizontalDivider(p.x, p.y, targetMountX, targetMountY, horizontalDividers, isHorizOpenNow));
            st.active = null;
            if (mountBlocked) {
              p.surface = 'air';
              p.vx *= 0.3;
              p.vy = 20;
              p.fallStartY = p.y;
              p.fallCatchAttempted = true;
            } else {
              p.vx = 0;
              p.vy = 0;
              p.angVel = 0;
              if (reel.mount === 'ceiling') {
                p.surface = 'ceiling';
                p.y = CEILING_Y + FOOT_OFFSET;
                p.targetX = Math.max(60, Math.min(window.innerWidth - 60, p.x + (Math.random() < 0.5 ? -1 : 1) * (140 + Math.random() * 200)));
                p.wallDetachUntil = now + 850;
              } else {
                const pl = findMatchingLivePlatform(reel.platform, platforms, targetMountX, 14);
                if (pl) {
                  p.surface = 'floor';
                  p.currentPlatform = pl;
                  p.angle = 0;
                  p.y = pl.top - FOOT_OFFSET;
                  p.x = targetMountX;
                  p.targetX = p.x;
                } else {
                  p.surface = 'air';
                  p.currentPlatform = null;
                  p.fallStartY = p.y;
                  p.fallCatchAttempted = true;
                }
              }
              applyImpactShock(0.22, 0, -1);
              startCuriousPause(1600);
              p.nextDecisionAt = Date.now() + 2600 + Math.random() * 2000;
              brainRef.current?.recordSkillOutcome('web_swing', 0.95);
            }
          } else if (lowered || elapsedMs > silk.maxDurationMs) {
            // Back down (or out of time): let go of the line and drop the last bit.
            st.active = null;
            p.surface = 'air';
            p.vy = Math.min(p.vy, 60);
            p.fallStartY = p.y;
            p.fallCatchAttempted = true;
            brainRef.current?.recordSkillOutcome('web_swing', 0.85);
          }
        } else {
          const swingMastery = brainRef.current?.getMastery('web_swing') ?? 0.2;
          const pastApex = elapsedMs > 500 && p.vy < -60 && Math.abs(p.vx) > 90;
          if (pastApex || distA < 42 || elapsedMs > silk.maxDurationMs) {
            st.active = null;
            p.surface = 'air';
            p.vx *= 1.12;
            p.vy = Math.min(p.vy, -135);
            p.angVel = Math.sign(p.vx || 1) * (320 + swingMastery * 160);
            p.fallStartY = p.y;
            p.fallCatchAttempted = false;
            brainRef.current?.recordSkillOutcome('web_swing', 0.9);
            // Higher learned swing mastery unlocks smoother chained 2-swing traversals!
            const chainChance = 0.28 + swingMastery * 0.42;
            if (
              !calm &&
              silk.swungChains < (swingMastery > 0.65 ? 2 : 1) &&
              p.y < window.innerHeight - 160 &&
              Math.random() < chainChance
            ) {
              scheduleTimer(() => {
                if (physRef.current.surface === 'air' && !physRef.current.grabbed) {
                  launchAcrobaticSwing(Math.sign(physRef.current.vx || 1), silk.swungChains + 1);
                }
              }, 320);
            }
          }
        }
      } else if (p.surface === 'ragdoll') {
        // ---- DYNAMIC RAGDOLL BOUNCE PHYSICS WITH IMPACT BRACING & OCCASIONAL MID-FLIGHT WEB SAVE ----
        const wall = p.throwWall || {
          left: 4,
          top: CEILING_Y,
          right: window.innerWidth - 4,
          bottom: window.innerHeight - 4,
          width: window.innerWidth - 8,
          height: window.innerHeight - CEILING_Y - 4,
          kind: 'panel' as const,
        };

        const pred = computeImpactAnticipation(p.x, p.y, p.vx, p.vy, platforms, walls, wall);
        predAnticipation = pred.anticipation;
        if (predAnticipation > 0.05) {
          const rad = (p.angle * Math.PI) / 180;
          predDirX = pred.worldDirX * Math.cos(rad) + pred.worldDirY * Math.sin(rad);
          predDirY = pred.worldDirX * -Math.sin(rad) + pred.worldDirY * Math.cos(rad);
        }

        const ragPrevX = p.x;
        const prevBottom = p.y + FOOT_OFFSET;
        p.vy += GRAVITY * dt;
        p.vx *= Math.pow(0.991, dt * 60);
        p.vy *= Math.pow(0.994, dt * 60);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        resolveSolidDividers(ragPrevX, 0.62);
        p.angle = (p.angle + p.angVel * dt) % 360;
        p.angVel *= Math.pow(0.982, dt * 60);

        // If laptop was still being pulled while thrown, keep its silk updated
        if (st.active?.mode === 'laptopPull') {
          relaxActiveSilk(st.active, p.x, p.y - 3);
        }

        // Calculated fall-catch web during ragdoll drop (snaps if high-speed full weight!)
        if (
          !p.fallCatchAttempted &&
          !st.active &&
          p.vy > 260 &&
          p.y - p.fallStartY > 75 &&
          p.y < window.innerHeight - 44
        ) {
          p.fallCatchAttempted = true;
          const catchAnchor = findCalculatedFallAnchor({
            x: p.x,
            y: p.y,
            vx: p.vx,
            vy: p.vy,
            platforms,
            walls,
            horizontalDividers,
            isBreachedAt: isOpenNow,
            isHorizontalBreachedAt: isHorizOpenNow,
          });
          if (catchAnchor) {
            const dC = Math.hypot(catchAnchor.x - p.x, catchAnchor.y - p.y);
            if (
              createSilkStrand('fallCatch', catchAnchor.x, catchAnchor.y, {
                restLen: dC * 0.9,
                maxDurationMs: 1050,
                breakStrain: 1.32,
                catchSpeed: p.vy,
              })
            ) {
              p.surface = 'web';
            }
          }
        }

        const minX = wall.left + FOOT_OFFSET;
        const maxX = Math.max(minX, wall.right - FOOT_OFFSET);
        const minY = wall.top + FOOT_OFFSET;
        const maxY = Math.max(minY, wall.bottom - FOOT_OFFSET);

        if (p.surface === 'ragdoll') {
          if (p.x < minX) {
            const impactSpd = Math.abs(p.vx);
            p.x = minX;
            p.vx = impactSpd * 0.66;
            p.angVel = (p.vy > 0 ? 1 : -1) * Math.min(480, impactSpd * 1.15);
            applyImpactShock(impactSpd / 540, 1, 0);
          } else if (p.x > maxX) {
            const impactSpd = Math.abs(p.vx);
            p.x = maxX;
            p.vx = -impactSpd * 0.66;
            p.angVel = (p.vy > 0 ? -1 : 1) * Math.min(480, impactSpd * 1.15);
            applyImpactShock(impactSpd / 540, -1, 0);
          }
          if (p.y < minY) {
            const impactSpd = Math.abs(p.vy);
            p.y = minY;
            p.vy = impactSpd * 0.62;
            p.angVel *= -0.68;
            applyImpactShock(impactSpd / 540, 0, 1);
          } else if (p.y > maxY) {
            const impactSpd = Math.abs(p.vy);
            p.y = maxY;
            if (impactSpd > 155) {
              p.vy = -impactSpd * 0.52;
              p.vx *= 0.78;
              p.angVel = p.vx * 0.85;
              applyImpactShock(impactSpd / 500, 0, -1);
            } else {
              p.vy = 0;
              p.vx *= 0.74;
              p.angVel *= 0.5;
              if (impactSpd > 45) applyImpactShock(impactSpd / 420, 0, -1);
            }
          }

          if (p.vy > 0) {
            const curBottom = p.y + FOOT_OFFSET;
            for (const plat of platforms) {
              if (
                plat.kind === 'text' &&
                p.x >= plat.left + 4 &&
                p.x <= plat.right - 4 &&
                prevBottom <= plat.top + 9 &&
                curBottom >= plat.top
              ) {
                const impactSpd = p.vy;
                p.y = plat.top - FOOT_OFFSET;
                if (impactSpd > 205) {
                  p.vy = -impactSpd * 0.44;
                  p.vx *= 0.74;
                  p.angVel = p.vx * 0.75;
                  applyImpactShock(impactSpd / 480, 0, -1);
                } else {
                  p.vy = 0;
                  p.vx *= 0.55;
                  p.surface = 'floor';
                  p.currentPlatform = plat;
                  p.angle = 0;
                  p.angVel = 0;
                  applyImpactShock(Math.max(0.35, impactSpd / 380), 0, -1);
                  startCuriousPause(2400);
                }
                break;
              }
            }
          }

          const speedNow = Math.hypot(p.vx, p.vy);
          p.moveSpeed = speedNow;
          p.lookX = Math.max(-1, Math.min(1, p.vx / 380));
          p.lookY = Math.max(-1, Math.min(1, p.vy / 380));

          if (p.surface === 'ragdoll' && speedNow < 42 && Math.abs(p.y - maxY) < 6) {
            const settleFloor = findFloorSupport(p.x, p.y + FOOT_OFFSET, platforms, 11);
            if (settleFloor) {
              p.surface = 'floor';
              p.currentPlatform = settleFloor;
              p.y = settleFloor.top - FOOT_OFFSET;
              p.vx = 0;
              p.vy = 0;
              p.angle = 0;
              p.angVel = 0;
              p.targetX = p.x;
              p.targetY = p.y;
              startCuriousPause(2800);
              p.nextDecisionAt = nowDate + 3800;
            } else {
              // Panel bottom isn't a real floor ledge -> keep falling cleanly under gravity!
              p.surface = 'air';
              p.currentPlatform = null;
              p.fallStartY = p.y;
              p.fallCatchAttempted = false;
            }
          }
        }
      } else {
        // Keep laptopPull silk synced if Otto landed while reeling in its laptop
        if (st.active?.mode === 'laptopPull') {
          relaxActiveSilk(st.active, p.x, p.y - 3);
        }

        // ---- CALM, CURIOUS, ACROBATIC EXPLORER + WALL/DIVIDER/CEILING CLIMBER ----
        const isLeadBusy =
          streamingRef.current.active ||
          Boolean(awarenessRef.current?.active) ||
          Boolean(pendingQRef.current) ||
          Boolean(pendingAppRef.current);

        if (p.sleeping) {
          p.energy = Math.min(1, p.energy + dt * 0.055);
        } else if (!isLeadBusy) {
          p.energy = Math.max(0, p.energy - dt * 0.011);
        }

        if (
          !isLeadBusy &&
          p.surface === 'floor' &&
          // Never doze off mid-excavation (e.g. frozen underground mid-tunnel) or mid-/spider routine.
          !breachTaskRef.current &&
          !choreoQueueRef.current.current &&
          now > p.fireUntil &&
          now > p.deskUntil &&
          (nowDate - p.lastActivityAt > SLEEP_AFTER_MS || p.energy < 0.1)
        ) {
          p.sleeping = true;
          p.moveSpeed = 0;
          p.vx = 0;
          p.vy = 0;
          p.angle += shortestAngleDelta(p.angle, 0) * Math.min(1, dt * 8);
        } else if (p.sleeping && (isLeadBusy || p.energy > 0.92)) {
          p.sleeping = false;
          p.lastActivityAt = nowDate;
        }

        const isAtDesk = now < p.deskUntil && p.surface === 'floor';
        const isBreathingNow = now < p.fireUntil;
        const isCuriousPaused = now < p.curiousUntil && !isLeadBusy && p.surface !== 'air';

        // ---- UNSTUCK-PROOF EXCAVATION: SUBTERRANEAN TUNNELING, DIVIDER BREACHING & OUTER-WALL PROBE ----
        const activeTask = breachTaskRef.current;
        if (activeTask && !p.sleeping) {
          const breachMastery = brainRef.current?.getMastery('breach_divider') ?? 0.15;

          if (activeTask.kind === 'tunnel') {
            const tun = tunnelsRef.current.find((item) => item.id === activeTask.tunnelId);
            if (!tun) {
              breachTaskRef.current = null;
            } else if (activeTask.phase === 'digging_entry') {
              const prog = Math.max(0, Math.min(1, (now - activeTask.phaseStartedAt) / Math.max(250, activeTask.burnDurationMs)));
              tun.entryOpen = 0.18 + prog * 0.82;
              tun.stage = 'digging_entry';
              p.vx = 0;
              p.vy = 0;
              p.lookX = 0;
              p.lookY = 0.95;
              p.angle = activeTask.method === 'dig' ? Math.sin(now * 0.042) * 14 : Math.sin(now * 0.024) * 5;
              p.moveSpeed = activeTask.method === 'dig' ? 145 : 35;
              if (activeTask.method === 'dig' && Math.random() < 0.35) {
                if (!fireEmitterRef.current.pendingImpulses) fireEmitterRef.current.pendingImpulses = [];
                fireEmitterRef.current.pendingImpulses.push({
                  x: tun.entryX + (Math.random() - 0.5) * 8,
                  y: tun.entryY,
                  pullDirX: (Math.random() - 0.5) * 1.1,
                  pullDirY: -1,
                  material: 'text',
                  radius: 6,
                  shardCount: 2,
                  grainCount: 8,
                });
              }
              if (prog >= 1) {
                p.fireUntil = 0;
                fireEmitterRef.current.active = false;
                activeTask.phase = 'diving';
                activeTask.phaseStartedAt = now;
                tun.stage = 'diving';
              }
            } else if (activeTask.phase === 'diving') {
              const prog = Math.max(0, Math.min(1, (now - activeTask.phaseStartedAt) / 240));
              p.x = tun.entryX;
              p.y = tun.entryY - FOOT_OFFSET * (1 - prog * 0.85);
              p.angle = activeTask.approachSide === -1 ? prog * 78 : -prog * 78;
              if (prog >= 1) {
                activeTask.phase = 'tunneling';
                activeTask.phaseStartedAt = now;
                tun.stage = 'tunneling';
              }
            } else if (activeTask.phase === 'tunneling') {
              const prog = Math.max(0, Math.min(1, (now - activeTask.phaseStartedAt) / Math.max(450, activeTask.tunnelDurationMs)));
              const eased = prog < 0.5 ? 2 * prog * prog : 1 - Math.pow(-2 * prog + 2, 2) / 2;
              const prevPos = { x: p.x, y: p.y };
              const pos = evalTunnelPoint(tun, eased);
              p.x = pos.x;
              p.y = pos.y;
              p.vx = (pos.x - prevPos.x) / Math.max(0.01, dt);
              p.vy = (pos.y - prevPos.y) / Math.max(0.01, dt);
              p.moveSpeed = Math.hypot(p.vx, p.vy);
              p.angle = (Math.atan2(p.vy, p.vx) * 180) / Math.PI;
              tun.progress = eased;
              tun.headX = pos.x;
              tun.headY = pos.y;

              if (prog > 0.84) {
                tun.exitOpen = Math.min(1, (prog - 0.84) / 0.16);
              }
              if (prog >= 1) {
                activeTask.phase = 'emerging';
                activeTask.phaseStartedAt = now;
                tun.stage = 'emerging';
                tun.progress = 1;
                tun.exitOpen = 1;
                tun.headX = tun.exitX;
                tun.headY = tun.exitY;
                if (activeTask.burst) {
                  // Burst up through the word: letters fly, dirt and dust everywhere.
                  blastTerrain(tun.exitX, tun.exitY + 4, 36, { fire: false, power: 0.95, maxGlyphs: 7, maxGround: 1 });
                }
                if (!fireEmitterRef.current.pendingImpulses) fireEmitterRef.current.pendingImpulses = [];
                fireEmitterRef.current.pendingImpulses.push({
                  x: tun.exitX,
                  y: tun.exitY,
                  pullDirX: (Math.random() - 0.5) * 0.8,
                  pullDirY: -1,
                  material: 'text',
                  radius: 8,
                  shardCount: 6,
                  grainCount: 18,
                });
              }
            } else if (activeTask.phase === 'emerging') {
              const prog = Math.max(0, Math.min(1, (now - activeTask.phaseStartedAt) / 280));
              p.x = tun.exitX;
              p.y = tun.exitY - FOOT_OFFSET * prog - Math.sin(prog * Math.PI) * 18;
              p.angle = (1 - prog) * (activeTask.approachSide === -1 ? -42 : 42);
              if (prog >= 1) {
                const healMs = Math.max(1400, healSecondsRef.current * 1000);
                tun.stage = 'healing';
                tun.healStartedAt = now + 450;
                tun.expiresAt = now + 450 + healMs;

                p.surface = 'air';
                p.currentPlatform = null;
                p.currentWall = null;
                p.fallStartY = p.y;
                p.fallCatchAttempted = true;
                p.vx = -activeTask.approachSide * 58;
                p.vy = activeTask.burst ? -330 : -195;
                p.angle = 0;
                p.angVel = 0;
                p.targetX = activeTask.destX;
                p.targetY = activeTask.destY;
                brainRef.current?.recordSkillOutcome('tunnel_excavate', 0.96);
                setTemporaryEmotion(Math.random() < 0.5 ? 'happy' : 'smug', 1800);
                breachTaskRef.current = null;
                p.nextDecisionAt = nowDate + 3800 + Math.random() * 3200;
              }
            }
          } else if (activeTask.kind === 'divider') {
            if (activeTask.phase === 'approaching') {
              p.targetX = activeTask.wallX + activeTask.approachSide * (BODY_COLLIDE_R + 9);
              const distX = Math.abs(p.x - activeTask.wallX);

              if (Math.hypot(p.x - activeTask.lastProgressX, p.y - activeTask.lastProgressY) > 6) {
                activeTask.lastProgressX = p.x;
                activeTask.lastProgressY = p.y;
                activeTask.lastProgressAt = now;
              } else if (now - activeTask.lastProgressAt > 1100 && distX > BODY_COLLIDE_R + 24) {
                startTunnelExcavation(activeTask.destX, activeTask.destY, activeTask.method);
              } else if (distX <= BODY_COLLIDE_R + 24 && p.surface !== 'air') {
                activeTask.phase = 'burning';
                activeTask.phaseStartedAt = now;
                const bId = nextBreachIdRef.current++;
                const openWindowMs = Math.max(2400, healSecondsRef.current * 1000 + 1100);
                const openedAt = now + activeTask.burnDurationMs * 0.72;
                breachesRef.current.push({
                  id: bId,
                  x: activeTask.wallX,
                  y: p.y,
                  maxHalfHeight: 17,
                  startedAt: now,
                  openedAt,
                  sealingAt: openedAt + openWindowMs * 0.56,
                  expiresAt: openedAt + openWindowMs,
                  method: activeTask.method,
                  bgColor: '#070b13',
                });
                activeTask.breachId = bId;
                activeTask.wallY = p.y;
                if (activeTask.method === 'dig') {
                  if (!fireEmitterRef.current.pendingImpulses) fireEmitterRef.current.pendingImpulses = [];
                  fireEmitterRef.current.pendingImpulses.push({
                    x: activeTask.wallX,
                    y: p.y,
                    pullDirX: activeTask.approachSide,
                    pullDirY: -0.35,
                    material: 'divider',
                    radius: 8,
                    shardCount: 6,
                    grainCount: 16,
                  });
                } else {
                  triggerFireBreath(
                    activeTask.burnDurationMs,
                    { x: activeTask.wallX, y: p.y },
                    {
                      focused: true,
                      recordArson: false,
                      beamMode: activeTask.method === 'tazer' ? 'tazer' : 'flame',
                    }
                  );
                }
              } else if (now - activeTask.phaseStartedAt > 4200) {
                startTunnelExcavation(activeTask.destX, activeTask.destY, activeTask.method);
              }
            } else if (activeTask.phase === 'burning') {
              const b = breachesRef.current.find((item) => item.id === activeTask.breachId);
              if (activeTask.method === 'dig') {
                p.vx = 0;
                p.lookX = -activeTask.approachSide;
                p.angle = Math.sin(now * 0.04) * 10;
                p.moveSpeed = 135;
                if (Math.random() < 0.28) {
                  if (!fireEmitterRef.current.pendingImpulses) fireEmitterRef.current.pendingImpulses = [];
                  fireEmitterRef.current.pendingImpulses.push({
                    x: activeTask.wallX,
                    y: activeTask.wallY + (Math.random() - 0.5) * 10,
                    pullDirX: activeTask.approachSide,
                    pullDirY: -0.5,
                    material: 'divider',
                    radius: 6,
                    shardCount: 3,
                    grainCount: 10,
                  });
                }
              }
              if (b && now >= b.openedAt) {
                p.fireUntil = 0;
                fireEmitterRef.current.active = false;
                const beatMs = Math.max(0, Math.round((1 - breachMastery) * 260 - 40));
                if (beatMs > 40) {
                  activeTask.phase = 'hesitating';
                  activeTask.hesitateUntil = now + beatMs;
                } else {
                  activeTask.phase = 'sprinting';
                  activeTask.phaseStartedAt = now;
                }
              } else if (!b || now - activeTask.phaseStartedAt > activeTask.burnDurationMs + 600) {
                breachTaskRef.current = null;
              }
            } else if (activeTask.phase === 'hesitating') {
              p.lookX = -activeTask.approachSide;
              if (now >= activeTask.hesitateUntil) {
                activeTask.phase = 'sprinting';
                activeTask.phaseStartedAt = now;
              }
            } else if (activeTask.phase === 'sprinting') {
              const dir = -activeTask.approachSide;
              const sprintGoalX = activeTask.wallX + dir * 56;
              p.targetX = sprintGoalX;
              p.surface = 'floor';
              p.currentWall = null;
              const sprintSpd = 175 + breachMastery * 85;
              p.vx = dir * sprintSpd;
              p.vy = 0;
              p.x += p.vx * dt;
              p.y += (activeTask.wallY - p.y) * Math.min(1, dt * 16);
              p.angle += shortestAngleDelta(p.angle, 0) * Math.min(1, dt * 14);
              p.moveSpeed = Math.abs(p.vx);
              p.lookX = dir;

              const clearedOtherSide =
                (activeTask.approachSide === -1 && p.x > activeTask.wallX + BODY_COLLIDE_R + 10) ||
                (activeTask.approachSide === 1 && p.x < activeTask.wallX - BODY_COLLIDE_R - 10);
              if (clearedOtherSide) {
                // Begin sealing the hole promptly once Otto is through so it doesn't stay passable later!
                const passedBreach = breachesRef.current.find((item) => item.id === activeTask.breachId);
                if (passedBreach) {
                  passedBreach.sealingAt = Math.min(passedBreach.sealingAt, now + 180);
                  passedBreach.expiresAt = Math.min(passedBreach.expiresAt, now + 1050);
                }
                brainRef.current?.recordSkillOutcome('breach_divider', 0.95);
                setTemporaryEmotion('happy', 1800);
                const farFloor = findFloorSupport(p.x, p.y + FOOT_OFFSET, platforms, 11);
                if (farFloor) {
                  p.surface = 'floor';
                  p.currentPlatform = farFloor;
                  p.y = farFloor.top - FOOT_OFFSET;
                } else {
                  // Nothing under feet on the far side of the divider -> drop cleanly into air!
                  p.surface = 'air';
                  p.currentPlatform = null;
                  p.vx = dir * 75;
                  p.vy = -30;
                  p.fallStartY = p.y;
                  p.fallCatchAttempted = false;
                }
                p.targetX = activeTask.destX;
                p.targetY = activeTask.destY;
                breachTaskRef.current = null;
                p.nextDecisionAt = nowDate + 3800 + Math.random() * 3200;
              } else if (!isDividerBreachedAt(activeTask.wallX, activeTask.wallY, now) || now - activeTask.phaseStartedAt > 2100) {
                brainRef.current?.recordSkillOutcome('breach_divider', 0.22);
                setTemporaryEmotion('startled', 1300);
                p.x = activeTask.wallX + activeTask.approachSide * (BODY_COLLIDE_R + 4);
                p.vx = activeTask.approachSide * 92;
                p.vy = -120;
                p.surface = 'air';
                p.currentPlatform = null;
                applyImpactShock(0.42, activeTask.approachSide, -0.35);
                startCuriousPause(1400, -activeTask.approachSide as -1 | 1);
                breachTaskRef.current = null;
                p.nextDecisionAt = nowDate + 3200;
              }
            }
          } else {
            if (activeTask.phase === 'approaching') {
              p.targetX = activeTask.wallX + activeTask.approachSide * (BODY_COLLIDE_R + 15);
              if (Math.abs(p.x - activeTask.wallX) <= BODY_COLLIDE_R + 30 && p.surface !== 'air') {
                activeTask.phase = 'burning';
                activeTask.phaseStartedAt = now;
                triggerFireBreath(
                  activeTask.burnDurationMs,
                  { x: activeTask.wallX, y: p.y },
                  { focused: true, recordArson: false }
                );
              } else if (now - activeTask.phaseStartedAt > 5000) {
                breachTaskRef.current = null;
              }
            } else if (activeTask.phase === 'burning') {
              if (now >= p.fireUntil || now - activeTask.phaseStartedAt > activeTask.burnDurationMs + 120) {
                brainRef.current?.recordSkillOutcome('probe_outer_wall', 0.18);
                setTemporaryEmotion('curious', 2400);
                p.vx = activeTask.approachSide * 62;
                p.targetX = activeTask.wallX + activeTask.approachSide * 56;
                startCuriousPause(2200, -activeTask.approachSide as -1 | 1);
                breachTaskRef.current = null;
                p.nextDecisionAt = nowDate + 4200 + Math.random() * 2800;
              }
            }
          }
        }

        // ---- AGENT-CHOREOGRAPHED MULTI-STEP SEQUENCE RUNNER (`spider_choreograph` / `/spider`) ----
        const cq = choreoQueueRef.current;
        const resolveChoreoPoint = (step: SpiderActionStep): { x: number; y: number } => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          if (typeof step.x === 'number' && typeof step.y === 'number') {
            return { x: Math.max(24, Math.min(vw - 24, step.x * vw)), y: Math.max(CEILING_Y + 20, Math.min(vh - 20, step.y * vh)) };
          }
          const t = (step.target || '').trim().toLowerCase();
          if (t === 'left') return { x: Math.max(48, vw * 0.14), y: vh * 0.62 };
          if (t === 'right') return { x: Math.min(vw - 48, vw * 0.86), y: vh * 0.62 };
          if (t === 'center') return { x: vw * 0.5, y: vh * 0.55 };
          if (t === 'top') return { x: vw * 0.5, y: CEILING_Y + 26 };
          if (t === 'bottom') return { x: p.x, y: vh - 26 };
          if (t === 'divider' && solidDividers.length > 0) {
            const d = [...solidDividers].sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0];
            return { x: d.x, y: Math.max(d.top + 40, Math.min(d.bottom - 40, p.y)) };
          }
          if (t === 'input') {
            const inp = document.querySelector<HTMLElement>('textarea, input[type="text"]');
            if (inp) {
              const r = inp.getBoundingClientRect();
              return { x: r.left + r.width * 0.5, y: r.top - FOOT_OFFSET };
            }
          }
          if (t === 'code') {
            const cm = document.querySelector<HTMLElement>('.cm-editor');
            if (cm) {
              const r = cm.getBoundingClientRect();
              return { x: r.left + r.width * 0.45, y: r.top + r.height * 0.45 };
            }
          }
          if (t === 'shell') {
            const sh = document.querySelector<HTMLElement>('.xterm, [data-panel-id="shell"]');
            if (sh) {
              const r = sh.getBoundingClientRect();
              return { x: r.left + r.width * 0.45, y: r.top + r.height * 0.55 };
            }
          }
          if (t === 'chat') {
            const ch = document.querySelector<HTMLElement>('.md-body, [data-panel-id="chat"]');
            if (ch) {
              const r = ch.getBoundingClientRect();
              return { x: r.left + r.width * 0.5, y: r.top + Math.min(r.height * 0.6, 260) };
            }
          }
          if (t === 'files') {
            const fl = document.querySelector<HTMLElement>('aside, [data-panel-id="files"]');
            if (fl) {
              const r = fl.getBoundingClientRect();
              return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.45 };
            }
          }
          if (t.length >= 2) {
            const matchPlat = platforms.find((pl) => pl.text && pl.text.toLowerCase().includes(t));
            if (matchPlat) {
              return { x: (matchPlat.left + matchPlat.right) * 0.5, y: matchPlat.top - FOOT_OFFSET };
            }
          }
          if (step.direction === 'left') return { x: Math.max(40, p.x - 180), y: p.y };
          if (step.direction === 'right') return { x: Math.min(vw - 40, p.x + 180), y: p.y };
          if (step.direction === 'up') return { x: p.x, y: Math.max(CEILING_Y + 26, p.y - 160) };
          if (step.direction === 'down') return { x: p.x, y: Math.min(vh - 24, p.y + 160) };
          return { x: Math.max(80, Math.min(vw - 80, p.x + (p.x > vw * 0.5 ? -140 : 140))), y: p.y };
        };

        if (cq.current) {
          const curStep = cq.current;
          const elapsedStep = now - cq.stepStartedAt;
          let stepDone = false;
          if (curStep.action === 'move_to' || curStep.action === 'inspect_text') {
            const near = Math.abs(p.x - p.targetX) <= 22 && !breachTaskRef.current;
            if (near || elapsedStep > 6500) {
              if (curStep.action === 'inspect_text') {
                juiceRef.current.scanUntil = now + (curStep.durationMs || 1800);
                setTemporaryEmotion(curStep.emotion || 'curious', curStep.durationMs || 1800, curStep.caption);
              }
              stepDone = true;
            }
          } else if (curStep.action === 'breach_divider' || curStep.action === 'probe_outer_wall') {
            if (!breachTaskRef.current && elapsedStep > 450) stepDone = true;
          } else if (curStep.action === 'fire_laser' || curStep.action === 'tazer_laser') {
            if (now >= p.fireUntil && elapsedStep > 350) stepDone = true;
          } else if (curStep.action === 'spawn_desk') {
            if (now >= p.deskUntil && elapsedStep > 400) stepDone = true;
          } else if (curStep.action === 'deploy_drones' || curStep.action === 'jetpack') {
            // These carry on by themselves; the sequence moves on once they're started.
            if (elapsedStep > 900) stepDone = true;
          } else if (curStep.action === 'web_swing' || curStep.action === 'web_yank' || curStep.action === 'web_pull') {
            if (!st.active && elapsedStep > 450) stepDone = true;
          } else if (curStep.action === 'backflip' || curStep.action === 'tuck_roll' || curStep.action === 'hop') {
            if ((p.surface === 'floor' && elapsedStep > 350) || elapsedStep > 1800) stepDone = true;
          } else if (curStep.action === 'groom') {
            if (now >= juiceRef.current.groomUntil) stepDone = true;
          } else if (curStep.action === 'climb_wall' || curStep.action === 'ceiling_prowl') {
            if (elapsedStep > (curStep.durationMs || 2600)) stepDone = true;
          } else if (elapsedStep > (curStep.durationMs || 1200)) {
            stepDone = true;
          }

          if (stepDone) {
            cq.waitUntil = now + (curStep.pauseAfterMs ?? 240);
            cq.current = null;
          }
        } else if (cq.steps.length > 0 && now >= cq.waitUntil && !breachTaskRef.current) {
          const next = cq.steps.shift()!;
          cq.current = next;
          cq.stepStartedAt = now;
          p.sleeping = false;
          p.curiousUntil = 0;
          p.lastActivityAt = nowDate;
          p.nextDecisionAt = nowDate + 6500;
          if (next.caption) {
            setVisorCaption(next.caption.slice(0, 48));
            captionUntilRef.current = now + Math.max(2400, next.durationMs || 2400);
          }
          if (next.emotion) {
            setTemporaryEmotion(next.emotion, next.durationMs || 2200, next.caption);
          }

          const pt = resolveChoreoPoint(next);
          if (next.action === 'move_to' || next.action === 'inspect_text') {
            p.targetX = pt.x;
            p.targetY = pt.y;
            p.desiredWall = null;
            if (next.action === 'inspect_text') juiceRef.current.scanUntil = now + 2600;
          } else if (next.action === 'fire_laser' || next.action === 'tazer_laser') {
            const aim = next.target || next.direction || typeof next.x === 'number' ? pt : undefined;
            triggerFireBreath(next.durationMs || 2400, aim, {
              beamMode: next.action === 'tazer_laser' ? 'tazer' : 'flame',
              recordArson: false,
            });
          } else if (next.action === 'breach_divider') {
            if (solidDividers.length > 0) {
              const sorted = [...solidDividers].sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x));
              const d =
                next.direction === 'left'
                  ? sorted.find((s) => s.x < p.x) || sorted[0]
                  : next.direction === 'right'
                    ? sorted.find((s) => s.x > p.x) || sorted[0]
                    : sorted[0];
              const side: -1 | 1 = p.x <= d.x ? -1 : 1;
              startDividerBreach(d, side, Math.max(48, Math.min(window.innerWidth - 48, d.x - side * 120)), p.y);
            } else {
              triggerFireBreath(1500, pt, { focused: true, recordArson: false });
            }
          } else if (next.action === 'tunnel') {
            const dest = next.target ? pt : pickCrossSectionTunnelTarget();
            startTunnelExcavation(dest.x, dest.y);
          } else if (next.action === 'probe_outer_wall') {
            const isLeft = next.direction === 'left' || next.target === 'left' || (next.direction !== 'right' && p.x < window.innerWidth * 0.5);
            startOuterWallProbe(isLeft);
          } else if (next.action === 'web_swing') {
            juiceRef.current.crouchUntil = now + 95;
            const prefDir = next.direction === 'left' ? -1 : next.direction === 'right' ? 1 : p.x > window.innerWidth * 0.5 ? -1 : 1;
            launchAcrobaticSwing(prefDir, 0);
          } else if (next.action === 'jetpack') {
            startJetpack(ants);
          } else if (next.action === 'deploy_drones') {
            const aimed = Boolean(next.target) || typeof next.x === 'number';
            launchDrones(2 + Math.floor(Math.random() * 3), aimed ? { target: pt, kamikazeChance: 0.6 } : undefined);
          } else if (next.action === 'web_pull') {
            const aimed = Boolean(next.target) || typeof next.x === 'number';
            if (!launchWebPull(aimed ? pt : undefined)) {
              launchWebYank({ x: pt.x, y: pt.y, material: next.target === 'divider' ? 'divider' : 'text' });
            }
          } else if (next.action === 'web_yank') {
            launchWebYank({ x: pt.x, y: pt.y, material: next.target === 'divider' ? 'divider' : 'text' });
          } else if (next.action === 'climb_wall' || next.action === 'ceiling_prowl') {
            const chosenWall =
              walls.find((w) => w.isDivider && Math.abs(w.x - p.x) < 340) ||
              walls[0] ||
              null;
            if (chosenWall) {
              p.desiredWall = chosenWall;
              p.wallTargetY = next.action === 'ceiling_prowl' ? CEILING_Y + FOOT_OFFSET : chosenWall.top + 80;
              p.targetX = chosenWall.x + chosenWall.nx * FOOT_OFFSET;
              p.targetY = p.wallTargetY;
            }
          } else if (next.action === 'spawn_desk') {
            p.deskUntil = now + (next.durationMs || 4800);
            p.lastDeskAt = nowDate;
            p.vx = 0;
            p.vy = 0;
          } else if (next.action === 'backflip' || next.action === 'tuck_roll' || next.action === 'hop') {
            juiceRef.current.crouchUntil = now + 80;
            const dir = next.direction === 'left' ? -1 : next.direction === 'right' ? 1 : p.x > window.innerWidth * 0.5 ? -1 : 1;
            for (let k = 0; k < 6; k++) {
              st.particles.push({
                x: p.x + (Math.random() - 0.5) * 14,
                y: p.y + FOOT_OFFSET,
                vx: (Math.random() - 0.5) * 75,
                vy: -20 - Math.random() * 45,
                size: 1.7 + Math.random() * 1.4,
                age: 0,
                life: 0.35 + Math.random() * 0.2,
                color: '#7DF9FF',
                kind: 'spark',
              });
            }
            p.surface = 'air';
            p.currentPlatform = null;
            p.currentWall = null;
            p.fallStartY = p.y;
            p.fallCatchAttempted = true;
            if (next.action === 'backflip') {
              p.vx = dir * 135;
              p.vy = -440;
              p.angVel = -dir * 720;
              setTemporaryEmotion('happy', 1400);
            } else if (next.action === 'tuck_roll') {
              p.vx = dir * 240;
              p.vy = -310;
              p.angVel = dir * 880;
              juiceRef.current.tuckUntil = now + 950;
              setTemporaryEmotion('focused', 1200);
            } else {
              p.vx = dir * 65;
              p.vy = -255;
              setTemporaryEmotion('happy', 1200);
            }
          } else if (next.action === 'groom') {
            juiceRef.current.groomUntil = now + (next.durationMs || 2200);
            p.vx = 0;
            p.vy = 0;
            setTemporaryEmotion('happy', next.durationMs || 2200);
          } else if (next.action === 'express') {
            setTemporaryEmotion(next.emotion || 'happy', next.durationMs || 2400, next.caption);
            startCuriousPause(Math.min(2000, next.durationMs || 1600), next.emotion === 'curious' ? 1 : 0);
          } else if (next.action === 'sleep') {
            p.sleeping = true;
            p.vx = 0;
            p.vy = 0;
          } else if (next.action === 'wake') {
            p.sleeping = false;
            p.vy = -140;
            p.surface = 'air';
            setTemporaryEmotion('happy', 1200);
          }
        }

        if (!p.sleeping && !isAtDesk && !isBreathingNow) {
          if (
            !isLeadBusy &&
            !isCuriousPaused &&
            !breachTaskRef.current &&
            !cq.current &&
            cq.steps.length === 0 &&
            !anticsOwnsSpider(ants) &&
            nowDate > p.nextDecisionAt
          ) {
            // ---- 24-RAY OMNIDIRECTIONAL VISION PERCEPTION + AUTONOMOUS SELF-PLAY SKILL BRAIN ----
            const perception = perceiveEnvironment({
              x: p.x,
              y: p.y,
              platforms,
              walls,
              viewportW: window.innerWidth,
              viewportH: window.innerHeight,
              ceilingY: CEILING_Y,
            });

            // Brief subtle cyan visor sight-ray shimmer to the nearest objects Otto just perceived
            const interestingRays = perception.rays
              .filter((r) => r.kind === 'divider' || r.kind === 'text' || r.kind === 'wall')
              .sort((a, b) => a.dist - b.dist)
              .slice(0, 3);
            if (interestingRays.length > 0) {
              scanVisualRef.current = {
                rays: interestingRays,
                until: now + 280,
                originX: p.x,
                originY: p.y,
              };
            }

            // Reduced motion: only calm skills (walk, climb, prowl, desk) are chosen autonomously.
            const canDesk = p.surface === 'floor' && nowDate - p.lastDeskAt > DESK_COOLDOWN_MS;
            const canFire = !calm && p.surface !== 'air' && nowDate - p.lastFireAt > FIRE_COOLDOWN_MS;
            const canSwing = !calm && p.surface !== 'air' && nowDate - p.lastWebAt > WEB_SWING_COOLDOWN_MS;
            const canYank =
              !calm &&
              (p.surface === 'floor' || p.surface === 'leftWall' || p.surface === 'rightWall') &&
              nowDate - p.lastYankAt > YANK_COOLDOWN_MS;
            const canBreach =
              !calm &&
              p.surface === 'floor' &&
              solidDividers.length > 0 &&
              nowDate - p.lastBreachAt > BREACH_COOLDOWN_MS;
            const canTunnel =
              !calm && p.surface === 'floor' && nowDate - p.lastTunnelAt > TUNNEL_COOLDOWN_MS;
            const canProbeOuterWall =
              !calm && p.surface === 'floor' && nowDate - p.lastOuterProbeAt > OUTER_PROBE_COOLDOWN_MS;

            // Antics first: a zip between lines, a dangle, a cursor hunt, or a nudge toward climbing.
            const anticPick = pickAntic(ants, anticsHost, now);
            const chosenSkill: SpiderSkillId =
              anticPick === 'wall_stalk' && walls.length > 0
                ? 'wall_stalk'
                : anticPick === 'ceiling_prowl'
                  ? 'ceiling_prowl'
                  : brainRef.current?.chooseNextSkill({
                perception,
                surface: p.surface,
                canFire,
                canSwing,
                canDesk,
                canYank,
                canBreach,
                canTunnel,
                canProbeOuterWall,
                hasWalls: walls.length > 0,
                nowMs: nowDate,
              }) || 'curious_scout';

            // Drones aren't a brain skill (yet): a small, cooled-down chance alongside whatever it picked.
            const fleet = dronesRef.current;
            const canDrones =
              !calm && p.surface === 'floor' && fleet.list.length === 0 && nowDate - fleet.lastLaunchAt > DRONE_COOLDOWN_MS;
            // Combo: laser-cut a spot on a nearby line or ledge, then web-pull the cut piece out.
            const cutTarget =
              chosenSkill === 'arson_laser' && canFire && canYank && p.surface === 'floor' && !ripTaskRef.current && !st.active && Math.random() < 0.32
                ? pickCutTarget(p.x, p.y)
                : null;

            if (anticPick === 'handled') {
              p.nextDecisionAt = nowDate + 3200 + Math.random() * 2600;
            } else if (canDrones && Math.random() < 0.14 && launchDrones() > 0) {
              p.nextDecisionAt = nowDate + 5200 + Math.random() * 3000;
            } else if (cutTarget) {
              triggerFireBreath(1200 + Math.random() * 400, cutTarget, { focused: true, beamMode: 'flame' });
              comboRef.current = { kind: 'laserPull', x: cutTarget.x, y: cutTarget.y, at: now + 250, until: now + 6000 };
              p.nextDecisionAt = nowDate + 9500;
            } else if (chosenSkill === 'tunnel_excavate' && canTunnel) {
              // Combo: sometimes come up right under a word and burst out through it.
              let word: { x: number; y: number } | null = null;
              if (Math.random() < 0.38) {
                const words = platforms.filter((pl) => {
                  if (pl.kind !== 'text' || pl.width < 30 || pl.top < CEILING_Y + 40) return false;
                  const d = Math.hypot((pl.left + pl.right) / 2 - p.x, pl.top - p.y);
                  return d >= 150 && d <= 600;
                });
                if (words.length > 0) {
                  const pl = words[Math.floor(Math.random() * words.length)];
                  word = { x: pl.left + 10 + Math.random() * Math.max(1, pl.width - 20), y: pl.top - FOOT_OFFSET };
                }
              }
              const dest = word || pickCrossSectionTunnelTarget();
              startTunnelExcavation(dest.x, dest.y);
              // (startTunnelExcavation just set the task; TS still has it narrowed to null here.)
              const tunnelTask = breachTaskRef.current as BreachTask | null;
              if (word && tunnelTask?.kind === 'tunnel') tunnelTask.burst = true;
              p.nextDecisionAt = nowDate + 5400 + Math.random() * 3400;
            } else if (chosenSkill === 'breach_divider' && canBreach && solidDividers.length > 0) {
              // Pick the closest divider & burn a temporary pass-through hole to explore the other section!
              const sortedDivs = [...solidDividers].sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x));
              const chosenDiv = sortedDivs[0];
              if (chosenDiv) {
                const side: -1 | 1 = p.x <= chosenDiv.x ? -1 : 1;
                const destX = Math.max(
                  48,
                  Math.min(window.innerWidth - 48, chosenDiv.x - side * (95 + Math.random() * 140))
                );
                startDividerBreach(chosenDiv, side, destX, p.y);
              }
              p.nextDecisionAt = nowDate + 5200 + Math.random() * 3400;
            } else if (chosenSkill === 'probe_outer_wall' && canProbeOuterWall) {
              // Curious escape attempt: walk to the nearest outer window edge and try burning through it!
              const isLeft = p.x < window.innerWidth * 0.5;
              startOuterWallProbe(isLeft);
              p.nextDecisionAt = nowDate + 5600 + Math.random() * 3600;
            } else if (chosenSkill === 'tazer_chain' && canFire) {
              // Destructive high-voltage chain-lightning tazer electrocuting nearby text/code/dividers!
              const targetHit =
                perception.nearestText && perception.nearestText.dist < 250
                  ? perception.nearestText
                  : perception.nearestDivider && perception.nearestDivider.dist < 260
                    ? perception.nearestDivider
                    : undefined;
              triggerFireBreath(
                2100 + Math.random() * 1000,
                targetHit ? { x: targetHit.x, y: targetHit.y } : undefined,
                { beamMode: 'tazer' }
              );
              p.nextDecisionAt = nowDate + 4800 + Math.random() * 3400;
            } else if (chosenSkill === 'arson_laser' && canFire) {
              // Playful mischievous arsonist: torch a nearby divider, code line, or chat message Otto just saw!
              const targetHit =
                perception.nearestDivider && perception.nearestDivider.dist < 260 && Math.random() < 0.55
                  ? perception.nearestDivider
                  : perception.nearestText && perception.nearestText.dist < 240
                    ? perception.nearestText
                    : undefined;
              triggerFireBreath(
                2200 + Math.random() * 1100,
                targetHit ? { x: targetHit.x, y: targetHit.y } : undefined,
                { beamMode: 'flame' }
              );
              p.nextDecisionAt = nowDate + 4800 + Math.random() * 3400;
            } else if (
              chosenSkill === 'web_yank_rip' &&
              canYank &&
              p.surface === 'floor' &&
              Math.random() < 0.6 &&
              launchWebPull(undefined, { fling: Math.random() < 0.3 })
            ) {
              // Web a character / chunk of ground and walk the other way until it rips out!
              p.nextDecisionAt = nowDate + 9000;
            } else if (chosenSkill === 'web_yank_rip' && canYank) {
              // Ground-anchored destructive web-yank on a perceived text line or divider!
              const yankHit =
                perception.nearestText && perception.nearestText.dist >= 32 && perception.nearestText.dist <= 200
                  ? perception.nearestText
                  : perception.nearestDivider && perception.nearestDivider.dist >= 32 && perception.nearestDivider.dist <= 200
                    ? perception.nearestDivider
                    : null;
              if (
                yankHit &&
                launchWebYank({
                  x: yankHit.x,
                  y: yankHit.y,
                  material: yankHit.kind === 'divider' ? 'divider' : 'text',
                })
              ) {
                p.nextDecisionAt = nowDate + 4200 + Math.random() * 3600;
              } else {
                p.nextDecisionAt = nowDate + 2000;
              }
            } else if (chosenSkill === 'web_swing' && canSwing) {
              const prefDir = p.x > window.innerWidth * 0.5 ? -1 : 1;
              if (!launchAcrobaticSwing(prefDir, 0)) {
                p.nextDecisionAt = nowDate + 2200;
              } else {
                p.nextDecisionAt = nowDate + 4800 + Math.random() * 4200;
              }
            } else if (chosenSkill === 'desk_research' && canDesk) {
              p.deskUntil = now + 5600 + Math.random() * 3600;
              p.lastDeskAt = nowDate;
              p.vx = 0;
              p.vy = 0;
              p.moveSpeed = 0;
              brainRef.current?.recordSkillOutcome('desk_research', 0.8);
              p.nextDecisionAt = nowDate + 9200;
            } else if (chosenSkill === 'ceiling_prowl' && (p.surface === 'leftWall' || p.surface === 'rightWall' || p.surface === 'ceiling')) {
              if (p.surface === 'ceiling') {
                p.targetX = 56 + Math.random() * Math.max(80, window.innerWidth - 112);
              } else {
                p.wallTargetY = CEILING_Y + FOOT_OFFSET;
                p.targetY = CEILING_Y + FOOT_OFFSET;
              }
              brainRef.current?.recordSkillOutcome('ceiling_prowl', 0.82);
              p.nextDecisionAt = nowDate + 5400 + Math.random() * 4400;
            } else if (chosenSkill === 'wall_stalk' && walls.length > 0) {
              const dividerWalls = walls.filter((w) => w.isDivider);
              const wallPool = dividerWalls.length > 0 && Math.random() < 0.72 ? dividerWalls : walls;
              const chosenWall = wallPool[Math.floor(Math.random() * wallPool.length)];
              if (chosenWall) {
                const span = Math.max(40, chosenWall.bottom - chosenWall.top - 56);
                const climbY = chosenWall.top + 28 + Math.random() * span;
                p.desiredWall = chosenWall;
                p.wallTargetY = climbY;
                p.targetX = chosenWall.x + chosenWall.nx * FOOT_OFFSET;
                p.targetY = climbY;

                if (
                  (p.surface === 'leftWall' || p.surface === 'rightWall') &&
                  p.currentWall &&
                  Math.abs(p.currentWall.x - chosenWall.x) > 24
                ) {
                  p.surface = 'air';
                  p.fallStartY = p.y;
                  p.fallCatchAttempted = false;
                  p.vx = p.currentWall.nx * 78;
                  p.vy = -85;
                  p.currentWall = null;
                  p.wallDetachUntil = now + 750;
                }
                brainRef.current?.recordSkillOutcome('wall_stalk', 0.82);
              }
              p.nextDecisionAt = nowDate + 5600 + Math.random() * 5200;
            } else {
              // Curious scout: explore a real rendered text line or UI button
              const textPlats = platforms.filter((pl) => pl.kind === 'text' && pl.width > 40);
              const pool = textPlats.length > 0 && Math.random() < 0.78 ? textPlats : platforms;
              const dest = pool[Math.floor(Math.random() * pool.length)];
              if (dest) {
                const tx =
                  dest.left +
                  Math.min(dest.width * 0.45, HALF) +
                  Math.random() * Math.max(4, dest.width - SPIDER_SIZE);
                const ty = dest.top - FOOT_OFFSET;
                p.desiredWall = null;
                if (p.surface === 'leftWall' || p.surface === 'rightWall') {
                  const pushX = Math.sign(tx - p.x) || (p.currentWall?.nx ?? 1);
                  p.surface = 'air';
                  p.fallStartY = p.y;
                  p.fallCatchAttempted = false;
                  p.vx = pushX * 92;
                  p.vy = -125;
                  p.currentWall = null;
                  p.wallDetachUntil = now + 800;
                } else if (p.surface === 'ceiling') {
                  p.surface = 'air';
                  p.fallStartY = p.y;
                  p.fallCatchAttempted = false;
                  p.vx = Math.max(-60, Math.min(60, (tx - p.x) * 0.25));
                  p.vy = 20;
                  p.wallDetachUntil = now + 750;
                }
                p.targetX = tx;
                p.targetY = ty;
                brainRef.current?.recordSkillOutcome('curious_scout', 0.78);
              }
              p.nextDecisionAt = nowDate + 4800 + Math.random() * 5200;
            }
          }

          // ---- SURFACE STATE MACHINE (bypassed during active subterranean tunnel or stabilized divider sprint) ----
          const lockToExcavation =
            breachTaskRef.current?.kind === 'tunnel' ||
            (breachTaskRef.current?.kind === 'divider' &&
              (breachTaskRef.current.phase === 'sprinting' ||
                (breachTaskRef.current.phase === 'burning' && breachTaskRef.current.method === 'dig')));

          if (lockToExcavation) {
            // Position, angle & velocity are cleanly driven by the excavation state machine above!
          } else if (anticsKinematic(ants, anticsHost, dt, now)) {
            // A scripted antic (zip, dangle, desk scene, maintenance walk) drove Otto this frame.
          } else if (p.surface === 'leftWall' || p.surface === 'rightWall') {
            // STRICT LIVE WALL VALIDATION: NEVER climb a stale/disappeared phantom wall in mid-air!
            const activeWall =
              p.currentWall
                ? walls.find(
                    (w) =>
                      w.nx === p.currentWall!.nx &&
                      Math.abs(w.x - p.currentWall!.x) <= 16 &&
                      p.y >= w.top - 10 &&
                      p.y <= w.bottom + 10
                  ) || null
                : null;

            if (!activeWall) {
              p.surface = 'air';
              p.fallStartY = p.y;
              p.fallCatchAttempted = false;
              p.currentWall = null;
              p.desiredWall = null;
            } else {
              p.currentWall = activeWall;
              const targetWallX = activeWall.x + activeWall.nx * FOOT_OFFSET;
              p.x += (targetWallX - p.x) * Math.min(1, dt * 16);
              const wallAngle = activeWall.nx === 1 ? 90 : -90;
              p.angle += shortestAngleDelta(p.angle, wallAngle) * Math.min(1, dt * 11);
              p.vx = 0;

              if (isCuriousPaused) {
                p.vy *= Math.max(0, 1 - dt * 10);
                p.moveSpeed = Math.abs(p.vy);
              } else {
                const goalY = Math.max(
                  activeWall.top + FOOT_OFFSET,
                  Math.min(activeWall.bottom - FOOT_OFFSET, p.wallTargetY)
                );
                const dyW = goalY - p.y;
                if (Math.abs(dyW) > 8) {
                  const desiredVy = Math.sign(dyW) * Math.min(64, Math.max(26, Math.abs(dyW) * 1.4));
                  p.vy += (desiredVy - p.vy) * Math.min(1, dt * 7);
                  p.y += p.vy * dt;
                  p.moveSpeed = Math.abs(p.vy);
                  p.lookX = Math.sign(p.vy) * (activeWall.nx === 1 ? 0.6 : -0.6);
                  p.lookY = -0.35;
                } else {
                  p.vy *= Math.max(0, 1 - dt * 10);
                  p.moveSpeed = Math.abs(p.vy);

                  if (p.y <= CEILING_Y + FOOT_OFFSET + 10) {
                    p.surface = 'ceiling';
                    p.currentWall = null;
                    p.desiredWall = null;
                    p.y = CEILING_Y + FOOT_OFFSET;
                    p.vy = 0;
                    p.targetX = Math.max(
                      60,
                      Math.min(window.innerWidth - 60, p.x + activeWall.nx * (140 + Math.random() * 240))
                    );
                    p.wallDetachUntil = now + 850;
                  } else if (p.y <= activeWall.top + FOOT_OFFSET + 6 && activeWall.isDivider) {
                    const topX = activeWall.x - activeWall.nx * 6;
                    const topY = activeWall.top - FOOT_OFFSET;
                    const topFloor = findFloorSupport(topX, activeWall.top, platforms, 11);
                    p.currentWall = null;
                    p.desiredWall = null;
                    p.y = topY;
                    p.x = topX;
                    p.vy = 0;
                    p.wallDetachUntil = now + 900;
                    if (topFloor) {
                      p.surface = 'floor';
                      p.currentPlatform = topFloor;
                      p.y = topFloor.top - FOOT_OFFSET;
                      startCuriousPause(2800, Math.random() < 0.5 ? -1 : 1);
                    } else {
                      p.surface = 'air';
                      p.currentPlatform = null;
                      p.fallStartY = p.y;
                      p.fallCatchAttempted = false;
                    }
                  } else if (p.y >= activeWall.bottom - FOOT_OFFSET - 6) {
                    const botFloor = findFloorSupport(p.x, p.y + FOOT_OFFSET, platforms, 11);
                    p.currentWall = null;
                    p.desiredWall = null;
                    p.vy = 0;
                    p.wallDetachUntil = now + 900;
                    if (botFloor) {
                      p.surface = 'floor';
                      p.currentPlatform = botFloor;
                      p.y = botFloor.top - FOOT_OFFSET;
                      startCuriousPause(2400);
                    } else {
                      p.surface = 'air';
                      p.currentPlatform = null;
                      p.fallStartY = p.y;
                      p.fallCatchAttempted = false;
                    }
                  } else if (Math.abs(p.vy) < 4) {
                    startCuriousPause(3200 + Math.random() * 2400, Math.random() < 0.5 ? -1 : 1);
                    p.nextDecisionAt = nowDate + 4200 + Math.random() * 3200;
                  }
                }
              }
            }
          } else if (p.surface === 'ceiling') {
            p.y += (CEILING_Y + FOOT_OFFSET - p.y) * Math.min(1, dt * 14);
            p.vy = 0;
            p.angle += shortestAngleDelta(p.angle, 180) * Math.min(1, dt * 10);

            if (isCuriousPaused) {
              p.vx *= Math.max(0, 1 - dt * 9);
              p.moveSpeed = Math.abs(p.vx);
            } else {
              const dxC = p.targetX - p.x;
              if (Math.abs(dxC) > 10) {
                const ceilPrevX = p.x;
                const desiredVx = Math.sign(dxC) * Math.min(58, Math.max(24, Math.abs(dxC) * 1.2));
                p.vx += (desiredVx - p.vx) * Math.min(1, dt * 6.5);
                p.x += p.vx * dt;
                resolveSolidDividers(ceilPrevX, 0);
                p.moveSpeed = Math.abs(p.vx);
                p.lookX = -Math.sign(p.vx) * 0.7;
                p.lookY = -0.35;
              } else {
                p.vx *= Math.max(0, 1 - dt * 9);
                p.moveSpeed = Math.abs(p.vx);
                const wallAtX =
                  now > p.wallDetachUntil
                    ? walls.find((w) => Math.abs(p.x - (w.x + w.nx * FOOT_OFFSET)) <= 16 && w.top <= CEILING_Y + 24)
                    : null;
                if (wallAtX) {
                  p.surface = wallAtX.nx === 1 ? 'leftWall' : 'rightWall';
                  p.currentWall = wallAtX;
                  p.desiredWall = wallAtX;
                  p.wallTargetY = wallAtX.top + 110 + Math.random() * Math.max(40, wallAtX.bottom - wallAtX.top - 160);
                  p.vx = 0;
                } else if (Math.abs(p.vx) < 4) {
                  startCuriousPause(3000 + Math.random() * 2000);
                  p.nextDecisionAt = nowDate + 4000;
                }
              }
            }
          } else {
            // Floor or Air (strictly backed by visible clipped text boxes, buttons, ledges & floor!)
            const curFootY = p.y + FOOT_OFFSET;
            const support = p.vy >= 0 ? findFloorSupport(p.x, curFootY, platforms, 9) : null;

            if (support) {
              if (p.surface === 'air' && p.vy > 75) {
                applyImpactShock(p.vy / 440, 0, -1);
                startCuriousPause(1500);
                // A hard landing on text is a body-slam: letters around the feet jump out of the line.
                if (!calm && !p.grabbed && p.vy > 560 && support.kind === 'text' && Math.random() < 0.6) {
                  blastTerrain(p.x, (support.top + support.bottom) / 2, 18 + Math.min(14, (p.vy - 560) * 0.03), {
                    fire: false,
                    power: 0.55,
                    maxGlyphs: 3,
                    maxGround: 0,
                    quiet: true,
                  });
                }
              }
              p.surface = 'floor';
              p.currentPlatform = support;
              p.currentWall = null;
              p.y = support.top - FOOT_OFFSET;
              p.vy = 0;
              p.angVel = 0;
              p.angle += shortestAngleDelta(p.angle, 0) * Math.min(1, dt * 12);

              const attachWall =
                now > p.wallDetachUntil
                  ? p.desiredWall &&
                    Math.abs(p.x - (p.desiredWall.x + p.desiredWall.nx * FOOT_OFFSET)) <= 16 &&
                    p.y >= p.desiredWall.top - 14 &&
                    p.y <= p.desiredWall.bottom + 14
                    ? p.desiredWall
                    : (p.x <= FOOT_OFFSET + 10 || p.x >= window.innerWidth - FOOT_OFFSET - 10) &&
                        p.targetY < p.y - 44
                      ? walls.find((w) => !w.isDivider && Math.abs(p.x - (w.x + w.nx * FOOT_OFFSET)) <= 16) || null
                      : null
                  : null;

              if (attachWall) {
                p.surface = attachWall.nx === 1 ? 'leftWall' : 'rightWall';
                p.currentWall = attachWall;
                p.wallTargetY = Math.max(
                  attachWall.top + FOOT_OFFSET,
                  Math.min(attachWall.bottom - FOOT_OFFSET, p.desiredWall ? p.wallTargetY : p.targetY)
                );
                p.vx = 0;
                p.vy = 0;
              } else if (isCuriousPaused) {
                p.vx *= Math.max(0, 1 - dt * 10);
                p.moveSpeed = Math.abs(p.vx);
              } else {
                const dx = p.targetX - p.x;
                const dy = p.targetY - p.y;
                const distToTarget = Math.hypot(dx, dy);

                if (Math.abs(dx) > 10) {
                  const walkPrevX = p.x;
                  const sprintingBreach =
                    breachTaskRef.current?.kind === 'divider' && breachTaskRef.current.phase === 'sprinting';
                  const breachMastery = brainRef.current?.getMastery('breach_divider') ?? 0.15;
                  const maxSpd = sprintingBreach
                    ? 144 + breachMastery * 86
                    : breachTaskRef.current
                      ? 96
                      : isLeadBusy
                        ? 115
                        : distToTarget > 260
                          ? 74
                          : 52;
                  const desiredVx =
                    Math.sign(dx) * Math.min(Math.min(maxSpd, ants.huntCap), Math.max(26, Math.abs(dx) * (sprintingBreach ? 4.0 : 1.4)));
                  p.vx += (desiredVx - p.vx) * Math.min(1, dt * (sprintingBreach ? 16 : 7));
                  p.x += p.vx * dt;

                  // SOLID DIVIDER WALL CHECK: If blocked trying to cross into another section, burn a temporary breach hole!
                  const divHit = resolveSolidDividers(walkPrevX, 0);
                  if (divHit.blocked && divHit.div) {
                    const wantsAcross =
                      (divHit.side === -1 && p.targetX > divHit.div.x + 12) ||
                      (divHit.side === 1 && p.targetX < divHit.div.x - 12);
                    if (wantsAcross && !breachTaskRef.current) {
                      if (calm && !cq.current) {
                        // Reduced motion: no laser breach — settle on this side and look curiously instead.
                        p.targetX = p.x;
                        p.targetY = p.y;
                        startCuriousPause(1800, divHit.side === -1 ? 1 : -1);
                      } else {
                        startDividerBreach(divHit.div, divHit.side, p.targetX, p.targetY);
                      }
                    }
                  }

                  p.moveSpeed = Math.abs(p.vx);
                  p.lookX = Math.sign(dx) * 0.85;
                  p.lookY = Math.max(-0.5, Math.min(0.5, dy / 220));

                  if (p.x < support.left + 1 || p.x > support.right - 1) {
                    const nextSupport = findFloorSupport(p.x, curFootY, platforms, 10);
                    if (nextSupport) {
                      p.currentPlatform = nextSupport;
                      p.y = nextSupport.top - FOOT_OFFSET;
                    } else {
                      // Stepped off the last letter of a text line into empty space -> FALL!
                      p.surface = 'air';
                      p.currentPlatform = null;
                      p.fallStartY = p.y;
                      p.fallCatchAttempted = false;
                    }
                  }
                } else {
                  p.vx *= Math.max(0, 1 - dt * 10);
                  p.moveSpeed = Math.abs(p.vx);
                  if (Math.abs(p.vx) < 4) {
                    if (Math.random() < 0.24 && now > juiceRef.current.groomUntil + 9000) {
                      juiceRef.current.groomUntil = now + 2100;
                      setTemporaryEmotion('happy', 1900);
                    }
                    const probe: -1 | 0 | 1 = Math.random() < 0.45 ? (Math.random() < 0.5 ? -1 : 1) : 0;
                    startCuriousPause(2800 + Math.random() * 2800, probe);
                  }
                }
              }
            } else {
              // TRUE EMPTY SPACE -> REAL GRAVITY + BRACE-FOR-IMPACT + LAST-SECOND CATCH-AND-SNAP!
              if (p.surface !== 'air') {
                p.fallStartY = p.y;
                p.fallCatchAttempted = false;
              }
              p.surface = 'air';
              p.currentPlatform = null;
              p.currentWall = null;

              const pred = computeImpactAnticipation(p.x, p.y, p.vx, p.vy, platforms, walls, null);
              predAnticipation = pred.anticipation;
              if (predAnticipation > 0.05) {
                const rad = (p.angle * Math.PI) / 180;
                predDirX = pred.worldDirX * Math.cos(rad) + pred.worldDirY * Math.sin(rad);
                predDirY = pred.worldDirX * -Math.sin(rad) + pred.worldDirY * Math.cos(rad);
              }

              const airPrevX = p.x;
              const prevBottom = p.y + FOOT_OFFSET;
              p.vy += GRAVITY * dt;
              p.vx *= Math.pow(0.992, dt * 60);
              p.x += p.vx * dt;
              p.y += p.vy * dt;
              resolveSolidDividers(airPrevX, 0.52);
              p.moveSpeed = Math.hypot(p.vx, p.vy);

              if (Math.abs(p.angVel) > 15) {
                p.angle = (p.angle + p.angVel * dt) % 360;
                p.angVel *= Math.pow(0.95, dt * 60);
              } else {
                const airTilt = Math.max(-22, Math.min(22, p.vx * 0.06)) * (1 - predAnticipation * 0.75);
                p.angle += shortestAngleDelta(p.angle, airTilt) * Math.min(1, dt * 7);
              }

              // Calculated fall-catch web WHENEVER falling: shoots a dragline to a solid anchor near landing zone to brake its fall!
              const fallenDist = p.y - p.fallStartY;
              if (
                !p.fallCatchAttempted &&
                !st.active &&
                fallenDist > 48 &&
                p.vy > 195 &&
                p.y < window.innerHeight - 38
              ) {
                p.fallCatchAttempted = true;
                const catchAnchor = findCalculatedFallAnchor({
                  x: p.x,
                  y: p.y,
                  vx: p.vx,
                  vy: p.vy,
                  platforms,
                  walls,
                  horizontalDividers,
                  isBreachedAt: isOpenNow,
                  isHorizontalBreachedAt: isHorizOpenNow,
                });
                if (catchAnchor) {
                  const dC = Math.hypot(catchAnchor.x - p.x, catchAnchor.y - p.y);
                  if (
                    createSilkStrand('fallCatch', catchAnchor.x, catchAnchor.y, {
                      restLen: dC * 0.9,
                      maxDurationMs: 1050,
                      breakStrain: 1.32,
                      catchSpeed: p.vy,
                    })
                  ) {
                    p.surface = 'web';
                  }
                }
              }

              if (p.surface === 'air') {
                const wallCatch =
                  now > p.wallDetachUntil && p.desiredWall
                    ? Math.abs(p.x - (p.desiredWall.x + p.desiredWall.nx * FOOT_OFFSET)) <= 12 &&
                      p.y >= p.desiredWall.top + 8 &&
                      p.y <= p.desiredWall.bottom - 8
                      ? p.desiredWall
                      : null
                    : null;

                if (wallCatch) {
                  const impactSpd = Math.hypot(p.vx, p.vy);
                  p.surface = wallCatch.nx === 1 ? 'leftWall' : 'rightWall';
                  p.currentWall = wallCatch;
                  p.x = wallCatch.x + wallCatch.nx * FOOT_OFFSET;
                  p.vx = 0;
                  p.vy *= 0.25;
                  p.angVel = 0;
                  applyImpactShock(Math.max(0.28, impactSpd / 480), wallCatch.nx, 0);
                } else {
                  const newBottom = p.y + FOOT_OFFSET;
                  for (const pl of platforms) {
                    if (
                      p.x >= pl.left + 1 &&
                      p.x <= pl.right - 1 &&
                      prevBottom <= pl.top + 10 &&
                      newBottom >= pl.top
                    ) {
                      const impactSpd = p.vy;
                      p.y = pl.top - FOOT_OFFSET;
                      p.vy = 0;
                      p.vx *= 0.3;
                      p.angVel = 0;
                      p.surface = 'floor';
                      p.currentPlatform = pl;
                      p.angle = 0;
                      applyImpactShock(Math.max(0.24, impactSpd / 440), 0, -1);
                      if (impactSpd > 160) startCuriousPause(1800);
                      break;
                    }
                  }
                }
              }
            }
          }
        } else if (isAtDesk || isBreathingNow) {
          p.vx = 0;
          p.vy = 0;
          p.moveSpeed = 0;
          const holdAngle =
            p.surface === 'leftWall'
              ? 90
              : p.surface === 'rightWall'
                ? -90
                : p.surface === 'ceiling'
                  ? 180
                  : 0;
          p.angle += shortestAngleDelta(p.angle, holdAngle) * Math.min(1, dt * 11);
        }
      }

      // Safety net: one NaN (e.g. a degenerate silk/tunnel solve) would otherwise freeze Otto off-screen forever.
      if (
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) ||
        !Number.isFinite(p.vx) ||
        !Number.isFinite(p.vy) ||
        !Number.isFinite(p.angle) ||
        !Number.isFinite(p.angVel)
      ) {
        const safe = lastLegalPosRef.current;
        p.x = safe && Number.isFinite(safe.x) ? safe.x : window.innerWidth * 0.5;
        p.y = safe && Number.isFinite(safe.y) ? safe.y : window.innerHeight - FOOT_OFFSET - 4;
        p.vx = 0;
        p.vy = 0;
        p.angle = 0;
        p.angVel = 0;
        if (!p.grabbed) {
          p.surface = 'air';
          p.currentPlatform = null;
          p.currentWall = null;
          st.active = null;
          breachTaskRef.current = null;
        }
      }

      // ---- STRICT NO-EMPTY-SPACE FLOOR SUPPORT INVARIANT ----
      // Otto may NEVER stand, sleep, fire a laser, sit at a desk, or web-yank on empty background space
      // (e.g., if text/buttons beneath it scrolled away, collapsed, or the chat cleared).
      {
        const sprintingSlab =
          breachTaskRef.current?.kind === 'divider' && breachTaskRef.current.phase === 'sprinting';
        const tunnelingNow = breachTaskRef.current?.kind === 'tunnel';
        const inMaintBox = anticsClickThrough(ants);
        if (!p.grabbed && p.surface === 'floor' && !sprintingSlab && !tunnelingNow && !inMaintBox) {
          const liveFloor = findFloorSupport(p.x, p.y + FOOT_OFFSET, platforms, 11);
          if (liveFloor) {
            p.currentPlatform = liveFloor;
          } else {
            p.surface = 'air';
            p.currentPlatform = null;
            p.sleeping = false;
            p.deskUntil = 0;
            p.fireUntil = 0;
            fireEmitterRef.current.active = false;
            if (st.active && (st.active.mode === 'webYank' || st.active.mode === 'webPull')) {
              if (ripTaskRef.current) {
                relaxRip(ripTaskRef.current.chunk);
                ripTaskRef.current = null;
              }
              st.active = null;
            }
            p.fallStartY = p.y;
            p.fallCatchAttempted = false;
          }
        }
      }

      // Clamp cleanly inside desktop window
      const aboveLayout = anticsAboveLayout(ants);
      if (!aboveLayout) {
        p.x = Math.max(FOOT_OFFSET + 2, Math.min(window.innerWidth - FOOT_OFFSET - 2, p.x));
        p.y = Math.max(CEILING_Y + FOOT_OFFSET, Math.min(window.innerHeight - FOOT_OFFSET - 2, p.y));
      }

      // ---- SOLID DIVIDERS (VERTICAL & HORIZONTAL): last line of defense for EVERY movement mode ----
      // Otto may ONLY pass through a divider where a burned breach hole is visibly open right now;
      // only the underground tunnel phases (the tunnel IS the hole) are exempt.
      {
        const task = breachTaskRef.current;
        const underground =
          task?.kind === 'tunnel' && (task.phase === 'diving' || task.phase === 'tunneling');
        const legal = lastLegalPosRef.current;
        if (!underground && !aboveLayout) {
          if (solidDividers.length > 0) {
            const pen = resolveDividerPenetration({
              x: p.x,
              // While dragged, Otto belongs on the pointer's side (he hops the slab, never sits in it).
              prevX: p.grabbed ? st.pointerTargetX : legal ? legal.x : p.x,
              prevY: p.grabbed || !legal ? undefined : legal.y,
              y: p.y,
              radius: BODY_COLLIDE_R,
              dividers: solidDividers,
              isOpenAt: isOpenNow,
            });
            if (pen.blocked) {
              p.x = pen.x;
              if (p.vx * pen.side < 0) p.vx = 0;
            }
          }
          if (horizontalDividers.length > 0) {
            const hPen = resolveHorizontalDividerPenetration({
              x: p.x,
              prevX: p.grabbed || !legal ? undefined : legal.x,
              y: p.y,
              prevY: p.grabbed ? st.pointerTargetY : legal ? legal.y : p.y,
              radius: FOOT_OFFSET,
              dividers: horizontalDividers,
              isOpenAt: isHorizOpenNow,
            });
            if (hPen.blocked) {
              p.y = hPen.y;
              if (p.vy * hPen.side < 0) p.vy = 0;
            }
          }
        }
        if (legal) {
          legal.x = p.x;
          legal.y = p.y;
        } else {
          lastLegalPosRef.current = { x: p.x, y: p.y };
        }
      }

      // ---- UPDATE LIVE BRACE-FOR-IMPACT, GRAPPLE ARM & CURIOUS REF ----
      brace.anticipation += (predAnticipation - brace.anticipation) * Math.min(1, dt * 18);
      brace.impactShock = Math.max(0, p.shockPos);
      brace.impactDirX += (predDirX - brace.impactDirX) * Math.min(1, dt * 16);
      brace.impactDirY += (predDirY - brace.impactDirY) * Math.min(1, dt * 16);
      brace.grappleActive = grappleActive;
      brace.grappleDirX = grappleLocalX;
      brace.grappleDirY = grappleLocalY;

      const curiousActive = now < p.curiousUntil && !p.grabbed && !p.sleeping && p.surface !== 'air';
      const targetCuriousTilt = curiousActive ? p.curiousTiltTarget : 0;
      brace.curiousTilt += (targetCuriousTilt - brace.curiousTilt) * Math.min(1, dt * 4.5);
      brace.curiosity += ((curiousActive ? 1 : 0) - brace.curiosity) * Math.min(1, dt * 5.0);
      brace.probeSide = curiousActive ? p.probeSide : 0;

      if (!p.grabbed) applyAnticsLook(ants, p);

      // ---- POPULATE AAA VISUAL & GAME-FEEL JUICE SIGNALS (Emotions, Sphere Tuck, Rim Light, Scan Cone, Grooming!) ----
      const j = juiceRef.current;
      const isFiringNow = now < p.fireUntil && !p.grabbed && !p.sleeping;
      const isSprintingNow =
        (breachTaskRef.current?.kind === 'divider' && breachTaskRef.current.phase === 'sprinting') ||
        p.moveSpeed > 138;
      brace.emotion = now < j.emotionUntil ? j.emotion : 'normal';
      brace.crouch = now < j.crouchUntil ? Math.min(1, (j.crouchUntil - now) / 95) : 0;
      brace.grooming =
        now < j.groomUntil && p.surface === 'floor' && p.moveSpeed < 12 && !p.grabbed ? 1 : 0;
      brace.sprinting = isSprintingNow ? 1 : 0;
      brace.jawOpen = isFiringNow ? 1 : grappleActive > 0.2 ? 0.58 : 0;
      brace.ballTuck =
        p.sleeping
          ? 0.78
          : now < j.tuckUntil || ((p.surface === 'air' || p.surface === 'ragdoll') && Math.abs(p.angVel) > 280)
            ? 0.96
            : 0;
      brace.scanCone =
        now < j.scanUntil || Boolean(awarenessRef.current?.active)
          ? 0.48
          : curiousActive && !isFiringNow
            ? 0.22
            : 0;
      const nearBreach = breachesRef.current.some((b) => Math.hypot(b.x - p.x, b.y - p.y) < 120);
      if (isFiringNow) {
        brace.rimGlow = 0.95;
        brace.rimColor = fireEmitterRef.current.beamMode === 'tazer' ? 'cyan' : 'amber';
      } else if (nearBreach) {
        brace.rimGlow = 0.72;
        brace.rimColor = 'amber';
      } else if (brace.scanCone > 0.2) {
        brace.rimGlow = 0.45;
        brace.rimColor = 'cyan';
      } else {
        brace.rimGlow = Math.max(0, (brace.rimGlow || 0) - dt * 2.5);
      }

      // Step & spawn translucent cyan Speed-Smear Afterimages during fast swings, sprints, backflips & tuck-rolls!
      for (let i = j.afterimages.length - 1; i >= 0; i--) {
        j.afterimages[i].age += dt;
        if (j.afterimages[i].age >= j.afterimages[i].life) {
          j.afterimages.splice(i, 1);
        }
      }
      if (
        !calm &&
        !p.grabbed &&
        (p.moveSpeed > 180 || Math.abs(p.angVel) > 260 || isSprintingNow) &&
        now - j.lastAfterimageAt > 44 &&
        j.afterimages.length < 6
      ) {
        j.lastAfterimageAt = now;
        j.afterimages.push({
          x: p.x,
          y: p.y,
          angle: p.angle,
          age: 0,
          life: 0.2,
          color: isSprintingNow ? 'rgba(56, 232, 255, 0.35)' : 'rgba(148, 163, 184, 0.28)',
        });
      }

      if (captionUntilRef.current > 0 && now > captionUntilRef.current) {
        captionUntilRef.current = 0;
        setVisorCaption('');
      }

      // ---- AAA SITUATION-AWARE PER-LEG PROCEDURAL GAIT + FEET-DRIVEN BODY SUSPENSION ----
      const planted = plantedFeetRef.current;
      const localTargets: SpiderFootTarget[] = [];
      const grounded =
        p.surface === 'floor' ||
        p.surface === 'leftWall' ||
        p.surface === 'rightWall' ||
        p.surface === 'ceiling';

      const rad = (p.angle * Math.PI) / 180;
      const ux = Math.cos(rad);
      const uy = Math.sin(rad);
      const vxB = -Math.sin(rad);
      const vyB = Math.cos(rad);

      const tangentVel = p.vx * ux + p.vy * uy;
      // Predictive velocity lookahead so stepping feet anticipate movement (Rain World / GDC method!)
      const leadLocal = grounded ? Math.max(-10, Math.min(10, tangentVel * 0.095)) : 0;

      const footPoseKey =
        grounded && !p.grabbed
          ? `${worldGeoVersion}|${p.surface}|${p.x.toFixed(2)}|${p.y.toFixed(2)}|${p.angle.toFixed(2)}|${leadLocal.toFixed(2)}`
          : '';
      const reuseFootRaycast =
        footPoseKey !== '' &&
        footPoseKey === lastFootPoseKey &&
        cachedDesiredWorldPoints.length === SPIDER_LEG_SPECS.length;

      let desiredWorldPoints: { x: number; y: number }[];
      if (reuseFootRaycast) {
        desiredWorldPoints = cachedDesiredWorldPoints;
      } else {
        desiredWorldPoints = [];
        for (let i = 0; i < SPIDER_LEG_SPECS.length; i++) {
          const spec = SPIDER_LEG_SPECS[i];
          const restLx = (spec.restFootX - 50) * PX_PER_SVG + leadLocal;
          const restLy = (spec.restFootY - 56) * PX_PER_SVG;
          const desiredWx = p.x + restLx * ux + restLy * vxB;
          const desiredWy = p.y + restLx * uy + restLy * vyB;
          if (grounded && !p.grabbed) {
            desiredWorldPoints.push(
              raycastTerrainForFoot(desiredWx, desiredWy, p.surface, platforms, p.currentWall)
            );
          } else {
            desiredWorldPoints.push({ x: desiredWx, y: desiredWy });
          }
        }
        if (footPoseKey !== '') {
          lastFootPoseKey = footPoseKey;
          cachedDesiredWorldPoints = desiredWorldPoints;
        } else {
          lastFootPoseKey = '';
        }
        cachedLocalTargets = null;
      }

      let allFeetSettled = reuseFootRaycast && cachedLocalTargets !== null && p.moveSpeed < 0.5;
      if (allFeetSettled) {
        for (let i = 0; i < SPIDER_LEG_SPECS.length; i++) {
          const pf = planted[i];
          const dw = desiredWorldPoints[i];
          if (!pf || !dw || pf.stepProgress < 1 || Math.abs(pf.wx - dw.x) > 0.25 || Math.abs(pf.wy - dw.y) > 0.25) {
            allFeetSettled = false;
            break;
          }
        }
      }

      if (grounded && !p.grabbed && !allFeetSettled) {
        const gaitRes = stepAdaptiveSpiderGait({
          specs: SPIDER_LEG_SPECS,
          planted,
          desiredWorldPoints,
          speed: p.moveSpeed,
          dt,
          now,
          downX: vxB,
          downY: vyB,
          rightX: ux,
          rightY: uy,
          lastAnyLiftAtRef: lastAnyLiftAtRef.current,
          stalking: stalkingModeRef.current,
        });

        // Subtle magnetic grip micro-sparks on wall/ceiling climbs & urgent sprints!
        if (
          gaitRes.landedIndices.length > 0 &&
          (p.surface === 'leftWall' || p.surface === 'rightWall' || p.surface === 'ceiling' || p.moveSpeed > 115) &&
          st.particles.length < 95
        ) {
          for (const li of gaitRes.landedIndices) {
            const pf = planted[li];
            if (!pf) continue;
            for (let ms = 0; ms < 2; ms++) {
              st.particles.push({
                x: pf.wx,
                y: pf.wy,
                vx: (Math.random() - 0.5) * 48 - p.vx * 0.15,
                vy: (Math.random() - 0.5) * 42 - 18,
                size: 1.3 + Math.random() * 0.9,
                age: 0,
                life: 0.2 + Math.random() * 0.16,
                color: '#7DF9FF',
                kind: 'spark',
              });
            }
          }
        }
      } else if (!grounded || p.grabbed) {
        for (let i = 0; i < SPIDER_LEG_SPECS.length; i++) {
          const pf = planted[i];
          const dw = desiredWorldPoints[i];
          if (!pf || !dw) continue;
          pf.wx += (dw.x - pf.wx) * Math.min(1, dt * 16);
          pf.wy += (dw.y - pf.wy) * Math.min(1, dt * 16);
          pf.stepProgress = 1;
        }
      }

      if (allFeetSettled && cachedLocalTargets) {
        footTargetsRef.current = cachedLocalTargets;
      } else {
        for (let i = 0; i < SPIDER_LEG_SPECS.length; i++) {
          const pf = planted[i];
          if (!pf) continue;
          const relX = pf.wx - p.x;
          const relY = pf.wy - p.y;
          const localX = 50 + (relX * ux + relY * uy) / PX_PER_SVG;
          const localY = 56 + (relX * vxB + relY * vyB) / PX_PER_SVG;
          localTargets.push({
            x: Math.max(-22, Math.min(122, localX)),
            y: Math.max(18, Math.min(106, localY)),
          });
        }
        footTargetsRef.current = grounded ? localTargets : null;
        if (grounded && !p.grabbed && footPoseKey !== '') {
          let settledNow = p.moveSpeed < 0.5;
          for (let i = 0; settledNow && i < SPIDER_LEG_SPECS.length; i++) {
            const pf = planted[i];
            if (!pf || pf.stepProgress < 1) settledNow = false;
          }
          cachedLocalTargets = settledNow ? localTargets : null;
        }
      }

      // Feed organic feet-driven pelvis bob, slope tilt & weight shift into OmniMechMascot!
      if (grounded && !p.grabbed) {
        const activeTargets = footTargetsRef.current || localTargets;
        const bodyDyn = computeFeetDrivenBodyDynamics({
          specs: SPIDER_LEG_SPECS,
          localTargets: activeTargets,
          planted,
          now,
        });
        brace.feetBobY = (brace.feetBobY ?? 0) + (bodyDyn.bobY - (brace.feetBobY ?? 0)) * Math.min(1, dt * 14);
        brace.feetSlopeTiltDeg =
          (brace.feetSlopeTiltDeg ?? 0) + (bodyDyn.slopeTiltDeg - (brace.feetSlopeTiltDeg ?? 0)) * Math.min(1, dt * 12);
        brace.feetWeightShiftX =
          (brace.feetWeightShiftX ?? 0) + (bodyDyn.weightShiftX - (brace.feetWeightShiftX ?? 0)) * Math.min(1, dt * 14);
      } else {
        brace.feetBobY = (brace.feetBobY ?? 0) * Math.max(0, 1 - dt * 12);
        brace.feetSlopeTiltDeg = (brace.feetSlopeTiltDeg ?? 0) * Math.max(0, 1 - dt * 12);
        brace.feetWeightShiftX = (brace.feetWeightShiftX ?? 0) * Math.max(0, 1 - dt * 12);
      }

      // Jetpack: legs splayed in flight, wrapped around the cursor, or holding a letter.
      const pose = p.grabbed ? null : anticsPose(ants, p);
      if (pose) {
        const feet = toMascotSpace(
          pose.feet.map((f, i) => f ?? { x: planted[i]?.wx ?? p.x, y: planted[i]?.wy ?? p.y }),
          p.x,
          p.y,
          p.angle
        );
        footTargetsRef.current = feet;
        brace.jawOpen = Math.max(brace.jawOpen ?? 0, pose.jaw);
      }

      // Render live silk, snapped whips, stress sparks, detached green-dither desk & flying laptop!
      renderSilkAndProps(now);

      // Update live sweeping plasma beam emitter
      const isBreathingFire = now < p.fireUntil && !p.grabbed && !p.sleeping;
      if (isBreathingFire) {
        const prog = Math.max(0, Math.min(1, (now - p.fireStartedAt) / Math.max(400, p.fireDurationMs)));
        const eased = 0.5 - 0.5 * Math.cos(prog * Math.PI);
        const curAng = p.fireAngleStart + (p.fireAngleEnd - p.fireAngleStart) * eased;
        p.fireDirX = Math.cos(curAng);
        p.fireDirY = Math.sin(curAng);
        p.lookX = Math.max(-1, Math.min(1, p.fireDirX * ux + p.fireDirY * uy));
        p.lookY = Math.max(-1, Math.min(1, p.fireDirX * vxB + p.fireDirY * vyB));

        fireEmitterRef.current.active = true;
        fireEmitterRef.current.x = p.x + p.fireDirX * 5.5;
        fireEmitterRef.current.y = p.y + p.fireDirY * 5.5 + (p.surface === 'floor' ? 2.2 : 0);
        fireEmitterRef.current.dirX = p.fireDirX;
        fireEmitterRef.current.dirY = p.fireDirY;
        fireEmitterRef.current.wake?.();
      } else if (fireEmitterRef.current.active) {
        fireEmitterRef.current.active = false;
      }

      // Wake the sleeping VolumetricFireCanvas with 0ms latency whenever any queued VFX work exists
      {
        const fe = fireEmitterRef.current;
        if (
          (fe.pendingImpulses && fe.pendingImpulses.length > 0) ||
          (fe.pendingDebris && fe.pendingDebris.length > 0) ||
          (fe.pendingBlasts && fe.pendingBlasts.length > 0) ||
          (fe.pendingFires && fe.pendingFires.length > 0) ||
          (fe.pendingDouses && fe.pendingDouses.length > 0) ||
          (fe.breaches && fe.breaches.length > 0) ||
          (fe.tunnels && fe.tunnels.length > 0) ||
          (fe.rips && fe.rips.length > 0)
        ) {
          fe.wake?.();
        }
      }

      if (spiderElRef.current) {
        const activeT = breachTaskRef.current;
        const scaleVal =
          activeT?.kind === 'tunnel'
            ? activeT.phase === 'diving'
              ? Math.max(0.28, 1 - Math.min(1, (now - activeT.phaseStartedAt) / 240) * 0.72)
              : activeT.phase === 'tunneling'
                ? 0.28
                : activeT.phase === 'emerging'
                  ? 0.28 + Math.min(1, (now - activeT.phaseStartedAt) / 280) * 0.72
                  : 1
            : 1;
        const opacityVal =
          activeT?.kind === 'tunnel'
            ? activeT.phase === 'diving'
              ? Math.max(0.16, 1 - Math.min(1, (now - activeT.phaseStartedAt) / 240) * 0.84)
              : activeT.phase === 'tunneling'
                ? 0.16
                : activeT.phase === 'emerging'
                  ? 0.16 + Math.min(1, (now - activeT.phaseStartedAt) / 280) * 0.84
                  : 1
            : 1;
        const nextTransform = `translate3d(${(p.x - HALF).toFixed(1)}px, ${(
          p.y - PIVOT_OFFSET_Y
        ).toFixed(1)}px, 0) scale(${scaleVal.toFixed(3)})`;
        const nextOpacity = opacityVal.toFixed(3);
        if (nextTransform !== lastSpiderTransform) {
          lastSpiderTransform = nextTransform;
          spiderElRef.current.style.transform = nextTransform;
        }
        if (nextOpacity !== lastSpiderOpacity) {
          lastSpiderOpacity = nextOpacity;
          spiderElRef.current.style.opacity = nextOpacity;
        }
      }
      if (captionAnchorRef.current) {
        const cx = Math.max(90, Math.min(window.innerWidth - 90, p.x));
        const cy = Math.max(CEILING_Y + 12, p.y - HALF - 10);
        const nextCap = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -100%)`;
        if (nextCap !== lastCaptionTransform) {
          lastCaptionTransform = nextCap;
          captionAnchorRef.current.style.transform = nextCap;
        }
      }

      if (notifAnchorRef.current) {
        const bubbleW = 244;
        const clampedLeft = Math.max(12, Math.min(window.innerWidth - bubbleW - 12, p.x - bubbleW / 2));
        const showBelow = p.y < 140;
        const topPos = showBelow ? p.y + HALF + 8 : p.y - HALF - 8;
        const nextNotif = `translate3d(${clampedLeft.toFixed(1)}px, ${topPos.toFixed(
          1
        )}px, 0) ${showBelow ? '' : 'translateY(-100%)'}`;
        if (nextNotif !== lastNotifTransform) {
          lastNotifTransform = nextNotif;
          notifAnchorRef.current.style.transform = nextNotif;
        }
      }

      // Update 60fps kinematics ref directly (zero React re-renders while roaming!)
      const kin = kinematicsRef.current;
      kin.speed = p.moveSpeed;
      kin.lookX = p.lookX;
      kin.lookY = p.lookY;
      kin.impact = p.bounceImpact;
      kin.angle = p.angle;

      if (now - lastUiSync > 90) {
        lastUiSync = now;
        let nextState: OmniMechState = 'idle';
        if (p.grabbed) nextState = 'grabbed';
        else if (isBreathingFire) nextState = 'fire';
        else if (p.surface === 'ragdoll' || p.surface === 'web' || p.surface === 'air') nextState = 'flying';
        else if (p.sleeping) nextState = 'sleeping';
        else if (now < p.deskUntil && p.surface === 'floor') nextState = 'desk';
        else if (pendingQRef.current || pendingAppRef.current) nextState = 'asking';
        else if (streamingRef.current.active && streamingRef.current.thinking && !streamingRef.current.content) {
          nextState = 'thinking';
        } else if (streamingRef.current.active || awarenessRef.current?.active) {
          nextState = 'working';
        } else if (p.moveSpeed > 135) {
          nextState = 'running';
        } else if (p.moveSpeed > 12) {
          nextState = 'walking';
        }

        setMechState((prev) => (prev === nextState ? prev : nextState));
      }

      if (
        nextStepDelay === 0 &&
        allFeetSettled &&
        p.surface === 'floor' &&
        !p.grabbed &&
        Math.abs(p.vx) < 0.05 &&
        Math.abs(p.vy) < 0.05 &&
        p.moveSpeed < 0.5 &&
        !silkCanvasVisible &&
        !isBreathingFire &&
        !breachTaskRef.current &&
        !ripTaskRef.current &&
        !st.active &&
        st.rescueStrands.length === 0 &&
        st.snapped.length === 0 &&
        st.particles.length === 0 &&
        !dronesBusy() &&
        !anticsBusy(ants)
      ) {
        // Motionless on a floor with no active silk/VFX: pace via 34ms timer (~28fps) instead of empty 60Hz VSync.
        nextStepDelay = 34;
      }
      } finally {
        scheduleStepNext(nextStepDelay);
      }
    };

    const onVisChange = () => {
      if (document.hidden) {
        cancelStepPending();
      } else if (!rafId && stepSleepTimer === null) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(step);
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    if (!document.hidden) {
      rafId = requestAnimationFrame(step);
    }
    return () => {
      stepDisposed = true;
      cancelStepPending();
      document.removeEventListener('visibilitychange', onVisChange);
      detachPointerTracker();
      disposeAntics(ants);
      anticsHostRef.current = null;
      (window as unknown as { __ottoMaintenanceBox?: Element | null }).__ottoMaintenanceBox = null;
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', markStructureDirty);
      window.removeEventListener('otto:typography-changed', markStructureDirty);
      window.removeEventListener('pointerup', markStructureDirty);
      document.removeEventListener('scroll', onScrollPassive, true);
    };
  }, [
    enabled,
    buildSilkStrand,
    createSilkStrand,
    snapSilkStrand,
    snapActiveSilk,
    launchAcrobaticSwing,
    launchWebYank,
    launchWebPull,
    ripAnchorOut,
    emitRipDebris,
    triggerFireBreath,
    applyImpactShock,
    startCuriousPause,
    isDividerBreachedAt,
    isHorizontalDividerBreachedAt,
    setTemporaryEmotion,
    scheduleTimer,
    blastTerrain,
    launchDrones,
    updateDrones,
    drawDrones,
    dronesBusy,
    pickDroneTarget,
    pickCutTarget,
    getDroneSprite,
    ensureFireDomain,
  ]);

  // Exact-Offset Grab, Interactive Rescue Webs, Desk-Laptop Detach, Playful Poke, or Ragdoll Fling!
  const finishGrab = useCallback(
    (clientX: number, clientY: number) => {
      const p = physRef.current;
      const st = silkStateRef.current;
      if (!p.grabbed) return;
      p.grabbed = false;
      p.lastActivityAt = Date.now();

      // Gentle click / poke without dragging -> playful curious hop & head-tilt (Side Chat is invoked via /btw!)
      if (!p.dragMoved && Math.hypot(clientX - p.dragStartX, clientY - p.dragStartY) <= 5) {
        st.rescueStrands = [];
        p.vy = -125;
        p.vx = (Math.random() - 0.5) * 65;
        p.surface = 'air';
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
        applyImpactShock(0.35, 0, -1);
        startCuriousPause(2600, Math.random() < 0.5 ? -1 : 1);
        return;
      }

      const samples = p.pointerSamples;
      const nowGrab = performance.now();
      const geo = sampleWorldGeometry();
      worldRef.current = { ...geo, updatedAt: nowGrab, wallsUpdatedAt: nowGrab, streamBoxUpdatedAt: nowGrab };
      p.throwWall = findContainingPanel(p.x, p.y, geo.panels);

      let releaseSpeed = 0;
      let rawVx = 0;
      let rawVy = 0;
      if (samples.length >= 2) {
        const first = samples[0];
        const last = samples[samples.length - 1];
        const dtSec = Math.max(0.016, (last.t - first.t) / 1000);
        rawVx = (last.x - first.x) / dtSec;
        rawVy = (last.y - first.y) / dtSec;
        releaseSpeed = Math.hypot(rawVx, rawVy);
      }

      // If Otto still had elastic rescue strands clinging tight when you let go gently -> SLINGSHOT back into a web swing!
      if (st.rescueStrands.length > 0 && releaseSpeed < 380) {
        // Compute elastic slingshot impulse from all stretched rescue strands!
        let slingVx = rawVx * 0.4;
        let slingVy = rawVy * 0.4;
        for (const rs of st.rescueStrands) {
          const dx = rs.anchorX - p.x;
          const dy = rs.anchorY - p.y;
          const d = Math.hypot(dx, dy) || 1;
          const stretch = Math.max(0, d - rs.restLen);
          slingVx += (dx / d) * stretch * 5.2;
          slingVy += (dy / d) * stretch * 5.2;
        }
        // Keep the highest-anchored strand as an active web swing and release the extra strands cleanly!
        st.rescueStrands.sort((a, b) => a.anchorY - b.anchorY);
        const primary = st.rescueStrands[0];
        for (let i = 1; i < st.rescueStrands.length; i++) {
          snapSilkStrand(st.rescueStrands[i], false);
        }
        st.rescueStrands = [];
        primary.mode = 'swing';
        primary.startedAt = performance.now();
        primary.maxDurationMs = 1500;
        primary.breakStrain = 1.75;
        st.active = primary;
        p.vx = Math.max(-720, Math.min(720, slingVx));
        p.vy = Math.max(-720, Math.min(720, slingVy));
        p.surface = 'web';
        return;
      }

      // Fast fling -> snap all rescue strands dramatically and launch ragdoll bounce!
      if (releaseSpeed > 200) {
        for (const rs of st.rescueStrands) snapSilkStrand(rs, false);
        st.rescueStrands = [];
        const cap = 1550;
        const scale = releaseSpeed > cap ? cap / releaseSpeed : 1;
        p.vx = rawVx * scale;
        p.vy = rawVy * scale;
        p.angVel = Math.max(-560, Math.min(560, p.vx * 0.8));
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
        p.surface = 'ragdoll';
        p.currentWall = null;
        p.desiredWall = null;
        return;
      }

      // Gentle release -> settle smoothly onto text/wall or enter natural air fall
      st.rescueStrands = [];
      p.vx = rawVx * 0.35;
      p.vy = rawVy * 0.35;
      p.angVel = 0;
      p.currentWall = null;
      p.desiredWall = null;

      const nearWall = geo.walls.find(
        (w) => Math.abs(p.x - (w.x + w.nx * FOOT_OFFSET)) <= 14 && p.y >= w.top + 8 && p.y <= w.bottom - 8
      );
      const curFootY = p.y + FOOT_OFFSET;
      const restingSupport = findFloorSupport(p.x, curFootY, geo.platforms, 11);

      if (restingSupport) {
        p.y = restingSupport.top - FOOT_OFFSET;
        p.vx = 0;
        p.vy = 0;
        p.surface = 'floor';
        p.currentPlatform = restingSupport;
        p.angle = 0;
      } else if (nearWall) {
        p.x = nearWall.x + nearWall.nx * FOOT_OFFSET;
        p.vx = 0;
        p.vy = 0;
        p.surface = nearWall.nx === 1 ? 'leftWall' : 'rightWall';
        p.currentWall = nearWall;
        p.wallTargetY = p.y;
        p.angle = nearWall.nx === 1 ? 90 : -90;
      } else {
        p.surface = 'air';
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
        p.currentPlatform = null;
      }
      p.targetX = p.x;
      p.targetY = p.y;
      startCuriousPause(2200);
      p.nextDecisionAt = Date.now() + 4000;
    },
    [applyImpactShock, snapSilkStrand, startCuriousPause]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const p = physRef.current;
    const st = silkStateRef.current;
    const now = performance.now();

    // If Otto was working at its mini-computer desk when grabbed -> LEAVE THE DESK & LAPTOP BEHIND!
    // As you drag it away, Otto will shoot a silk web to pull its laptop back while the desk green-dithers away!
    const wasAtDesk = now < p.deskUntil && p.surface === 'floor';
    if (wasAtDesk) {
      st.desk = {
        x: p.x,
        y: p.y + 8,
        age: 0,
        life: 2.0,
        dithering: false,
        ditherAge: 0,
        ditherLife: 1.35,
      };
      st.laptop = {
        x: p.x,
        y: p.y + 3,
        vx: 0,
        vy: 0,
        rot: 0,
        state: 'onDesk',
        spawnedAt: now,
      };
    }

    p.grabbed = true;
    if (anticsRef.current) cancelAntics(anticsRef.current, p);
    if (st.active && st.active.mode !== 'laptopPull' && st.active.mode !== 'webPull') st.active = null;
    st.rescueStrands = [];
    st.nextGrabRescueAt = now + 260;
    st.pointerTargetX = p.x;
    st.pointerTargetY = p.y;
    p.fireUntil = 0;
    p.deskUntil = 0;
    p.curiousUntil = 0;
    p.sleeping = false;
    p.lastActivityAt = Date.now();
    p.dragStartX = e.clientX;
    p.dragStartY = e.clientY;
    p.grabOffsetX = p.x - e.clientX;
    p.grabOffsetY = p.y - e.clientY;
    p.vx = 0;
    p.vy = 0;
    p.angVel = 0;
    p.dragMoved = false;
    p.pointerSamples = [{ x: p.x, y: p.y, t: now }];

    // A previous drag whose pointerup never arrived (focus loss, etc.) must not leave listeners behind.
    dragCleanupRef.current?.();

    const onWinMove = (mv: PointerEvent) => {
      if (!p.grabbed) return;
      if (Math.hypot(mv.clientX - p.dragStartX, mv.clientY - p.dragStartY) > 5) {
        p.dragMoved = true;
      }
      const nextX = Math.max(FOOT_OFFSET + 2, Math.min(window.innerWidth - FOOT_OFFSET - 2, mv.clientX + p.grabOffsetX));
      const nextY = Math.max(CEILING_Y + FOOT_OFFSET, Math.min(window.innerHeight - FOOT_OFFSET - 2, mv.clientY + p.grabOffsetY));
      st.pointerTargetX = nextX;
      st.pointerTargetY = nextY;

      // When no rescue strands are pulling back, track pointer 1:1 immediately with zero latency!
      if (st.rescueStrands.length === 0) {
        // ...but never hold him inside an unbreached divider: he hops to the pointer's side of the slab.
        const divs = getUniqueDividers(worldRef.current.walls);
        const nowPerf = performance.now();
        p.x =
          divs.length > 0
            ? resolveDividerPenetration({
                x: nextX,
                prevX: nextX,
                y: nextY,
                radius: BODY_COLLIDE_R,
                dividers: divs,
                isOpenAt: (dx, hy) => isDividerBreachedAt(dx, hy, nowPerf),
              }).x
            : nextX;
        p.y = nextY;
        if (spiderElRef.current) {
          spiderElRef.current.style.transform = `translate3d(${(p.x - HALF).toFixed(1)}px, ${(
            p.y - PIVOT_OFFSET_Y
          ).toFixed(1)}px, 0)`;
        }
      }

      const tNow = performance.now();
      p.pointerSamples.push({ x: p.x, y: p.y, t: tNow });
      while (p.pointerSamples.length > 2 && tNow - p.pointerSamples[0].t > 95) {
        p.pointerSamples.shift();
      }
    };

    const detach = () => {
      window.removeEventListener('pointermove', onWinMove);
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinUp);
      if (dragCleanupRef.current === detach) dragCleanupRef.current = null;
    };
    const onWinUp = (up: PointerEvent) => {
      detach();
      finishGrab(up.clientX, up.clientY);
    };

    window.addEventListener('pointermove', onWinMove);
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinUp);
    dragCleanupRef.current = detach;
  };

  const activeNotifId = pendingQuestion?.id || pendingApproval?.id || '';
  const showUrgentNotif = Boolean(activeNotifId && activeNotifId !== notifDismissedId);

  const urgentOptions = useMemo<NotificationAction[]>(() => {
    if (pendingQuestion && pendingQuestion.questions[0]) {
      const q = pendingQuestion.questions[0];
      return q.options.slice(0, 5).map((opt, idx) => ({
        id: `pq-${idx}`,
        label: opt.label,
        accent: idx === 0 ? 'cyan' : 'emerald',
        onClick: () => void resolveQuestion({ answers: { [q.id]: [opt.label] } }),
      }));
    }
    if (pendingApproval) {
      return [
        {
          id: 'app-once',
          label: `Allow ${pendingApproval.toolName}`,
          accent: 'emerald',
          onClick: () => void resolveApproval(true, false),
        },
        {
          id: 'app-session',
          label: 'Allow Session',
          accent: 'cyan',
          onClick: () => void resolveApproval(true, true),
        },
        {
          id: 'app-deny',
          label: 'Deny',
          accent: 'rose',
          onClick: () => void resolveApproval(false, false),
        },
      ];
    }
    return [];
  }, [pendingQuestion, pendingApproval, resolveQuestion, resolveApproval]);


  if (!enabled) return null;

  return (
    <div className="fixed inset-0 pointer-events-none z-[110] overflow-hidden">
      {/* High-DPI Verlet Silk Rope (Stretch, Vibration, Two-Half Snap, Stress Sparks) + Detached Green-Dither Desk & Flying Laptop Canvas */}
      <canvas
        ref={silkCanvasRef}
        className="fixed inset-0 pointer-events-none z-[111]"
        aria-hidden="true"
      />


      {/* Minimal Urgent Lead-Agent Decision Bubble */}
      {showUrgentNotif && (
        <div
          ref={notifAnchorRef}
          data-spider-ui="true"
          style={{ willChange: 'transform' }}
          className="fixed top-0 left-0 pointer-events-auto z-[115]"
        >
          <div className="w-[244px] rounded-2xl bg-[#090f1a]/95 backdrop-blur-xl border border-cyan-400/55 shadow-[0_10px_32px_rgba(0,0,0,0.82)] px-3 py-2 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <span className="text-[11px] font-medium text-zinc-100 leading-snug">
                {pendingQuestion
                  ? pendingQuestion.questions[0]?.question || pendingQuestion.title
                  : `Approve ${pendingApproval?.toolName}?`}
              </span>
              <button
                type="button"
                onClick={() => setNotifDismissedId(activeNotifId)}
                className="text-zinc-500 hover:text-white shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {urgentOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={opt.onClick}
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-medium transition ${
                    opt.accent === 'emerald'
                      ? 'bg-emerald-500/15 hover:bg-emerald-500/28 text-emerald-200 border-emerald-400/45'
                      : opt.accent === 'rose'
                        ? 'bg-rose-500/15 hover:bg-rose-500/28 text-rose-200 border-rose-400/45'
                        : 'bg-cyan-500/15 hover:bg-cyan-500/28 text-cyan-200 border-cyan-400/45'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Sleek Floating Visor Caption Pill (shown briefly during agent-choreographed tricks/inspections) */}
      {visorCaption && !showUrgentNotif && (
        <div
          ref={captionAnchorRef}
          style={{ willChange: 'transform' }}
          className="fixed top-0 left-0 pointer-events-none z-[114]"
        >
          <div className="px-2.5 py-0.5 rounded-full bg-[#070c16]/90 backdrop-blur-md border border-cyan-400/45 shadow-[0_4px_16px_rgba(0,0,0,0.6)] text-[10px] font-mono text-cyan-200 whitespace-nowrap">
            {visorCaption}
          </div>
        </div>
      )}

      {/* Maintenance mode: Otto works inside the input box, so it must not catch clicks there. */}
      <style>{'[data-otto-click-through="true"], [data-otto-click-through="true"] * { pointer-events: none !important; }'}</style>
      {/* THE MINIATURE BRUSHED-METAL 2-BONE TERRAIN-IK SPIDER COMPANION */}
      <div
        ref={spiderElRef}
        data-spider-ui="true"
        onPointerDown={handlePointerDown}
        style={{
          width: `${SPIDER_SIZE}px`,
          height: `${SPIDER_SIZE}px`,
          willChange: 'transform',
          contain: 'layout style',
        }}
        className="fixed top-0 left-0 pointer-events-none z-[112] cursor-grab active:cursor-grabbing select-none"
        title={`Grab ${assistantNick} for web tug-of-war · Fling for ragdoll physics · Use /btw in chat for Side Chat`}
      >
        <OmniMechMascot
          state={mechState}
          size={SPIDER_SIZE}
          animate
          tightHitbox
          footTargetsRef={footTargetsRef}
          braceRef={braceRef}
          kinematicsRef={kinematicsRef}
        />
      </div>

      {/* HYBRID VOXEL + VOLUMETRIC PLASMA BEAM & SELF-HEALING CELL-FRACTURE CANVAS (z-[113]) */}
      <VolumetricFireCanvas emitterRef={fireEmitterRef} />
    </div>
  );
};
