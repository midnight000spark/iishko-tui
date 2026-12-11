import { describe, expect, test } from "bun:test"
import { catalogAccounts, readPriority, readStore } from "./accounts.js"

describe("readPriority", () => {
  test("по умолчанию приоритет сайта", () => {
    expect(readPriority(undefined)).toBe("site")
    expect(readPriority({ catalog: {} })).toBe("site")
    expect(readPriority({ catalog: { priority: "conservative" } })).toBe("conservative")
    expect(readPriority({ catalog: { priority: "другое" } })).toBe("site")
  })
})

describe("local account preferences", () => {
  test("migrates old storage without inventing active account", () => {
    expect(readStore({ ranks: { alpha: "t1", beta: null, invalid: "t9" }, priority: "conservative" }))
      .toEqual({ ranks: { alpha: "t1", beta: null }, priority: "conservative" })
    expect(readStore({ activeAccount: "alpha", ranks: [], priority: "invalid" }))
      .toEqual({ ranks: {}, priority: "site", activeAccount: "alpha" })
  })

  test("catalog routing comes only from discovered local accounts", () => {
    expect(catalogAccounts([{ providerID: "custom", label: "Local", path: "/config.json", models: { one: {} } }]))
      .toEqual([{ id: "custom", providerID: "custom", label: "Local", rank: null }])
    expect(catalogAccounts([])).toEqual([])
  })

  test("malformed persisted preferences do not invent an account or rank", () => {
    for (const value of [undefined, null, [], "invalid", 7]) {
      expect(readStore(value)).toEqual({ ranks: {}, priority: "site" })
    }
    expect(readStore({ activeAccount: "", ranks: { alpha: "t3", beta: 3, gamma: false } }, "conservative"))
      .toEqual({ ranks: { alpha: "t3" }, priority: "conservative" })
  })
})
