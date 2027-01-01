import { describe, expectTypeOf, it } from 'vitest'
import { ref } from 'vue'
import { skip, createQueryClient } from '@nimling/nimquery/svelte'
import type { Client, EngineQueryResult, QueryResult, SvelteKind, WindowedQueryOptions } from '@nimling/nimquery/svelte'
import { operations } from './gen/paths.gen'
import type { EntityTypes, Paths } from './gen/paths.gen'
import type { Hit, HitIndex, Widget, WidgetCompact } from './gen/types.gen'

declare const api: Client<Paths>
declare const engine: ReturnType<typeof createQueryClient<Paths, EntityTypes>>
declare const compact: () => boolean

type Value<T> = Readonly<Record<'value', T>>

describe('the svelte entry', () => {
  it('builds a query client from the same client and operations', () => {
    expectTypeOf(createQueryClient<Paths, EntityTypes>(api, operations)).toEqualTypeOf(engine)
  })

  it('hands results out as read-only .value boxes', () => {
    const query = engine.useQuery('get', '/widget')
    expectTypeOf(query.data).toEqualTypeOf<Value<Widget[]>>()
    expectTypeOf(query.isLoading).toEqualTypeOf<Value<boolean>>()
    expectTypeOf(query.data).toEqualTypeOf<QueryResult<Widget[]>['data']>()
  })

  it('resolves literal variants and keeps the union for getters', () => {
    const lite = engine.useQuery('get', '/widget', { query: { compact: true } })
    expectTypeOf(lite.data).toEqualTypeOf<Value<WidgetCompact[]>>()
    const reactive = engine.useQuery('get', '/widget', () => ({ query: { compact: compact() } }))
    expectTypeOf(reactive.data).toEqualTypeOf<Value<(Widget | WidgetCompact)[]>>()
    const index = engine.useQuery('get', '/lookup', { query: { format: 'distinct' } })
    expectTypeOf(index.data).toEqualTypeOf<Value<HitIndex | undefined>>()
    const list = engine.useQuery('get', '/lookup', { query: { q: 'h' } })
    expectTypeOf(list.data).toEqualTypeOf<Value<Hit[]>>()
  })

  it('takes getters and skip for reactive inputs, never a Vue ref', () => {
    const query = engine.useQuery('get', '/widget/{id}', (skipToken) => (compact() ? { path: { id: 'x' } } : skipToken))
    expectTypeOf(query.data).toEqualTypeOf<Value<Widget | undefined>>()
    void engine.useQuery('get', '/widget', skip)
    void engine.useQuery('get', '/widget', undefined, { enabled: compact })
    void engine.useQuery('get', '/widget', undefined, { enabled: true })
    // @ts-expect-error a Vue ref is not a Svelte input
    void engine.useQuery('get', '/widget', ref({ query: { compact: true } }))
    // @ts-expect-error a Vue ref is not a Svelte input
    void engine.useQuery('get', '/widget', undefined, { enabled: ref(true) })
  })

  it('types mutations, feeds and windows with the same boxes', async () => {
    const { mutate, isPending, error } = engine.useMutation('post', '/widget')
    expectTypeOf(isPending).toEqualTypeOf<Record<'value', boolean>>()
    expectTypeOf(error.value?.kind).toEqualTypeOf<'network' | 'http' | 'api' | undefined>()
    const { data } = await mutate({ body: { name: 'x' } })
    expectTypeOf(data).toEqualTypeOf<Widget | null>()

    const feed = engine.useInfiniteQuery('post', '/search', { body: {} }, { continuation: () => null })
    expectTypeOf(feed.hasNext).toEqualTypeOf<Value<boolean>>()

    const range: WindowedQueryOptions<unknown>['range'] = () => ({ start: 0, end: 10 })
    const window = engine.useWindowedQuery('get', '/widget', undefined, {
      range,
      block: (index, size) => ({ page: index, limit: size }),
      total: (meta) => meta.count
    })
    expectTypeOf(window.total).toEqualTypeOf<Value<number | undefined>>()
  })
})

describe('the reactivity kind', () => {
  it('is exported, so a consumer can name what a query returns', () => {
    expectTypeOf<(SvelteKind & { readonly T: number })['maybeRef']>().toEqualTypeOf<number>()
  })
})

describe('the engine result', () => {
  it('is exported, so what narrow returns has a name', () => {
    expectTypeOf<ReturnType<QueryResult<Widget>['narrow']>>().toEqualTypeOf<EngineQueryResult<SvelteKind, Widget>>()
  })
})
