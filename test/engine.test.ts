import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { createClient } from '../runtime/client'
import { createQueryClient } from '../runtime/query'
import { clearStore, inspectStore } from '../runtime/store'
import type { Paths } from './gen/paths.gen'
import { entities, operations, type EntityTypes } from './gen/paths.gen'
import type { Widget } from './gen/types.gen'

const widget = (id: string, rest: Partial<Widget> = {}): Widget => ({
  id,
  name: `Widget ${id}`,
  created_at: '2026-01-01T00:00:00Z',
  status: 'active',
  ...rest
})

const envelope = (data: unknown, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({ count: Array.isArray(data) ? data.length : 1, request_id: 'r', ...extra, data }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )

const errorResponse = (status: number, message: string) =>
  new Response(JSON.stringify({ message, request_id: 'r' }), {
    status,
    headers: { 'content-type': 'application/json' }
  })

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>

function setup(handler: Handler, clientOptions?: { staleTime?: number; gcTime?: number }) {
  const calls: URL[] = []
  const api = createClient<Paths>({
    baseURL: 'http://api.test',
    operations,
    fetch: async (input, init) => {
      const url = new URL(String(input))
      calls.push(url)
      return handler(url, init ?? {})
    }
  })
  const engine = createQueryClient<Paths, EntityTypes>(api, operations, { entities, ...clientOptions })
  return { engine, calls }
}

/** Settles fake fetch round-trips (microtasks only — no timers involved).
 * Generous depth: a chained refetch (invalidate-mid-flight) spans two full
 * request pipelines, each several awaits deep. */
async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await nextTick()
}

let scopes: EffectScope[] = []
function inScope<T>(fn: () => T): T {
  const scope = effectScope()
  scopes.push(scope)
  return scope.run(fn)!
}

beforeEach(() => {
  clearStore()
  vi.useFakeTimers()
})

afterEach(() => {
  for (const scope of scopes) scope.stop()
  scopes = []
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useQuery', () => {
  it('fetches on mount; array ops default to [] before data arrives', async () => {
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    const query = inScope(() => engine.useQuery('get', '/widget'))
    expect(query.data.value).toEqual([])
    expect(query.status.value).toBe('pending')
    expect(query.isLoading.value).toBe(true)
    await flush()
    expect(calls).toHaveLength(1)
    expect(query.status.value).toBe('success')
    expect(query.data.value).toHaveLength(1)
    expect(query.data.value[0].id).toBe('w1')
    expect(query.meta.value?.count).toBe(1)
  })

  it('dedups identical keys across observers to one request and shares the data', async () => {
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    const first = inScope(() => engine.useQuery('get', '/widget'))
    const second = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(calls).toHaveLength(1)
    expect(first.data.value).toEqual(second.data.value)
  })

  it('serves fresh cache without refetching, revalidates once stale (SWR)', async () => {
    let version = 0
    const { engine, calls } = setup(() => envelope([widget('w1', { name: `v${++version}` })]))
    inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(calls).toHaveLength(1)

    const fresh = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(calls).toHaveLength(1)
    expect(fresh.data.value[0].name).toBe('v1')

    vi.advanceTimersByTime(21_000)
    const stale = inScope(() => engine.useQuery('get', '/widget'))
    expect(stale.status.value).toBe('success')
    expect(stale.data.value[0].name).toBe('v1')
    expect(stale.isFetching.value).toBe(true)
    await flush()
    expect(calls).toHaveLength(2)
    expect(stale.data.value[0].name).toBe('v2')
  })

  it('refetches when a reactive init changes the key', async () => {
    const { engine, calls } = setup((url) =>
      envelope(widget(url.pathname.split('/').pop() ?? ''))
    )
    const id = ref('w1')
    const query = inScope(() =>
      engine.useQuery('get', '/widget/{id}', () => ({ path: { id: id.value } }))
    )
    await flush()
    expect(query.data.value?.id).toBe('w1')

    id.value = 'w2'
    await flush()
    expect(calls).toHaveLength(2)
    expect(query.data.value?.id).toBe('w2')
  })

  it('skip idles the query and refetch is a no-op until inputs are ready', async () => {
    const { engine, calls } = setup((url) => envelope(widget(url.pathname.split('/').pop() ?? '')))
    const id = ref<string | null>(null)
    const query = inScope(() =>
      engine.useQuery('get', '/widget/{id}', (skipToken) =>
        id.value ? { path: { id: id.value } } : skipToken
      )
    )
    await flush()
    expect(calls).toHaveLength(0)
    expect(query.status.value).toBe('pending')
    query.refetch()
    await flush()
    expect(calls).toHaveLength(0)

    id.value = 'w1'
    await flush()
    expect(calls).toHaveLength(1)
    expect(query.data.value?.id).toBe('w1')
  })

  it('enabled gates fetching reactively', async () => {
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    const enabled = ref(false)
    inScope(() => engine.useQuery('get', '/widget', undefined, { enabled }))
    await flush()
    expect(calls).toHaveLength(0)

    enabled.value = true
    await flush()
    expect(calls).toHaveLength(1)
  })

  it('exposes errors, runs onError hooks, and recovers on refetch', async () => {
    let fail = true
    const { engine, calls } = setup(() =>
      fail ? errorResponse(500, 'exploded') : envelope([widget('w1')])
    )
    const seen: unknown[] = []
    engine.hook('onError', (_context, error) => seen.push(error.message))
    const query = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(query.status.value).toBe('error')
    expect(query.error.value?.message).toBe('exploded')
    expect(seen).toEqual(['exploded'])

    fail = false
    query.refetch()
    await flush()
    expect(calls).toHaveLength(2)
    expect(query.status.value).toBe('success')
    expect(query.error.value).toBeNull()
  })

  it('invalidate() refetches active observers even when fresh', async () => {
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(calls).toHaveLength(1)
    engine.invalidate()
    await flush()
    expect(calls).toHaveLength(2)
  })

  it('a key invalidated mid-flight refetches once after the stale response settles', async () => {
    let release!: (response: Response) => void
    let pending: Promise<Response> | null = new Promise((r) => (release = r))
    const { engine, calls } = setup(() => {
      const current = pending
      pending = null
      return current ?? envelope([widget('w1', { name: 'after-mutation' })])
    })
    const query = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(calls).toHaveLength(1)

    engine.invalidate()
    release(envelope([widget('w1', { name: 'stale' })]))
    await flush()
    expect(calls).toHaveLength(2)
    expect(query.data.value[0].name).toBe('after-mutation')
  })

  it('gc drops an unobserved key after gcTime; an observed key survives', async () => {
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    const shortLived = effectScope()
    scopes.push(shortLived)
    shortLived.run(() => engine.useQuery('get', '/widget'))
    inScope(() => engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' } }))
    await flush()
    expect(calls).toHaveLength(2)

    shortLived.stop()
    vi.advanceTimersByTime(300_001)
    await flush()

    const remounted = inScope(() => engine.useQuery('get', '/widget'))
    expect(remounted.status.value).toBe('pending')
    const detail = inScope(() => engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' } }))
    expect(detail.status.value).toBe('success')
  })

  it('keepPreviousData holds the old key\'s data and flags isPlaceholder', async () => {
    const { engine } = setup((url) =>
      envelope([widget(url.searchParams.get('q') === 'b' ? 'w2' : 'w1')])
    )
    const q = ref('a')
    const query = inScope(() =>
      engine.useQuery('get', '/widget', () => ({ query: { q: q.value } }), {
        keepPreviousData: true
      })
    )
    await flush()
    expect(query.data.value[0].id).toBe('w1')

    let placeholderSeen = false
    q.value = 'b'
    await nextTick()
    placeholderSeen = query.isPlaceholder.value
    expect(query.data.value[0].id).toBe('w1')
    await flush()
    expect(placeholderSeen).toBe(true)
    expect(query.isPlaceholder.value).toBe(false)
    expect(query.data.value[0].id).toBe('w2')
  })

  it('suspense() resolves once the first load settles', async () => {
    const { engine } = setup(() => envelope([widget('w1')]))
    const query = inScope(() => engine.useQuery('get', '/widget'))
    let settled = false
    void query.suspense().then(() => (settled = true))
    expect(settled).toBe(false)
    await flush()
    expect(settled).toBe(true)
    expect(query.data.value).toHaveLength(1)
  })

  it('refetches stale observers on tab focus', async () => {
    const listeners: (() => void)[] = []
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (_: string, fn: () => void) => listeners.push(fn)
    })
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(calls).toHaveLength(1)

    for (const fn of listeners) fn()
    await flush()
    expect(calls).toHaveLength(1)

    vi.advanceTimersByTime(21_000)
    for (const fn of listeners) fn()
    await flush()
    expect(calls).toHaveLength(2)
  })

  it('warns once per offence about undeclared query params in dev', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { engine } = setup(() => envelope([widget('w1')]))
    inScope(() =>
      // @ts-expect-error bogus is not a declared param — that is the point
      engine.useQuery('get', '/widget', { query: { bogus: 1 } })
    )
    await flush()
    engine.invalidate()
    await flush()
    const offences = warn.mock.calls.filter((call) => String(call[0]).includes('bogus'))
    expect(offences).toHaveLength(1)
  })

  it('prefetch warms the cache so a mounting query serves without fetching', async () => {
    const { engine, calls } = setup(() => envelope([widget('w1')]))
    await engine.prefetch('get', '/widget')
    expect(calls).toHaveLength(1)
    const query = inScope(() => engine.useQuery('get', '/widget'))
    expect(query.status.value).toBe('success')
    await flush()
    expect(calls).toHaveLength(1)
  })
})

describe('entity store integration', () => {
  it('shares one live entity across list and detail keys', async () => {
    const { engine } = setup((url) =>
      url.pathname === '/widget' ? envelope([widget('w1')]) : envelope(widget('w1'))
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    const detail = inScope(() => engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' } }))
    await flush()
    expect(list.data.value[0]).toBe(detail.data.value)
  })

  it('a mutation response updates every query referencing the entity, synchronously', async () => {
    const { engine } = setup((url, init) =>
      init.method === 'PUT'
        ? envelope(widget('w1', { name: 'renamed' }))
        : envelope([widget('w1')])
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(list.data.value[0].name).toBe('Widget w1')

    const { mutate } = inScope(() => engine.useMutation('put', '/widget/{id}'))
    await mutate({ path: { id: 'w1' }, body: { name: 'renamed' } })
    expect(list.data.value[0].name).toBe('renamed')
  })

  it('materializes requested-but-absent hydration fields ([] / null) on first fetch', async () => {
    const { engine } = setup(() => envelope(widget('w1')))
    const query = inScope(() =>
      engine.useQuery('get', '/widget/{id}', {
        path: { id: 'w1' },
        query: { with: ['part', 'factory'] }
      })
    )
    await flush()
    expect(query.data.value?.parts).toEqual([])
    expect(query.data.value?.factory).toBeNull()
  })

  it('clears stale hydration values when a requested field disappears from the wire', async () => {
    let expanded = true
    const { engine } = setup(() =>
      envelope(
        expanded
          ? widget('w1', {
              parts: [{ id: 'p1', name: 'Part' }],
              factory: { id: 'f1', name: 'Factory' },
              stats: { views: 3 }
            })
          : widget('w1')
      )
    )
    const query = inScope(() =>
      engine.useQuery('get', '/widget/{id}', {
        path: { id: 'w1' },
        query: { with: ['part', 'factory', 'stat'] }
      })
    )
    await flush()
    expect(query.data.value?.parts).toHaveLength(1)
    expect(query.data.value?.stats).toEqual({ views: 3 })

    expanded = false
    engine.invalidate()
    await flush()
    expect(query.data.value?.parts).toEqual([])
    expect(query.data.value?.factory).toBeNull()
    expect(query.data.value?.stats).toBeUndefined()
  })

  it('a response WITHOUT the hydration request leaves hydrated fields alone', async () => {
    let first = true
    const { engine } = setup(() => {
      const body = first
        ? widget('w1', { parts: [{ id: 'p1', name: 'Part' }] })
        : widget('w1')
      first = false
      return envelope(body)
    })
    const hydratedQuery = inScope(() =>
      engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' }, query: { with: ['part'] } })
    )
    await flush()
    inScope(() => engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' } }))
    await flush()
    expect(hydratedQuery.data.value?.parts).toHaveLength(1)
  })
})

describe('useMutation', () => {
  it('resolves [data, null], upserts the entity, and refetches mounted queries', async () => {
    let listVersion = 0
    let releasePost!: (response: Response) => void
    const { engine, calls } = setup((url, init) => {
      if (init.method === 'POST') return new Promise((r) => (releasePost = r))
      listVersion++
      return envelope([widget('w1')])
    })
    inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(listVersion).toBe(1)

    const { mutate, isPending } = inScope(() => engine.useMutation('post', '/widget'))
    const done = mutate({ body: { name: 'Widget w9' } })
    await nextTick()
    expect(isPending.value).toBe(true)
    releasePost(envelope(widget('w9')))
    const { data, error } = await done
    expect(error).toBeNull()
    expect(data?.id).toBe('w9')
    expect(isPending.value).toBe(false)
    await flush()
    expect(listVersion).toBe(2)
    expect(calls.filter((url) => url.pathname === '/widget')).toHaveLength(3)
  })

  it('a rejecting before hook silently aborts: [null, null], no request', async () => {
    const { engine, calls } = setup(() => envelope(widget('w1')))
    engine.hook('before', () => {
      throw new Error('cancelled')
    })
    const { mutate } = inScope(() => engine.useMutation('post', '/widget'))
    const { data, error } = await mutate({ body: { name: 'x' } })
    expect(data).toBeNull()
    expect(error).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('errors resolve [null, error], set the error ref, and run onError hooks', async () => {
    const { engine } = setup(() => errorResponse(400, 'invalid'))
    const seen: string[] = []
    engine.hook('onError', (context, error) => seen.push(`${context.kind}:${error.message}`))
    const { mutate, error } = inScope(() => engine.useMutation('post', '/widget'))
    const { data, error: err } = await mutate({ body: { name: 'x' } })
    expect(data).toBeNull()
    expect(err?.message).toBe('invalid')
    expect(error.value?.message).toBe('invalid')
    expect(seen).toEqual(['mutation:invalid'])
  })

  it('after hooks receive the response data and the context resource', async () => {
    const { engine } = setup(() => envelope(widget('w1')))
    const seen: unknown[] = []
    engine.hook('after', (context, data) => seen.push([context.resource, (data as Widget).id]))
    const { mutate } = inScope(() => engine.useMutation('post', '/widget'))
    await mutate({ body: { name: 'x' } })
    expect(seen).toEqual([['Widget', 'w1']])
  })

  it('delete mutations invalidate without writing an entity', async () => {
    const { engine, calls } = setup((_url, init) =>
      init.method === 'DELETE' ? new Response(null, { status: 204 }) : envelope([widget('w1')])
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    const { mutate } = inScope(() => engine.useMutation('delete', '/widget/{id}'))
    const { error } = await mutate({ path: { id: 'w1' } })
    expect(error).toBeNull()
    await flush()
    expect(calls.filter((url) => url.pathname === '/widget')).toHaveLength(2)
    expect(list.data.value).toHaveLength(1)
  })
})

describe('engine edges', () => {
  it('caps the mutation log at 50 records', async () => {
    const { engine } = setup(() => envelope(widget('w1')))
    const { mutate } = inScope(() => engine.useMutation('post', '/widget'))
    for (let i = 0; i < 55; i++) await mutate({ body: { name: `w${i}` } })
    expect(engine.inspect().mutations).toHaveLength(50)
  })

  it('stores non-entity results verbatim without touching the entity map', async () => {
    const { engine } = setup(
      () =>
        new Response(JSON.stringify({ count: 1, request_id: 'r', data: 'all good' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )
    const query = inScope(() => engine.useQuery('get', '/status'))
    await flush()
    expect(query.data.value).toBe('all good')
    expect(inspectStore().entities).toHaveLength(0)
  })
})

describe('declared-only normalization', () => {
  it('undeclared shapes are document-cached: no shared records, no cross-query liveness', async () => {
    const { engine } = setup(
      () =>
        new Response(JSON.stringify([{ id: 'p1', name: 'Part One' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )
    const bare = inScope(() => engine.useQuery('get', '/part'))
    await flush()
    expect(bare.data.value[0].name).toBe('Part One')
    expect(inspectStore().entities).toHaveLength(0)
  })

  it('variant list ops normalize by the member the init selects', async () => {
    const { engine } = setup((url) =>
      url.pathname === '/widget' ? envelope([widget('w1')]) : envelope(widget('w1'))
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(inspectStore().entities.map((entry) => entry.id)).toEqual(['Widget:w1'])
    const detail = inScope(() => engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' } }))
    await flush()
    expect(list.data.value[0]).toBe(detail.data.value)
  })
})

describe('optimistic mutations', () => {
  it('updates apply to the cached record immediately and reconcile on success', async () => {
    let releasePut!: (response: Response) => void
    const { engine } = setup((url, init) =>
      init.method === 'PUT' ? new Promise((r) => (releasePut = r)) : envelope([widget('w1')])
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(list.data.value[0].name).toBe('Widget w1')

    const { mutate } = inScope(() => engine.useMutation('put', '/widget/{id}'))
    const done = mutate({ path: { id: 'w1' }, body: { name: 'renamed' } }, { optimistic: true })
    await nextTick()
    expect(list.data.value[0].name).toBe('renamed')

    releasePut(envelope(widget('w1', { name: 'renamed' })))
    const { error } = await done
    expect(error).toBeNull()
    expect(list.data.value[0].name).toBe('renamed')
  })

  it('a failed optimistic update rolls the record back', async () => {
    let releasePut!: (response: Response) => void
    const { engine } = setup((url, init) =>
      init.method === 'PUT' ? new Promise((r) => (releasePut = r)) : envelope([widget('w1')])
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()

    const { mutate } = inScope(() => engine.useMutation('put', '/widget/{id}'))
    const done = mutate({ path: { id: 'w1' }, body: { name: 'renamed' } }, { optimistic: true })
    await nextTick()
    expect(list.data.value[0].name).toBe('renamed')

    releasePut(errorResponse(500, 'nope'))
    const { error } = await done
    expect(error?.message).toBe('nope')
    expect(list.data.value[0].name).toBe('Widget w1')
  })

  it('optimistic deletes remove the row from every list immediately, and restore on error', async () => {
    let fail = true
    let releaseDelete!: (response: Response) => void
    const { engine } = setup((url, init) =>
      init.method === 'DELETE'
        ? new Promise((r) => (releaseDelete = r))
        : envelope([widget('w1'), widget('w2')])
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(list.data.value).toHaveLength(2)

    const { mutate } = inScope(() => engine.useMutation('delete', '/widget/{id}'))
    const first = mutate({ path: { id: 'w1' } }, { optimistic: true })
    await nextTick()
    expect(list.data.value.map((row) => row.id)).toEqual(['w2'])

    releaseDelete(errorResponse(500, 'nope'))
    await first
    expect(list.data.value.map((row) => row.id)).toEqual(['w1', 'w2'])

    fail = false
    const second = mutate({ path: { id: 'w1' } }, { optimistic: true })
    await nextTick()
    expect(list.data.value.map((row) => row.id)).toEqual(['w2'])
    releaseDelete(new Response(null, { status: 204 }))
    const { error } = await second
    expect(error).toBeNull()
    void fail
  })

  it('optimistic without a cached record warns and proceeds normally', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { engine } = setup((url, init) =>
      init.method === 'PUT' ? envelope(widget('w9', { name: 'renamed' })) : envelope([widget('w1')])
    )
    const { mutate } = inScope(() => engine.useMutation('put', '/widget/{id}'))
    const { data, error } = await mutate(
      { path: { id: 'w9' }, body: { name: 'renamed' } },
      { optimistic: true }
    )
    expect(error).toBeNull()
    expect(data?.name).toBe('renamed')
    expect(warn.mock.calls.some((call) => String(call[0]).includes('optimistic'))).toBe(true)
  })
})

describe('the cache API', () => {
  it('readQuery returns the cached data for an operation', async () => {
    const { engine } = setup(() => envelope([widget('w1')]))
    inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(engine.readQuery('get', '/widget')?.[0]?.id).toBe('w1')
    expect(engine.readQuery('get', '/widget', { query: { q: 'other' } })).toBeUndefined()
  })

  it('updateQuery mutates a cached list in place and undoes (manual create optimism)', async () => {
    const { engine } = setup(() => envelope([widget('w1')]))
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()

    const undo = engine.updateQuery('get', '/widget', undefined, (rows) => {
      rows.unshift(widget('temp'))
    })
    expect(list.data.value.map((row) => row.id)).toEqual(['temp', 'w1'])
    undo()
    expect(list.data.value.map((row) => row.id)).toEqual(['w1'])
  })

  it('updateQuery accepts a replacement value and undoes back to the original', async () => {
    const { engine } = setup(() => envelope([widget('w1')]))
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()

    const undo = engine.updateQuery('get', '/widget', undefined, () => [widget('w9')])
    expect(list.data.value.map((row) => row.id)).toEqual(['w9'])
    undo()
    expect(list.data.value.map((row) => row.id)).toEqual(['w1'])
  })

  it('updateEntity patches the shared record across queries and undoes', async () => {
    const { engine } = setup((url) =>
      url.pathname === '/widget' ? envelope([widget('w1')]) : envelope(widget('w1'))
    )
    const list = inScope(() => engine.useQuery('get', '/widget'))
    const detail = inScope(() => engine.useQuery('get', '/widget/{id}', { path: { id: 'w1' } }))
    await flush()

    const undo = engine.updateEntity('Widget', 'w1', { name: 'patched' })
    expect(list.data.value[0].name).toBe('patched')
    expect(detail.data.value?.name).toBe('patched')
    undo()
    expect(list.data.value[0].name).toBe('Widget w1')
  })

  it('detachEntity removes the record from every list and undoes', async () => {
    const { engine } = setup(() => envelope([widget('w1'), widget('w2')]))
    const list = inScope(() => engine.useQuery('get', '/widget'))
    await flush()

    const undo = engine.detachEntity('Widget', 'w1')
    expect(list.data.value.map((row) => row.id)).toEqual(['w2'])
    undo()
    expect(list.data.value.map((row) => row.id)).toEqual(['w1', 'w2'])
  })

  it('cache operations on unknown keys or records are no-ops', async () => {
    const { engine } = setup(() => envelope([widget('w1')]))
    expect(engine.readQuery('get', '/widget')).toBeUndefined()
    engine.updateQuery('get', '/widget', undefined, () => {
      throw new Error('must not run')
    })
    engine.updateEntity('Widget', 'missing', { name: 'x' })()
    engine.detachEntity('Widget', 'missing')()
  })
})

describe('compound keys and document expansion', () => {
  const slotEnvelope = (rows: unknown[]) =>
    new Response(JSON.stringify({ count: rows.length, request_id: 'r', data: rows }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })

  it('compound-key entities share one record per key tuple', async () => {
    const { engine } = setup(() => slotEnvelope([{ widget_id: 'w1', day: 'mon', label: 'A' }]))
    const first = inScope(() => engine.useQuery('get', '/slot'))
    const second = inScope(() => engine.useQuery('get', '/slot', { query: { include: [] } }))
    await flush()
    expect(inspectStore().entities.map((entry) => entry.id)).toEqual(['Slot:w1|mon'])
    expect(first.data.value[0]).toBe(second.data.value[0])
  })

  it('x-expansions ops materialize requested-but-absent fields via their own param', async () => {
    const { engine } = setup(() => slotEnvelope([{ widget_id: 'w1', day: 'mon', label: 'A' }]))
    const query = inScope(() => engine.useQuery('get', '/slot', { query: { include: ['part'] } }))
    await flush()
    expect(query.data.value[0].parts).toEqual([])
  })

  it('document results also materialize requested expansion fields', async () => {
    const { engine } = setup(() => envelope(widget('w1')))
    const engineNoEntities = createQueryClient<Paths>(
      createClient<Paths>({
        baseURL: 'http://api.test',
        operations,
        fetch: async () => envelope(widget('w1'))
      }),
      operations
    )
    void engine
    const query = inScope(() =>
      engineNoEntities.useQuery('get', '/widget/{id}', {
        path: { id: 'w1' },
        query: { with: ['part', 'factory'] }
      })
    )
    await flush()
    expect(inspectStore().entities).toHaveLength(0)
    expect(query.data.value?.parts).toEqual([])
    expect(query.data.value?.factory).toBeNull()
  })

  it('updateEntity accepts the key-object form for compound keys', async () => {
    const { engine } = setup(() => slotEnvelope([{ widget_id: 'w1', day: 'mon', label: 'A' }]))
    const list = inScope(() => engine.useQuery('get', '/slot'))
    await flush()
    const undo = engine.updateEntity('Slot', { widget_id: 'w1', day: 'mon' }, { label: 'B' })
    expect(list.data.value[0].label).toBe('B')
    undo()
    expect(list.data.value[0].label).toBe('A')
  })
})

describe('data-level variants', () => {
  const hit = { id: 'h1', name: 'Hit One' }
  const index = { gadget: { h1: hit } }

  it('the selected member decides the array default and the storage mode', async () => {
    const { engine } = setup((url) =>
      url.searchParams.get('format') === 'distinct' ? envelope(index) : envelope([hit])
    )
    const list = inScope(() => engine.useQuery('get', '/lookup', { query: { q: 'h' } }))
    const map = inScope(() => engine.useQuery('get', '/lookup', { query: { q: 'h', format: 'distinct' } }))
    expect(list.data.value).toEqual([])
    expect(map.data.value).toBeUndefined()
    await flush()
    expect(list.data.value).toEqual([hit])
    expect(map.data.value).toEqual(index)
    expect(inspectStore().entities).toHaveLength(0)
  })

  it('a body-field variant reads the request body', async () => {
    const { engine } = setup(async (_url, init) => {
      const body = JSON.parse(String(init.body ?? '{}')) as { format?: string }
      return body.format === 'distinct' ? envelope(index) : envelope([hit])
    })
    const map = inScope(() => engine.useQuery('post', '/lookup', { body: { q: 'h', format: 'distinct' } }))
    const list = inScope(() => engine.useQuery('post', '/lookup', { body: { q: 'h' } }))
    expect(map.data.value).toBeUndefined()
    expect(list.data.value).toEqual([])
    await flush()
    expect(map.data.value).toEqual(index)
    expect(list.data.value).toEqual([hit])
  })
})
