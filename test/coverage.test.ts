import { describe, expect, it } from 'vitest'
import {
  coverage,
  createCoverageRecorder,
  formatCoverage,
  formatReport,
  htmlReport,
  type CoverageEntry,
  type CoverageManifest,
  type CoverageReport
} from '../runtime/coverage'
import { operations } from './gen/paths.gen'
import { schemas } from './gen/schemas.gen'

const widget = {
  id: 'w1',
  name: 'Widget',
  created_at: '2026-01-01T00:00:00Z',
  status: 'active'
}

function envelope(data: unknown) {
  return { count: 1, request_id: 'r', data }
}

function fullManifest(entry: CoverageEntry = { tested: 'widgets.spec.ts' }): CoverageManifest {
  const manifest: Record<string, Record<string, CoverageEntry>> = {}
  for (const [path, methods] of Object.entries(operations)) {
    manifest[path] = Object.fromEntries(Object.keys(methods).map((method) => [method, entry]))
  }
  return manifest
}

const operationCount = Object.values(operations).reduce(
  (sum, methods) => sum + Object.keys(methods).length,
  0
)

describe('coverage', () => {
  it('accepts a complete manifest', () => {
    const result = coverage(operations, fullManifest())
    expect(result.missing).toEqual([])
    expect(result.unknown).toEqual([])
    expect(result.stale).toEqual([])
    expect(result.stats).toEqual({
      operations: operationCount,
      tested: operationCount,
      skipped: 0,
      hit: null
    })
  })

  it('reports operations nobody has decided about', () => {
    const manifest = fullManifest()
    delete (manifest as Record<string, unknown>)['/part']
    delete manifest['/widget/{id}'].put
    const result = coverage(operations, manifest)
    expect(result.missing).toEqual([
      { method: 'put', path: '/widget/{id}' },
      { method: 'get', path: '/part' }
    ])
  })

  it('reports manifest entries for operations the spec no longer declares', () => {
    const manifest = fullManifest()
    manifest['/retired'] = { get: { tested: 'old.spec.ts' } }
    manifest['/widget'].patch = { skipped: 'no patch on widgets' }
    const result = coverage(operations, manifest)
    expect(result.unknown).toEqual([
      { method: 'patch', path: '/widget' },
      { method: 'get', path: '/retired' }
    ])
  })

  it('counts skipped entries separately and treats malformed entries as missing', () => {
    const manifest = fullManifest()
    manifest['/part'].get = { skipped: 'covered by the widget flows' }
    manifest['/status'].get = {} as CoverageEntry
    const result = coverage(operations, manifest)
    expect(result.stats.skipped).toBe(1)
    expect(result.missing).toEqual([{ method: 'get', path: '/status' }])
  })

  it('flags tested claims the run never hit when given a report', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({ method: 'GET', url: 'http://api.test/widget', status: 200 })
    const result = coverage(operations, fullManifest(), recorder.report())
    expect(result.stale).toHaveLength(operationCount - 1)
    expect(result.stale).not.toContainEqual(
      expect.objectContaining({ method: 'get', path: '/widget' })
    )
    expect(result.stale[0].tested).toBe('widgets.spec.ts')
    expect(result.stats.hit).toBe(1)
  })

  it('does not flag skipped operations as stale', () => {
    const manifest = fullManifest({ skipped: 'not wired up yet' })
    const result = coverage(operations, manifest, createCoverageRecorder(operations).report())
    expect(result.stale).toEqual([])
  })

  it('with source attribution, a tested claim must be backed by the named file', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget',
      status: 200,
      source: '/repo/e2e/flows/widgets.spec.ts'
    })
    recorder.record({ method: 'GET', url: 'http://api.test/part', status: 200 })
    const manifest = fullManifest({ skipped: 'x' })
    manifest['/widget'].get = { tested: 'flows/widgets.spec.ts' }
    manifest['/part'].get = { tested: 'flows/parts.spec.ts' }
    manifest['/status'].get = { tested: 'flows/widgets.spec.ts' }

    const result = coverage(operations, manifest, recorder.report())
    expect(result.stale).toEqual([
      {
        method: 'get',
        path: '/part',
        tested: 'flows/parts.spec.ts',
        hitBy: []
      },
      {
        method: 'get',
        path: '/status',
        tested: 'flows/widgets.spec.ts',
        hitBy: []
      }
    ])
  })

  it('a wrongly-attributed claim is stale and names who actually hit it', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget',
      status: 200,
      source: '/repo/e2e/routes.spec.ts'
    })
    const manifest = fullManifest({ skipped: 'x' })
    manifest['/widget'].get = { tested: 'flows/widgets.spec.ts' }

    const result = coverage(operations, manifest, recorder.report())
    expect(result.stale).toEqual([
      {
        method: 'get',
        path: '/widget',
        tested: 'flows/widgets.spec.ts',
        hitBy: ['/repo/e2e/routes.spec.ts']
      }
    ])
  })

  it('the claimed file matches on path-boundary suffixes only', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget',
      status: 200,
      source: '/repo/e2e/flows/not-widgets.spec.ts'
    })
    const manifest = fullManifest({ skipped: 'x' })
    manifest['/widget'].get = { tested: 'widgets.spec.ts' }
    const result = coverage(operations, manifest, recorder.report())
    expect(result.stale).toHaveLength(1)
  })
})

describe('createCoverageRecorder', () => {
  it('matches path templates and counts hits per operation and status', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({ method: 'GET', url: 'http://api.test/widget/w1', status: 200 })
    recorder.record({ method: 'GET', url: 'http://api.test/widget/w2', status: 200 })
    recorder.record({ method: 'GET', url: 'http://api.test/widget/w3', status: 404 })
    recorder.record({ method: 'DELETE', url: 'http://api.test/widget/w1', status: 200 })

    const report = recorder.report()
    const get = report.operations.find((op) => op.method === 'get' && op.path === '/widget/{id}')!
    expect(get.hits).toBe(3)
    expect(get.statuses).toEqual({ 200: 2, 404: 1 })
    const del = report.operations.find((op) => op.method === 'delete' && op.path === '/widget/{id}')!
    expect(del.hits).toBe(1)
  })

  it('includes zero-hit operations in the report', () => {
    const report = createCoverageRecorder(operations).report()
    expect(report.operations).toHaveLength(operationCount)
    expect(report.operations.every((op) => op.hits === 0)).toBe(true)
  })

  it('strips the baseURL prefix and accepts relative URLs', () => {
    const recorder = createCoverageRecorder(operations, { baseURL: 'http://api.test/v1' })
    recorder.record({ method: 'GET', url: 'http://api.test/v1/part', status: 200 })
    const relative = createCoverageRecorder(operations)
    relative.record({ method: 'GET', url: '/part?q=x', status: 200 })

    for (const report of [recorder.report(), relative.report()]) {
      expect(report.operations.find((op) => op.path === '/part')!.hits).toBe(1)
      expect(report.unmatched).toEqual([])
    }
  })

  it('collects requests matching no operation, deduped by method and path', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({ method: 'GET', url: 'http://api.test/nope', status: 404 })
    recorder.record({ method: 'GET', url: 'http://api.test/nope', status: 404 })
    recorder.record({ method: 'POST', url: 'http://api.test/widget/w1', status: 405 })
    expect(recorder.report().unmatched).toEqual([
      { method: 'get', url: '/nope' },
      { method: 'post', url: '/widget/w1' }
    ])
  })

  it('tracks declared, undeclared, and unexercised query params plus enum values', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget?q=x&status=active&with=part&with=factory&bogus=1',
      status: 200
    })
    const op = recorder.report().operations.find((o) => o.method === 'get' && o.path === '/widget')!
    expect(op.params.sort()).toEqual(['q', 'status', 'with'])
    expect(op.undeclaredParams).toEqual(['bogus'])
    expect(op.unexercisedParams.sort()).toEqual(['compact', 'ids', 'limit', 'page'])
    expect(op.enumValues.status).toEqual(['active'])
    expect(op.enumValues.with.sort()).toEqual(['factory', 'part'])
  })

  it('flags observed statuses the operation does not declare', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({ method: 'GET', url: 'http://api.test/widget', status: 200 })
    recorder.record({ method: 'GET', url: 'http://api.test/widget', status: 500 })
    const op = recorder.report().operations.find((o) => o.method === 'get' && o.path === '/widget')!
    expect(op.undeclaredStatuses).toEqual([500])
  })

  it('validates JSON bodies against the declared response schema when given schemas', () => {
    const recorder = createCoverageRecorder(operations, { schemas })
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget/w1',
      status: 200,
      body: envelope(widget)
    })
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget/w2',
      status: 200,
      body: envelope({ ...widget, name: 7 })
    })
    const op = recorder.report().operations.find(
      (o) => o.method === 'get' && o.path === '/widget/{id}'
    )!
    expect(op.issues).toHaveLength(1)
    expect(op.issues[0]).toMatchObject({
      path: '$.data.name',
      kind: 'type',
      url: 'http://api.test/widget/w2',
      status: 200
    })
  })

  it('skips validation without schemas, without a body, or without a declared schema', () => {
    const recorder = createCoverageRecorder(operations, { schemas })
    recorder.record({ method: 'GET', url: 'http://api.test/widget/w1/data', status: 200 })
    recorder.record({ method: 'GET', url: 'http://api.test/widget/w1', status: 200 })
    const silent = createCoverageRecorder(operations)
    silent.record({
      method: 'GET',
      url: 'http://api.test/widget/w1',
      status: 200,
      body: envelope({ id: 1 })
    })
    const issues = [...recorder.report().operations, ...silent.report().operations].flatMap(
      (op) => op.issues
    )
    expect(issues).toEqual([])
  })
})

describe('formatters', () => {
  it('formatCoverage is empty for a clean result and lists every problem kind', () => {
    expect(formatCoverage(coverage(operations, fullManifest()))).toBe('')

    const manifest = fullManifest()
    delete (manifest as Record<string, unknown>)['/part']
    manifest['/retired'] = { get: { tested: 'old.spec.ts' } }
    const recorder = createCoverageRecorder(operations)
    const text = formatCoverage(coverage(operations, manifest, recorder.report()))
    expect(text).toContain('missing from the manifest')
    expect(text).toContain('get /part')
    expect(text).toContain('unknown operations')
    expect(text).toContain('get /retired')
    expect(text).toContain('not backed by the run')
  })

  it('formatReport summarizes hits, gaps, unmatched requests, issues, and unsent params', () => {
    const recorder = createCoverageRecorder(operations, { schemas })
    recorder.record({ method: 'GET', url: 'http://api.test/widget?q=x', status: 200 })
    recorder.record({ method: 'GET', url: 'http://api.test/nope', status: 404 })
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget/w1',
      status: 200,
      body: envelope({ ...widget, name: 7 })
    })
    const text = formatReport(recorder.report())
    expect(text).toContain(`2/${operationCount} operations hit`)
    expect(text).toContain('Never hit:')
    expect(text).toContain('get /part')
    expect(text).toContain('Requests matching no operation:')
    expect(text).toContain('get /nope')
    expect(text).toContain('Validation issues (1):')
    expect(text).toContain('$.data.name')
    expect(text).toContain('Declared params never sent:')
    expect(text).toContain('get /widget: page, limit, compact, status, ids, with')
  })
})

describe('htmlReport', () => {
  it('renders a self-contained page with rows, tags, and issue lists', () => {
    const recorder = createCoverageRecorder(operations, { schemas })
    recorder.record({ method: 'GET', url: 'http://api.test/widget?status=active&bogus=1', status: 200 })
    recorder.record({ method: 'GET', url: 'http://api.test/nope', status: 404 })
    recorder.record({
      method: 'GET',
      url: 'http://api.test/widget/w1',
      status: 200,
      body: envelope({ ...widget, name: 7 })
    })
    const manifest = fullManifest()
    delete (manifest as Record<string, unknown>)['/part']
    const report = recorder.report()
    const html = htmlReport(report, coverage(operations, manifest, report))

    expect(html).toContain('<!doctype html>')
    expect(html).not.toContain('src=')
    expect(html).toContain(`2/${operationCount} operations hit`)
    expect(html).toContain('undecided')
    expect(html).toContain('stale')
    expect(html).toContain('$.data.name')
    expect(html).toContain('bogus')
    expect(html).toContain('/nope')
  })

  it('escapes markup in recorded values (URL params arrive decoded)', () => {
    const recorder = createCoverageRecorder(operations)
    recorder.record({ method: 'GET', url: 'http://api.test/widget?status=%3Cb%3E', status: 200 })
    expect(recorder.report().operations.find((o) => o.path === '/widget')!.enumValues.status).toEqual(['<b>'])
    const html = htmlReport(recorder.report())
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;b&gt;')
  })
})

describe('coverage report shape', () => {
  it('round-trips through JSON (plain data, no Maps or Sets)', () => {
    const recorder = createCoverageRecorder(operations, { schemas })
    recorder.record({ method: 'GET', url: 'http://api.test/widget?status=active', status: 200 })
    const report = recorder.report()
    const revived = JSON.parse(JSON.stringify(report)) as CoverageReport
    expect(revived).toEqual(report)
  })
})
