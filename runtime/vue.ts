import {
  computed,
  getCurrentInstance,
  onScopeDispose,
  reactive,
  ref,
  shallowReactive,
  shallowRef,
  toValue,
  unref,
  watch,
  type ComputedRef,
  type MaybeRef,
  type MaybeRefOrGetter,
  type Ref,
  type WatchSource
} from 'vue'
import type { Client, PathsBase } from './client'
import * as engine from './query'
import type { OperationsMap, QueryClientOptions, ReactivityKind } from './query'
import { createStore } from './store'

/** The Vue reactivity the engine is bound to: what a query result's refs and computeds are. */
export interface VueKind extends ReactivityKind {
  readonly computed: ComputedRef<this['T']>
  readonly ref: Ref<this['T']>
  readonly source: Ref<this['T']>
  readonly maybeRef: MaybeRef<this['T']>
  readonly maybeRefOrGetter: MaybeRefOrGetter<this['T']>
}

const reactivity: engine.Reactivity = {
  reactive<T extends object>(target: T): T {
    return reactive(target) as T
  },
  shallowReactive<T extends object>(target: T): T {
    return shallowReactive(target)
  },
  ref<T>(value: T): { value: T } {
    return ref(value) as { value: T }
  },
  shallowRef<T>(value: T): { value: T } {
    return shallowRef(value)
  },
  computed<T>(getter: () => T): { readonly value: T } {
    return computed(getter)
  },
  toValue<T>(source: unknown): T {
    return toValue(source as MaybeRefOrGetter<T>)
  },
  unref<T>(source: unknown): T {
    return unref(source as MaybeRef<T>)
  },
  watch(sources, callback, options) {
    watch(sources as unknown as WatchSource[], callback, options)
  },
  onScopeDispose(fn) {
    onScopeDispose(fn)
  },
  component() {
    const type = getCurrentInstance()?.type as { __file?: string; __name?: string; name?: string } | undefined
    return type?.__file?.split('/src/').pop() ?? type?.__name ?? type?.name ?? '(unknown)'
  },
  devtools(client) {
    const app = getCurrentInstance()?.appContext.app
    if (!app) return false
    void import('./devtools').then(({ setupNimqueryDevtools }) => setupNimqueryDevtools(app, client))
    return true
  }
}

const store = createStore(reactivity)

export const { clearStore, inspectStore, detachRecordById } = store

/**
 * Creates the query engine over a typed client: a normalized entity cache
 * with SWR revalidation, request dedup, focus refetch, gc, and the
 * `useQuery`/`useInfiniteQuery`/`useWindowedQuery`/`useMutation` composables,
 * reactive through Vue. `operations` is the generated runtime companion
 * (`paths.gen.ts`).
 */
export function createQueryClient<
  P extends PathsBase,
  ET extends Record<string, object> = Record<string, object>
>(api: Client<P>, operations: OperationsMap, clientOptions?: QueryClientOptions): engine.QueryClient<VueKind, P, ET> {
  return engine.createQueryClient<VueKind, P, ET>(reactivity, store, api, operations, clientOptions)
}

export type QueryClient<P extends PathsBase> = ReturnType<typeof createQueryClient<P>>
export type QueryResult<T, M = Record<string, unknown>, E = unknown> = engine.QueryResult<VueKind, T, M, E>
export type InfiniteQueryResult<T, M = Record<string, unknown>, E = unknown> = engine.InfiniteQueryResult<VueKind, T, M, E>
export type MutationResult<T, I, E = unknown> = engine.MutationResult<VueKind, T, I, E>
export type WindowedQueryResult<T, E = unknown> = engine.WindowedQueryResult<VueKind, T, E>
export type QueryOptions = engine.QueryOptions<VueKind>
export type UseQueryOptions = engine.UseQueryOptions<VueKind>
export type InfiniteQueryOptions<M> = engine.InfiniteQueryOptions<VueKind, M>
export type WindowedQueryOptions<M> = engine.WindowedQueryOptions<VueKind, M>
