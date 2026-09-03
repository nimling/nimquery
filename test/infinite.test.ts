import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { createClient } from '../runtime/client'
import { createQueryClient } from '../runtime/query'
import { clearStore } from '../runtime/store'
import type { Paths } from './gen/paths.gen'
import { operations } from './gen/paths.gen'
import type { Widget } from './gen/types.gen'

const widget = (id: string): Widget => ({
  id,
  name: `Widget ${id}`,
  created_at: '2026-01-01T00:00:00Z',
  status: 'active'
})

function page(data: unknown[], next?: string): Response {
  return new Response(
    JSON.stringify({
      count: data.length,
      request_id: 'r',
      pagination: next ? { next } : {},
      data
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
}

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>

function setup(handler: Handler) {
  const calls: { url: URL; body: unknown }[] = []
  const api = createClient<Paths>({
    baseURL: 'http://api.test',
    operations,
    fetch: async (input, init) => {
      const url = new URL(String(input))
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return handler(url, init ?? {})
    }
  })
  return { engine: createQueryClient<Paths>(api, operations), calls }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await nextTick()
}

let scopes: EffectScope[] = []
function inScope<T>(fn: () => T): T {
  const scope = effectScope()
  scopes.push(scope)
  return scope.run(fn)!
}

const continuation = (meta: { pagination?: { next?: string } }) => meta.pagination?.next ?? null

beforeEach(() => {
  clearStore()
  vi.useFakeTimers()
})

afterEach(() => {
  for (const scope of scopes) scope.stop()
  scopes = []
  vi.useRealTimers()
})

describe('useInfiniteQuery', () => {
  it('loads the first page and follows the continuation on fetchNext', async () => {
    const { engine, calls } = setup((url) => {
      const pageNumber = Number(url.searchParams.get('page') ?? 1)
      return pageNumber === 1
        ? page([widget('w1'), widget('w2')], '/search?page=2')
        : page([widget('w3')])
    })
    const feed = inScope(() =>
      engine.useInfiniteQuery('post', '/search', { body: { q: 'x' } }, { continuation })
    )
    await flush()
    expect(feed.data.value.map((row) => row.id)).toEqual(['w1', 'w2'])
    expect(feed.hasNext.value).toBe(true)

    await feed.fetchNext()
    expect(feed.data.value.map((row) => row.id)).toEqual(['w1', 'w2', 'w3'])
    expect(feed.hasNext.value).toBe(false)
    expect(calls).toHaveLength(2)
  })

  it('merges continuation params over the base init, keeping the POST body', async () => {
    const { engine, calls } = setup((url) =>
      url.searchParams.get('page')
        ? page([widget('w2')])
        : page([widget('w1')], '/search?page=2&limit=1')
    )
    const feed = inScope(() =>
      engine.useInfiniteQuery('post', '/search', { body: { q: 'needle' } }, { continuation })
    )
    await flush()
    await feed.fetchNext()
    expect(calls[1].url.searchParams.get('page')).toBe('2')
    expect(calls[1].url.searchParams.get('limit')).toBe('1')
    expect(calls[1].body).toEqual({ q: 'needle' })
  })

  it('dedups appended rows by id (server offset drift)', async () => {
    const { engine } = setup((url) =>
      url.searchParams.get('page')
        ? page([widget('w2'), widget('w3')])
        : page([widget('w1'), widget('w2')], '/search?page=2')
    )
    const feed = inScope(() =>
      engine.useInfiniteQuery('post', '/search', { body: {} }, { continuation })
    )
    await flush()
    await feed.fetchNext()
    expect(feed.data.value.map((row) => row.id)).toEqual(['w1', 'w2', 'w3'])
  })

  it('fetchNext is a no-op while already fetching or when exhausted', async () => {
    const { engine, calls } = setup((url) =>
      url.searchParams.get('page') ? page([widget('w2')]) : page([widget('w1')], '/search?page=2')
    )
    const feed = inScope(() =>
      engine.useInfiniteQuery('post', '/search', { body: {} }, { continuation })
    )
    await flush()
    await Promise.all([feed.fetchNext(), feed.fetchNext()])
    expect(calls).toHaveLength(2)
    await feed.fetchNext()
    expect(calls).toHaveLength(2)
  })

  it('invalidation truncates the feed back to its first page', async () => {
    const { engine } = setup((url) =>
      url.searchParams.get('page') ? page([widget('w2')]) : page([widget('w1')], '/search?page=2')
    )
    const feed = inScope(() =>
      engine.useInfiniteQuery('post', '/search', { body: {} }, { continuation })
    )
    await flush()
    await feed.fetchNext()
    expect(feed.data.value).toHaveLength(2)

    engine.invalidate()
    await flush()
    expect(feed.data.value.map((row) => row.id)).toEqual(['w1'])
    expect(feed.hasNext.value).toBe(true)
  })

  it('a changed init re-keys the feed and starts over', async () => {
    const { engine } = setup((url, init) => {
      const q = (JSON.parse(String(init.body)) as { q: string }).q
      return page([widget(`${q}-1`)])
    })
    const q = ref('a')
    const feed = inScope(() =>
      engine.useInfiniteQuery('post', '/search', () => ({ body: { q: q.value } }), { continuation })
    )
    await flush()
    expect(feed.data.value[0].id).toBe('a-1')

    q.value = 'b'
    await flush()
    expect(feed.data.value.map((row) => row.id)).toEqual(['b-1'])
  })

  it('skip idles the feed until inputs are ready', async () => {
    const { engine, calls } = setup(() => page([widget('w1')]))
    const term = ref('')
    const feed = inScope(() =>
      engine.useInfiniteQuery(
        'post',
        '/search',
        (skipToken) => (term.value ? { body: { q: term.value } } : skipToken),
        { continuation }
      )
    )
    await flush()
    expect(calls).toHaveLength(0)
    expect(feed.data.value).toEqual([])

    term.value = 'go'
    await flush()
    expect(calls).toHaveLength(1)
    expect(feed.data.value).toHaveLength(1)
  })
})
