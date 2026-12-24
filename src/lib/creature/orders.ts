/** Turns what the agent or `/spider` asks for into something any animal can do its own way. */
import type { SpiderActionStep } from "../../../shared/types"

export type OrderKind = "flip" | "hop" | "groom" | "sleep" | "wake" | "cheer" | "fright" | "curious" | "yawn" | "proud" | "type" | "own" | "travel" | "read" | "breach"

export interface Order {
  kind: OrderKind
  /** Seconds, for those that take as long as you like. */
  s?: number
}

const PLAIN: Partial<Record<SpiderActionStep["action"], OrderKind>> = {
  backflip: "flip",
  tuck_roll: "flip",
  hop: "hop",
  groom: "groom",
  sleep: "sleep",
  wake: "wake",
  spawn_desk: "type",
  inspect_text: "read",
  jetpack: "travel",
  web_swing: "travel",
  climb_wall: "travel",
  ceiling_prowl: "travel",
  move_to: "travel",
  breach_divider: "breach",
  probe_outer_wall: "breach",
}
const FEELINGS: Record<NonNullable<SpiderActionStep["emotion"]>, OrderKind> = {
  happy: "cheer",
  startled: "fright",
  curious: "curious",
  sleepy: "yawn",
  smug: "proud",
  focused: "type",
  normal: "curious",
}

/** Lasers and webs belong to the spider. Everyone else answers with what they are known for. */
export function ordersOf(steps: readonly SpiderActionStep[]): Order[] {
  return steps.slice(0, 8).map((s) => ({
    kind: s.action === "express" ? FEELINGS[s.emotion ?? "happy"] : (PLAIN[s.action] ?? "own"),
    s: s.durationMs ? Math.min(6, Math.max(0.6, s.durationMs / 1000)) : undefined,
  }))
}
