/** Where an animal looks: eyes first, then the head, then everything the face does. */
import type { Eyes, Intent } from "./body"
import { clamp, type Frame, frame, lerp, Spring, sub, type V3, wrap } from "./math"

export interface GazeSpec {
  hz: number
  /** Furthest the head turns from the body. */
  yaw: number
  /** Looks around in quick jerks, like a bird. */
  snap?: boolean
}

export class Gaze {
  readonly yaw: Spring
  readonly pitch = new Spring(0, 3, 0.9)
  readonly roll = new Spring(0, 2.6, 0.7)
  private readonly eyeYaw = new Spring(0, 11, 0.9)
  private readonly eyePitch = new Spring(0, 11, 0.9)
  private readonly lids = new Spring(1, 7, 1)
  readonly jaw = new Spring(0, 6, 0.8)
  readonly puff = new Spring(0, 3.4, 0.6)
  readonly tongue = new Spring(0, 9, 0.8)
  private look = { yaw: 0, pitch: 0 }

  constructor(
    readonly spec: GazeSpec,
    yaw: number,
  ) {
    this.yaw = new Spring(yaw, 3, 0.9)
  }

  get eyes(): Eyes {
    return { yaw: this.eyeYaw.x, pitch: this.eyePitch.x, lids: clamp(this.lids.x) }
  }

  /** `from` is the direction the body faces, `at` is where the head is, `roll` is how far the body has rolled over. */
  step(dt: number, w: Intent, from: number, at: V3, roll: number): Frame {
    const s = this.spec
    let [yaw, pitch] = [from, -0.08]
    if (w.gaze) {
      const g = sub(w.gaze, at)
      yaw = Math.atan2(g[2], g[0])
      pitch = Math.atan2(g[1], Math.hypot(g[0], g[2]))
    }
    const side = clamp(wrap(yaw - from), -s.yaw, s.yaw)
    pitch = clamp(pitch, -1.15, 0.95)
    if (!s.snap || Math.abs(side - this.look.yaw) > 0.22 || Math.abs(pitch - this.look.pitch) > 0.2) this.look = { yaw: side, pitch }
    const hz = s.hz * lerp(0.6, 1.35, w.tense)
    // The head turns against the body, so it follows the body itself without delay.
    this.yaw.x = from + clamp(wrap(this.yaw.x - from), -s.yaw - 0.1, s.yaw + 0.1)
    this.yaw.to(from + this.look.yaw, dt, hz)
    this.pitch.to(this.look.pitch, dt, hz)
    this.roll.to(w.tilt, dt)
    this.eyeYaw.to(clamp(wrap(yaw - this.yaw.x), -0.6, 0.6), dt)
    this.eyePitch.to(clamp(pitch - this.pitch.x, -0.45, 0.45), dt)
    this.lids.to(w.lids, dt, w.lids < this.lids.x ? 9 : 5)
    this.jaw.to(Math.max(w.jaw, w.tongue * 0.35), dt)
    this.puff.to(w.puff, dt)
    this.tongue.to(w.tongue, dt)
    return frame(this.yaw.x, this.pitch.x, this.roll.x + roll)
  }
}
