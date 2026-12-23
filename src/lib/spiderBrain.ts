/**
 * SpiderBrain — Otto's 24-Ray Omnidirectional Vision & Autonomous Self-Play Skill-Learning AI!
 *
 * Casts 24 real 2D sight rays against live DOM text, panel dividers, walls, ceiling & floor,
 * then selects and improves embodied skills (`web_swing`, `arson_laser`, `web_yank_rip`,
 * `wall_stalk`, `ceiling_prowl`, `desk_research`, `curious_scout`) via UCB-style self-play exploration
 * and real physics reward feedback persisted in localStorage.
 */

export interface BrainRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind: 'panel' | 'text' | 'ledge';
}

export interface BrainWall {
  x: number;
  top: number;
  bottom: number;
  nx: -1 | 1;
  isDivider: boolean;
}

export type SightKind = 'divider' | 'text' | 'wall' | 'ceiling' | 'floor' | 'open';

export interface SightRayHit {
  angle: number;
  dx: number;
  dy: number;
  dist: number;
  x: number;
  y: number;
  kind: SightKind;
}

export interface SpiderPerception {
  rays: SightRayHit[];
  nearestDivider: SightRayHit | null;
  nearestText: SightRayHit | null;
  nearestWall: SightRayHit | null;
  headroom: number;
  openness: number;
  clutterScore: number;
}

export type SpiderSkillId =
  | 'web_swing'
  | 'arson_laser'
  | 'tazer_chain'
  | 'web_yank_rip'
  | 'breach_divider'
  | 'tunnel_excavate'
  | 'probe_outer_wall'
  | 'wall_stalk'
  | 'ceiling_prowl'
  | 'desk_research'
  | 'curious_scout';

export interface SpiderSkillStats {
  uses: number;
  mastery: number; // 0..1 learned through self-play
  avgReward: number; // 0..1 running EMA
  lastUsedAt: number;
}

export type SpiderSkillMap = Record<SpiderSkillId, SpiderSkillStats>;

const STORAGE_KEY = 'otto.spider.skills.v1';
const RAY_COUNT = 24;
const MAX_RAY_DIST = 320;

const ALL_SKILLS: SpiderSkillId[] = [
  'web_swing',
  'arson_laser',
  'tazer_chain',
  'web_yank_rip',
  'breach_divider',
  'tunnel_excavate',
  'probe_outer_wall',
  'wall_stalk',
  'ceiling_prowl',
  'desk_research',
  'curious_scout',
];

function createDefaultSkills(): SpiderSkillMap {
  const out = {} as SpiderSkillMap;
  for (const id of ALL_SKILLS) {
    out[id] = { uses: 0, mastery: 0.15, avgReward: 0.55, lastUsedAt: 0 };
  }
  return out;
}

/** Cast 24 omnidirectional 2D sight rays from Otto's android visor against real workspace geometry */
export function perceiveEnvironment(params: {
  x: number;
  y: number;
  platforms: BrainRect[];
  walls: BrainWall[];
  viewportW: number;
  viewportH: number;
  ceilingY: number;
}): SpiderPerception {
  const { x, y, platforms, walls, viewportW, viewportH, ceilingY } = params;
  const rays: SightRayHit[] = [];

  let nearestDivider: SightRayHit | null = null;
  let nearestText: SightRayHit | null = null;
  let nearestWall: SightRayHit | null = null;
  let headroom = MAX_RAY_DIST;
  let totalDist = 0;
  let closeHits = 0;

  // Pre-filter nearby text platforms for fast raycasts
  const nearbyText: BrainRect[] = [];
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (pl.kind !== 'text') continue;
    if (
      pl.right >= x - MAX_RAY_DIST &&
      pl.left <= x + MAX_RAY_DIST &&
      pl.bottom >= y - MAX_RAY_DIST &&
      pl.top <= y + MAX_RAY_DIST
    ) {
      nearbyText.push(pl);
    }
  }

  for (let i = 0; i < RAY_COUNT; i++) {
    const angle = (i / RAY_COUNT) * Math.PI * 2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let bestT = MAX_RAY_DIST;
    let bestKind: SightKind = 'open';

    // Outer viewport walls / ceiling / floor
    if (dx < -0.001) {
      const t = (4 - x) / dx;
      if (t > 6 && t < bestT) {
        bestT = t;
        bestKind = 'wall';
      }
    } else if (dx > 0.001) {
      const t = (viewportW - 4 - x) / dx;
      if (t > 6 && t < bestT) {
        bestT = t;
        bestKind = 'wall';
      }
    }
    if (dy < -0.001) {
      const t = (ceilingY - y) / dy;
      if (t > 6 && t < bestT) {
        bestT = t;
        bestKind = 'ceiling';
      }
    } else if (dy > 0.001) {
      const t = (viewportH - 4 - y) / dy;
      if (t > 6 && t < bestT) {
        bestT = t;
        bestKind = 'floor';
      }
    }

    // Panel dividing walls
    if (Math.abs(dx) > 0.001) {
      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        if (!w.isDivider) continue;
        const t = (w.x - x) / dx;
        if (t > 12 && t < bestT) {
          const hy = y + dy * t;
          if (hy >= w.top && hy <= w.bottom) {
            bestT = t;
            bestKind = 'divider';
          }
        }
      }
    }

    // Rendered DOM text lines & UI widgets
    const invX = Math.abs(dx) > 0.0001 ? 1 / dx : 1e9;
    const invY = Math.abs(dy) > 0.0001 ? 1 / dy : 1e9;
    for (let ti = 0; ti < nearbyText.length; ti++) {
      const ob = nearbyText[ti];
      // Ignore the exact line right under Otto's feet
      if (x >= ob.left - 6 && x <= ob.right + 6 && y >= ob.top - 16 && y <= ob.bottom + 6) {
        continue;
      }
      const tx1 = (ob.left - x) * invX;
      const tx2 = (ob.right - x) * invX;
      const tminX = Math.min(tx1, tx2);
      const tmaxX = Math.max(tx1, tx2);
      const ty1 = (ob.top - y) * invY;
      const ty2 = (ob.bottom - y) * invY;
      const tminY = Math.min(ty1, ty2);
      const tmaxY = Math.max(ty1, ty2);
      const tEnter = Math.max(tminX, tminY);
      const tExit = Math.min(tmaxX, tmaxY);
      if (tExit >= Math.max(12, tEnter) && tEnter > 12 && tEnter < bestT) {
        bestT = tEnter;
        bestKind = 'text';
      }
    }

    const hit: SightRayHit = {
      angle,
      dx,
      dy,
      dist: bestT,
      x: x + dx * bestT,
      y: y + dy * bestT,
      kind: bestKind,
    };
    rays.push(hit);
    totalDist += bestT;
    if (bestT < 170 && (bestKind === 'text' || bestKind === 'divider')) closeHits++;
    if (dy < -0.82 && bestT < headroom) headroom = bestT;

    if (bestKind === 'divider' && (!nearestDivider || bestT < nearestDivider.dist)) {
      nearestDivider = hit;
    } else if (bestKind === 'text' && (!nearestText || bestT < nearestText.dist)) {
      nearestText = hit;
    } else if (bestKind === 'wall' && (!nearestWall || bestT < nearestWall.dist)) {
      nearestWall = hit;
    }
  }

  return {
    rays,
    nearestDivider,
    nearestText,
    nearestWall,
    headroom,
    openness: totalDist / (RAY_COUNT * MAX_RAY_DIST),
    clutterScore: Math.min(1, closeHits / 8),
  };
}

export class SpiderBrain {
  private skills: SpiderSkillMap;
  private totalDecisions = 0;

  constructor() {
    this.skills = this.load();
    this.totalDecisions = Object.values(this.skills).reduce((s, v) => s + v.uses, 0);
  }

  private load(): SpiderSkillMap {
    const def = createDefaultSkills();
    try {
      if (typeof localStorage === 'undefined') return def;
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw) as Record<string, Partial<SpiderSkillStats> | undefined>;
      for (const id of ALL_SKILLS) {
        const legacyKey = id === 'web_swing' ? 'spiderman_swing' : undefined;
        const p = parsed[id] ?? (legacyKey ? parsed[legacyKey] : undefined);
        if (p && typeof p.uses === 'number') {
          def[id] = {
            uses: Math.max(0, Math.floor(p.uses)),
            mastery: Math.max(0.1, Math.min(1, Number(p.mastery) || 0.15)),
            avgReward: Math.max(0.1, Math.min(1, Number(p.avgReward) || 0.55)),
            lastUsedAt: Number(p.lastUsedAt) || 0,
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return def;
  }

  private save(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.skills));
    } catch {
      // ignore storage errors
    }
  }

  getSkills(): SpiderSkillMap {
    return this.skills;
  }

  getMastery(skill: SpiderSkillId): number {
    return this.skills[skill]?.mastery ?? 0.15;
  }

  /** Record real physical self-play outcome -> updates skill reward & grows mastery! */
  recordSkillOutcome(skill: SpiderSkillId, reward: number): void {
    const s = this.skills[skill];
    if (!s) return;
    const clamped = Math.max(0, Math.min(1, reward));
    s.uses += 1;
    s.avgReward = s.avgReward * 0.78 + clamped * 0.22;
    // Mastery grows with successful self-play practice (asymptotically toward 1.0)
    const gain = clamped > 0.45 ? 0.065 * clamped * (1 - s.mastery) : 0.01 * (1 - s.mastery);
    s.mastery = Math.max(0.1, Math.min(1, s.mastery + gain));
    s.lastUsedAt = Date.now();
    this.totalDecisions += 1;
    this.save();
  }

  /**
   * Situational + Self-Play UCB Utility Selector:
   * Evaluates what Otto currently SEES via its 24 sight rays, combines learned skill mastery/reward
   * with exploration curiosity (UCB1 bonus) and Otto's playful mischievous arsonist personality!
   */
  chooseNextSkill(ctx: {
    perception: SpiderPerception;
    surface: 'floor' | 'leftWall' | 'rightWall' | 'ceiling' | 'air' | 'web' | 'ragdoll';
    canFire: boolean;
    canSwing: boolean;
    canDesk: boolean;
    canYank: boolean;
    canBreach?: boolean;
    canTunnel?: boolean;
    canProbeOuterWall?: boolean;
    hasWalls: boolean;
    nowMs: number;
  }): SpiderSkillId {
    const {
      perception,
      surface,
      canFire,
      canSwing,
      canDesk,
      canYank,
      canBreach = false,
      canTunnel = false,
      canProbeOuterWall = false,
      hasWalls,
      nowMs,
    } = ctx;
    const totalN = Math.max(2, this.totalDecisions + 2);

    const scores: { id: SpiderSkillId; score: number }[] = [];

    const add = (id: SpiderSkillId, situationalWeight: number) => {
      const st = this.skills[id];
      // UCB1 exploration bonus encourages Otto to experiment with under-tried skills & adopt what works!
      const exploreBonus = Math.sqrt((1.15 * Math.log(totalN)) / (st.uses + 1)) * 0.42;
      // Mild recency cooldown so Otto varies its behavior organically
      const sinceSec = (nowMs - st.lastUsedAt) / 1000;
      const recencyPenalty = sinceSec < 12 ? -0.35 : sinceSec < 22 ? -0.1 : 0;
      const learnedQuality = st.avgReward * 0.5 + st.mastery * 0.3;
      const noise = (Math.random() - 0.5) * 0.38;
      scores.push({
        id,
        score: situationalWeight + learnedQuality + exploreBonus + recencyPenalty + noise,
      });
    };

    const seesJuicyTarget =
      (perception.nearestDivider && perception.nearestDivider.dist < 240) ||
      (perception.nearestText && perception.nearestText.dist < 220);

    // 1. Mischievous Arsonist Plasma Laser (strong playful drive whenever Otto sees juicy code/text/dividers!)
    if (canFire && surface !== 'air') {
      const arsonSit = seesJuicyTarget ? 1.06 + perception.clutterScore * 0.24 : 0.64;
      add('arson_laser', arsonSit);
      // 1a. Destructive Chain-Lightning Tazer Laser (thrives when surrounded by dense text/code to chain electricity across!)
      const tazerSit = seesJuicyTarget ? 1.12 + perception.clutterScore * 0.36 : 0.56;
      add('tazer_chain', tazerSit);
    }

    // 1b. Tactical Divider Breach & Sprint-Through (burns/digs temporary hole to cross into another IDE section!)
    if (canBreach && surface !== 'air' && perception.nearestDivider && perception.nearestDivider.dist < 300) {
      const distBonus = perception.nearestDivider.dist < 170 ? 0.22 : 0.08;
      add('breach_divider', 1.06 + distBonus);
    }

    // 1b2. Subterranean Excavation & Tunneling (digs/burns/electrocutes ground to tunnel across larger spans to another section/tab!)
    if (canTunnel && surface !== 'air') {
      const spanBonus = perception.nearestDivider && perception.nearestDivider.dist < 260 ? 0.2 : 0.1;
      add('tunnel_excavate', 1.08 + spanBonus);
    }

    // 1c. Curious Outer-Wall Escape Probe (occasionally tests burning the impenetrable outer app wall!)
    if (canProbeOuterWall && surface !== 'air' && perception.nearestWall && perception.nearestWall.dist < 240) {
      add('probe_outer_wall', 0.68);
    }

    // 2. Ground-Anchored Destructive Web-Yank Rip (pull chunks off nearby text/code/dividers!)
    if (canYank && (surface === 'floor' || surface === 'leftWall' || surface === 'rightWall')) {
      const yankTarget =
        (perception.nearestText && perception.nearestText.dist >= 34 && perception.nearestText.dist <= 195) ||
        (perception.nearestDivider && perception.nearestDivider.dist >= 34 && perception.nearestDivider.dist <= 195);
      if (yankTarget) {
        add('web_yank_rip', 1.08 + perception.clutterScore * 0.22);
      }
    }

    // 3. Acrobatic Web Swinging (thrives in open headroom or when leaping between panels!)
    if (canSwing && surface !== 'air') {
      const swingSit = perception.headroom > 110 ? 1.02 + perception.openness * 0.25 : 0.62;
      add('web_swing', swingSit);
    }

    // 4. Dividing-Wall & Outer-Wall Stalking
    if (hasWalls) {
      const wallSit =
        surface === 'floor' && perception.nearestDivider && perception.nearestDivider.dist < 260 ? 0.96 : 0.74;
      add('wall_stalk', wallSit);
    }

    // 5. Upside-Down Ceiling Prowl
    if (surface === 'leftWall' || surface === 'rightWall' || surface === 'ceiling') {
      add('ceiling_prowl', surface === 'ceiling' ? 0.65 : 0.84);
    }

    // 6. Holographic Mini-Desk Research
    if (canDesk && surface === 'floor') {
      add('desk_research', 0.62);
    }

    // 7. Curious Edge-Probing Explorer (always available fallback)
    add('curious_scout', 0.76);

    scores.sort((a, b) => b.score - a.score);
    return scores[0]?.id || 'curious_scout';
  }
}
