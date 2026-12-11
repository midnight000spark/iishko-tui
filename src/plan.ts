/** Типы сводки обновления в памяти для подтверждения записи. Файлы Python не используются. */

export interface RemovedGroups {
  readonly failed: readonly string[]
  readonly unlisted: readonly string[]
  readonly forced: readonly string[]
}

export interface PlanEvidence {
  readonly source: string
  readonly mode: "add" | "full"
  readonly rank: string | null
  readonly provider: string | null
  readonly pruneUnlisted: boolean
}

export interface Plan {
  readonly models: readonly string[]
  readonly add: readonly string[]
  readonly remove: readonly string[]
  readonly keptUncertain: readonly string[]
  /** up и политика проходят, но ранга нет в данных сайта. */
  readonly rankUnknown: readonly string[]
  readonly removed: RemovedGroups
  readonly evidence?: PlanEvidence
}