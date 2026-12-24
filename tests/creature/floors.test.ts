import { describe, expect, it } from "vitest"
import { animals, H, send, wake, watch } from "./rooms"

describe("dividers that lie flat", { timeout: 60_000 }, () => {
  it.each(animals)("%s gets down through a divider that lies flat, and up again", (id) => {
    const m = wake(id, 600, 222)
    send(m, 2, 470)
    const down = watch(m, 40, () => m.body.at[1] < H.at - 20 && m.body.state === "walk")
    expect(m.body.at[1]).toBeLessThan(H.at)
    expect(down).toMatchObject({ slips: 0, by: id })

    const n = wake(id, 600, 3)
    send(n, 3, 480)
    const up = watch(n, 40, () => n.body.at[1] > H.at && n.body.state === "walk")
    expect(n.body.at[1]).toBeGreaterThan(H.at)
    expect(up).toMatchObject({ slips: 0, by: id })
  })
})
