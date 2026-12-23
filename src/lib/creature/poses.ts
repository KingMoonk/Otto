/** Postures for animals on four legs. Everyone else starts from these too. */
import { type Pose, STAND } from "./body"

const pose = (p: Partial<Pose>): Pose => ({ ...STAND, ...p })

export const POSES = {
  stand: STAND,
  /** Bottom on the ground, front legs straight. */
  sit: pose({ hips: 0.12, chest: 1.06, arch: 0.3, stretch: 0.78, hindF: 0.5, hindR: 0.14, foreF: -0.04, flat: 1, neck: 0.05 }),
  /** Like a sphinx. */
  lie: pose({ hips: 0.06, chest: 0.12, arch: 0.08, hindF: 0.42, hindR: 0.2, foreF: 0.42, foreR: 0.05, flat: 1, neck: 0.2 }),
  /** Asleep in a ball. */
  curl: pose({ hips: 0.03, chest: 0, arch: 0.08, bend: 2.5, stretch: 0.72, hindF: 0.55, hindR: -0.1, foreF: 0.2, foreR: -0.1, flat: 1, neck: -0.85 }),
  /** Low and ready. */
  crouch: pose({ hips: 0.62, chest: 0.4, arch: 0.06, foreF: 0.1, neck: -0.45 }),
  /** Come and play. */
  bow: pose({ hips: 1.05, chest: 0.16, arch: -0.24, foreF: 0.52, neck: 0.42 }),
  /** Tall, for a better look. */
  rear: pose({ hips: 0.72, chest: 1, rear: 1, hindF: 0.18, flat: 0.7, neck: -0.5 }),
  /** Belly up. */
  back: pose({ hips: 0, chest: 0, roll: Math.PI, arch: 0.14, neck: 0.1 }),
  /** Ears back and small. */
  cower: pose({ hips: 0.4, chest: 0.3, arch: 0.2, neck: -0.6 }),
} satisfies Record<string, Pose>
