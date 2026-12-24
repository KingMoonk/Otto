/** What every kind of body has in common, however many legs it has. */
import type { Frame, V3 } from "./math"

export const GRAVITY = 980

/** A posture. Muscles ease from one to the next; the physics does the rest. */
export interface Pose {
  /** Height of hips and chest: 0 is belly on the ground, 1 is standing. */
  hips: number
  chest: number
  /** Back rounded (positive) or hollow (negative), in radians. */
  arch: number
  /** Curled up sideways, in radians. */
  bend: number
  /** Rolled over around the spine, in radians. */
  roll: number
  /** Length of the spine compared to normal. */
  stretch: number
  /** Feet moved from their usual spot, in leg lengths: forward and outward. */
  hindF: number
  hindR: number
  foreF: number
  foreR: number
  /** Hind feet laid flat on the ground. */
  flat: number
  /** Neck raised or lowered, in radians. */
  neck: number
  /** Up on the hind legs. */
  rear: number
  /** On its belly with the legs trailing, sliding. */
  slide: number
}

export const STAND: Pose = {
  hips: 1,
  chest: 1,
  arch: 0,
  bend: 0,
  roll: 0,
  stretch: 1,
  hindF: 0,
  hindR: 0,
  foreF: 0,
  foreR: 0,
  flat: 0,
  neck: 0,
  rear: 0,
  slide: 0,
}
export const POSE_KEYS = Object.keys(STAND) as (keyof Pose)[]

/** What the mind asks of the body. How it gets there is up to the body. */
export interface Intent {
  /** Speed along the ground in px/s. The sign is the direction. */
  vx: number
  /** Where to face: 0 right, π/2 towards you, π left. */
  yaw: number
  pose: Pose
  /** What to look at. */
  gaze: V3 | null
  /** Where to bring the nose. */
  headTo: V3 | null
  /** Head tilted to one side, in radians. */
  tilt: number
  jaw: number
  /** Eyelids: 1 wide open, 0 shut. */
  lids: number
  /** -1 flat back, 0 relaxed, 1 pricked. */
  ears: number
  /** `side` wraps it around the body, to the side the body bends to. */
  tail: { lift: number; curl: number; wag: number; hz: number; side: number }
  /** 0 folded, 1 spread. In the air they open by themselves, unless this is -1. */
  wings: number
  /** Throat, ruff or feathers puffed up, 0…1. */
  puff: number
  /** How far the tongue is out, 0…1, and what it is after. */
  tongue: number
  tongueTo: V3 | null
  /** 0 sleepy, 1 wired. Sets how quickly muscles answer. */
  tense: number
  /** In the air: how far to tip the nose up, in radians. Without it, the nose follows the path. */
  pitch: number | null
}

/** How to go head over heels in a leap. */
export interface Turns {
  /** Times round. Positive goes over backwards. */
  n: number
  /** Seconds it expects to be in the air. */
  air: number
  /** How wrong it judges its own swing: 0 is spot on, -0.3 is a third too little. */
  miss?: number
}

/** An upright surface to push off from. */
export interface Wall {
  x: number
  /** 1 when it is to the right of the animal. */
  side: 1 | -1
}

export const calm = (): Intent => ({
  vx: 0,
  yaw: 0.35,
  pose: STAND,
  gaze: null,
  headTo: null,
  tilt: 0,
  jaw: 0,
  lids: 1,
  ears: 0,
  tail: { lift: 0, curl: 0, wag: 0, hz: 1, side: 0 },
  wings: 0,
  puff: 0,
  tongue: 0,
  tongueTo: null,
  tense: 0.5,
  pitch: null,
})

/** A weight in the body: position and velocity. */
export interface Mass {
  p: V3
  v: V3
}

export interface Eyes {
  /** Extra turn of the eyeballs inside the head, in radians. */
  yaw: number
  pitch: number
  lids: number
}

export interface Body {
  want: Intent
  readonly state: "walk" | "leap" | "held"
  /** Middle of the trunk, and how fast it moves. */
  readonly at: V3
  readonly v: V3
  readonly yaw: number
  /** Centre of the skull, and which way it points. */
  readonly head: V3
  readonly headF: Frame
  readonly nose: V3
  readonly eyes: Eyes
  /** Standing firmly, with nothing left to settle. */
  readonly settled: boolean
  /** Seconds since it last landed or was put down. */
  readonly landed: number
  /** How out of breath it is, 0…1. */
  readonly effort: number
  /** Half its length and its full height, for keeping it on the ledge. */
  readonly size: { half: number; tall: number }
  /** How far the nose is ahead of what `span` holds back. */
  readonly front: number
  /** Its walk, its trot and its run, in units per second. */
  readonly paces: readonly [number, number, number]
  /** How hard gravity pulls it down in a leap. */
  readonly pull: number
  /** The share of that which is left with open wings. */
  readonly float: number
  /** What it stands on, or would land on. */
  readonly ground: number
  /** 1 on its feet, -1 upside down. */
  readonly upright: number
  /** Where it may walk. */
  span: readonly [number, number]
  onStep: (p: V3, force: number) => void
  onLand: (p: V3, speed: number) => void

  step(dt: number, ground: number): void
  leap(v: V3, turns?: Turns): void
  /** Lands on a wall with all feet, folds up for `s` seconds and kicks off again with `out`. */
  brace(wall: Wall, out: V3, s: number, turns?: Turns): void
  readonly bracing: boolean
  /** Has a back that can go over its head. */
  readonly flips: boolean
  /** Air pushing on all of it at once. */
  waft(v: V3): void
  /** A shove. */
  push(v: V3): void
  grab(at: V3): void
  drag(to: V3): void
  drop(v: V3): void
  /** Distance from a point on the screen plane to the skin. Negative is inside. */
  touch(x: number, y: number): number
  move(by: V3): void
  /** Borrows a front paw (0 is the one nearest to you) or a hind one (2) for something else than standing. */
  paw(i: 0 | 1 | 2, to: V3 | null, w?: number): boolean
}
