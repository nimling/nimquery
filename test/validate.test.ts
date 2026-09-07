import { describe, expect, it } from 'vitest'
import { fieldFacts, standardSchema, validateSchema } from '../runtime/validate'
import { schemas } from './gen/schemas.gen'
import { operations } from './gen/paths.gen'

const widget = {
  id: 'w1',
  name: 'Widget',
  created_at: '2026-01-01T00:00:00Z',
  status: 'active'
}

describe('validateSchema', () => {
  it('accepts a conforming value', () => {
    expect(validateSchema(schemas, 'Widget', widget)).toEqual([])
  })

  it('reports absent required fields', () => {
    const issues = validateSchema(schemas, 'Widget', { id: 'w1', name: 'x', status: 'active' })
    expect(issues).toEqual([
      { path: '$.created_at', kind: 'missing', message: 'required field absent' }
    ])
  })

  it('reports null on non-nullable fields and accepts null on nullable ones', () => {
    expect(validateSchema(schemas, 'Widget', { ...widget, name: null })).toEqual([
      { path: '$.name', kind: 'null', message: 'null but not nullable' }
    ])
    expect(validateSchema(schemas, 'Widget', { ...widget, description: null })).toEqual([])
    expect(validateSchema(schemas, 'Widget', { ...widget, factory: null })).toEqual([])
  })

  it('reports type and enum violations with paths', () => {
    expect(validateSchema(schemas, 'Widget', { ...widget, name: 7 })[0]).toMatchObject({
      path: '$.name',
      kind: 'type'
    })
    expect(validateSchema(schemas, 'Widget', { ...widget, status: 'zombie' })[0]).toMatchObject({
      path: '$.status',
      kind: 'enum'
    })
  })

  it('walks arrays with indexed paths', () => {
    const issues = validateSchema(schemas, 'Widget', {
      ...widget,
      parts: [{ id: 'p1', name: 'ok' }, { id: 'p2' }]
    })
    expect(issues).toEqual([
      { path: '$.parts[1].name', kind: 'missing', message: 'required field absent' }
    ])
  })

  it('flags wire fields the schema does not declare as soft `undeclared`', () => {
    const issues = validateSchema(schemas, 'Widget', { ...widget, surprise: 1 })
    expect(issues).toEqual([
      { path: '$.surprise', kind: 'undeclared', message: 'field not declared in the schema' }
    ])
  })

  it('accepts either arm of a oneOf and reports against the closest one', () => {
    const body = operations['/widget'].post.body
    expect(validateSchema(schemas, body, { name: 'x', rules: { kind: 'daily' } })).toEqual([])
    expect(
      validateSchema(schemas, body, { name: 'x', rules: [{ kind: 'weekly' }, { kind: 'daily' }] })
    ).toEqual([])
    const issues = validateSchema(schemas, body, { name: 'x', rules: { kind: 'yearly' } })
    expect(issues[0]).toMatchObject({ kind: 'enum' })
  })

  it('validates envelope responses through allOf', () => {
    const response = operations['/widget/{id}'].get.responses['200']
    expect(
      validateSchema(schemas, response, { count: 1, request_id: 'r', data: widget })
    ).toEqual([])
    const issues = validateSchema(schemas, response, { count: 1, request_id: 'r', data: { id: 1 } })
    expect(issues.map((issue) => issue.path)).toContain('$.data.id')
  })

  it('lets Date instances satisfy date-time strings (the client serializes them)', () => {
    expect(
      validateSchema(schemas, 'Widget', { ...widget, created_at: new Date('2026-01-01') })
    ).toEqual([])
  })

  it('checks constraint keywords and carries the structured fact on the issue', () => {
    const body = operations['/widget'].post.body
    expect(validateSchema(schemas, body, { name: 'x', serial: 'ABCDE', priority: 5 })).toEqual([])

    expect(validateSchema(schemas, body, { name: 'x', serial: 'AB' })[0]).toMatchObject({
      path: '$.serial',
      kind: 'minLength',
      limit: 5,
      message: 'must be at least 5 characters'
    })
    expect(validateSchema(schemas, body, { name: 'x', serial: 'ABCDEFGHIJK' })[0]).toMatchObject({
      kind: 'maxLength',
      limit: 10
    })
    expect(validateSchema(schemas, body, { name: 'x', serial: 'abcde' })[0]).toMatchObject({
      kind: 'pattern',
      expected: '^[A-Z]'
    })
    expect(validateSchema(schemas, body, { name: 'x', priority: 0 })[0]).toMatchObject({
      kind: 'minimum',
      limit: 1
    })
    expect(validateSchema(schemas, body, { name: 'x', priority: 11 })[0]).toMatchObject({
      kind: 'maximum',
      limit: 10
    })
    expect(
      validateSchema(schemas, body, { name: 'x', tags: ['a', 'b', 'c', 'd'] })[0]
    ).toMatchObject({ kind: 'maxItems', limit: 3 })
    expect(
      validateSchema(schemas, { type: 'array', minItems: 2 }, ['only'])[0]
    ).toMatchObject({ kind: 'minItems', limit: 2, message: 'must have at least 2 items' })
  })

  it('carries enum and type parameters on their issues', () => {
    expect(validateSchema(schemas, 'Widget', { ...widget, status: 'zombie' })[0]).toMatchObject({
      kind: 'enum',
      allowed: ['draft', 'active', 'retired']
    })
    expect(validateSchema(schemas, 'Widget', { ...widget, name: 7 })[0]).toMatchObject({
      kind: 'type',
      expected: 'string',
      actual: 'number'
    })
  })

  it('treats "" as absent under emptyStringAsAbsent (form semantics)', () => {
    const body = operations['/widget'].post.body
    const options = { emptyStringAsAbsent: true }
    // required + '' -> missing; optional + '' -> its checks skip (no minLength noise)
    expect(validateSchema(schemas, body, { name: '', serial: '' }, '$', options)).toEqual([
      expect.objectContaining({ path: '$.name', kind: 'missing' })
    ])
    // wire semantics unchanged without the option: '' is a present string
    // (and fails both of serial's constraints)
    expect(
      validateSchema(schemas, body, { name: '', serial: '' }).map((issue) => issue.kind)
    ).toEqual(['minLength', 'pattern'])
  })
})

describe('fieldFacts', () => {
  it('flattens a body schema into per-field facts', () => {
    const facts = fieldFacts(schemas, operations['/widget'].post.body)
    const byName = Object.fromEntries(facts.map((fact) => [fact.name, fact]))
    expect(byName.name).toMatchObject({ type: 'string', required: true, nullable: false })
    expect(byName.description).toMatchObject({ required: false, nullable: true })
    expect(byName.tags).toMatchObject({ type: 'array', items: 'string' })
    expect(byName.rules).toMatchObject({ type: 'object' })
  })
})

describe('standardSchema', () => {
  it('validates via the ~standard interface, dropping only undeclared kinds', () => {
    const validator = standardSchema(schemas, operations['/widget'].post.body)
    expect(validator['~standard'].vendor).toBe('nimquery')

    const clean = validator['~standard'].validate({ name: 'x', local_only: true })
    expect(clean.issues).toBeUndefined()

    const bad = validator['~standard'].validate({ name: 5 })
    expect(bad.issues).toHaveLength(1)
    expect(bad.issues?.[0].path).toEqual(['name'])
  })

  it('reports missing required fields (the schema is the whole judge)', () => {
    const validator = standardSchema(schemas, operations['/widget'].post.body)
    const result = validator['~standard'].validate({ description: 'no name' })
    expect(result.issues).toHaveLength(1)
    expect(result.issues?.[0].path).toEqual(['name'])
    expect(result.issues?.[0].message).toBe('required field absent')
  })

  it('renders messages through a custom formatter, falling back to English', () => {
    const validator = standardSchema(schemas, operations['/widget'].post.body, {
      message: (issue) => (issue.kind === 'missing' ? 'Påkrevd' : undefined)
    })
    const result = validator['~standard'].validate({ serial: 'AB' })
    const byPath = Object.fromEntries((result.issues ?? []).map((i) => [i.path?.join('.'), i.message]))
    expect(byPath.name).toBe('Påkrevd')
    expect(byPath.serial).toBe('must be at least 5 characters')
  })

  it('passes emptyStringAsAbsent through to validation', () => {
    const validator = standardSchema(schemas, operations['/widget'].post.body, {
      emptyStringAsAbsent: true
    })
    const result = validator['~standard'].validate({ name: '', serial: '' })
    expect(result.issues).toHaveLength(1)
    expect(result.issues?.[0].path).toEqual(['name'])
  })
})
