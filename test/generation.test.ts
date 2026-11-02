import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emitPaths } from '../src/paths.js'

const root = join(import.meta.dirname, '..')
const specPath = join(root, 'test/fixtures/spec.json')
const configPath = join(root, 'test/fixtures/nimquery.config.json')
const spec = JSON.parse(readFileSync(specPath, 'utf8'))
const config = JSON.parse(readFileSync(configPath, 'utf8'))
const envelopes = config.envelopes

describe('cli', () => {
  it('regenerates the committed fixture output byte-identically', () => {
    const out = mkdtempSync(join(tmpdir(), 'nimquery-gen-'))
    try {
      execFileSync(process.execPath, [join(root, 'src/cli.js'), specPath, out, '--config', configPath])
      for (const file of ['types.gen.ts', 'paths.gen.ts', 'schemas.gen.ts']) {
        expect(readFileSync(join(out, file), 'utf8'), file).toBe(
          readFileSync(join(root, 'test/gen', file), 'utf8')
        )
      }
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it('fails loudly on an unknown envelope component', () => {
    const out = mkdtempSync(join(tmpdir(), 'nimquery-gen-'))
    try {
      expect(() =>
        execFileSync(
          process.execPath,
          [join(root, 'src/cli.js'), specPath, out, '--envelope', 'Nope:data'],
          { stdio: 'pipe' }
        )
      ).toThrow(/Nope/)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe('generated types (text-level facts)', () => {
  const types = readFileSync(join(root, 'test/gen/types.gen.ts'), 'utf8')
  const paths = readFileSync(join(root, 'test/gen/paths.gen.ts'), 'utf8')

  it('emits interfaces for object components and aliases for the rest', () => {
    expect(types).toContain('export interface Widget {')
    expect(types).toContain('export type WidgetStatus = "draft" | "active" | "retired"')
  })

  it('carries descriptions through as tsdoc', () => {
    expect(types).toContain('/** A widget. */')
  })

  it('types date-time as string | Date and nullable refs as | null', () => {
    expect(types).toMatch(/created_at: string \| Date/)
    expect(types).toMatch(/factory\?: Factory \| null/)
  })

  it('declares required vs optional from the required list', () => {
    expect(types).toMatch(/\n  id: string\n/)
    expect(types).toMatch(/owner_id\?: string/)
  })

  it('emits the variant fact for the config defaults rule', () => {
    expect(paths).toContain('cases: { "true": t.WidgetCompact }')
    expect(paths).toContain('default: t.Widget')
  })

  it('honors a spec-side x-response-variants declaration', () => {
    expect(paths).toContain('param: "view"')
    expect(paths).toContain('cases: { "lite": t.WidgetCompact }')
  })

  it('omits variants for opted-out paths', () => {
    const graph = paths.slice(paths.indexOf('"/graph"'), paths.indexOf('"/special"'))
    expect(graph).not.toContain('variants')
  })

  it('names an inline array member and records where the variant param lives', () => {
    expect(paths).toContain('in: "query"')
    expect(paths).toContain('in: "body"')
    expect(paths).toContain('cases: { "distinct": t.HitIndex }')
    expect(paths).toContain('default: t.Hit[]')
    expect(paths).toMatch(/"\/lookup": \{ get: \{ array: true/)
    expect(paths).toMatch(/post: \{ array: true, resource: null, queryParams: \["page","limit"\][^\n]*"in":"body"/)
  })

  it('excludes clear-kind fields from the expands type map, and names the param', () => {
    expect(paths).toContain('param: "with"')
    expect(paths).toContain('tokens: { "part": "parts"; "factory": "factory" }')
    expect(paths).not.toMatch(/tokens: \{[^}]*stats/)
  })

  it('emits full expansion facts (including clear kinds) into operations', () => {
    expect(paths).toContain(
      'expands: {"param":"with","tokens":{"part":[{"field":"parts","empty":"array"}],"factory":[{"field":"factory","empty":"null"}],"stat":[{"field":"stats","empty":"clear"}]}}'
    )
  })

  it('emits declared entities (config and x-entity) as a runtime map', () => {
    expect(paths).toContain('export const entities = {')
    expect(paths).toContain('"Widget": { key: ["id"] }')
    expect(paths).toContain('"Factory": { key: ["id"] }')
    expect(paths).not.toContain('"Part":')
  })

  it('mirrors per-status responses with the envelope applied', () => {
    expect(paths).toContain('200: Omit<t.Envelope, "data"> & { data: t.Widget }')
    expect(paths).toContain('404: t.ErrorBody')
  })

  it('uses the x-envelope error key for the meta omit', () => {
    expect(paths).toContain('Omit<t.XEnvelope, "data" | "error">')
  })

  it('types binary responses as Blob and multipart bodies as Blob | File', () => {
    expect(paths).toContain('200: Blob')
    expect(paths).toContain('file: Blob | File')
    expect(paths).toContain('contentType: "multipart/form-data"')
  })

  it('leaves un-enveloped operations bare', () => {
    const part = paths.slice(paths.indexOf('"/part"'), paths.indexOf('"/search"'))
    expect(part).toContain('200: t.Part[]')
    expect(part).not.toContain('payload')
  })

  it('merges path-item shared parameters into each operation', () => {
    expect(paths).toMatch(/"\/widget": \{\n    get: \{\n      query\?: \{ q\?: string/)
  })

  it('compiles query capability facts into operations', () => {
    expect(paths).toMatch(/queryEnums: \{"status":\["draft","active","retired"\]/)
    expect(paths).toMatch(/queryArrays: \["ids","with"\]/)
  })

  it('marks list vs detail operations', () => {
    expect(paths).toMatch(/"\/widget": \{ get: \{ array: true/)
    expect(paths).toMatch(/"\/widget\/\{id\}": \{ get: \{ array: false, resource: "Widget"/)
  })
})

describe('config validation (fatal, names the operation)', () => {
  function emitWith(overrides: Record<string, unknown>): void {
    emitPaths(spec, envelopes, { ...config, ...overrides })
  }

  it('rejects a variant param the operation does not declare', () => {
    expect(() =>
      emitWith({
        variants: {
          paths: { '/part': { get: { param: 'compact', cases: {}, default: 'Part' } } }
        }
      })
    ).toThrow(/GET \/part does not declare "compact" as a query param or body field/)
  })

  it('rejects a variant on a union with an inline member it cannot name', () => {
    expect(() =>
      emitWith({
        variants: {
          paths: {
            '/lookup/raw': { get: { param: 'format', cases: { distinct: 'HitIndex' }, default: 'Hit[]' } }
          }
        }
      })
    ).toThrow(/GET \/lookup\/raw union member 2 is an inline shape with no name/)
  })

  it('rejects a case member outside the declared union', () => {
    expect(() =>
      emitWith({
        variants: {
          paths: {
            '/widget': {
              get: { param: 'compact', cases: { true: 'Factory' }, default: 'Widget' }
            }
          }
        }
      })
    ).toThrow(/"Factory" is not a member of the declared union/)
  })

  it('rejects a glob that does not match exactly one member', () => {
    expect(() =>
      emitWith({
        variants: {
          rules: [
            {
              method: 'get',
              param: 'compact',
              cases: { true: { member: '*Nothing' } },
              default: { member: 'rest' }
            }
          ],
          paths: { '/graph': { get: false } }
        }
      })
    ).toThrow(/matches \[\], expected exactly one/)
  })

  it('rejects an expansion component missing from the spec', () => {
    expect(() =>
      emitWith({
        expansions: { rules: [{ param: 'with', components: { Gadget: { part: ['parts'] } } }] }
      })
    ).toThrow(/component "Gadget" not found/)
  })

  it('rejects an expansion token no operation declares', () => {
    expect(() =>
      emitWith({
        expansions: { rules: [{ param: 'with', components: { Widget: { owner: ['factory'] } } }] }
      })
    ).toThrow(/no operation returning Widget declares with=owner/)
  })

  it('rejects an expansion field that is not a component property', () => {
    expect(() =>
      emitWith({
        expansions: { rules: [{ param: 'with', components: { Widget: { part: ['pieces'] } } }] }
      })
    ).toThrow(/field "pieces" is not a property of Widget/)
  })

  it('rejects an entity component or key field missing from the spec', () => {
    expect(() => emitWith({ entities: { Gadget: ['id'] } })).toThrow(/component "Gadget" not found/)
    expect(() => emitWith({ entities: { Widget: ['uuid'] } })).toThrow(
      /key field "uuid" is not a property of Widget/
    )
  })

  it('rejects unknown config sections and renamed blocks with pointed errors', () => {
    expect(() => emitWith({ hydration: {} })).toThrow(/"hydration" is not a section — use "expansions"/)
    expect(() => emitWith({ variants: { defaults: [] } })).toThrow(/"defaults" is not a block — use "rules"/)
    expect(() => emitWith({ turbo: true })).toThrow(/unknown section "turbo"/)
  })
})

describe('cli precedence', () => {
  it('an --envelope override that breaks the config assertions fails loudly', () => {
    const out = mkdtempSync(join(tmpdir(), 'nimquery-gen-'))
    try {
      // Overriding the envelope makes Envelope-referencing ops bare, so the
      // config's variant/expansion assertions no longer resolve — fatal.
      expect(() =>
        execFileSync(
          process.execPath,
          [join(root, 'src/cli.js'), specPath, out, '--config', configPath, '--envelope', 'XEnvelope:data'],
          { stdio: 'pipe' }
        )
      ).toThrow(/does not hold against the spec/)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it('--envelope alone (no config) drives the envelope; spec x-variants still apply', () => {
    const out = mkdtempSync(join(tmpdir(), 'nimquery-gen-'))
    try {
      execFileSync(process.execPath, [
        join(root, 'src/cli.js'),
        specPath,
        out,
        '--envelope',
        'Envelope:data'
      ])
      const paths = readFileSync(join(out, 'paths.gen.ts'), 'utf8')
      expect(paths).toContain('Omit<t.Envelope, "data">')
      expect(paths).toContain('param: "view"')
      expect(paths).not.toContain('param: "compact"')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})

describe('expansion edge declarations', () => {
  const paths = readFileSync(join(root, 'test/gen/paths.gen.ts'), 'utf8')

  it('honors an operation-level x-expansions annotation with its own param', () => {
    expect(paths).toContain(
      'expands: {"param":"include","tokens":{"part":[{"field":"parts","empty":"array"}]}}'
    )
  })

  it('emits compound entity keys from x-entity', () => {
    expect(paths).toContain('"Slot": { key: ["widget_id","day"] }')
    expect(paths).toContain('"Slot": t.Slot')
  })

  it('an operation matching two expansion rules is fatal without a paths entry', () => {
    expect(() =>
      emitPaths(spec, envelopes, {
        ...config,
        expansions: {
          rules: [
            { param: 'with', components: { Widget: { part: ['parts'] } } },
            { param: 'status', components: {} }
          ]
        }
      })
    ).toThrow(/matches 2 rules .*add a paths entry/)
  })

  it('a paths entry declares expansions for a single operation directly', () => {
    const out = emitPaths(spec, envelopes, {
      ...config,
      expansions: {
        paths: { '/widget/{id}': { get: { param: 'with', tokens: { factory: ['factory'] } } } }
      }
    })
    const opLine = out.split('\n').find((line) => line.startsWith('  "/widget/{id}": { get:'))
    expect(opLine).toContain(
      'expands: {"param":"with","tokens":{"factory":[{"field":"factory","empty":"null"}]}}'
    )
    expect(opLine).not.toContain('"part":[')
  })

  it('a rule orphaned by overriding its only consumer is fatal (no dangling declarations)', () => {
    expect(() =>
      emitPaths(spec, envelopes, {
        ...config,
        expansions: {
          rules: [{ param: 'with', components: { Widget: { part: ['parts'] } } }],
          paths: { '/widget/{id}': { get: false } }
        }
      })
    ).toThrow(/no operation returning Widget declares with=part/)
  })
})
