import type { Reactivity } from './query'

/* Typed locally so consumers on an ES2020 lib (the Vue/Vite baseline) can
 * compile this source; the runtime features are baseline-available. */
declare class WeakRef<T extends object> {
  constructor(target: T)
  deref(): T | undefined
}
declare class FinalizationRegistry<T> {
  constructor(cleanup: (heldValue: T) => void)
  register(target: object, heldValue: T): void
}

export interface RequestedField {
  field: string
  /** The honest empty when requested but absent: [] / null / remove-stale-only. */
  empty: 'array' | 'null' | 'clear'
}

/** A declared entity: the component name and its key fields. */
export interface EntityFact {
  name: string
  key: readonly string[]
}

interface QueryEntry {
  data: unknown
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function recordId(fact: EntityFact, source: Record<string, unknown>): string | null {
  const parts: string[] = []
  for (const field of fact.key) {
    const value = source[field]
    if (typeof value !== 'string' && typeof value !== 'number') return null
    parts.push(String(value))
  }
  return `${fact.name}:${parts.join('|')}`
}

/* requested: fields the request explicitly asked to expand — absent on the
 * wire means EMPTY there. Arrays materialize as [], nullables as null (the
 * expanded types promise presence), fields with no representable empty just
 * lose their stale value. */
function applyRequested(
  target: Record<string, unknown>,
  incoming: Record<string, unknown>,
  requested?: readonly RequestedField[]
): void {
  if (!requested) return
  for (const { field, empty } of requested) {
    if (field in incoming) continue
    if (empty === 'array') target[field] = []
    else if (empty === 'null') target[field] = null
    else delete target[field]
  }
}

export interface RecordResultOptions {
  entity?: EntityFact
  requested?: readonly RequestedField[]
}

/**
 * The entity cache of one framework binding: every query client created
 * through that binding shares it. Records and query entries are made
 * reactive by the binding's {@link Reactivity}.
 */
export function createStore(reactivity: Reactivity) {
  const queries = reactivity.reactive(new Map<string, QueryEntry>())

  /* Records are owned by the queries that hold them: cached results reference
   * the shared reactive record objects directly, so a record lives exactly as
   * long as something in the cache can display it. This lookup only exists so
   * an incoming response can find the record to merge into — it must never
   * keep one alive, hence WeakRef + FinalizationRegistry cleanup. */
  const records = new Map<string, WeakRef<Record<string, unknown>>>()
  const reclaimed =
    typeof FinalizationRegistry !== 'undefined'
      ? new FinalizationRegistry((id: string) => {
          if (records.get(id)?.deref() === undefined) records.delete(id)
        })
      : null

  function upsertRecord(
    fact: EntityFact,
    object: Record<string, unknown>,
    requested?: readonly RequestedField[]
  ): Record<string, unknown> {
    const id = recordId(fact, object)
    if (id === null) {
      const orphan = reactivity.reactive({ ...object }) as Record<string, unknown>
      applyRequested(orphan, object, requested)
      return orphan
    }
    const existing = records.get(id)?.deref()
    if (existing) {
      Object.assign(existing, object)
      applyRequested(existing, object, requested)
      return existing
    }
    const created = reactivity.reactive({ ...object }) as Record<string, unknown>
    applyRequested(created, object, requested)
    records.set(id, new WeakRef(created))
    reclaimed?.register(created, id)
    return created
  }

  /**
   * Stores a query result. When the operation's declared entity is supplied,
   * rows normalize into shared reactive records (the same record read through
   * different queries is one live object). Everything else is stored verbatim
   * under the key.
   */
  function recordResult(key: string, result: unknown, options?: RecordResultOptions): void {
    const fact = options?.entity
    const requested = options?.requested
    let data: unknown = result
    if (fact && Array.isArray(result) && result.every(isPlainObject)) {
      data = result.map((row) => upsertRecord(fact, row, requested))
    } else if (fact && isPlainObject(result)) {
      data = upsertRecord(fact, result, requested)
    } else if (requested) {
      if (Array.isArray(result)) {
        for (const row of result) if (isPlainObject(row)) applyRequested(row, row, requested)
      } else if (isPlainObject(result)) {
        applyRequested(result, result, requested)
      }
    }
    queries.set(key, { data })
  }

  /** Reads a stored result. Entity results are live shared records. */
  function readResult<T>(key: string): T | undefined {
    return queries.get(key)?.data as T | undefined
  }

  /** Merge-upserts a mutation response into its declared entity record, updating every query referencing it. */
  function writeEntity(result: unknown, fact?: EntityFact): void {
    if (!fact) return
    if (Array.isArray(result)) {
      for (const row of result) if (isPlainObject(row)) upsertRecord(fact, row)
      return
    }
    if (isPlainObject(result)) upsertRecord(fact, result)
  }

  /** Finds the live record whose key fields match `source` (e.g. an init's path params). */
  function findRecord(
    fact: EntityFact,
    source: Record<string, unknown>
  ): Record<string, unknown> | undefined {
    const id = recordId(fact, source)
    return id === null ? undefined : records.get(id)?.deref()
  }

  /** Removes a record from every cached list; returns a rollback that reinserts it. */
  function detachRecord(record: object): () => void {
    const undos: (() => void)[] = []
    for (const entry of queries.values()) {
      const data = entry.data
      if (!Array.isArray(data)) continue
      const index = data.indexOf(record)
      if (index === -1) continue
      data.splice(index, 1)
      undos.push(() => data.splice(index, 0, record))
    }
    return () => {
      for (const undo of undos) undo()
    }
  }

  /** Devtools helper: detaches the record with this id from every cached list. */
  function detachRecordById(id: string): void {
    const record = records.get(id)?.deref()
    if (record) detachRecord(record)
  }

  function dropQuery(key: string): void {
    queries.delete(key)
  }

  function hasQuery(key: string): boolean {
    return queries.has(key)
  }

  const clearHooks = new Set<() => void>()

  /** Registers extra cleanup run by {@link clearStore} (e.g. a persisted namespace). */
  function onStoreClear(fn: () => void): () => void {
    clearHooks.add(fn)
    return () => clearHooks.delete(fn)
  }

  /** Full cache reset: drops every stored query, the record lookup, and any persisted namespace. */
  function clearStore(): void {
    queries.clear()
    records.clear()
    for (const fn of clearHooks) fn()
  }

  function inspectStore() {
    const entities: { id: string; entity: Record<string, unknown> }[] = []
    for (const [id, ref] of records) {
      const entity = ref.deref()
      if (entity) entities.push({ id, entity })
    }
    return {
      entities,
      queries: [...queries.entries()].map(([key, entry]) => ({ key, data: entry.data }))
    }
  }

  return {
    recordResult,
    readResult,
    writeEntity,
    findRecord,
    detachRecord,
    detachRecordById,
    dropQuery,
    hasQuery,
    onStoreClear,
    clearStore,
    inspectStore
  }
}

export type Store = ReturnType<typeof createStore>
