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
  it('validates via the ~standard interface, dropping undeclared and missing kinds', () => {
    const validator = standardSchema(schemas, operations['/widget'].post.body)
    expect(validator['~standard'].vendor).toBe('nimquery')

    const clean = validator['~standard'].validate({ name: 'x', local_only: true })
    expect(clean.issues).toBeUndefined()

    const bad = validator['~standard'].validate({ name: 5 })
    expect(bad.issues).toHaveLength(1)
    expect(bad.issues?.[0].path).toEqual(['name'])
  })
})
