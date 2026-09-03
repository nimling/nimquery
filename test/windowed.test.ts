import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { createClient } from '../runtime/client'
import { createQueryClient } from '../runtime/query'
import { clearStore } from '../runtime/store'
import type { Paths } from './gen/paths.gen'
import { operations } from './gen/paths.gen'
import type { Widget } from './gen/types.gen'

const TOTAL = 95
const BLOCK = 10

const dataset: Widget[] = Array.from({ length: TOTAL }, (_, index) => ({
  id: `w${index}`,
  name: `Widget ${index}`,
  created_at: '2026-01-01T00:00:00Z',
  status: 'active'
}))

type Handler = (url: URL) => Response | Promise<Response>

const serve: Handler = (url) => {
  const pageNumber = Number(url.searchParams.get('page') ?? 1)
  const limit = Number(url.searchParams.get('limit') ?? BLOCK)
  const start = (pageNumber - 1) * limit
  const rows = dataset.slice(start, start + limit)
  return new Response(
    JSON.stringify({
      count: rows.length,
      request_id: 'r',
      pagination: { page: pageNumber, limit, total: TOTAL },
      data: rows
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )
}

function setup(handler: Handler = serve) {
  const calls: URL[] = []
  const api = createClient<Paths>({
    baseURL: 'http://api.test',
    operations,
    fetch: async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      return handler(url)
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

function windowed(
  engine: ReturnType<typeof setup>['engine'],
  range: { start: number; end: number },
  extra: Record<string, unknown> = {}
) {
  const rangeRef = ref(range)
  const query = inScope(() =>
    engine.useWindowedQuery('get', '/widget', () => ({ query: { q: 'all' } }), {
      range: rangeRef,
      blockSize: BLOCK,
      block: (index, size) => ({ page: index + 1, limit: size }),
      total: (meta) => meta.pagination?.total,
      ...extra
    })
  )
  return { query, range: rangeRef }
}

beforeEach(() => {
  clearStore()
  vi.useFakeTimers()
})

afterEach(() => {
  for (const scope of scopes) scope.stop()
  scopes = []
  vi.useRealTimers()
})

describe('useWindowedQuery', () => {
  it('fetches the blocks covering the range; rows are total-sized and sparse', async () => {
    const { engine, calls } = setup()
    const { query } = windowed(engine, { start: 0, end: 15 })
    await flush()
    expect(calls.map((url) => url.searchParams.get('page'))).toEqual(['1', '2'])
    expect(query.total.value).toBe(TOTAL)
    expect(query.rows.value).toHaveLength(TOTAL)
    expect(query.rows.value[0]?.id).toBe('w0')
    expect(query.rows.value[14]?.id).toBe('w14')
    expect(query.rows.value[50]).toBeUndefined()
    expect(query.status.value).toBe('success')
  })

  it('a moved range fetches only the newly covered blocks', async () => {
    const { engine, calls } = setup()
    const { query, range } = windowed(engine, { start: 0, end: 10 })
    await flush()
    expect(calls).toHaveLength(1)

    range.value = { start: 40, end: 55 }
    await flush()
    vi.advanceTimersByTime(200)
    await flush()
    const pages = calls.map((url) => url.searchParams.get('page'))
    expect(pages).toContain('5')
    expect(pages).toContain('6')
    expect(query.rows.value[44]?.id).toBe('w44')
    expect(query.rows.value[0]?.id).toBe('w0')
  })

  it('throttles while the range is flinging: leading fetch + one trailing fetch', async () => {
    const { engine, calls } = setup()
    const { range } = windowed(engine, { start: 0, end: 10 })
    await flush()
    expect(calls).toHaveLength(1)

    for (const start of [10, 20, 30, 40, 50]) {
      range.value = { start, end: start + 10 }
      await nextTick()
    }
    await flush()
    const during = calls.length
    vi.advanceTimersByTime(200)
    await flush()
    expect(during).toBeLessThan(7)
    expect(calls.map((url) => url.searchParams.get('page'))).toContain('6')
  })

  it('serves cached-but-stale blocks immediately and revalidates in the background', async () => {
    const { engine, calls } = setup()
    const first = windowed(engine, { start: 0, end: 10 })
    await flush()
    expect(first.query.rows.value[0]?.id).toBe('w0')

    vi.advanceTimersByTime(21_000)
    const remounted = windowed(engine, { start: 0, end: 10 })
    await nextTick()
    expect(remounted.query.status.value).toBe('success')
    expect(remounted.query.rows.value[0]?.id).toBe('w0')
    await flush()
    expect(calls.length).toBeGreaterThan(1)
  })

  it('keepPreviousData holds the assembled rows across a base-key change', async () => {
    let releaseSecond: ((response: Response) => void) | null = null
    const { engine } = setup((url) => {
      if (url.searchParams.get('q') === 'b') {
        return new Promise((r) => (releaseSecond = r))
      }
      return serve(url)
    })
    const q = ref('a')
    const rangeRef = ref({ start: 0, end: 10 })
    const query = inScope(() =>
      engine.useWindowedQuery('get', '/widget', () => ({ query: { q: q.value } }), {
        range: rangeRef,
        blockSize: BLOCK,
        block: (index, size) => ({ page: index + 1, limit: size }),
        total: (meta) => meta.pagination?.total,
        keepPreviousData: true
      })
    )
    await flush()
    expect(query.rows.value[3]?.id).toBe('w3')

    q.value = 'b'
    await flush()
    expect(query.isPlaceholder.value).toBe(true)
    expect(query.rows.value[3]?.id).toBe('w3')
    expect(query.total.value).toBe(TOTAL)

    releaseSecond!(serve(new URL('http://api.test/widget?page=1&limit=10')) as Response)
    await flush()
    expect(query.isPlaceholder.value).toBe(false)
  })

  it('invalidation refetches only the observed blocks', async () => {
    const { engine, calls } = setup()
    const { range } = windowed(engine, { start: 0, end: 30 })
    await flush()
    range.value = { start: 0, end: 10 }
    await flush()
    vi.advanceTimersByTime(200)
    await flush()
    const before = calls.length

    engine.invalidate()
    await flush()
    const refetched = calls.slice(before).map((url) => url.searchParams.get('page'))
    expect(refetched).toEqual(['1'])
  })

  it('clamps the block range to the known total', async () => {
    const { engine, calls } = setup()
    const { query, range } = windowed(engine, { start: 0, end: 10 })
    await flush()
    range.value = { start: 400, end: 500 }
    await flush()
    vi.advanceTimersByTime(200)
    await flush()
    const pages = calls.map((url) => Number(url.searchParams.get('page')))
    expect(Math.max(...pages)).toBe(Math.ceil(TOTAL / BLOCK))
    expect(query.rows.value).toHaveLength(TOTAL)
  })

  it('refetch forces every block in range', async () => {
    const { engine, calls } = setup()
    const { query } = windowed(engine, { start: 0, end: 20 })
    await flush()
    const before = calls.length
    query.refetch()
    await flush()
    expect(calls.length).toBe(before + 2)
  })

  it('surfaces a block error and recovers on refetch', async () => {
    let fail = true
    const { engine } = setup((url) =>
      fail
        ? new Response(JSON.stringify({ message: 'nope', request_id: 'r' }), {
            status: 500,
            headers: { 'content-type': 'application/json' }
          })
        : serve(url)
    )
    const { query } = windowed(engine, { start: 0, end: 10 })
    await flush()
    expect(query.status.value).toBe('error')
    expect(query.error.value?.message).toBe('nope')

    fail = false
    query.refetch()
    await flush()
    expect(query.status.value).toBe('success')
    expect(query.error.value).toBeNull()
  })
})

describe('windowed gc', () => {
  it('gc drops scrolled-away blocks but keeps observed ones', async () => {
    const { engine } = setup()
    const { query, range } = windowed(engine, { start: 0, end: 30 })
    await flush()
    vi.advanceTimersByTime(200)
    await flush()
    expect(query.rows.value[15]?.id).toBe('w15')

    range.value = { start: 0, end: 10 }
    await flush()
    vi.advanceTimersByTime(300_001)
    await flush()

    expect(query.rows.value[5]?.id).toBe('w5')
    expect(query.rows.value[15]).toBeUndefined()
  })
})
