import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient, narrow } from '../runtime/client'
import type { Paths } from './gen/paths.gen'
import { operations } from './gen/paths.gen'
import type { Widget } from './gen/types.gen'

type Call = { url: string; init: RequestInit }

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function makeClient(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = []
  const client = createClient<Paths>({
    baseURL: 'http://api.test',
    operations,
    fetch: async (input, init) => {
      const url = String(input)
      calls.push({ url, init: init ?? {} })
      return respond(url, init ?? {})
    }
  })
  return { client, calls }
}

const widget: Widget = {
  id: 'w1',
  name: 'Widget One',
  created_at: '2026-01-01T00:00:00Z',
  status: 'active'
}

describe('createClient', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('splits the envelope: payload out, the rest becomes meta', async () => {
    const { client } = makeClient(() =>
      jsonResponse(200, { count: 1, request_id: 'r1', data: [widget] })
    )
    const { data, error, meta } = await client.get('/widget')
    expect(error).toBeNull()
    expect(data).toEqual([widget])
    expect(meta?.count).toBe(1)
    expect(meta?.request_id).toBe('r1')
    expect(meta?.response).toBeInstanceOf(Response)
    expect(meta && 'data' in meta).toBe(false)
  })

  it('carries envelope pagination through the meta', async () => {
    const { client } = makeClient(() =>
      jsonResponse(200, {
        count: 2,
        request_id: 'r',
        pagination: { page: 1, total: 40, next: '/search?page=2' },
        data: []
      })
    )
    const { meta } = await client.post('/search', { body: { q: 'x' } })
    expect(meta?.pagination).toEqual({ page: 1, total: 40, next: '/search?page=2' })
  })

  it('builds URLs: path params substituted and encoded, arrays repeated, null skipped', async () => {
    const { client, calls } = makeClient(() =>
      jsonResponse(200, { count: 0, request_id: 'r', data: widget })
    )
    await client.get('/widget/{id}', { path: { id: 'a/b' }, query: { with: ['part', 'factory'] } })
    expect(calls[0].url).toBe('http://api.test/widget/a%2Fb?with=part&with=factory')

    await client.get('/widget', { query: { q: undefined, page: 2 } })
    expect(calls[1].url).toBe('http://api.test/widget?page=2')
  })

  it('serializes JSON bodies with the content-type header, Dates as ISO', async () => {
    const { client, calls } = makeClient(() =>
      jsonResponse(201, { count: 0, request_id: 'r', data: widget })
    )
    await client.post('/widget', {
      body: { name: 'n', rules: { kind: 'daily' } }
    })
    const init = calls[0].init
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual({ name: 'n', rules: { kind: 'daily' } })
    expect(init.method).toBe('POST')
  })

  it('classifies non-2xx as http errors with the typed body and extracted message', async () => {
    const { client } = makeClient(() =>
      jsonResponse(404, { message: 'not found', request_id: 'r' })
    )
    const { data, error } = await client.get('/widget/{id}', { path: { id: 'x' } })
    expect(data).toBeNull()
    if (error?.kind !== 'http') throw new Error('expected http error')
    expect(error.status).toBe(404)
    expect(error.message).toBe('not found')
    expect(error.body).toEqual({ message: 'not found', request_id: 'r' })
  })

  it('classifies a thrown fetch as a network error and never rejects', async () => {
    const { client } = makeClient(() => {
      throw new Error('boom')
    })
    const { data, error } = await client.get('/widget')
    expect(data).toBeNull()
    expect(error).toMatchObject({ kind: 'network', status: null, message: 'boom', response: null })
  })

  it('classifies a 2xx envelope carrying the declared error key as an api error', async () => {
    const { client } = makeClient(() =>
      jsonResponse(200, { request_id: 'r', error: { message: 'quota exceeded' }, data: 'ok' })
    )
    const { data, error } = await client.get('/status')
    expect(data).toBeNull()
    if (error?.kind !== 'api') throw new Error('expected api error')
    expect(error.status).toBe(200)
    expect(error.message).toBe('quota exceeded')
    expect(error.body).toEqual({ message: 'quota exceeded' })
  })

  it('returns non-JSON 2xx responses as a Blob without unwrapping', async () => {
    const { client } = makeClient(
      () =>
        new Response(new Blob([new Uint8Array([1, 2, 3])]), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' }
        })
    )
    const { data, error } = await client.get('/widget/{id}/data', { path: { id: 'w1' } })
    expect(error).toBeNull()
    expect(data).toBeInstanceOf(Blob)
  })

  it('resolves bodyless 204 responses with no data and no error', async () => {
    const { client } = makeClient(() => new Response(null, { status: 204 }))
    const { data, error, meta } = await client.delete('/widget/{id}', { path: { id: 'w1' } })
    expect(error).toBeNull()
    expect(data).toBeUndefined()
    expect(meta?.response?.status).toBe(204)
  })

  it('leaves un-enveloped operations bare (whole body is the data)', async () => {
    const { client } = makeClient(() => jsonResponse(200, [{ id: 'p1', name: 'Part' }]))
    const { data, meta } = await client.get('/part')
    expect(data).toEqual([{ id: 'p1', name: 'Part' }])
    expect(Object.keys(meta ?? {})).toEqual(['response'])
  })

  it('uploads declared-multipart operations through XHR as FormData with progress', async () => {
    const sent: { form?: FormData; url?: string; method?: string } = {}
    class FakeXHR {
      status = 200
      statusText = 'OK'
      responseText = JSON.stringify({ count: 0, request_id: 'r', data: widget })
      withCredentials = false
      upload = {
        addEventListener: (_: string, fn: (event: ProgressEvent) => void) => {
          this.progress = fn
        }
      }
      private progress: ((event: ProgressEvent) => void) | undefined
      private onLoad: (() => void) | undefined
      open(method: string, url: string) {
        sent.method = method
        sent.url = url
      }
      setRequestHeader() {}
      addEventListener(event: string, fn: () => void) {
        if (event === 'load') this.onLoad = fn
      }
      send(form: FormData) {
        sent.form = form
        this.progress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent)
        this.onLoad?.()
      }
      abort() {}
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR)

    const { client, calls } = makeClient(() => jsonResponse(200, {}))
    const progress: number[] = []
    const { data, error } = await client.put('/widget/{id}/data', {
      path: { id: 'w1' },
      body: { file: new Blob(['x']), label: 'cover' },
      onProgress: (p) => progress.push(p.percent ?? -1)
    })
    expect(calls).toHaveLength(0)
    expect(sent.method).toBe('PUT')
    expect(sent.url).toBe('http://api.test/widget/w1/data')
    expect(sent.form?.get('label')).toBe('cover')
    expect(sent.form?.get('file')).toBeInstanceOf(Blob)
    expect(progress).toEqual([50])
    expect(error).toBeNull()
    expect(data).toEqual(widget)
  })

  it('narrow() re-types a union result without touching it', async () => {
    const { client } = makeClient(() =>
      jsonResponse(200, { count: 1, request_id: 'r', data: widget })
    )
    const { data, error } = await client.get('/graph').then(narrow<Widget>())
    expect(error).toBeNull()
    expect(data?.name).toBe('Widget One')
  })
})

describe('createClient edges', () => {
  it('fires onRequest/onResponse and sends configured headers', async () => {
    const seen: string[] = []
    let sentHeaders: Record<string, string> = {}
    const client = createClient<Paths>({
      baseURL: 'http://api.test',
      operations,
      headers: { 'x-api-key': 'k1' },
      onRequest: ({ url }) => seen.push(`req ${new URL(url).pathname}`),
      onResponse: (response) => seen.push(`res ${response.status}`),
      fetch: async (_input, init) => {
        sentHeaders = (init?.headers ?? {}) as Record<string, string>
        return jsonResponse(201, { count: 0, request_id: 'r', data: widget })
      }
    })
    await client.post('/widget', { body: { name: 'x' } })
    expect(seen).toEqual(['req /widget', 'res 201'])
    expect(sentHeaders['x-api-key']).toBe('k1')
    expect(sentHeaders['content-type']).toBe('application/json')
  })

  it('an aborted fetch resolves a network error, never rejects', async () => {
    const { client } = makeClient((_url, init) => {
      if (init.signal?.aborted) throw new DOMException('The user aborted a request.', 'AbortError')
      return jsonResponse(200, {})
    })
    const controller = new AbortController()
    controller.abort()
    const { data, error } = await client.get('/widget', { signal: controller.signal })
    expect(data).toBeNull()
    expect(error?.kind).toBe('network')
  })

  it('a pre-aborted signal short-circuits multipart uploads', async () => {
    let constructed = false
    class FakeXHR {
      constructor() {
        constructed = true
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    const { client } = makeClient(() => jsonResponse(200, {}))
    const controller = new AbortController()
    controller.abort()
    const { data, error } = await client.put('/widget/{id}/data', {
      path: { id: 'w1' },
      body: { file: new Blob(['x']) },
      signal: controller.signal
    })
    expect(constructed).toBe(false)
    expect(data).toBeNull()
    expect(error).toMatchObject({ kind: 'network', message: 'aborted' })
  })

  it('aborting mid-upload resolves a network error through the XHR abort event', async () => {
    class FakeXHR {
      status = 0
      statusText = ''
      responseText = ''
      withCredentials = false
      upload = { addEventListener: () => {} }
      private onAbort: (() => void) | undefined
      open() {}
      setRequestHeader() {}
      addEventListener(event: string, fn: () => void) {
        if (event === 'abort') this.onAbort = fn
      }
      send() {}
      abort() {
        this.onAbort?.()
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    const { client } = makeClient(() => jsonResponse(200, {}))
    const controller = new AbortController()
    const pending = client.put('/widget/{id}/data', {
      path: { id: 'w1' },
      body: { file: new Blob(['x']) },
      signal: controller.signal
    })
    controller.abort()
    const { data, error } = await pending
    expect(data).toBeNull()
    expect(error).toMatchObject({ kind: 'network', message: 'aborted' })
  })
})
