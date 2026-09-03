import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createCoverageSession, type RecordableResponse } from '../runtime/testing'
import { operations } from './gen/paths.gen'
import { schemas } from './gen/schemas.gen'

const widget = {
  id: 'w1',
  name: 'Widget',
  created_at: '2026-01-01T00:00:00Z',
  status: 'active'
}

interface FakeEvent {
  method: string
  url: string
  status: number
  body?: unknown
}

function fakePage() {
  let handler: ((response: RecordableResponse) => unknown) | undefined
  return {
    page: {
      on(_event: 'response', h: (response: RecordableResponse) => void) {
        handler = h
        return undefined
      }
    },
    async emit(event: FakeEvent) {
      await handler?.({
        url: () => event.url,
        status: () => event.status,
        headers: () => ({ 'content-type': event.body !== undefined ? 'application/json' : 'text/plain' }),
        request: () => ({ method: () => event.method }),
        json: async () => event.body
      })
    }
  }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'nimquery-coverage-'))
  const lines: string[] = []
  const session = createCoverageSession({
    operations,
    schemas,
    baseURL: 'http://api.test',
    dir,
    log: (line) => lines.push(line)
  })
  session.reset()
  return { dir, lines, session }
}

describe('createCoverageSession', () => {
  it('records watched traffic under the baseURL and tallies it', async () => {
    const { session } = setup()
    const { page, emit } = fakePage()
    session.watch(page)

    await emit({ method: 'GET', url: 'http://api.test/widget/w1', status: 200 })
    await emit({ method: 'GET', url: 'http://api.test/widget/w2', status: 200 })
    await emit({ method: 'GET', url: 'http://elsewhere.test/widget/w1', status: 200 })
    await emit({ method: 'GET', url: 'http://localhost:4200/assets/app.js', status: 200 })

    const report = session.report()
    expect(report.operations.find((op) => op.path === '/widget/{id}')!.hits).toBe(2)
    expect(report.unmatched).toEqual([])
  })

  it('strips the baseURL path before matching and validates JSON bodies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nimquery-coverage-'))
    const session = createCoverageSession({
      operations,
      schemas,
      baseURL: 'http://api.test/v1',
      dir,
      log: () => undefined
    })
    session.reset()
    const { page, emit } = fakePage()
    session.watch(page)

    await emit({
      method: 'GET',
      url: 'http://api.test/v1/widget/w1',
      status: 200,
      body: { count: 1, request_id: 'r', data: { ...widget, name: 7 } }
    })

    const op = session.report().operations.find((o) => o.path === '/widget/{id}')!
    expect(op.hits).toBe(1)
    expect(op.issues[0]).toMatchObject({ path: '$.data.name', kind: 'type' })
  })

  it('attributes traffic to the source passed at watch time', async () => {
    const { session } = setup()
    const { page, emit } = fakePage()
    session.watch(page, '/repo/e2e/flows/widgets.spec.ts')
    await emit({ method: 'GET', url: 'http://api.test/widget/w1', status: 200 })

    const op = session.report().operations.find((o) => o.path === '/widget/{id}')!
    expect(op.sources).toEqual(['/repo/e2e/flows/widgets.spec.ts'])
  })

  it('reset truncates the log; workers append to the same file', async () => {
    const { dir, session } = setup()
    const { page, emit } = fakePage()
    session.watch(page)
    await emit({ method: 'GET', url: 'http://api.test/part', status: 200 })

    const worker = createCoverageSession({
      operations,
      baseURL: 'http://api.test',
      dir,
      log: () => undefined
    })
    const other = fakePage()
    worker.watch(other.page)
    await other.emit({ method: 'GET', url: 'http://api.test/status', status: 200 })

    expect(session.report().operations.filter((op) => op.hits > 0)).toHaveLength(2)
    session.reset()
    expect(session.report().operations.every((op) => op.hits === 0)).toBe(true)
  })

  it('finish writes both report files and prints the summary', async () => {
    const { dir, lines, session } = setup()
    const { page, emit } = fakePage()
    session.watch(page)
    await emit({ method: 'GET', url: 'http://api.test/part', status: 200 })

    const { report, result } = session.finish()
    expect(result).toBeUndefined()
    expect(report.operations.find((op) => op.path === '/part')!.hits).toBe(1)
    expect(existsSync(join(dir, '.api-coverage.json'))).toBe(true)
    expect(readFileSync(join(dir, '.api-coverage.html'), 'utf8')).toContain('<!doctype html>')
    expect(lines[0]).toMatch(/^\[coverage\] 1\/\d+ operations hit \(1 events\)$/)
  })

  it('finish with a manifest reports undecided operations and stale claims', async () => {
    const { lines, session } = setup()
    const { page, emit } = fakePage()
    session.watch(page)
    await emit({ method: 'GET', url: 'http://api.test/part', status: 200 })

    const { result } = session.finish({ '/part': { get: { tested: 'parts.spec.ts' } } })
    expect(result!.missing.length).toBeGreaterThan(0)
    expect(result!.stale).toEqual([])
    expect(lines.some((line) => line.includes('operations undecided'))).toBe(true)
  })
})
