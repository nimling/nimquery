import { untrack } from 'svelte'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import type { Client, PathsBase } from './client'
import * as engine from './query'
import type { OperationsMap, QueryClientOptions, ReactivityKind } from './query'
import { createStore } from './store'

/** The Svelte reactivity the engine is bound to: what a query result's fields are. */
export interface SvelteKind extends ReactivityKind {
  readonly computed: Readonly<Record<'value', this['T']>>
  readonly ref: Record<'value', this['T']>
  readonly source: never
  readonly maybeRef: this['T']
  readonly maybeRefOrGetter: this['T'] | (() => this['T'])
}

/* A deep `$state` proxy over plain objects and arrays; anything else
 * (Blob, Response, primitives, an existing proxy) comes back as it is. */
function proxy<T>(value: T): T {
  let state = $state(value)
  return state
}

/* SvelteMap tracks its keys but keeps values raw; the engine mutates the
 * values it reads back (feed state, query entries), so they are stored as
 * proxies, as a Vue reactive Map hands them out. */
class ProxyMap<K, V> extends SvelteMap<K, V> {
  override set(key: K, value: V): this {
    return super.set(key, proxy(value))
  }
}

const reactivity: engine.Reactivity = {
  reactive<T extends object>(target: T): T {
    if (target instanceof Map) return new ProxyMap(target) as unknown as T
    if (target instanceof Set) return new SvelteSet(target) as unknown as T
    return proxy(target)
  },
  shallowReactive<T extends object>(target: T): T {
    if (target instanceof Map) return new SvelteMap(target) as unknown as T
    return new SvelteSet(target as unknown as Set<unknown>) as unknown as T
  },
  ref<T>(initial: T): { value: T } {
    let value = $state.raw(initial)
    return {
      get value() {
        return value
      },
      set value(next) {
        value = next
      }
    }
  },
  shallowRef<T>(initial: T): { value: T } {
    let value = $state.raw(initial)
    return {
      get value() {
        return value
      },
      set value(next) {
        value = next
      }
    }
  },
  computed<T>(getter: () => T): { readonly value: T } {
    const value = $derived.by(getter)
    return {
      get value() {
        return value
      }
    }
  },
  toValue<T>(source: unknown): T {
    return (typeof source === 'function' ? source() : source) as T
  },
  unref<T>(source: unknown): T {
    return source as T
  },
  watch(sources, callback, options) {
    const read = () => sources.map((source) => source.value)
    let previous: unknown[] = []
    if (options?.immediate) {
      const current = untrack(read)
      callback(current, previous)
      previous = current
    } else {
      previous = untrack(read)
    }
    $effect.pre(() => {
      const current = read()
      if (current.every((value, index) => Object.is(value, previous[index]))) return
      const old = previous
      previous = current
      untrack(() => callback(current, old))
    })
  },
  onScopeDispose(fn) {
    $effect.pre(() => fn)
  },
  component() {
    return '(unknown)'
  },
  devtools() {
    return false
  }
}

const store = createStore(reactivity)

export const { clearStore, inspectStore } = store

/**
 * Creates the query engine over a typed client: a normalized entity cache
 * with SWR revalidation, request dedup, focus refetch, gc, and the
 * `useQuery`/`useInfiniteQuery`/`useWindowedQuery`/`useMutation` composables,
 * reactive through Svelte 5 runes. Call the composables while a component
 * initializes (or inside `$effect.root`): they are torn down with it.
 * Reactive inits and options are getters; results read through `.value`.
 * `operations` is the generated runtime companion (`paths.gen.ts`).
 */
export function createQueryClient<
  P extends PathsBase,
  ET extends Record<string, object> = Record<string, object>
>(api: Client<P>, operations: OperationsMap, clientOptions?: QueryClientOptions): engine.QueryClient<SvelteKind, P, ET> {
  return engine.createQueryClient<SvelteKind, P, ET>(reactivity, store, api, operations, clientOptions)
}

export type QueryClient<P extends PathsBase> = ReturnType<typeof createQueryClient<P>>
export type QueryResult<T, M = Record<string, unknown>, E = unknown> = engine.QueryResult<SvelteKind, T, M, E>
export type InfiniteQueryResult<T, M = Record<string, unknown>, E = unknown> = engine.InfiniteQueryResult<SvelteKind, T, M, E>
export type MutationResult<T, I, E = unknown> = engine.MutationResult<SvelteKind, T, I, E>
export type WindowedQueryResult<T, E = unknown> = engine.WindowedQueryResult<SvelteKind, T, E>
export type QueryOptions = engine.QueryOptions<SvelteKind>
export type UseQueryOptions = engine.UseQueryOptions<SvelteKind>
export type InfiniteQueryOptions<M> = engine.InfiniteQueryOptions<SvelteKind, M>
export type WindowedQueryOptions<M> = engine.WindowedQueryOptions<SvelteKind, M>
