import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyOverlay } from '../src/overlay.js'

const root = join(import.meta.dirname, '..')
const specPath = join(root, 'test/fixtures/spec.json')
const spec = JSON.parse(readFileSync(specPath, 'utf8'))
const fixtureConfig = JSON.parse(readFileSync(join(root, 'test/fixtures/nimquery.config.json'), 'utf8'))

const doc = (actions: unknown[]) => ({ overlay: '1.0.0', info: { title: 't', version: '1' }, actions })

describe('applyOverlay', () => {
  it('returns a patched copy and leaves the input untouched', () => {
    const out = applyOverlay(
      spec,
      doc([{ target: '$.components.schemas.Widget.properties.owner_id', update: { nullable: true } }])
    )
    expect(out.components.schemas.Widget.properties.owner_id.nullable).toBe(true)
    expect(spec.components.schemas.Widget.properties.owner_id.nullable).toBeUndefined()
  })

  it('merges objects recursively and appends to arrays', () => {
    const out = applyOverlay(
      spec,
      doc([
        { target: '$.components.schemas.Widget', update: { required: ['owner_id'], properties: { extra: { type: 'integer' } } } }
      ])
    )
    const widget = out.components.schemas.Widget
    expect(widget.required).toEqual(['id', 'name', 'created_at', 'status', 'owner_id'])
    expect(widget.properties.extra).toEqual({ type: 'integer' })
    expect(widget.properties.name).toEqual({ type: 'string' })
  })

  it('replaces scalars', () => {
    const out = applyOverlay(spec, doc([{ target: "$.components.schemas.Widget.properties['name'].type", update: 'integer' }]))
    expect(out.components.schemas.Widget.properties.name.type).toBe('integer')
  })

  it('removes object keys and filtered array elements', () => {
    const out = applyOverlay(
      spec,
      doc([
        { target: '$.components.schemas.Widget.properties.tags', remove: true },
        { target: "$.paths['/widget'].get.parameters[?@.name=='compact']", remove: true }
      ])
    )
    expect(out.components.schemas.Widget.properties.tags).toBeUndefined()
    expect(out.paths['/widget'].get.parameters.map((p: { name: string }) => p.name)).not.toContain('compact')
  })

  it('selects with wildcards, indexes and recursive descent', () => {
    const out = applyOverlay(
      spec,
      doc([
        { target: '$.paths.*.get', update: { 'x-touched': true } },
        { target: "$.paths['/widget'].get.parameters[0]", update: { description: 'first' } },
        { target: '$..properties.owner_id', update: { description: 'owner everywhere' } }
      ])
    )
    expect(out.paths['/widget'].get['x-touched']).toBe(true)
    expect(out.paths['/search'].post['x-touched']).toBeUndefined()
    expect(out.paths['/widget'].get.parameters[0].description).toBe('first')
    expect(out.components.schemas.Widget.properties.owner_id.description).toBe('owner everywhere')
  })

  it('fails on an action that matches nothing, naming it', () => {
    expect(() => applyOverlay(spec, doc([{ target: '$.components.schemas.Nope', update: {} }]), 'fix.json')).toThrow(
      /fix\.json: action 1 \(\$\.components\.schemas\.Nope\) matched nothing/
    )
  })

  it('fails on malformed documents and actions', () => {
    expect(() => applyOverlay(spec, { actions: [] })).toThrow(/not an OpenAPI Overlay/)
    expect(() => applyOverlay(spec, doc([]))).toThrow(/non-empty/)
    expect(() => applyOverlay(spec, doc([{ target: '$.paths' }]))).toThrow(/exactly one of/)
    expect(() => applyOverlay(spec, doc([{ target: '$.paths', update: {}, remove: true }]))).toThrow(/exactly one of/)
    expect(() => applyOverlay(spec, doc([{ target: 'paths', update: {} }]))).toThrow(/starting with "\$"/)
    expect(() => applyOverlay(spec, doc([{ target: '$.paths[?@.x>1]', update: {} }]))).toThrow(/unsupported selector/)
    expect(() => applyOverlay(spec, doc([{ target: '$', remove: true }]))).toThrow(/document root/)
  })

  it('reports every failing action at once', () => {
    expect(() =>
      applyOverlay(spec, doc([{ target: '$.a', update: {} }, { target: '$.b', update: {} }]))
    ).toThrow(/action 1[\s\S]*action 2/)
  })
})

describe('cli with overlays', () => {
  const run = (config: object, overlay?: object) => {
    const dir = mkdtempSync(join(tmpdir(), 'nimquery-overlay-'))
    writeFileSync(
      join(dir, 'nimquery.config.json'),
      JSON.stringify({ ...fixtureConfig, outDir: join(dir, 'out'), ...config })
    )
    if (overlay) writeFileSync(join(dir, 'fix.json'), JSON.stringify(overlay))
    try {
      const stderr = execFileSync(
        process.execPath,
        [join(root, 'src/cli.js'), specPath, '--config', join(dir, 'nimquery.config.json')],
        { stdio: 'pipe' }
      ).toString()
      return { stderr, types: readFileSync(join(dir, 'out/types.gen.ts'), 'utf8') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('applies the configured overlay before generating', () => {
    const { types } = run(
      { overlays: ['fix.json'] },
      doc([{ target: '$.components.schemas.Widget.properties.owner_id', update: { nullable: true } }])
    )
    expect(types).toMatch(/owner_id\?: string \| null/)
  })

  it('stops generation when an overlay action does not hold', () => {
    expect(() => run({ overlays: ['fix.json'] }, doc([{ target: '$.components.schemas.Nope', update: {} }]))).toThrow(
      /overlay does not hold[\s\S]*fix\.json: action 1/
    )
  })

  it('stops when an overlay file is missing or the section is not a list', () => {
    expect(() => run({ overlays: ['missing.json'] })).toThrow(/cannot read overlay/)
    expect(() => run({ overlays: 'fix.json' })).toThrow(/must be a list/)
  })
})
