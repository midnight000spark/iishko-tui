/**
 * Разбор публичных документов reformboss.com. Только чистые функции: ни сети,
 * ни состояния. Ошибка формы — `SiteError("shape")`.
 */

import {
  RANKS,
  RANK_LABELS,
  SITE_STATES,
  type MeasuredModel,
  type ModelKind,
  type ParsedStatus,
  type Price,
  type Rank,
  type RankMap,
} from "./site.js"

export class SiteError extends Error {
  constructor(
    readonly code: "shape" | "http" | "network",
    message: string,
  ) {
    super(message)
    this.name = "SiteError"
  }
}

const MAX_MODELS = 10_000
const MAX_DISPLAY_LENGTH = 512
const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024
const UNSAFE_DISPLAY = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g

/** IDs are validated, never sanitized: changing an ID changes model identity. */
function modelId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= 256 &&
    !/[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f<>{}"'\\]/u.test(value)
    ? value
    : undefined
}

/** Разбирает `/api/status.json`. Бросает `SiteError("shape")` только на структурный мусор. */
export function parseStatus(raw: unknown): ParsedStatus {
  if (!isRecord(raw)) throw new SiteError("shape", "ответ сайта — не объект")
  const updated = nonnegative(raw["updated"])
  if (updated === undefined) throw new SiteError("shape", "в ответе нет времени обновления")
  const list = raw["models"]
  if (!Array.isArray(list)) throw new SiteError("shape", "в ответе нет списка моделей")
  const remaining = raw["unmeasured"]
  if (!Array.isArray(remaining)) throw new SiteError("shape", "в ответе нет списка unmeasured")
  if (list.length + remaining.length > MAX_MODELS) throw new SiteError("shape", "слишком много моделей")
  const models = list.map(parseModel)
  const unmeasured = remaining.map((value) => {
    const id = modelId(value)
    if (id === undefined) throw new SiteError("shape", "неверный id в unmeasured")
    return id
  })
  const ids = [...models.map((model) => model.id), ...unmeasured]
  if (new Set(ids).size !== ids.length) throw new SiteError("shape", "повторяющиеся id моделей")
  const uptime = isRecord(raw["uptime"]) ? raw["uptime"] : undefined

  return {
    updated,
    overall: text(raw["overall"]) ?? "неизвестно",
    uptime: {
      h1: percentage(uptime?.["h1"]),
      d24: percentage(uptime?.["d24"]),
    },
    medianLatencyMs: nonnegative(raw["median_latency_ms"]) ?? null,
    models,
    unmeasured,
  }
}

/** Разбирает `/api/pricing`: `model_name` → `enable_groups` ∩ t1..t4. */
export function parseRanksJson(raw: unknown): RankMap {
  const ranks: Map<string, readonly Rank[]> = new Map()
  if (!isRecord(raw) || !Array.isArray(raw["data"])) throw new SiteError("shape", "неверная форма рангов API")
  if (raw["data"].length > MAX_MODELS) throw new SiteError("shape", "слишком много рангов")
  for (const entry of raw["data"]) {
    if (!isRecord(entry)) continue
    const id = modelId(entry["model_name"])
    if (id === undefined) continue
    const groups = entry["enable_groups"]
    if (!Array.isArray(groups) || !groups.every((group) => typeof group === "string")) continue
    const found = RANKS.filter((rank) => groups.includes(rank))
    if (ranks.has(id)) throw new SiteError("shape", "повторяющиеся id рангов API")
    ranks.set(id, found)
  }
  return ranks
}

const VOID_HTML_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
])

interface HtmlCell {
  readonly code: string[]
  readonly plain: string[]
  readonly all: string[]
}

/** Разбирает серверную таблицу `/pricing`: последняя ячейка строки — ранги. */
export function parseRanksHtml(html: string): RankMap {
  if (html.length > MAX_DOCUMENT_BYTES) throw new SiteError("shape", "слишком большой каталог рангов")
  const tables = parseHtmlTables(html)
  const isPricingTable = (rows: readonly (readonly HtmlCell[])[]) =>
    rows.slice(0, 3).some((row) => row[0] !== undefined && cellModelName(row[0]) === "Модель")
  const headerTables = tables.filter(isPricingTable)
  const hasHeader = headerTables.length > 0
  const targetTables = hasHeader ? headerTables : tables

  const ranks: Map<string, readonly Rank[]> = new Map()
  for (const rows of targetTables) {
    for (const row of rows) {
      if (row.length < 2) continue
      const first = row[0]
      if (first === undefined) continue
      const rawId = cellModelName(first)
      const id = modelId(rawId)
      if (id === undefined || id === "Модель") continue
      const last = row[row.length - 1]?.all.join(" ") ?? ""
      const found = RANKS.filter((rank) => last.includes(RANK_LABELS[rank]))
      // В режиме без заголовка «Модель» требуем правдоподобную строку таблицы тарифов.
      if (!hasHeader && row.length !== 6 && found.length === 0) continue
      if (ranks.has(id)) throw new SiteError("shape", "повторяющиеся id рангов сайта")
      if (ranks.size >= MAX_MODELS) throw new SiteError("shape", "слишком много рангов")
      ranks.set(id, found)
    }
  }
  return ranks
}

function cellModelName(cell: HtmlCell): string | undefined {
  return cell.code[0] ?? cell.plain[0] ?? cell.all[0]
}

/** Zero-dependency HTML5-токенизатор таблиц: кавычки в атрибутах, незакрытые теги, `<code>` и бейджи. */
function parseHtmlTables(html: string): HtmlCell[][][] {
  const tables: HtmlCell[][][] = []
  const stack: HtmlCell[][][] = []
  let row: HtmlCell[] | undefined
  let cell: HtmlCell | undefined
  let buf = ""
  let codeDepth = 0
  let badgeDepth = 0

  const flush = () => {
    if (cell === undefined || buf === "") return
    const text = decode(buf).trim()
    buf = ""
    if (text === "") return
    cell.all.push(text)
    if (codeDepth > 0) cell.code.push(text)
    else if (badgeDepth === 0) cell.plain.push(text)
  }
  const closeCell = () => {
    if (cell === undefined) return
    flush()
    row?.push(cell)
    cell = undefined
    codeDepth = 0
    badgeDepth = 0
  }
  const closeRow = () => {
    closeCell()
    if (row === undefined) return
    stack[stack.length - 1]?.push(row)
    row = undefined
  }
  const closeTable = () => {
    closeRow()
    const popped = stack.pop()
    if (popped !== undefined) tables.push(popped)
  }

  let i = 0
  const len = html.length
  while (i < len) {
    const lt = html.indexOf("<", i)
    if (lt === -1) {
      if (cell !== undefined) buf += html.slice(i)
      break
    }
    if (lt > i && cell !== undefined) buf += html.slice(i, lt)
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4)
      i = end === -1 ? len : end + 3
      continue
    }
    const end = findTagEnd(html, lt + 1)
    if (end === -1) break
    const rawTag = html.slice(lt + 1, end).trim()
    i = end + 1
    if (rawTag === "" || rawTag.startsWith("!") || rawTag.startsWith("?")) continue

    const closing = rawTag.startsWith("/")
    const body = closing ? rawTag.slice(1).trim() : rawTag
    const selfClosing = !closing && body.endsWith("/")
    const clean = selfClosing ? body.slice(0, -1).trim() : body
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(clean)
    if (!nameMatch) continue
    const tag = nameMatch[1]!.toLowerCase()
    const attrText = clean.slice(nameMatch[0].length)

    if (!closing && (tag === "script" || tag === "style")) {
      const closeRe = new RegExp(`</${tag}\\b[^>]*>`, "gi")
      closeRe.lastIndex = i
      const m = closeRe.exec(html)
      i = m ? closeRe.lastIndex : len
      continue
    }

    if (!closing) {
      if (tag === "table") {
        stack.push([])
      } else if (tag === "tr") {
        if (stack.length === 0) stack.push([])
        closeRow()
        row = []
      } else if (tag === "td" || tag === "th") {
        if (row === undefined) {
          if (stack.length === 0) stack.push([])
          row = []
        }
        closeCell()
        cell = { code: [], plain: [], all: [] }
        buf = ""
      } else if (cell !== undefined && !selfClosing && !VOID_HTML_TAGS.has(tag)) {
        flush()
        if (tag === "code") codeDepth += 1
        else if (badgeDepth > 0) badgeDepth += 1
        else if (hasBadgeClass(attrText)) badgeDepth = 1
      }
    } else {
      if (tag === "td" || tag === "th") closeCell()
      else if (tag === "tr") closeRow()
      else if (tag === "table") closeTable()
      else if (cell !== undefined && !VOID_HTML_TAGS.has(tag)) {
        flush()
        if (tag === "code") {
          if (codeDepth > 0) codeDepth -= 1
        } else if (badgeDepth > 0) {
          badgeDepth -= 1
        }
      }
    }
  }
  while (stack.length > 0) closeTable()
  return tables
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i]!
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ">") {
      return i
    }
  }
  return -1
}

function hasBadgeClass(attrs: string): boolean {
  const match = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs)
  const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? ""
  return value.toLowerCase().split(/\s+/).includes("badge")
}

function parseModel(raw: unknown): MeasuredModel {
  if (!isRecord(raw)) throw new SiteError("shape", "неверная строка модели")
  const id = modelId(raw["id"])
  if (id === undefined) throw new SiteError("shape", "неверный id модели")
  const state = raw["state"]
  return {
    id,
    lab: text(raw["lab"]) ?? "—",
    kind: kindOf(raw["kind"]),
    state: SITE_STATES.find((known) => known === state) ?? "unknown",
    checkedAt: nonnegative(raw["checked_at"]) ?? null,
    latencyMs: nonnegative(raw["latency_ms"]) ?? null,
    uptime1h: percentage(raw["uptime_1h"]),
    uptime24h: percentage(raw["uptime_24h"]),
    probes1h: probes(raw["probes_1h"]),
    bars: typeof raw["bars"] === "string" && raw["bars"].length <= 24 && !/[^uds-]/.test(raw["bars"]) ? raw["bars"] : "",
    price: parsePrice(raw["price"]),
  }
}

function parsePrice(raw: unknown): Price {
  if (!isRecord(raw)) return { input: null, output: null, perCall: null }
  return {
    input: text(raw["input"]) ?? null,
    output: text(raw["output"]) ?? null,
    perCall: text(raw["per_call"]) ?? null,
  }
}

function kindOf(value: unknown): ModelKind {
  return value === "chat" || value === "image" || value === "video" ? value : "other"
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
}

function decode(value: string): string {
  return value.replace(/&(?:([a-zA-Z]+)|#(\d+)|#x([0-9a-fA-F]+));/g, (raw, name?: string, dec?: string, hex?: string) => {
    if (name !== undefined) return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name]! : raw
    const code = dec !== undefined ? Number.parseInt(dec, 10) : hex !== undefined ? Number.parseInt(hex, 16) : -1
    if (code >= 0x20 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
      return code === 0xa0 ? " " : String.fromCodePoint(code)
    }
    return raw
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const safe = value.replace(UNSAFE_DISPLAY, "").slice(0, MAX_DISPLAY_LENGTH)
  return safe === "" ? undefined : safe
}

function nonnegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function percentage(value: unknown): number | null {
  const number = nonnegative(value)
  return number !== undefined && number <= 100 ? number : null
}

function probes(value: unknown): number | null {
  const number = nonnegative(value)
  return number !== undefined && Number.isSafeInteger(number) ? number : null
}
