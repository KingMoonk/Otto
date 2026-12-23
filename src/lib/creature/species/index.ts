import type { Body } from "../body"
import type { Coat, Model } from "../model"
import { axolotl } from "./axolotl"
import { bunny } from "./bunny"
import { cat } from "./cat"
import { dragon } from "./dragon"
import { fox } from "./fox"
import { frog } from "./frog"
import { lizard } from "./lizard"
import { octopus } from "./octopus"
import { owl } from "./owl"
import { panda } from "./panda"
import { penguin } from "./penguin"
import { snake } from "./snake"
import { spider } from "./spider"
import { trex } from "./trex"
import { wolf } from "./wolf"

export interface Species {
  id: string
  /** What people pick from, and what this one is called. */
  kind: string
  name: string
  /** Theme colour for the whole app. */
  accent: string
  /** Screen pixels per unit. */
  size: number
  coats: readonly Coat[]
  make(x: number, yaw: number): Body
  draw(m: Model, b: Body, s: { wide: number }): void
}

export const SPECIES: readonly Species[] = [lizard, owl, wolf, fox, cat, trex, dragon, snake, spider, frog, octopus, axolotl, penguin, panda, bunny]
export const speciesOf = (id: string): Species => SPECIES.find((s) => s.id === id) ?? SPECIES[0]
