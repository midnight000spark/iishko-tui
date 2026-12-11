import { metadataId } from "./policy.js"
import type { Price } from "./site.js"

export type ModelEntries = Readonly<Record<string, unknown>>

export interface ModelLimit {
  readonly context: number
  readonly output: number
}

export interface MetadataConfig {
  readonly preferredProviders: readonly string[]
  /** Explicit aliases only; digit/version/size changes are not accepted. */
  readonly aliases: Readonly<Record<string, string>>
  /** Exact gateway IDs only: an override must not leak into another version. */
  readonly limitOverrides: Readonly<Record<string, ModelLimit>>
}

export const DEFAULT_METADATA_CONFIG: MetadataConfig = Object.freeze({
  preferredProviders: Object.freeze([
    "anthropic", "openai", "google", "deepseek", "xai", "zai", "alibaba",
    "moonshotai", "moonshotai-cn", "minimax", "minimax-cn", "nvidia", "mistral",
  ]),
  aliases: Object.freeze({ "gemini-3.8-flash-tiered": "gemini-3.8-flash" }),
  limitOverrides: Object.freeze({
    "glm-5.3-flash": Object.freeze({ context: 1_000_000, output: 131_072 }),
    "qwen4-max": Object.freeze({ context: 1_000_000, output: 262_144 }),
    "qwen3.8-max-0902": Object.freeze({ context: 1_000_000, output: 131_072 }),
  }),
})

interface Match {
  readonly provider: string
  readonly key: string
  readonly entry: Record<string, unknown>
  readonly stage: number
  readonly familyRank: number
  readonly rank: number
}

interface LimitResolution {
  readonly limit?: ModelLimit
  readonly source: "override" | "vendor" | "mode" | "median" | "missing"
  readonly spread: number
}

const FAMILY_VENDORS: Readonly<Record<string, readonly string[]>> = {
  kimi: ["moonshotai", "moonshotai-cn"],
  deepseek: ["deepseek"],
  glm: ["zai"],
  qwen: ["alibaba"],
  claude: ["anthropic"],
  gpt: ["openai"],
  gemini: ["google"],
  grok: ["xai"],
  minimax: ["minimax", "minimax-cn"],
  nemotron: ["nvidia"],
  mistral: ["mistral"],
}

interface CatalogRow {
  readonly provider: string
  readonly key: string
  readonly entry: Record<string, unknown>
}

interface CatalogIndex {
  readonly byExact: ReadonlyMap<string, readonly CatalogRow[]>
  readonly byNorm: ReadonlyMap<string, readonly CatalogRow[]>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validLimit(value: unknown): value is ModelLimit {
  return record(value) && typeof value.context === "number" && typeof value.output === "number"
    && Number.isSafeInteger(value.context) && value.context > 0
    && Number.isSafeInteger(value.output) && value.output > 0
}

function aliasFor(model: string, config: MetadataConfig): string | undefined {
  const normalized = metadataId(model)
  const target = Object.hasOwn(config.aliases, normalized) ? config.aliases[normalized] : undefined
  if (!target) return undefined
  // Never turn a 30B model into an unsized model or drop a release number.
  const digits = (id: string) => metadataId(id).match(/\d+(?:\.\d+)?[a-z]*/g) ?? []
  return JSON.stringify(digits(normalized)) === JSON.stringify(digits(target)) ? target : undefined
}

function familyVendorsFor(model: string, config: MetadataConfig): readonly string[] {
  const base = metadataId(model)
  const hits = Object.entries(FAMILY_VENDORS)
    .map(([family, vendors]) => [base.indexOf(family), vendors] as const)
    .filter(([index]) => index >= 0)
    .sort((a, b) => a[0] - b[0])
  const vendors = hits[0]?.[1] ?? []
  // Respect custom preferredProviders configs (e.g. empty list disables vendor bias).
  return vendors.filter((vendor) => config.preferredProviders.includes(vendor))
}

function buildIndex(catalog: unknown): CatalogIndex {
  const byExact = new Map<string, CatalogRow[]>()
  const byNorm = new Map<string, CatalogRow[]>()
  if (!record(catalog)) return { byExact, byNorm }
  for (const [provider, info] of Object.entries(catalog)) {
    if (!record(info) || !record(info.models)) continue
    for (const [key, entry] of Object.entries(info.models)) {
      if (!record(entry)) continue
      const row: CatalogRow = { provider, key, entry }
      const ids = typeof entry.id === "string" && entry.id !== "" ? [key, entry.id] : [key]
      for (const id of new Set(ids)) {
        const list = byExact.get(id)
        if (list) list.push(row)
        else byExact.set(id, [row])
      }
      for (const norm of new Set(ids.map(metadataId))) {
        const list = byNorm.get(norm)
        if (list) list.push(row)
        else byNorm.set(norm, [row])
      }
    }
  }
  return { byExact, byNorm }
}

function matches(model: string, index: CatalogIndex, config: MetadataConfig): readonly Match[] {
  const normalized = metadataId(model)
  const alias = aliasFor(model, config)
  const aliasNorm = alias ? metadataId(alias) : undefined
  const famVendors = familyVendorsFor(model, config)
  const seen = new Set<string>()
  const found: Match[] = []

  const collect = (rows: readonly CatalogRow[] | undefined, stage: number) => {
    if (!rows) return
    for (const { provider, key, entry } of rows) {
      const pairKey = `${provider}\0${key}`
      if (seen.has(pairKey)) continue
      seen.add(pairKey)
      const famIdx = famVendors.indexOf(provider)
      const prefIdx = config.preferredProviders.indexOf(provider)
      found.push({
        provider,
        key,
        entry,
        stage,
        familyRank: famIdx < 0 ? famVendors.length : famIdx,
        rank: prefIdx < 0 ? config.preferredProviders.length : prefIdx,
      })
    }
  }

  collect(index.byExact.get(model), 0)
  collect(index.byNorm.get(normalized), 1)
  if (aliasNorm !== undefined) collect(index.byNorm.get(aliasNorm), 2)

  return found.sort((a, b) => {
    const aNotFam = a.familyRank < famVendors.length ? 0 : 1
    const bNotFam = b.familyRank < famVendors.length ? 0 : 1
    if (aNotFam !== bNotFam) return aNotFam - bNotFam
    const aNotPref = a.rank < config.preferredProviders.length ? 0 : 1
    const bNotPref = b.rank < config.preferredProviders.length ? 0 : 1
    if (aNotPref !== bNotPref) return aNotPref - bNotPref
    return a.stage - b.stage || a.familyRank - b.familyRank || a.rank - b.rank
      || compare(a.provider, b.provider) || compare(a.key, b.key)
  })
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function spreadOf(limits: readonly ModelLimit[]): number {
  const ratio = (values: readonly number[]) => {
    const min = values.reduce((a, b) => Math.min(a, b), Infinity)
    const max = values.reduce((a, b) => Math.max(a, b), 0)
    return max / min
  }
  return Math.max(ratio(limits.map((limit) => limit.context)), ratio(limits.map((limit) => limit.output)))
}

function secondary(limits: readonly ModelLimit[]): LimitResolution {
  const counts = new Map<string, { limit: ModelLimit; hits: number }>()
  for (const limit of limits) {
    const key = `${limit.context}/${limit.output}`
    counts.set(key, { limit, hits: (counts.get(key)?.hits ?? 0) + 1 })
  }
  const mode = [...counts.values()].sort(
    (a, b) => b.hits - a.hits || a.limit.context - b.limit.context || a.limit.output - b.limit.output,
  )[0]
  const spread = spreadOf(limits)
  if (mode && mode.hits >= 2) return { limit: mode.limit, source: "mode", spread }
  // Медиана берётся как реальная пара (context, output) из одной записи каталога.
  const pairs = [...limits].sort((a, b) => a.context - b.context || a.output - b.output)
  const chosen = pairs[Math.floor((pairs.length - 1) / 2)]!
  return { limit: { context: chosen.context, output: chosen.output }, source: "median", spread }
}

function limits(model: string, rows: readonly Match[], config: MetadataConfig): LimitResolution {
  const fixed = Object.hasOwn(config.limitOverrides, model) ? config.limitOverrides[model] : undefined
  if (validLimit(fixed)) return { limit: fixed, source: "override", spread: 1 }
  const valid = rows.filter((row) => validLimit(row.entry.limit))
  // rows уже отсортированы: каноничный вендор семейства → preferredProviders → stage → provider/key.
  const vendor = valid.find((row) => row.stage < 2 && row.rank < config.preferredProviders.length)
  if (vendor && validLimit(vendor.entry.limit)) return { limit: vendor.entry.limit, source: "vendor", spread: 1 }
  const bestStage = valid.reduce((min, row) => Math.min(min, row.stage), Infinity)
  if (!Number.isFinite(bestStage)) return { source: "missing", spread: 0 }
  const chosen = valid.filter((row) => row.stage === bestStage)
  const aliasedVendor = chosen.find((row) => row.rank < config.preferredProviders.length)
  if (bestStage === 2 && aliasedVendor && validLimit(aliasedVendor.entry.limit)) {
    return { limit: aliasedVendor.entry.limit, source: "vendor", spread: 1 }
  }
  return secondary(chosen.flatMap((row) => validLimit(row.entry.limit) ? [row.entry.limit] : []))
}

const BRANDS: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek", glm: "GLM", gpt: "GPT", kimi: "Kimi", minimax: "MiniMax",
  qwen: "Qwen", nvidia: "NVIDIA", gemini: "Gemini",
}

function readable(model: string): string {
  return (model.split("/").at(-1) ?? model).replace(/[-_]+/g, " ").split(/\s+/)
    .map((word) => Object.hasOwn(BRANDS, word.toLowerCase()) ? BRANDS[word.toLowerCase()]
      : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(" ")
}

function priceNumber(value: string | null): number | undefined {
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!/^\$?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/.test(text)) return undefined
  const number = Number(text.replace(/[$,]/g, ""))
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

function cost(price: Price | undefined): { input: number; output: number } | undefined {
  if (!price || price.perCall !== null) return undefined
  const input = priceNumber(price.input)
  const output = priceNumber(price.output)
  return input === undefined || output === undefined ? undefined : { input, output }
}

function limitWarnings(model: string, resolution: LimitResolution): readonly string[] {
  if (!resolution.limit) return [`${model}: limit.context/output missing from models.dev`]
  return [
    ...(["mode", "median"].includes(resolution.source)
      ? [`${model}: secondary models.dev limit source (${resolution.source})`] : []),
    ...(resolution.spread > 2 ? [`${model}: limit sources spread ${resolution.spread.toFixed(1)}x`] : []),
  ]
}

/** Enrich missing fields only. Does not infer tools, capabilities, or media token costs. */
export function renderModels(
  ids: readonly string[],
  old: ModelEntries,
  catalog: unknown,
  prices?: ReadonlyMap<string, Price>,
  config: MetadataConfig = DEFAULT_METADATA_CONFIG,
): { models: Record<string, unknown>; warnings: readonly string[] } {
  const warnings: string[] = []
  const index = buildIndex(catalog)
  const entries = ids.map((model): [string, unknown] => {
    if (/[{}\u0000-\u001f\u007f-\u009f]/u.test(model)) throw new Error("Недопустимый идентификатор модели.")
    const existing = Object.hasOwn(old, model) ? old[model] : undefined
    if (Object.hasOwn(old, model) && !record(existing)) {
      warnings.push(`${model}: existing non-object metadata preserved unchanged`)
      return [model, structuredClone(existing)]
    }
    const entry: Record<string, unknown> = record(existing) ? structuredClone(existing) : {}
    const rows = matches(model, index, config)
    if (!Object.hasOwn(entry, "name")) {
      const name = rows[0]?.entry.name
      entry.name = typeof name === "string" && name.trim() && name.length <= 512
        && !/[{}\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name) ? name : readable(model)
    }
    if (!Object.hasOwn(entry, "limit")) {
      const resolution = limits(model, rows, config)
      if (resolution.limit) entry.limit = { context: resolution.limit.context, output: resolution.limit.output }
      warnings.push(...limitWarnings(model, resolution))
    }
    if (!Object.hasOwn(entry, "cost")) {
      const fresh = cost(prices?.get(model))
      if (fresh) entry.cost = fresh
    }
    return [model, entry]
  })
  return { models: Object.fromEntries(entries), warnings }
}
