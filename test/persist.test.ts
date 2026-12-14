import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, type EffectScope } from './binding'
import { createClient } from '../runtime/client'
import { createQueryClient } from './binding'
import type { PersistStorage } from '../runtime/query'
import { clearStore, inspectStore } from './binding'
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

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>

interface FakeStorage extends PersistStorage {
  map: Map<string, string>
}

function fakeStorage(): FakeStorage {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    }
  }
}

function setup(handler: Handler, storage: PersistStorage | undefined) {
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
  const engine = createQueryClient<Paths, EntityTypes>(api, operations, {
    entities,
    persist: { storage }
  })
  return { engine, calls }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i++) await nextTick()
}

/** Simulates a reload: wipes the in-memory cache while keeping the storage. */
function newSession(storage: FakeStorage): void {
  const kept = new Map(storage.map)
  clearStore()
  for (const [key, value] of kept) storage.setItem(key, value)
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
})

describe('persisted queries', () => {
  it('writes the raw payload and envelope meta on every successful fetch', async () => {
    const storage = fakeStorage()
    const { engine } = setup(() => envelope([widget('w1')]), storage)
    inScope(() => engine.useQuery('get', '/widget', undefined, { persist: true }))
    await flush()

    const saved = JSON.parse(storage.map.get('nimquery:get /widget')!)
    expect(saved.data).toEqual([widget('w1')])
    expect(saved.meta).toEqual({ count: 1, request_id: 'r' })
    expect('response' in saved.meta).toBe(false)
  })

  it('does not write for queries that never opted in', async () => {
    const storage = fakeStorage()
    const { engine } = setup(() => envelope([widget('w1')]), storage)
    inScope(() => engine.useQuery('get', '/widget'))
    await flush()
    expect(storage.map.size).toBe(0)
  })

  it('rehydrates synchronously in a new session, stale, and revalidates', async () => {
    const storage = fakeStorage()
    let version = 0
    const handler: Handler = () => envelope([widget('w1', { name: `v${++version}` })])

    const first = setup(handler, storage)
    inScope(() => first.engine.useQuery('get', '/widget', undefined, { persist: true }))
    await flush()

    newSession(storage)
    const second = setup(handler, storage)
    const query = inScope(() => second.engine.useQuery('get', '/widget', undefined, { persist: true }))

    expect(query.status.value).toBe('success')
    expect(query.data.value[0].name).toBe('v1')
    expect(query.meta.value?.count).toBe(1)
    expect(query.meta.value?.response).toBeNull()
    expect(query.isFetching.value).toBe(true)

    await flush()
    expect(second.calls).toHaveLength(1)
    expect(query.data.value[0].name).toBe('v2')
    expect(JSON.parse(storage.map.get('nimquery:get /widget')!).data[0].name).toBe('v2')
  })

  it('rehydrated entity rows are live shared records', async () => {
    const storage = fakeStorage()
    const first = setup(() => envelope([widget('w1')]), storage)
    inScope(() => first.engine.useQuery('get', '/widget', undefined, { persist: true }))
    await flush()

    newSession(storage)
    const second = setup(() => new Promise<Response>(() => {}), storage)
    const query = inScope(() => second.engine.useQuery('get', '/widget', undefined, { persist: true }))

    expect(inspectStore().entities.map((entry) => entry.id)).toContain('Widget:w1')
    second.engine.updateEntity('Widget', 'w1', { name: 'edited' })
    expect(query.data.value[0].name).toBe('edited')
  })

  it('drops a corrupt or wrong-shaped entry and loads normally', async () => {
    const storage = fakeStorage()
    storage.setItem('nimquery:get /widget', 'not json')
    const { engine, calls } = setup(() => envelope([widget('w1')]), storage)
    const query = inScope(() => engine.useQuery('get', '/widget', undefined, { persist: true }))

    expect(query.status.value).toBe('pending')
    await flush()
    expect(calls).toHaveLength(1)
    expect(query.status.value).toBe('success')
    expect(JSON.parse(storage.map.get('nimquery:get /widget')!).data[0].id).toBe('w1')

    storage.setItem('nimquery:get /special', '{"foo":1}')
    inScope(() => engine.useQuery('get', '/special', undefined, { persist: true }))
    expect(storage.map.has('nimquery:get /special')).toBe(false)
  })

  it('clearStore removes the persisted namespace and nothing else', async () => {
    const storage = fakeStorage()
    storage.setItem('foreign:key', 'kept')
    const { engine } = setup(() => envelope([widget('w1')]), storage)
    inScope(() => engine.useQuery('get', '/widget', undefined, { persist: true }))
    await flush()
    expect(storage.map.has('nimquery:get /widget')).toBe(true)

    clearStore()
    expect(storage.map.has('nimquery:get /widget')).toBe(false)
    expect(storage.map.get('foreign:key')).toBe('kept')
  })

  it('skips Blob payloads', async () => {
    vi.useRealTimers()
    const storage = fakeStorage()
    const { engine } = setup(
      () => new Response(new Blob(['png']), { status: 200, headers: { 'content-type': 'image/png' } }),
      storage
    )
    const query = inScope(() =>
      engine.useQuery('get', '/widget/{id}/data', { path: { id: 'w1' } }, { persist: true })
    )
    await query.suspense()
    expect(query.status.value).toBe('success')
    expect(storage.map.size).toBe(0)
  })

  it('is a silent no-op without a storage', async () => {
    vi.stubGlobal('localStorage', undefined)
    const { engine, calls } = setup(() => envelope([widget('w1')]), undefined)
    const query = inScope(() => engine.useQuery('get', '/widget', undefined, { persist: true }))
    await flush()
    expect(calls).toHaveLength(1)
    expect(query.data.value[0].id).toBe('w1')
  })
})
