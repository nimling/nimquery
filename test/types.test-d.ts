import { describe, expectTypeOf, it } from 'vitest'
import { ref } from 'vue'
import type { ComputedRef } from 'vue'
import { skip, createQueryClient } from '@nimling/nimquery'
import type { Client, EngineQueryResult, QueryResult, VueKind } from '@nimling/nimquery'
import { coverage } from '@nimling/nimquery/testing'
import type { CoverageEntry, CoverageManifest } from '@nimling/nimquery/testing'
import { operations } from './gen/paths.gen'
import type {
  BodyOf,
  BodyPath,
  DefaultItemOf,
  ListItemOf,
  ListPath,
  EntityTypes,
  Paths,
  VariantParamOf
} from './gen/paths.gen'
import type { ErrorBody, Factory, Hit, HitIndex, Part, Widget, WidgetCompact } from './gen/types.gen'

declare const api: Client<Paths>
declare const engine: ReturnType<typeof createQueryClient<Paths, EntityTypes>>
declare const flag: { value: boolean }

describe('client result types', () => {
  it('resolves the payload, meta, and error kinds', async () => {
    const { data, error, meta } = await api.get('/widget/{id}', { path: { id: 'x' } })
    expectTypeOf(data).toEqualTypeOf<Widget | null>()
    expectTypeOf(meta?.count).toEqualTypeOf<number | undefined>()

    if (error?.kind === 'http') {
      // Declared statuses surface as literals; the catch-all undeclared-status
      // member overlaps every literal, so a status comparison cannot narrow
      // `body` to the declared type — it stays unknown (KNOWN LIMITATION;
      // consumers read message/status, or assert the body type themselves).
      expectTypeOf(error.status).toEqualTypeOf<404 | (number & {})>()
      expectTypeOf(error.body).toEqualTypeOf<unknown>()
      expectTypeOf<ErrorBody>().toExtend<typeof error.body>()
    }
    if (error?.kind === 'network') {
      expectTypeOf(error.status).toEqualTypeOf<null>()
    }
  })

  it('types binary responses as Blob', async () => {
    const { data } = await api.get('/widget/{id}/data', { path: { id: 'x' } })
    expectTypeOf(data).toEqualTypeOf<Blob | null>()
  })

  it('types bare (un-enveloped) operations as the whole body', async () => {
    const { data } = await api.get('/part')
    expectTypeOf(data).toEqualTypeOf<Part[] | null>()
  })

  it('requires declared path params and bodies', () => {
    // @ts-expect-error path params are required
    void api.get('/widget/{id}')
    // @ts-expect-error the body is required
    void api.post('/widget', {})
    // @ts-expect-error name must be a string
    void api.post('/widget', { body: { name: 5 } })
    // @ts-expect-error the engine requires an init when the op declares path params
    void engine.useQuery('get', '/widget/{id}')
  })

  it('rejects undeclared query params', () => {
    // @ts-expect-error bogus is not a declared query param
    void api.get('/widget', { query: { bogus: 1 } })
  })
})

describe('variant resolution through useQuery', () => {
  it('no init resolves the default member', () => {
    const query = engine.useQuery('get', '/widget')
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<Widget[]>>()
  })

  it('a literal variant case resolves that member', () => {
    const query = engine.useQuery('get', '/widget', { query: { compact: true } })
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<WidgetCompact[]>>()
  })

  it('a literal init without the param resolves the default member', () => {
    const query = engine.useQuery('get', '/widget', { query: { limit: 10 } })
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<Widget[]>>()
  })

  it('a getter init falls back to the declared union (no silent guesses)', () => {
    const query = engine.useQuery('get', '/widget', () => ({ query: { compact: true } }))
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<(Widget | WidgetCompact)[]>>()
  })

  it('a getter may return widened arrays (portal idiom); result is the union', () => {
    const tokens: string[] = ['part']
    const query = engine.useQuery('get', '/widget', () => ({ query: { with: tokens } }))
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<(Widget | WidgetCompact)[]>>()
  })

  it('string-valued variant params resolve by case key', () => {
    const lite = engine.useQuery('get', '/special', { query: { view: 'lite' } })
    expectTypeOf(lite.data).toEqualTypeOf<ComputedRef<WidgetCompact[]>>()
    const full = engine.useQuery('get', '/special', { query: { view: 'full' } })
    expectTypeOf(full.data).toEqualTypeOf<ComputedRef<Widget[]>>()
  })
})

describe('data-level variants (the member is the whole payload)', () => {
  it('a literal query case resolves the map, no case resolves the list', () => {
    const index = engine.useQuery('get', '/lookup', { query: { format: 'distinct' } })
    expectTypeOf(index.data).toEqualTypeOf<ComputedRef<HitIndex | undefined>>()
    const list = engine.useQuery('get', '/lookup', { query: { q: 'h' } })
    expectTypeOf(list.data).toEqualTypeOf<ComputedRef<Hit[]>>()
  })

  it('a body field selects the member on a POST', () => {
    const index = engine.useQuery('post', '/lookup', { body: { q: 'h', format: 'distinct' } })
    expectTypeOf(index.data).toEqualTypeOf<ComputedRef<HitIndex | undefined>>()
    const list = engine.useQuery('post', '/lookup', { body: { q: 'h' } })
    expectTypeOf(list.data).toEqualTypeOf<ComputedRef<Hit[]>>()
  })

  it('a getter keeps the full declared union', () => {
    const query = engine.useQuery('get', '/lookup', () => ({ query: { format: 'distinct' } }))
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<Hit[] | HitIndex | undefined>>()
  })

  it('the raw client returns the declared union; narrow() is its escape', async () => {
    const result = await api.get('/lookup', { query: { format: 'distinct' } })
    expectTypeOf(result.data).toEqualTypeOf<Hit[] | HitIndex | null>()
  })
})

describe('hydration resolution through useQuery', () => {
  it('literal with-tokens make their fields non-optional (null stays)', () => {
    const query = engine.useQuery('get', '/widget/{id}', {
      path: { id: 'x' },
      query: { with: ['part', 'factory'] }
    })
    type Row = NonNullable<typeof query.data.value>
    expectTypeOf<Row['parts']>().toEqualTypeOf<Part[]>()
    expectTypeOf<Row['factory']>().toEqualTypeOf<Factory | null>()
  })

  it('without the request, hydration fields stay optional', () => {
    const query = engine.useQuery('get', '/widget/{id}', { path: { id: 'x' } })
    type Row = NonNullable<typeof query.data.value>
    expectTypeOf<Row['parts']>().toEqualTypeOf<Part[] | undefined>()
  })

  it('clear-kind fields never gain a presence promise', () => {
    const query = engine.useQuery('get', '/widget/{id}', {
      path: { id: 'x' },
      query: { with: ['stat'] }
    })
    type Row = NonNullable<typeof query.data.value>
    expectTypeOf<Row['stats']>().toEqualTypeOf<Widget['stats']>()
  })
})

describe('mutation types', () => {
  it('mutate takes the declared body and resolves the response type', async () => {
    const { mutate } = engine.useMutation('post', '/widget')
    const { data } = await mutate({ body: { name: 'x' } })
    expectTypeOf(data).toEqualTypeOf<Widget | null>()
    // @ts-expect-error name must be a string
    void mutate({ body: { name: 5 } })
  })
})

describe('fitted spec-shape aliases', () => {
  it('ListPath covers exactly the GET-array endpoints', () => {
    expectTypeOf<ListPath>().toEqualTypeOf<'/widget' | '/part' | '/special' | '/slot' | '/lookup'>()
  })

  it('ListItemOf is the declared union, DefaultItemOf the variant default', () => {
    expectTypeOf<ListItemOf<'/widget'>>().toEqualTypeOf<Widget | WidgetCompact>()
    expectTypeOf<DefaultItemOf<'/widget'>>().toEqualTypeOf<Widget>()
    expectTypeOf<DefaultItemOf<'/part'>>().toEqualTypeOf<Part>()
    expectTypeOf<ListItemOf<'/lookup'>>().toEqualTypeOf<Hit>()
    expectTypeOf<DefaultItemOf<'/lookup'>>().toEqualTypeOf<Hit>()
  })

  it('VariantParamOf names the selecting param; never without one', () => {
    expectTypeOf<VariantParamOf<'/widget'>>().toEqualTypeOf<'compact'>()
    expectTypeOf<VariantParamOf<'/part'>>().toEqualTypeOf<never>()
    expectTypeOf<VariantParamOf<'/lookup', 'post'>>().toEqualTypeOf<'format'>()
  })

  it('BodyPath and BodyOf expose the write surface', () => {
    expectTypeOf<BodyPath<'post'>>().toEqualTypeOf<'/widget' | '/search' | '/lookup'>()
    expectTypeOf<BodyOf<'post', '/widget'>['name']>().toEqualTypeOf<string>()
    expectTypeOf<BodyOf<'put', '/widget/{id}'>['description']>().toEqualTypeOf<
      string | null | undefined
    >()
  })
})

describe('useQuery init forms (the consumer grammar)', () => {
  it('a literal through a plain variable widens -> honest union', () => {
    const init = { query: { compact: true } }
    const query = engine.useQuery('get', '/widget', init)
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<(Widget | WidgetCompact)[]>>()
  })

  it('a literal through an as-const variable keeps resolution', () => {
    const init = { query: { compact: true } } as const
    const query = engine.useQuery('get', '/widget', init)
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<WidgetCompact[]>>()
  })

  it('explicit undefined with options resolves the default member', () => {
    const query = engine.useQuery('get', '/widget', undefined, { staleTime: 1000 })
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<Widget[]>>()
  })

  it('a ref init falls back to the union', () => {
    const query = engine.useQuery('get', '/widget', ref({ query: { compact: true } }))
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<(Widget | WidgetCompact)[]>>()
  })

  it('the skip constant as a direct init falls back to the union', () => {
    const query = engine.useQuery('get', '/widget', skip)
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<(Widget | WidgetCompact)[]>>()
  })

  it('a skip-getter on a detail op resolves the declared single response', () => {
    const query = engine.useQuery('get', '/widget/{id}', (skipToken) =>
      flag.value ? { path: { id: 'x' } } : skipToken
    )
    expectTypeOf(query.data).toEqualTypeOf<ComputedRef<Widget | undefined>>()
  })

  it('rejects typo\'d options and undeclared init keys in every form', () => {
    // @ts-expect-error staletime is not an option
    void engine.useQuery('get', '/widget', undefined, { staletime: 1 })
    // @ts-expect-error top-level init keys are checked
    void engine.useQuery('get', '/widget', { bodyy: {} })
  })

  it('persist is a useQuery option only — feeds do not persist', () => {
    void engine.useQuery('get', '/widget', undefined, { persist: true })
    void engine.useInfiniteQuery('post', '/search', { body: {} }, {
      continuation: () => null,
      // @ts-expect-error feeds do not persist
      persist: true
    })
  })
})

describe('useQuery result members', () => {
  it('meta is the envelope minus the payload', () => {
    const query = engine.useQuery('get', '/widget')
    expectTypeOf(query.meta.value?.count).toEqualTypeOf<number | undefined>()
    expectTypeOf(query.meta.value?.pagination?.next).toEqualTypeOf<string | undefined>()
    // the payload key is gone from the meta
    expectTypeOf<'data'>().not.toExtend<keyof NonNullable<typeof query.meta.value>>()
  })

  it('single-response ops type data with | undefined, list ops without', () => {
    const list = engine.useQuery('get', '/widget')
    expectTypeOf(list.data.value).toEqualTypeOf<Widget[]>()
    const detail = engine.useQuery('get', '/widget/{id}', { path: { id: 'x' } })
    expectTypeOf(detail.data.value).toEqualTypeOf<Widget | undefined>()
  })

  it('binary and bare ops resolve through the engine too', () => {
    const blob = engine.useQuery('get', '/widget/{id}/data', { path: { id: 'x' } })
    expectTypeOf(blob.data.value).toEqualTypeOf<Blob | undefined>()
    const bare = engine.useQuery('get', '/part')
    expectTypeOf(bare.data.value).toEqualTypeOf<Part[]>()
  })

  it('narrow() constrains within the declared union', () => {
    const query = engine.useQuery('get', '/widget', () => ({ query: {} }))
    const narrowed = query.narrow<Widget[]>()
    expectTypeOf(narrowed.data).toEqualTypeOf<ComputedRef<Widget[]>>()
    // @ts-expect-error ErrorBody[] is not within the declared union
    void query.narrow<ErrorBody[]>()
  })

  it('status, fetch state, and control members keep their shapes', () => {
    const query = engine.useQuery('get', '/widget')
    expectTypeOf(query.status.value).toEqualTypeOf<'pending' | 'error' | 'success'>()
    expectTypeOf(query.fetchStatus.value).toEqualTypeOf<'fetching' | 'idle'>()
    expectTypeOf(query.isPlaceholder.value).toEqualTypeOf<boolean>()
    expectTypeOf(query.refetch).toEqualTypeOf<() => void>()
    expectTypeOf(query.suspense).toEqualTypeOf<() => Promise<void>>()
  })
})

describe('useMutation types', () => {
  it('requires the init when the op declares path or body', () => {
    const { mutate } = engine.useMutation('post', '/widget')
    // @ts-expect-error init is required
    void mutate()
    // @ts-expect-error body is required
    void mutate({})
  })

  it('data stays nullable even without an error (the before-hook abort case)', async () => {
    const { mutate } = engine.useMutation('post', '/widget')
    const { data, error } = await mutate({ body: { name: 'x' } })
    if (error === null) {
      expectTypeOf(data).toEqualTypeOf<Widget | null>()
    }
  })

  it('delete ops resolve the deleted record and typed errors', async () => {
    const { mutate, error } = engine.useMutation('delete', '/widget/{id}')
    const { data } = await mutate({ path: { id: 'x' } })
    expectTypeOf(data).toEqualTypeOf<Widget | null>()
    expectTypeOf(error.value?.message).toEqualTypeOf<string | undefined>()
  })

  it('multipart bodies accept Blob | File', () => {
    const { mutate } = engine.useMutation('put', '/widget/{id}/data')
    void mutate({ path: { id: 'x' }, body: { file: new Blob(['x']) } })
    // @ts-expect-error file must be a Blob or File
    void mutate({ path: { id: 'x' }, body: { file: 'nope' } })
  })
})

describe('useInfiniteQuery types', () => {
  it('flattens the element type and types the continuation meta', () => {
    const feed = engine.useInfiniteQuery(
      'post',
      '/search',
      { body: { q: 'x' } },
      {
        continuation: (meta) => {
          expectTypeOf(meta.count).toEqualTypeOf<number>()
          expectTypeOf(meta.pagination?.next).toEqualTypeOf<string | undefined>()
          return meta.pagination?.next ?? null
        }
      }
    )
    expectTypeOf(feed.data.value).toEqualTypeOf<Widget[]>()
    expectTypeOf(feed.hasNext.value).toEqualTypeOf<boolean>()
    expectTypeOf(feed.fetchNext).toEqualTypeOf<() => Promise<void>>()
  })

  it('accepts getter inits and requires the continuation option', () => {
    void engine.useInfiniteQuery(
      'post',
      '/search',
      (skipToken) => (flag.value ? { body: {} } : skipToken),
      { continuation: (meta) => meta.pagination?.next ?? null }
    )
    // @ts-expect-error continuation is required
    void engine.useInfiniteQuery('post', '/search', { body: {} }, {})
  })
})

describe('useWindowedQuery types', () => {
  it('types sparse rows, callbacks, and the range input', () => {
    const query = engine.useWindowedQuery(
      'get',
      '/widget',
      { query: {} },
      {
        range: () => ({ start: 0, end: 10 }),
        block: (index, size) => ({ page: index + 1, limit: size }),
        total: (meta) => {
          expectTypeOf(meta.pagination?.total).toEqualTypeOf<number | undefined>()
          return meta.pagination?.total
        }
      }
    )
    expectTypeOf(query.rows.value).toEqualTypeOf<(Widget | WidgetCompact | undefined)[]>()
    expectTypeOf(query.total.value).toEqualTypeOf<number | undefined>()
    expectTypeOf(query.refetch).toEqualTypeOf<() => void>()
  })
})

describe('prefetch and hooks', () => {
  it('prefetch enforces required inits', () => {
    void engine.prefetch('get', '/widget')
    void engine.prefetch('get', '/widget/{id}', { path: { id: 'x' } })
    // @ts-expect-error path params are required
    void engine.prefetch('get', '/widget/{id}')
  })

  it('hooks receive typed contexts and errors', () => {
    engine.hook('before', (context) => {
      expectTypeOf(context.kind).toEqualTypeOf<'query' | 'mutation'>()
      expectTypeOf(context.resource).toEqualTypeOf<string | null>()
    })
    engine.hook('onError', (_context, error) => {
      expectTypeOf(error.message).toEqualTypeOf<string>()
      if (error.kind === 'network') expectTypeOf(error.status).toEqualTypeOf<null>()
    })
  })
})

describe('cache API types', () => {
  it('readQuery and updateQuery type the data from the operation', () => {
    const cached = engine.readQuery('get', '/widget')
    expectTypeOf(cached).toEqualTypeOf<(Widget | WidgetCompact)[] | undefined>()

    engine.updateQuery('get', '/widget', undefined, (rows) => {
      expectTypeOf(rows).toEqualTypeOf<(Widget | WidgetCompact)[]>()
    })
    // @ts-expect-error the replacement must match the declared response
    engine.updateQuery('get', '/widget', undefined, () => 'nope')
  })

  it('updateEntity types the patch from the declared entity', () => {
    engine.updateEntity('Widget', 'w1', { name: 'x' })
    engine.updateEntity('Widget', 'w1', (record) => {
      expectTypeOf(record).toEqualTypeOf<Widget>()
    })
    // @ts-expect-error bogus is not a Widget field
    engine.updateEntity('Widget', 'w1', { bogus: 1 })
    // @ts-expect-error Gadget is not a declared entity
    engine.updateEntity('Gadget', 'g1', {})
    // @ts-expect-error Part is a component but not a declared entity
    engine.detachEntity('Part', 'p1')
  })
})

describe('coverage types', () => {
  it('an annotated manifest is exhaustive over the generated operations', () => {
    const manifest: CoverageManifest<typeof operations> = {
      '/widget': { get: { tested: 'widgets.spec.ts' }, post: { tested: 'widgets.spec.ts' } },
      '/widget/{id}': {
        get: { tested: 'widgets.spec.ts' },
        put: { tested: 'widgets.spec.ts' },
        delete: { tested: 'widgets.spec.ts' }
      },
      '/widget/{id}/data': { get: { skipped: 'binary' }, put: { skipped: 'binary' } },
      '/part': { get: { tested: 'parts.spec.ts' } },
      '/search': { post: { tested: 'search.spec.ts' } },
      '/status': { get: { skipped: 'infra endpoint' } },
      '/graph': { get: { tested: 'graph.spec.ts' } },
      '/special': { get: { tested: 'special.spec.ts' } },
      '/slot': { get: { tested: 'slots.spec.ts' } },
      '/lookup': { get: { tested: 'lookup.spec.ts' }, post: { tested: 'lookup.spec.ts' } },
      '/lookup/raw': { get: { skipped: 'inline union member' } }
    }
    expectTypeOf(coverage(operations, manifest).missing).toEqualTypeOf<
      { method: string; path: string }[]
    >()

    // @ts-expect-error every declared path must appear
    const incomplete: CoverageManifest<typeof operations> = {
      '/widget': { get: { tested: 'x' }, post: { tested: 'x' } }
    }
    void incomplete
    // @ts-expect-error every declared method must appear
    const partial: CoverageManifest<typeof operations>['/widget/{id}'] = {
      get: { tested: 'x' },
      put: { tested: 'x' }
    }
    void partial
  })

  it('an entry is tested or skipped, never both, never neither', () => {
    // @ts-expect-error an entry cannot claim both
    const both: CoverageEntry = { tested: 'x.spec.ts', skipped: 'reason' }
    void both
    // @ts-expect-error an entry must decide one way
    const neither: CoverageEntry = {}
    void neither
  })
})

describe('the reactivity kind', () => {
  it('is exported, so a consumer can name what a query returns', () => {
    expectTypeOf<(VueKind & { readonly T: number })['computed']>().toEqualTypeOf<ComputedRef<number>>()
  })
})

describe('the engine result', () => {
  it('is exported, so what narrow returns has a name', () => {
    expectTypeOf<ReturnType<QueryResult<Widget>['narrow']>>().toEqualTypeOf<EngineQueryResult<VueKind, Widget>>()
  })
})
