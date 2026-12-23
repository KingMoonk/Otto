/** Vectors, springs and noise. World axes: x right, y up, z towards the viewer. */

export type V3 = readonly [number, number, number]

/** An orientation: forward, up and right-hand side. */
export interface Frame {
  f: V3
  u: V3
  r: V3
}

export const TAU = Math.PI * 2
export const ZERO: V3 = [0, 0, 0]

export const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const smooth = (t: number) => {
  const x = clamp(t)
  return x * x * (3 - 2 * x)
}
/** 0 before `from`, 1 after `to`. */
export const span = (v: number, from: number, to: number) => clamp((v - from) / (to - from))
/** Up and back down across the window. */
export const bump = (v: number, from: number, to: number) => Math.sin(span(v, from, to) * Math.PI)
/** An angle brought back to -π…π. */
export const wrap = (a: number) => a - TAU * Math.round(a / TAU)
export const frac = (v: number) => v - Math.floor(v)
/** How far to move this step to close `rate` of the gap per second, whatever the step. */
export const ease = (rate: number, dt: number) => 1 - Math.exp(-rate * dt)

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
/** a + b·k */
export const mad = (a: V3, b: V3, k: number): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export const mix = (a: V3, b: V3, t: number): V3 => mad(mul(a, 1 - t), b, t)
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const len = (a: V3) => Math.sqrt(dot(a, a))
export const dist = (a: V3, b: V3) => len(sub(a, b))
export const norm = (a: V3, fallback: V3 = [0, 1, 0]): V3 => {
  const l = len(a)
  return l < 1e-6 ? fallback : mul(a, 1 / l)
}
export const withY = (a: V3, y: number): V3 => [a[0], y, a[2]]
export const finite = (a: V3) => Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2])

/** Rotates `v` around a unit axis. */
export function spin(v: V3, axis: V3, angle: number): V3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const k = dot(axis, v) * (1 - c)
  const x = cross(axis, v)
  return [v[0] * c + x[0] * s + axis[0] * k, v[1] * c + x[1] * s + axis[1] * k, v[2] * c + x[2] * s + axis[2] * k]
}

/** Yaw 0 faces right, π/2 faces you, π faces left. Positive pitch looks up. */
export function frame(yaw: number, pitch = 0, roll = 0): Frame {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  const f: V3 = [cy * cp, sp, sy * cp]
  const r: V3 = [-sy, 0, cy]
  const u = cross(r, f)
  if (!roll) return { f, u, r }
  const [c, s] = [Math.cos(roll), Math.sin(roll)]
  return { f, u: mad(mul(u, c), r, s), r: mad(mul(r, c), u, -s) }
}

/** A frame turned around its own up axis (towards its right-hand side)… */
export function turnFrame(b: Frame, angle: number): Frame {
  const [c, s] = [Math.cos(angle), Math.sin(angle)]
  return { f: mad(mul(b.f, c), b.r, s), u: b.u, r: mad(mul(b.r, c), b.f, -s) }
}
/** …or tipped around its own side axis (nose up). */
export function tipFrame(b: Frame, angle: number): Frame {
  const [c, s] = [Math.cos(angle), Math.sin(angle)]
  return { f: mad(mul(b.f, c), b.u, s), u: mad(mul(b.u, c), b.f, -s), r: b.r }
}

/** A point given in some body part's own coordinates: forward, up, right. */
export const at = (o: V3, b: Frame, f: number, u: number, r = 0): V3 => [
  o[0] + b.f[0] * f + b.u[0] * u + b.r[0] * r,
  o[1] + b.f[1] * f + b.u[1] * u + b.r[1] * r,
  o[2] + b.f[2] * f + b.u[2] * u + b.r[2] * r,
]
/** The same for a direction. */
export const turn = (b: Frame, f: number, u: number, r = 0): V3 => at(ZERO, b, f, u, r)

/** A damped spring, solved implicitly so that no step size can blow it up. */
export class Spring {
  v = 0
  constructor(
    public x = 0,
    readonly hz = 4,
    readonly zeta = 0.85,
  ) {}
  to(goal: number, dt: number, hz = this.hz, zeta = this.zeta): number {
    const w = TAU * hz
    this.v = (this.v + dt * w * w * (goal - this.x)) / (1 + 2 * dt * zeta * w + dt * dt * w * w)
    this.x += this.v * dt
    return this.x
  }
  /** The same for an angle, going the short way round. */
  toAngle(goal: number, dt: number, hz = this.hz, zeta = this.zeta): number {
    return this.to(this.x + wrap(goal - this.x), dt, hz, zeta)
  }
  set(x: number) {
    this.x = x
    this.v = 0
  }
}

/** Smooth, never repeating, roughly -1…1. */
export const drift = (t: number, seed: number) =>
  Math.sin(t * 1.13 + seed * 7.1) * 0.5 + Math.sin(t * 0.71 + seed * 3.7) * 0.32 + Math.sin(t * 2.37 + seed * 11.3) * 0.18

/** A small seeded random source, so that a creature's life can be replayed. */
export class Dice {
  constructor(private s: number) {}
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  range(a: number, b: number) {
    return a + (b - a) * this.next()
  }
  chance(p: number) {
    return this.next() < p
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)]
  }
}
