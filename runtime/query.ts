import type { SchemaObject } from './validate'
import {
  computed,
  reactive,
  shallowReactive,
  ref,
  shallowRef,
  toValue,
  unref,
  watch,
  onScopeDispose,
  getCurrentInstance,
  type ComputedRef,
  type MaybeRef,
  type MaybeRefOrGetter,
  type Ref
} from 'vue'
import type { AnyMeta, Client, ErrorOf as ClientErrorOf, MetaBase, MetaOf as ClientMetaOf, NimError, OpsFor, PathsBase, Method, RequestOptions, ResolvedResponseOf, ResponseOf as ClientResponseOf } from './client'
import { recordResult, readResult, writeEntity, dropQuery, hasQuery, findRecord, detachRecord, onStoreClear, type EntityFact, type RequestedField } from './store'

declare const process: { env: { NODE_ENV?: string } }

type RawResult = { data: unknown; error: NimError | null; meta: AnyMeta | null }

/**
 * Sentinel an init getter returns when its inputs are not ready.
 * The query idles (status stays `pending`, nothing is fetched) until the
 * getter resolves to a real init; `refetch` is a no-op while skipped.
 *
 * ```ts
 * useQuery('get', '/organization/{id}', (skip) =>
 *   owner.value ? { path: { id: owner.value } } : skip
 * )
 * ```
 */
export const skip = Symbol('nimquery.skip') as unknown as Skip

declare const skipBrand: unique symbol
/* A branded interface, not `typeof skip`: a unique symbol type in inferred
 * consumer types breaks their declaration emit (TS2527). */
export interface Skip {
  readonly [skipBrand]: never
}

type Init<O> = Omit<O, 'responses' | 'payload' | 'variants' | 'expands'> & RequestOptions
type ResponseOf<O> = ClientResponseOf<O>
type MetaOf<O> = ClientMetaOf<O>
type ErrorOf<O> = ClientErrorOf<O>
type QueryData<T> = T extends readonly unknown[] ? T : T | undefined
type InitInput<O> = MaybeRef<Init<O> | Skip> | ((skip: Skip) => Init<O> | Skip)
/* Literal variant/expansion resolution: reactive inits (getters/refs) match
 * the FIRST overload, whose result is the full declared union — they cannot
 * carry literal types, and narrowing silently to one variant member would
 * lie. Plain object inits fall through to the const-I overload, where their
 * literals resolve variants/expansions statically. The overload order
 * matters: an arrow must never FAIL an overload (a context-sensitive
 * argument's type gets fixed during failed inference and stays widened). */
/* const-inferred inits are DEEP READONLY (readonly props, readonly tuples);
 * the constraint must admit them or I never infers and every literal call
 * silently falls back to the unresolved response. */
type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer E)[]
    ? readonly DeepReadonly<E>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T
type LiteralInit<O> = DeepReadonly<Init<O>> | Skip | undefined
type PlainInitOf<I> = I extends (...args: never[]) => unknown
  ? never
  : I extends Ref<unknown>
    ? never
    : I extends Skip
      ? never
      : I
/* Reactive inits are checked against a WIDENED init shape: literal-union
 * array elements relax to their base primitive because an array literal
 * inside a getter's return widens (contextual typing does not reach it) —
 * `with: ['organization']` types as string[] and would fail the exact enum.
 * Object keys and structure stay strict; the runtime dev-warning covers
 * undeclared param VALUES. */
type WidenLiterals<T> = T extends string
  ? string
  : T extends number
    ? number
    : T extends boolean
      ? boolean
      : T
type WideValue<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends Date | Blob
    ? T
    : T extends readonly (infer E)[]
      ? readonly WideValue<E>[]
      : T extends object
        ? { [K in keyof T]: WideValue<T[K]> }
        : WidenLiterals<T>
type ReactiveInit<O> = ((skip: Skip) => WideValue<Init<O>> | Skip) | Ref<WideValue<Init<O>> | Skip>
/* `I & DeepReadonly<Init<O>>` rather than `I | Init<O>`: the intersection
 * makes the argument the ONLY inference candidate for I (a union member the
 * argument also matches can silently swallow the inference, shape-dependent)
 * while the concrete half keeps excess-property checking on fresh literals.
 * The tuple must NOT be conditional on the generics — a conditional rest
 * tuple defers past inference and I widens to its constraint. Requiredness
 * rides inside the init type (undefined only when the op needs no init) and
 * the no-init arity is its own overload. */
type LiteralInitArg<O, I> =
  | (I & DeepReadonly<Init<O>>)
  | ({} extends Init<O> ? undefined : never)
  | Skip
/** Paths whose op needs no init (no required path/query/body). */
type OptionalInitKey<P extends PathsBase, M extends Method> = {
  [K in keyof OpsFor<P, M>]: {} extends Init<OpsFor<P, M>[K]> ? K : never
}[keyof OpsFor<P, M>]
type MutateArgs<O> = {} extends Init<O> ? [init?: Init<O>, meta?: MutationMeta] : [init: Init<O>, meta?: MutationMeta]

export interface InfiniteQueryOptions<M> extends QueryOptions {
  /**
   * Reads the continuation from a page's meta (typed to this operation's
   * generated envelope). Return the next-page link, or null when done.
   */
  continuation: (meta: M & MetaBase) => string | null | undefined
}

export interface WindowedQueryOptions<M> extends QueryOptions {
  /**
   * The item-index window the view currently needs (end exclusive). Blocks
   * covering the range are fetched; everything else stays skeleton.
   */
  range: MaybeRefOrGetter<{ start: number; end: number }>
  /** Rows fetched per block request. */
  blockSize?: number
  /**
   * Builds the paging query params for one block — the consumer supplies the
   * API's pagination vocabulary (e.g. page/limit, offset/count).
   */
  block: (index: number, size: number) => Record<string, unknown>
  /**
   * Throttle for block fetching while the range is moving: fetch on the
   * leading edge, then once more after the range settles.
   */
  debounce?: number
  /**
   * Reads the dataset total from a block's meta (typed to this operation's
   * generated envelope). The total sizes the rows array.
   */
  total: (meta: M & MetaBase) => number | null | undefined
}

export interface WindowedQueryResult<T, E = unknown> {
  /** Sparse dataset-sized array: loaded rows in place, undefined elsewhere. */
  rows: ComputedRef<(T extends readonly (infer El)[] ? El | undefined : never)[]>
  total: ComputedRef<number | undefined>
  isPlaceholder: ComputedRef<boolean>
  error: ComputedRef<NimError<E> | null>
  status: ComputedRef<QueryStatus>
  fetchStatus: ComputedRef<FetchStatus>
  isFetching: ComputedRef<boolean>
  isLoading: ComputedRef<boolean>
  refetch: () => void
}

export interface QueryMeta {}
export interface MutationMeta {
  /**
   * Apply the mutation to the cached record before the server responds
   * (updates and deletes only). Requires the operation's resource to be a
   * declared entity whose key fields appear as path params; rolled back on
   * error, reconciled by the post-settle refetch either way.
   */
  optimistic?: boolean
}

export interface QueryOptions {
  /** Reactive gate: while false the query neither fetches nor refetches. */
  enabled?: MaybeRefOrGetter<boolean>
  /** How long a cached result serves without a background refetch (ms). */
  staleTime?: number
  /** How long an unobserved cache entry survives before removal (ms). */
  gcTime?: number
  /** On key change, keep serving the previous key's data until the new key resolves. */
  keepPreviousData?: boolean
  /** Opaque per-call metadata passed to the global hooks. */
  meta?: QueryMeta
}

export interface UseQueryOptions extends QueryOptions {
  /**
   * Save the raw payload to persistent storage on every successful fetch and
   * rehydrate it on the first mount of a later session. A rehydrated entry is
   * stale, so a revalidation follows immediately — the screen paints from the
   * last known truth and the server confirms it. `useQuery` only; feeds and
   * windowed queries do not persist.
   */
  persist?: boolean
}

/** The storage persisted queries write to (the web Storage interface shape). */
export interface PersistStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  key(index: number): string | null
  readonly length: number
}

export interface PersistOptions {
  /** Defaults to localStorage when available; without one, persist opt-ins no-op. */
  storage?: PersistStorage
  /** Storage key namespace; `clearStore()` removes every key under it. */
  prefix?: string
}

export type QueryStatus = 'pending' | 'error' | 'success'
export type FetchStatus = 'fetching' | 'idle'

interface Vars {
  path?: unknown
  query?: unknown
  body?: unknown
}

export interface QueryContext {
  kind: 'query'
  method: Method
  path: string
  resource: string | null
  vars: Vars | undefined
  meta: QueryMeta
  hasData: boolean
}

export interface MutationContext {
  kind: 'mutation'
  method: Method
  path: string
  resource: string | null
  vars: Vars | undefined
  meta: MutationMeta
}

export type RequestContext = QueryContext | MutationContext

type BeforeHook = (context: RequestContext) => void | Promise<void>
type AfterHook = (context: RequestContext, data: unknown) => void
type ErrorHook = (context: RequestContext, error: NimError) => void

export type MutateResult<T, E = unknown> =
  | { data: T; error: null }
  | { data: null; error: NimError<E> }
  /** A before hook aborted the mutation: no request was sent. */
  | { data: null; error: null }

export interface QueryResult<T, M = Record<string, unknown>, E = unknown> {
  data: ComputedRef<QueryData<T>>
  /** The response envelope minus the payload (count, pagination, …). */
  meta: ComputedRef<(M & MetaBase) | null>
  /** True while keepPreviousData serves the previous key's data. */
  isPlaceholder: ComputedRef<boolean>
  error: ComputedRef<NimError<E> | null>
  status: ComputedRef<QueryStatus>
  fetchStatus: ComputedRef<FetchStatus>
  isFetching: ComputedRef<boolean>
  isLoading: ComputedRef<boolean>
  refetch: () => void
  /** Awaits the first load; settles on success OR error, never rejects. */
  suspense: () => Promise<void>
  /**
   * Compile-time narrowing within the declared response union (runtime
   * no-op). For spec unions the engine cannot resolve from the init alone.
   */
  narrow: <U extends T>() => QueryResult<U, M, E>
}

export interface InfiniteQueryResult<T, M = Record<string, unknown>, E = unknown> {
  data: ComputedRef<T extends readonly (infer El)[] ? El[] : never>
  meta: ComputedRef<(M & MetaBase) | null>
  isPlaceholder: ComputedRef<boolean>
  error: ComputedRef<NimError<E> | null>
  status: ComputedRef<QueryStatus>
  fetchStatus: ComputedRef<FetchStatus>
  isFetching: ComputedRef<boolean>
  isLoading: ComputedRef<boolean>
  hasNext: ComputedRef<boolean>
  isFetchingNext: ComputedRef<boolean>
  fetchNext: () => Promise<void>
  refetch: () => void
}

export interface MutationResult<T, I, E = unknown> {
  mutate: (init: I, meta?: MutationMeta) => Promise<MutateResult<T, E>>
  isPending: Ref<boolean>
  error: Ref<NimError<E> | null>
}


export interface OperationInfo {
  array: boolean
  resource: string | null
  contentType?: string
  queryParams?: readonly string[]
  queryEnums?: Record<string, readonly (string | number)[]>
  queryArrays?: readonly string[]
  body?: SchemaObject
  /** Envelope payload key, when the operation's responses are enveloped. */
  payload?: string
  /** Declared response schemas by status code. */
  responses?: Record<string, SchemaObject>
  variants?: { param: string; in?: 'query' | 'body'; cases: Record<string, string>; default: string }
  expands?: { param: string; tokens: Record<string, readonly RequestedField[]> }
}

type VariantFact = NonNullable<OperationInfo['variants']>

/** The member name the init selects: the case matching the param value, else the default. */
function selectedVariant(variants: VariantFact, init: unknown): string {
  const source =
    variants.in === 'body'
      ? (init as { body?: Record<string, unknown> } | undefined)?.body
      : (init as { query?: Record<string, unknown> } | undefined)?.query
  const value = source?.[variants.param]
  return value === undefined ? variants.default : (variants.cases[String(value)] ?? variants.default)
}

/** Whether the member the init selects is an array, for data-level variants
 * (members spelled `Name[]`); item-level variants keep the op's static flag. */
function selectsArray(info: OperationInfo, init: unknown): boolean {
  const variants = info.variants
  if (variants && [...Object.values(variants.cases), variants.default].some((m) => m.endsWith('[]'))) {
    return selectedVariant(variants, init).endsWith('[]')
  }
  return info.array
}

export type OperationsMap = Record<string, Record<string, OperationInfo>>

/** The generated entity declarations: component name -> key fields. */
export type EntitiesMap = Record<string, { key: readonly string[] }>

export interface QueryClientOptions {
  staleTime?: number
  gcTime?: number
  /** The generated `entities` map; without it nothing normalizes (document cache). */
  entities?: EntitiesMap
  /** Where persisted queries live (storage and key prefix). */
  persist?: PersistOptions
}

export interface QuerySnapshot {
  key: string
  observers: number
  fetchedAt: number | undefined
  staleAt: number | undefined
  stale: boolean
  status: QueryStatus
  fetchStatus: FetchStatus
  error: NimError | null
  subscribers: string[]
  data: unknown
}

export interface MutationSnapshot {
  id: number
  method: Method
  path: string
  vars: unknown
  status: 'pending' | 'success' | 'error'
  error: NimError | null
  startedAt: number
  finishedAt?: number
  /** True when the mutation applied optimistically to the cache. */
  optimistic?: boolean
  /** True when an optimistic application was rolled back on error. */
  rolledBack?: boolean
}

export interface Inspection {
  queries: QuerySnapshot[]
  mutations: MutationSnapshot[]
  hooks: { before: number; after: number; onError: number }
}

export interface Inspectable {
  inspect: () => Inspection
  invalidate: (key?: string) => void
  drop: (key: string) => void
  setError: (key: string, error: NimError | null) => void
  setLoading: (key: string, loading: boolean) => void
  dropMutation: (id: number) => void
}

function now(): number {
  return Date.now()
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value as Record<string, unknown>).sort()
  const body = keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
  return `{${body.join(',')}}`
}

function resolveInit<O>(init: InitInput<O> | undefined): Init<O> | Skip | undefined {
  if (init === undefined) return undefined
  return typeof init === 'function' ? (init as (s: Skip) => Init<O> | Skip)(skip) : unref(init)
}

function makeKey(
  method: string,
  path: string,
  init: { path?: unknown; query?: unknown; body?: unknown } | undefined
): string {
  const parts = [method, path]
  if (init?.path) parts.push(stableStringify(init.path))
  if (init?.query) parts.push(stableStringify(init.query))
  if (init?.body !== undefined) parts.push(stableStringify(init.body))
  return parts.join(' ')
}

function parseNextParams(next: string): Record<string, string | string[]> {
  const query = next.split('?')[1] ?? ''
  const params: Record<string, string | string[]> = {}
  for (const [name, value] of new URLSearchParams(query)) {
    const existing = params[name]
    if (existing === undefined) params[name] = value
    else if (Array.isArray(existing)) existing.push(value)
    else params[name] = [existing, value]
  }
  return params
}

interface Observer {
  key: () => string
  run: (force: boolean) => void
  component: string
}

/**
 * Creates the query engine over a typed client: a normalized entity cache
 * with SWR revalidation, request dedup, focus refetch, gc, and the
 * `useQuery`/`useInfiniteQuery`/`useWindowedQuery`/`useMutation` composables.
 * `operations` is the generated runtime companion (`paths.gen.ts`).
 */
export function createQueryClient<
  P extends PathsBase,
  ET extends Record<string, object> = Record<string, object>
>(api: Client<P>, operations: OperationsMap, clientOptions: QueryClientOptions = {}) {
  const defaultStale = clientOptions.staleTime ?? 20_000
  const defaultGc = clientOptions.gcTime ?? 300_000
  const entityMap = clientOptions.entities
  const persistStorage =
    clientOptions.persist?.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  const persistPrefix = clientOptions.persist?.prefix ?? 'nimquery:'
  /** Cache keys opted into persistence — every successful fetch rewrites their entries. */
  const persistedKeys = new Set<string>()

  if (persistStorage) {
    onStoreClear(() => {
      const doomed: string[] = []
      for (let index = 0; index < persistStorage.length; index++) {
        const key = persistStorage.key(index)
        if (key?.startsWith(persistPrefix)) doomed.push(key)
      }
      for (const key of doomed) persistStorage.removeItem(key)
    })
  }

  const fetchedAt = reactive(new Map<string, number>())
  const infiniteFeeds = reactive(new Map<string, { next: string | null; fetchingNext: boolean }>())
  const queryMeta = reactive(new Map<string, AnyMeta>())
  const queryErrors = reactive(new Map<string, NimError>())
  const fetchingKeys = reactive(new Set<string>())
  const inFlight = new Map<string, Promise<RawResult>>()
  /** Keys invalidated while their fetch was in flight — that response may
   * predate the mutation, so one fresh fetch follows when it settles. */
  const staleInFlight = new Set<string>()
  const mutationLog = reactive<MutationSnapshot[]>([])
  let mutationId = 0
  let devtoolsInstalled = false
  const observers = shallowReactive(new Set<Observer>())
  const gcTimers = new Map<string, ReturnType<typeof setTimeout>>()

  const beforeHooks = new Set<BeforeHook>()
  const afterHooks = new Set<AfterHook>()
  const errorHooks = new Set<ErrorHook>()

  function operationInfo(method: string, path: string): OperationInfo | undefined {
    return operations[path]?.[method]
  }

  /**
   * Registers a global lifecycle hook; returns an unregister function.
   * A `before` hook that throws/rejects silently aborts the mutation
   * (`mutate` resolves `{ data: null, error: null }`) — confirm dialogs are built on this.
   */
  function hook(name: 'before', fn: BeforeHook): () => void
  function hook(name: 'after', fn: AfterHook): () => void
  function hook(name: 'onError', fn: ErrorHook): () => void
  function hook(name: 'before' | 'after' | 'onError', fn: BeforeHook | AfterHook | ErrorHook): () => void {
    const set = name === 'before' ? beforeHooks : name === 'after' ? afterHooks : errorHooks
    set.add(fn as never)
    return () => set.delete(fn as never)
  }

  async function runBefore(context: RequestContext): Promise<boolean> {
    try {
      for (const fn of beforeHooks) await fn(context)
      return true
    } catch {
      return false
    }
  }

  function observerCount(key: string): number {
    let count = 0
    for (const observer of observers) if (observer.key() === key) count += 1
    return count
  }

  function scheduleGc(key: string, gcTime: number): void {
    const existing = gcTimers.get(key)
    if (existing) clearTimeout(existing)
    gcTimers.set(
      key,
      setTimeout(() => {
        gcTimers.delete(key)
        if (observerCount(key) === 0) {
          dropQuery(key)
          fetchedAt.delete(key)
          queryErrors.delete(key)
          queryMeta.delete(key)
          infiniteFeeds.delete(key)
        }
      }, gcTime)
    )
  }

  const warnedParams = new Set<string>()

  function warnUndeclaredParams(method: Method, path: string, init: unknown): void {
    const declared = operationInfo(method, path)?.queryParams
    const query = (init as { query?: Record<string, unknown> } | undefined)?.query
    if (!declared || !query) return
    for (const param of Object.keys(query)) {
      if (!declared.includes(param)) {
        const offence = `${method} ${path} ${param}`
        if (warnedParams.has(offence)) continue
        warnedParams.add(offence)
        console.warn(`[nimquery] ${method.toUpperCase()} ${path} does not declare query param "${param}"`)
      }
    }
  }

  /* The wire cannot distinguish "expansion requested, zero rows" from
   * "expansion not requested" (omitted keys look the same). The request
   * context restores that bit: fields the init's expansion tokens fill are
   * authoritatively EMPTY when absent — the store materializes [] / null
   * (so expanded types hold at runtime) or clears the stale value. */
  function requestedExpansionFields(
    method: Method,
    path: string,
    init: unknown
  ): RequestedField[] | undefined {
    const expands = operationInfo(method, path)?.expands
    if (!expands) return undefined
    const query = (init as { query?: Record<string, unknown> } | undefined)?.query
    const tokens = query?.[expands.param]
    if (!Array.isArray(tokens)) return undefined
    const fields = tokens.flatMap((token) => expands.tokens[String(token)] ?? [])
    return fields.length ? fields : undefined
  }

  /** The declared entity a response belongs to: the op's resource, or for a
   * variant op the member the init's param value selects. */
  function entityFactOf(method: Method, path: string, init: unknown): EntityFact | undefined {
    if (!entityMap) return undefined
    const info = operationInfo(method, path)
    if (!info) return undefined
    let name = info.resource
    if (info.variants) name = selectedVariant(info.variants, init).replace(/\[\]$/, '')
    if (!name) return undefined
    const declared = entityMap[name]
    return declared ? { name, key: declared.key } : undefined
  }

  function storeOptions(method: Method, path: string, init: unknown) {
    return {
      entity: entityFactOf(method, path, init),
      requested: requestedExpansionFields(method, path, init)
    }
  }

  function persistWrite(key: string, data: unknown, meta: AnyMeta | null): void {
    if (!persistStorage || !persistedKeys.has(key)) return
    if (typeof Blob !== 'undefined' && data instanceof Blob) return
    const { response: _, ...rest } = meta ?? { response: null }
    try {
      persistStorage.setItem(persistPrefix + key, JSON.stringify({ data, meta: meta ? rest : null }))
    } catch {
      // Best-effort: a quota or serialization failure never breaks the fetch.
    }
  }

  /** Replays a persisted payload through the normal result-write path — entities
   * normalize, expansion clears apply. `fetchedAt` stays untouched, so the
   * entry rehydrates STALE and the first observer revalidates immediately. */
  function rehydrate(key: string, method: Method, path: string, init: unknown): void {
    if (!persistStorage) return
    persistedKeys.add(key)
    if (hasQuery(key)) return
    const raw = persistStorage.getItem(persistPrefix + key)
    if (raw === null) return
    let saved: unknown
    try {
      saved = JSON.parse(raw)
    } catch {
      saved = undefined
    }
    if (!saved || typeof saved !== 'object' || !('data' in saved)) {
      persistStorage.removeItem(persistPrefix + key)
      return
    }
    const entry = saved as { data: unknown; meta?: Record<string, unknown> | null }
    recordResult(key, entry.data, storeOptions(method, path, init))
    if (entry.meta) queryMeta.set(key, { ...entry.meta, response: null })
  }

  function fetchQuery(
    key: string,
    method: Method,
    path: string,
    init: unknown
  ): Promise<RawResult> {
    if (process.env.NODE_ENV !== 'production') warnUndeclaredParams(method, path, init)
    const pending = inFlight.get(key)
    if (pending) return pending
    const started = (api[method] as unknown as (p: string, i?: unknown) => Promise<RawResult>)(
      path,
      init
    ).then((result) => {
      const { data, error, meta } = result
      if (error) {
        queryErrors.set(key, error)
      } else {
        queryErrors.delete(key)
        recordResult(key, data, storeOptions(method, path, init))
        if (meta) queryMeta.set(key, meta)
        fetchedAt.set(key, now())
        persistWrite(key, data, meta)
      }
      return result
    })
    inFlight.set(key, started)
    fetchingKeys.add(key)
    void started
      .catch(() => {})
      .finally(() => {
        if (inFlight.get(key) === started) {
          inFlight.delete(key)
          fetchingKeys.delete(key)
        }
        if (staleInFlight.delete(key) && observerCount(key) > 0) {
          void fetchQuery(key, method, path, init)
        }
      })
    return started
  }

  function invalidateAll(): void {
    fetchedAt.clear()
    for (const key of inFlight.keys()) staleInFlight.add(key)
    for (const observer of observers) observer.run(true)
  }

  /** Marks a key (or, with no key, everything) stale and refetches its active observers. */
  function invalidate(key?: string): void {
    if (key === undefined) {
      invalidateAll()
      return
    }
    fetchedAt.delete(key)
    if (inFlight.has(key)) staleInFlight.add(key)
    for (const observer of observers) if (observer.key() === key) observer.run(true)
  }

  /** Removes a key from the cache entirely (data, meta, error, feed state). */
  function drop(key: string): void {
    dropQuery(key)
    fetchedAt.delete(key)
    queryErrors.delete(key)
    queryMeta.delete(key)
    infiniteFeeds.delete(key)
  }

  function setError(key: string, error: NimError | null): void {
    if (error) queryErrors.set(key, error)
    else queryErrors.delete(key)
  }

  function setLoading(key: string, loading: boolean): void {
    if (loading) fetchingKeys.add(key)
    else fetchingKeys.delete(key)
  }

  /** Warms the cache imperatively; respects freshness and dedups with in-flight fetches. */
  function prefetch<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    ...rest: {} extends Init<OpsFor<P, M>[K]>
      ? [init?: Init<OpsFor<P, M>[K]>]
      : [init: Init<OpsFor<P, M>[K]>]
  ): Promise<void> {
    const [init] = rest as [Init<OpsFor<P, M>[K]> | undefined]
    const key = makeKey(method, path as string, init as { path?: unknown; query?: unknown; body?: unknown })
    const fresh = (fetchedAt.get(key) ?? 0) + defaultStale > now()
    if (hasQuery(key) && fresh) return Promise.resolve()
    return fetchQuery(key, method, path as string, init).then(() => {
      if (observerCount(key) === 0) scheduleGc(key, defaultGc)
    })
  }

  /** The cached data for an operation, if present. */
  function readQuery<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    init?: Init<OpsFor<P, M>[K]>
  ): ResponseOf<OpsFor<P, M>[K]> | undefined {
    const key = makeKey(method, path as string, init as { path?: unknown; query?: unknown; body?: unknown })
    return readResult(key)
  }

  /**
   * Transforms a cached result and returns an undo. Mutate the live data in
   * place (entity lists stay normalized), or return a replacement value —
   * a replacement is stored verbatim and re-normalizes on the next fetch.
   * No-op when nothing is cached under the key.
   */
  function updateQuery<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    init: Init<OpsFor<P, M>[K]> | undefined,
    updater: (data: ResponseOf<OpsFor<P, M>[K]>) => ResponseOf<OpsFor<P, M>[K]> | void
  ): () => void {
    const key = makeKey(method, path as string, init as { path?: unknown; query?: unknown; body?: unknown })
    const current = readResult(key)
    if (current === undefined) return () => {}
    const snapshot = Array.isArray(current)
      ? [...current]
      : current && typeof current === 'object'
        ? { ...(current as Record<string, unknown>) }
        : current
    const replacement = updater(current as ResponseOf<OpsFor<P, M>[K]>)
    if (replacement !== undefined && (replacement as unknown) !== current) {
      recordResult(key, replacement)
      return () => recordResult(key, current)
    }
    return () => {
      if (Array.isArray(current)) {
        current.splice(0, current.length, ...(snapshot as unknown[]))
      } else if (current && typeof current === 'object') {
        const target = current as Record<string, unknown>
        const previous = snapshot as Record<string, unknown>
        for (const field of Object.keys(target)) {
          if (!(field in previous)) delete target[field]
        }
        Object.assign(target, previous)
      }
    }
  }

  function entityKeySource(name: string, key: string | number | Record<string, unknown>): Record<string, unknown> | undefined {
    const declared = entityMap?.[name]
    if (!declared) return undefined
    if (typeof key === 'object') return key
    return declared.key.length === 1 ? { [declared.key[0]]: key } : undefined
  }

  /** Merges a patch (or runs an updater) on the shared record; every query referencing it updates. Returns an undo. */
  function updateEntity<N extends keyof ET & string>(
    name: N,
    key: string | number | Record<string, unknown>,
    patch: Partial<ET[N]> | ((record: ET[N]) => void)
  ): () => void {
    const declared = entityMap?.[name]
    const source = entityKeySource(name, key)
    const record = declared && source ? findRecord({ name, key: declared.key }, source) : undefined
    if (!record) return () => {}
    const snapshot = { ...record }
    if (typeof patch === 'function') patch(record as ET[N])
    else Object.assign(record, patch)
    return () => {
      for (const field of Object.keys(record)) {
        if (!(field in snapshot)) delete record[field]
      }
      Object.assign(record, snapshot)
    }
  }

  /** Removes the record from every cached list. Returns an undo that reinserts it. */
  function detachEntity<N extends keyof ET & string>(
    name: N,
    key: string | number | Record<string, unknown>
  ): () => void {
    const declared = entityMap?.[name]
    const source = entityKeySource(name, key)
    const record = declared && source ? findRecord({ name, key: declared.key }, source) : undefined
    if (!record) return () => {}
    return detachRecord(record)
  }

  function dropMutation(id: number): void {
    const index = mutationLog.findIndex((record) => record.id === id)
    if (index !== -1) mutationLog.splice(index, 1)
  }

  /**
   * Reactive cached query. The init may be a plain object, ref, or getter;
   * getters receive `skip` for the not-ready case. Cached data serves
   * instantly and revalidates in the background (SWR); identical keys across
   * components dedup to one request. Literal object inits resolve declared
   * variants/expansions statically; reactive inits keep the full declared
   * response union.
   */
  function useQuery<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    init: ReactiveInit<OpsFor<P, M>[K]>,
    options?: UseQueryOptions
  ): QueryResult<ResponseOf<OpsFor<P, M>[K]>, MetaOf<OpsFor<P, M>[K]>, ErrorOf<OpsFor<P, M>[K]>>
  function useQuery<
    M extends Method,
    K extends keyof OpsFor<P, M>,
    const I extends LiteralInit<OpsFor<P, M>[K]> = undefined
  >(
    method: M,
    path: K,
    init: LiteralInitArg<OpsFor<P, M>[K], I>,
    options?: UseQueryOptions
  ): QueryResult<
    ResolvedResponseOf<OpsFor<P, M>[K], PlainInitOf<I>>,
    MetaOf<OpsFor<P, M>[K]>,
    ErrorOf<OpsFor<P, M>[K]>
  >
  function useQuery<M extends Method, K extends OptionalInitKey<P, M> & keyof OpsFor<P, M>>(
    method: M,
    path: K
  ): QueryResult<
    ResolvedResponseOf<OpsFor<P, M>[K], undefined>,
    MetaOf<OpsFor<P, M>[K]>,
    ErrorOf<OpsFor<P, M>[K]>
  >
  function useQuery<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ...rest: [init?: unknown, options?: UseQueryOptions]
  ): QueryResult<any, any, any> {
    const [init, options] = rest as [InitInput<unknown> | undefined, UseQueryOptions | undefined]
    const staleTime = options?.staleTime ?? defaultStale
    const gcTime = options?.gcTime ?? defaultGc

    const resolved = computed(() => resolveInit(init))
    const enabled = computed(() => toValue(options?.enabled) !== false && resolved.value !== skip)
    const key = computed(() =>
      resolved.value === skip
        ? `${method} ${path as string} @skip`
        : makeKey(method, path as string, resolved.value as { path?: unknown; query?: unknown; body?: unknown })
    )
    const info = operationInfo(method, path as string)
    const previous = shallowRef<{ data: unknown; meta: AnyMeta | null } | null>(null)
    const data = computed(() => {
      const value = readResult<ResponseOf<OpsFor<P, M>[K]>>(key.value)
      const held = value === undefined && options?.keepPreviousData ? previous.value?.data : value
      const isArrayRoute = info ? selectsArray(info, resolved.value === skip ? undefined : resolved.value) : false
      return (held === undefined && isArrayRoute ? [] : held) as QueryData<ResponseOf<OpsFor<P, M>[K]>>
    })
    const meta = computed(() => {
      const value = queryMeta.get(key.value) ?? null
      if (value === null && options?.keepPreviousData && !hasQuery(key.value)) {
        return previous.value?.meta ?? null
      }
      return value
    })
    const isPlaceholder = computed(
      () => options?.keepPreviousData === true && !hasQuery(key.value) && previous.value !== null
    )
    const error = computed(() => queryErrors.get(key.value) ?? null)
    const status = computed<QueryStatus>(() =>
      hasQuery(key.value) ? 'success' : queryErrors.has(key.value) ? 'error' : 'pending'
    )
    const fetchStatus = computed<FetchStatus>(() => (fetchingKeys.has(key.value) ? 'fetching' : 'idle'))
    const isFetching = computed(() => fetchStatus.value === 'fetching')

    async function run(force: boolean): Promise<void> {
      if (!enabled.value) return
      const activeKey = key.value
      const cached = hasQuery(activeKey)
      const fresh = (fetchedAt.get(activeKey) ?? 0) + staleTime > now()
      if (cached && fresh && !force) return

      const { error: err } = await fetchQuery(activeKey, method, path as string, resolved.value)
      if (activeKey !== key.value) return
      if (err) {
        const context: QueryContext = {
          kind: 'query',
          method,
          path: path as string,
          resource: operationInfo(method, path as string)?.resource ?? null,
          vars: resolved.value as Vars | undefined,
          meta: options?.meta ?? {},
          hasData: cached
        }
        for (const fn of errorHooks) fn(context, err)
      }
    }

    const instance = getCurrentInstance()
    const type = instance?.type as { __file?: string; __name?: string; name?: string } | undefined
    const component = type?.__file?.split('/src/').pop() ?? type?.__name ?? type?.name ?? '(unknown)'
    const observer: Observer = { key: () => key.value, run, component }
    observers.add(observer)

    if (process.env.NODE_ENV !== 'production' && !devtoolsInstalled && typeof document !== 'undefined') {
      const app = instance?.appContext.app
      if (app) {
        devtoolsInstalled = true
        void import('./devtools').then(({ setupNimqueryDevtools }) =>
          setupNimqueryDevtools(app, { inspect, invalidate, drop, setError, setLoading, dropMutation })
        )
      }
    }

    let firstLoad: Promise<void> | undefined

    watch(
      [key, enabled],
      ([, ], [oldKey]) => {
        if (options?.keepPreviousData && typeof oldKey === 'string') {
          const held = readResult(oldKey)
          if (held !== undefined) {
            previous.value = { data: held, meta: queryMeta.get(oldKey) ?? null }
          }
        }
        if (options?.persist && resolved.value !== skip) {
          rehydrate(key.value, method, path as string, resolved.value)
        }
        if (!enabled.value) return
        const promise = run(false)
        firstLoad ??= promise
      },
      { immediate: true }
    )

    onScopeDispose(() => {
      observers.delete(observer)
      const dropped = key.value
      if (observerCount(dropped) === 0) scheduleGc(dropped, gcTime)
    })

    const isLoading = computed(() => status.value === 'pending' && isFetching.value)
    const result: QueryResult<
      ResponseOf<OpsFor<P, M>[K]>,
      MetaOf<OpsFor<P, M>[K]>,
      ErrorOf<OpsFor<P, M>[K]>
    > = {
      data,
      meta: meta as QueryResult<ResponseOf<OpsFor<P, M>[K]>, MetaOf<OpsFor<P, M>[K]>>['meta'],
      isPlaceholder,
      error: error as ComputedRef<NimError<ErrorOf<OpsFor<P, M>[K]>> | null>,
      status,
      fetchStatus,
      isFetching,
      isLoading,
      refetch: () => void run(true),
      suspense: () => firstLoad ?? Promise.resolve(),
      narrow: <U extends ResponseOf<OpsFor<P, M>[K]>>() =>
        result as unknown as QueryResult<U, MetaOf<OpsFor<P, M>[K]>, ErrorOf<OpsFor<P, M>[K]>>
    }
    return result
  }


  /**
   * Append-only feed over a paginated list op: one cache entry holds the
   * flattened pages, `fetchNext` follows `options.continuation` from each
   * page's meta, appended rows dedup by id. Invalidation truncates the feed
   * back to its first page.
   */
  function useInfiniteQuery<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    init: InitInput<OpsFor<P, M>[K]> | undefined,
    options: InfiniteQueryOptions<MetaOf<OpsFor<P, M>[K]>>
  ): InfiniteQueryResult<ResponseOf<OpsFor<P, M>[K]>, MetaOf<OpsFor<P, M>[K]>, ErrorOf<OpsFor<P, M>[K]>> {
    type Element = ResponseOf<OpsFor<P, M>[K]> extends readonly (infer E)[] ? E : never
    const continuation = options.continuation as (meta: AnyMeta) => string | null | undefined
    const staleTime = options?.staleTime ?? defaultStale
    const gcTime = options?.gcTime ?? defaultGc

    const resolved = computed(() => resolveInit(init))
    const enabled = computed(() => toValue(options?.enabled) !== false && resolved.value !== skip)
    const key = computed(() =>
      resolved.value === skip
        ? `${method} ${path as string} @skip #infinite`
        : `${makeKey(method, path as string, resolved.value as { path?: unknown; query?: unknown; body?: unknown })} #infinite`
    )

    const previous = shallowRef<{ data: unknown; meta: AnyMeta | null } | null>(null)
    const data = computed(() => {
      const value = readResult<Element[]>(key.value)
      const held = value === undefined && options?.keepPreviousData ? (previous.value?.data as Element[] | undefined) : value
      return (held ?? []) as Element[]
    })
    const meta = computed(() => {
      const value = queryMeta.get(key.value) ?? null
      if (value === null && options?.keepPreviousData && !hasQuery(key.value)) {
        return previous.value?.meta ?? null
      }
      return value
    })
    const isPlaceholder = computed(
      () => options?.keepPreviousData === true && !hasQuery(key.value) && previous.value !== null
    )
    const error = computed(() => queryErrors.get(key.value) ?? null)
    const status = computed<QueryStatus>(() =>
      hasQuery(key.value) ? 'success' : queryErrors.has(key.value) ? 'error' : 'pending'
    )
    const fetchStatus = computed<FetchStatus>(() => (fetchingKeys.has(key.value) ? 'fetching' : 'idle'))
    const isFetching = computed(() => fetchStatus.value === 'fetching')
    const hasNext = computed(() => (infiniteFeeds.get(key.value)?.next ?? null) !== null)
    const isFetchingNext = computed(() => infiniteFeeds.get(key.value)?.fetchingNext === true)

    function errorContext(): QueryContext {
      return {
        kind: 'query',
        method,
        path: path as string,
        resource: operationInfo(method, path as string)?.resource ?? null,
        vars: resolved.value as Vars | undefined,
        meta: options?.meta ?? {},
        hasData: hasQuery(key.value)
      }
    }

    async function run(force: boolean): Promise<void> {
      if (!enabled.value) return
      const activeKey = key.value
      const cached = hasQuery(activeKey)
      const fresh = (fetchedAt.get(activeKey) ?? 0) + staleTime > now()
      if (cached && fresh && !force) return

      const { error: err, meta: pageMeta } = await fetchQuery(activeKey, method, path as string, resolved.value)
      if (activeKey !== key.value) return
      if (err) {
        for (const fn of errorHooks) fn(errorContext(), err)
        return
      }
      infiniteFeeds.set(activeKey, {
        next: (pageMeta ? continuation(pageMeta) : null) ?? null,
        fetchingNext: infiniteFeeds.get(activeKey)?.fetchingNext ?? false
      })
    }

    async function fetchNext(): Promise<void> {
      const activeKey = key.value
      const feed = infiniteFeeds.get(activeKey)
      if (!feed || feed.next === null || feed.fetchingNext || !enabled.value) return
      feed.fetchingNext = true
      try {
        const base = resolved.value === skip ? undefined : (resolved.value as { query?: Record<string, unknown> } | undefined)
        const nextInit = {
          ...(base ?? {}),
          query: { ...(base?.query ?? {}), ...parseNextParams(feed.next) }
        }
        const { data: pageData, error: err, meta: pageMeta } = await (api[method] as unknown as (
          p: string,
          i?: unknown
        ) => Promise<RawResult>)(path as string, nextInit)
        if (activeKey !== key.value) return
        if (err) {
          for (const fn of errorHooks) fn(errorContext(), err)
          return
        }
        const current = readResult<Element[]>(activeKey) ?? []
        const seen = new Set(
          current.map((row) => (row as { id?: string }).id).filter((id): id is string => !!id)
        )
        const merged = [...current]
        for (const row of (pageData as Element[] | null) ?? []) {
          const id = (row as { id?: string }).id
          if (id && seen.has(id)) continue
          merged.push(row)
        }
        recordResult(activeKey, merged, storeOptions(method, path as string, resolved.value))
        if (pageMeta) queryMeta.set(activeKey, pageMeta)
        feed.next = (pageMeta ? continuation(pageMeta) : null) ?? null
      } finally {
        feed.fetchingNext = false
      }
    }

    const instance = getCurrentInstance()
    const type = instance?.type as { __file?: string; __name?: string; name?: string } | undefined
    const component = type?.__file?.split('/src/').pop() ?? type?.__name ?? type?.name ?? '(unknown)'
    const observer: Observer = { key: () => key.value, run, component }
    observers.add(observer)

    watch(
      [key, enabled],
      ([, ], [oldKey]) => {
        if (options?.keepPreviousData && typeof oldKey === 'string') {
          const held = readResult(oldKey)
          if (held !== undefined) {
            previous.value = { data: held, meta: queryMeta.get(oldKey) ?? null }
          }
        }
        if (!enabled.value) return
        void run(false)
      },
      { immediate: true }
    )

    onScopeDispose(() => {
      observers.delete(observer)
      const dropped = key.value
      if (observerCount(dropped) === 0) scheduleGc(dropped, gcTime)
    })

    const isLoading = computed(() => status.value === 'pending' && isFetching.value)
    return {
      data: data as InfiniteQueryResult<ResponseOf<OpsFor<P, M>[K]>>['data'],
      meta: meta as ComputedRef<(MetaOf<OpsFor<P, M>[K]> & MetaBase) | null>,
      isPlaceholder,
      error: error as ComputedRef<NimError<ErrorOf<OpsFor<P, M>[K]>> | null>,
      status,
      fetchStatus,
      isFetching,
      isLoading,
      hasNext,
      isFetchingNext,
      fetchNext,
      refetch: () => void run(true)
    }
  }

  /**
   * Sparse random-access dataset over a paginated list op: the reactive
   * `options.range` (item indexes) maps to block requests; `rows` is a
   * total-sized array with loaded rows in place and `undefined` elsewhere.
   * Blocks are plain cached queries — SWR, invalidation, and gc apply
   * per block, so only visible blocks refetch.
   */
  function useWindowedQuery<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K,
    init: InitInput<OpsFor<P, M>[K]> | undefined,
    options: WindowedQueryOptions<MetaOf<OpsFor<P, M>[K]>>
  ): WindowedQueryResult<ResponseOf<OpsFor<P, M>[K]>, ErrorOf<OpsFor<P, M>[K]>> {
    type Element = ResponseOf<OpsFor<P, M>[K]> extends readonly (infer E)[] ? E : never
    const blockSize = options.blockSize ?? 50
    const throttleMs = options.debounce ?? 150
    const totalOf = options.total as (meta: AnyMeta) => number | null | undefined
    const staleTime = options.staleTime ?? defaultStale
    const gcTime = options.gcTime ?? defaultGc

    const resolved = computed(() => resolveInit(init))
    const enabled = computed(() => toValue(options.enabled) !== false && resolved.value !== skip)
    const baseKey = computed(() =>
      resolved.value === skip
        ? `${method} ${path as string} @skip`
        : makeKey(method, path as string, resolved.value as { path?: unknown; query?: unknown; body?: unknown })
    )

    const blockInit = (block: number) => {
      const base =
        resolved.value === skip
          ? {}
          : ((resolved.value ?? {}) as { query?: Record<string, unknown> } & Record<string, unknown>)
      return { ...base, query: { ...(base.query ?? {}), ...options.block(block, blockSize) } }
    }
    const blockKey = (block: number) => makeKey(method, path as string, blockInit(block))

    const total = ref<number | undefined>()
    const knownBlocks = reactive(new Set<number>())
    const blockObservers = new Map<number, Observer>()
    // Cache keys as fetched: base-init changes re-derive blockKey() before the
    // watcher runs, so previous-snapshot assembly and gc must use the keys the
    // blocks were actually stored under.
    const blockKeys = new Map<number, string>()
    const previous = shallowRef<{ rows: (Element | undefined)[]; total: number } | null>(null)

    const range = computed(() => toValue(options.range))
    const blockRange = computed(() => {
      const r = range.value
      let last = Math.max(0, Math.ceil(Math.max(r.end, 1) / blockSize) - 1)
      if (total.value !== undefined) {
        last = Math.min(last, Math.max(0, Math.ceil(total.value / blockSize) - 1))
      }
      const first = Math.min(Math.max(0, Math.floor(r.start / blockSize)), last)
      return { first, last }
    })

    function errorContext(): QueryContext {
      return {
        kind: 'query',
        method,
        path: path as string,
        resource: operationInfo(method, path as string)?.resource ?? null,
        vars: resolved.value as Vars | undefined,
        meta: options?.meta ?? {},
        hasData: knownBlocks.size > 0
      }
    }

    function noteTotal(key: string): void {
      const meta = queryMeta.get(key)
      const value = meta ? totalOf(meta) : undefined
      if (typeof value === 'number') total.value = value
    }

    function fetchBlock(block: number, force: boolean): void {
      if (!enabled.value) return
      const key = blockKey(block)
      blockKeys.set(block, key)
      if (hasQuery(key)) {
        knownBlocks.add(block)
        noteTotal(key)
        const fresh = (fetchedAt.get(key) ?? 0) + staleTime > now()
        if (fresh && !force) return
      }
      const expectedBase = baseKey.value
      void fetchQuery(key, method, path as string, blockInit(block)).then(({ error: err }) => {
        if (baseKey.value !== expectedBase) return
        if (err) {
          for (const fn of errorHooks) fn(errorContext(), err)
          return
        }
        knownBlocks.add(block)
        noteTotal(key)
      })
    }

    function releaseBlock(block: number): void {
      const observer = blockObservers.get(block)
      if (!observer) return
      observers.delete(observer)
      blockObservers.delete(block)
      const key = blockKeys.get(block) ?? observer.key()
      if (observerCount(key) === 0) scheduleGc(key, gcTime)
    }

    const instance = getCurrentInstance()
    const type = instance?.type as { __file?: string; __name?: string; name?: string } | undefined
    const component = type?.__file?.split('/src/').pop() ?? type?.__name ?? type?.name ?? '(unknown)'

    function syncObservers(): void {
      const { first, last } = blockRange.value
      for (const block of [...blockObservers.keys()]) {
        if (block < first || block > last) releaseBlock(block)
      }
      for (let block = first; block <= last; block++) {
        if (!blockObservers.has(block)) {
          const observer: Observer = {
            key: () => blockKey(block),
            run: (force) => fetchBlock(block, force),
            component
          }
          observers.add(observer)
          blockObservers.set(block, observer)
        }
      }
    }

    let throttleTimer: ReturnType<typeof setTimeout> | undefined

    function fetchRange(force = false): void {
      if (!enabled.value) return
      const { first, last } = blockRange.value
      for (let block = first; block <= last; block++) fetchBlock(block, force)
    }

    function scheduleFetch(): void {
      if (throttleTimer) return
      fetchRange()
      throttleTimer = setTimeout(() => {
        throttleTimer = undefined
        fetchRange()
      }, throttleMs)
    }

    // Registered before the range watcher on purpose: watchers run in
    // creation order, and when a query change and a range reset land in the
    // same flush, the previous-rows capture must run before any fetch stores
    // new-base block keys.
    watch(baseKey, () => {
      if (options.keepPreviousData && total.value !== undefined) {
        previous.value = { rows: assembleRows(total.value), total: total.value }
      }
      for (const block of [...blockObservers.keys()]) releaseBlock(block)
      knownBlocks.clear()
      blockKeys.clear()
      total.value = undefined
      if (throttleTimer) {
        clearTimeout(throttleTimer)
        throttleTimer = undefined
      }
      if (!enabled.value) return
      syncObservers()
      scheduleFetch()
    })

    watch(
      [blockRange, enabled],
      () => {
        if (!enabled.value) return
        syncObservers()
        scheduleFetch()
      },
      { immediate: true }
    )

    onScopeDispose(() => {
      if (throttleTimer) clearTimeout(throttleTimer)
      for (const block of [...blockObservers.keys()]) releaseBlock(block)
    })

    function assembleRows(length: number): (Element | undefined)[] {
      // Filled, not holey: consumers map/iterate the sparse rows and array
      // holes are skipped by map, handing renderers undefined entries.
      const out = new Array<Element | undefined>(length).fill(undefined)
      for (const block of knownBlocks) {
        const data = readResult<Element[]>(blockKeys.get(block) ?? blockKey(block))
        if (!data) continue
        const offset = block * blockSize
        for (let i = 0; i < data.length && offset + i < length; i++) out[offset + i] = data[i]
      }
      return out
    }

    const isPlaceholder = computed(
      () => options.keepPreviousData === true && total.value === undefined && previous.value !== null
    )

    const rows = computed(() => {
      if (resolved.value === skip && !isPlaceholder.value) return []
      const length = total.value
      if (length === undefined) return isPlaceholder.value ? previous.value!.rows : []
      if (length <= 0) return []
      return assembleRows(length)
    })

    const error = computed(() => {
      const { first, last } = blockRange.value
      for (let block = first; block <= last; block++) {
        const err = queryErrors.get(blockKey(block))
        if (err) return err
      }
      return null
    })
    const status = computed<QueryStatus>(() =>
      total.value !== undefined || isPlaceholder.value
        ? 'success'
        : error.value
          ? 'error'
          : 'pending'
    )
    const fetchStatus = computed<FetchStatus>(() => {
      const { first, last } = blockRange.value
      for (let block = first; block <= last; block++) {
        if (fetchingKeys.has(blockKey(block))) return 'fetching'
      }
      return 'idle'
    })
    const isFetching = computed(() => fetchStatus.value === 'fetching')
    const isLoading = computed(() => status.value === 'pending' && isFetching.value)

    return {
      rows: rows as WindowedQueryResult<ResponseOf<OpsFor<P, M>[K]>>['rows'],
      total: computed(() => total.value ?? (isPlaceholder.value ? previous.value!.total : undefined)),
      isPlaceholder,
      error: error as ComputedRef<NimError<ErrorOf<OpsFor<P, M>[K]>> | null>,
      status,
      fetchStatus,
      isFetching,
      isLoading,
      refetch: () => fetchRange(true)
    }
  }

  /**
   * Typed mutation. On success the returned entity upserts into the cache
   * and every mounted query refetches (invalidate-all). Global `before`
   * hooks may abort (resolving `{ data: null, error: null }`); errors run the
   * `onError` hooks and resolve `{ data: null, error }`. `mutate` never rejects.
   */
  function useMutation<M extends Method, K extends keyof OpsFor<P, M>>(
    method: M,
    path: K
  ): MutationResult<ResponseOf<OpsFor<P, M>[K]>, MutateArgs<OpsFor<P, M>[K]>[0], ErrorOf<OpsFor<P, M>[K]>> {
    const isPending = ref(false)
    const error = shallowRef<NimError<ErrorOf<OpsFor<P, M>[K]>> | null>(null)

    async function mutate(
      init: MutateArgs<OpsFor<P, M>[K]>[0],
      meta: MutationMeta = {}
    ): Promise<MutateResult<ResponseOf<OpsFor<P, M>[K]>, ErrorOf<OpsFor<P, M>[K]>>> {
      const context: MutationContext = {
        kind: 'mutation',
        method,
        path: path as string,
        resource: operationInfo(method, path as string)?.resource ?? null,
        vars: init as Vars | undefined,
        meta
      }

      if (!(await runBefore(context))) return { data: null, error: null }

      /* Optimistic (updates/deletes): apply to the cached record now, roll
       * back on error. The post-settle invalidate-all refetch reconciles
       * either way, so a rollback is never the last word. */
      let rollback: (() => void) | undefined
      if (meta.optimistic) {
        const fact = entityFactOf(method, path as string, init)
        const pathParams = (init as Vars | undefined)?.path as Record<string, unknown> | undefined
        const target = fact && pathParams ? findRecord(fact, pathParams) : undefined
        if (!target) {
          if (process.env.NODE_ENV !== 'production') {
            console.warn(
              `[nimquery] optimistic: no cached record for ${method.toUpperCase()} ${path as string} — proceeding without`
            )
          }
        } else if (method === 'delete') {
          rollback = detachRecord(target)
        } else if (method === 'put' || method === 'patch') {
          const snapshot = { ...target }
          const body = (init as Vars | undefined)?.body
          if (body && typeof body === 'object') {
            for (const [field, value] of Object.entries(body as Record<string, unknown>)) {
              if (value !== undefined) target[field] = value
            }
          }
          rollback = () => {
            for (const field of Object.keys(target)) {
              if (!(field in snapshot)) delete target[field]
            }
            Object.assign(target, snapshot)
          }
        }
      }

      const record: MutationSnapshot = reactive({
        id: ++mutationId,
        method,
        path: path as string,
        vars: init,
        status: 'pending',
        error: null,
        startedAt: now(),
        optimistic: rollback !== undefined || undefined
      })
      mutationLog.unshift(record)
      if (mutationLog.length > 50) mutationLog.length = 50

      isPending.value = true
      const { data, error: err } = await (api[method] as unknown as (p: string, i?: unknown) => Promise<RawResult>)(
        path as string,
        init
      )
      isPending.value = false
      record.finishedAt = now()

      if (err) {
        if (rollback) {
          rollback()
          record.rolledBack = true
        }
        record.status = 'error'
        record.error = err
        error.value = err as NimError<ErrorOf<OpsFor<P, M>[K]>>
        for (const fn of errorHooks) fn(context, err)
        return { data: null, error: err as NimError<ErrorOf<OpsFor<P, M>[K]>> }
      }
      record.status = 'success'
      error.value = null

      if (method !== 'delete') writeEntity(data, entityFactOf(method, path as string, init))
      invalidateAll()

      for (const fn of afterHooks) fn(context, data)
      return { data: data as ResponseOf<OpsFor<P, M>[K]>, error: null }
    }

    return { mutate, isPending, error }
  }

  function inspect(): Inspection {
    const keys = new Set<string>(fetchedAt.keys())
    for (const observer of observers) keys.add(observer.key())
    return {
      queries: [...keys].map((key) => {
        const fetched = fetchedAt.get(key)
        const subscribers: string[] = []
        for (const observer of observers) if (observer.key() === key) subscribers.push(observer.component)
        const error = queryErrors.get(key) ?? null
        const data = readResult(key)
        return {
          key,
          observers: subscribers.length,
          fetchedAt: fetched,
          staleAt: fetched === undefined ? undefined : fetched + defaultStale,
          stale: (fetched ?? 0) + defaultStale <= now(),
          status: (hasQuery(key) ? 'success' : error ? 'error' : 'pending') as QueryStatus,
          fetchStatus: (fetchingKeys.has(key) ? 'fetching' : 'idle') as FetchStatus,
          error,
          subscribers,
          data
        }
      }),
      mutations: [...mutationLog],
      hooks: { before: beforeHooks.size, after: afterHooks.size, onError: errorHooks.size }
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return
      for (const observer of observers) observer.run(false)
    })
  }

  return { useQuery, useInfiniteQuery, useWindowedQuery, useMutation, hook, prefetch, invalidate, drop, readQuery, updateQuery, updateEntity, detachEntity, setError, setLoading, dropMutation, inspect }
}

export type QueryClient<P extends PathsBase> = ReturnType<typeof createQueryClient<P>>
