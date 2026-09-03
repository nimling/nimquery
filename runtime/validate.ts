/** An OpenAPI schema object, restricted to the validation-relevant keywords. */
export interface SchemaObject {
  $ref?: string
  type?: string | readonly string[]
  properties?: Record<string, SchemaObject>
  required?: readonly string[]
  items?: SchemaObject
  enum?: readonly (string | number | boolean | null)[]
  nullable?: boolean
  format?: string
  oneOf?: readonly SchemaObject[]
  allOf?: readonly SchemaObject[]
  anyOf?: readonly SchemaObject[]
  additionalProperties?: boolean | SchemaObject
}

/** The spec's named component schemas, keyed by name. */
export type SchemaTable = Record<string, SchemaObject>

export interface SchemaIssue {
  path: string
  /** `undeclared` marks a field present on the wire but absent from the schema. */
  kind: 'missing' | 'null' | 'type' | 'enum' | 'undeclared'
  message: string
}

function resolve(table: SchemaTable, schema: SchemaObject): SchemaObject | undefined {
  if (!schema.$ref) return schema
  return table[schema.$ref.split('/').pop() ?? '']
}

function primaryType(schema: SchemaObject): string | undefined {
  if (Array.isArray(schema.type)) return schema.type.find((t) => t !== 'null')
  return schema.type as string | undefined
}

function allowsNull(schema: SchemaObject): boolean {
  if (schema.nullable === true) return true
  return Array.isArray(schema.type) && schema.type.includes('null')
}

/**
 * Validates a value against an OpenAPI schema (or a named schema from the
 * table). Returns one issue per violation; empty means the value conforms.
 *
 * Leniencies matching the client's wire behavior: `Date` instances satisfy
 * date/date-time strings (the client serializes them), `format: binary`
 * accepts anything, and `undefined` object fields count as absent.
 */
export function validateSchema(
  table: SchemaTable,
  target: SchemaObject | string,
  value: unknown,
  path = '$'
): SchemaIssue[] {
  const original = typeof target === 'string' ? table[target] : target
  const schema = typeof target === 'string' ? table[target] : resolve(table, target)
  if (!schema) return []

  if (value === null || value === undefined) {
    // The nullable flag may sit beside a $ref ({ $ref, nullable: true }) and
    // would be lost by resolution — check the unresolved schema too.
    if (allowsNull(schema) || (original !== undefined && allowsNull(original))) return []
    return [{ path, kind: 'null', message: 'null but not nullable' }]
  }

  if (schema.allOf) {
    const issues = schema.allOf.flatMap((part) => validateSchema(table, part, value, path))
    // A field declared by ANY allOf member is declared for the whole
    // composition — members validated in isolation would flag each other's
    // fields (the envelope's count/request_id vs the { data } part).
    const declared = new Set<string>()
    for (const part of schema.allOf) {
      for (const key of Object.keys(resolve(table, part)?.properties ?? {})) declared.add(key)
    }
    return issues.filter((issue) => {
      if (issue.kind !== 'undeclared') return true
      const key = issue.path.slice(path.length + 1)
      const isDirectChild = !key.includes('.') && !key.includes('[')
      return !(isDirectChild && declared.has(key))
    })
  }

  const variants = schema.oneOf ?? schema.anyOf
  if (variants) {
    let best: SchemaIssue[] | null = null
    for (const variant of variants) {
      const issues = validateSchema(table, variant, value, path)
      if (!issues.some((i) => i.kind !== 'undeclared')) return issues
      if (!best || issues.length < best.length) best = issues
    }
    return best ?? []
  }

  if (schema.enum) {
    if (!schema.enum.includes(value as string | number)) {
      return [{ path, kind: 'enum', message: `${JSON.stringify(value)} not in [${schema.enum.join(', ')}]` }]
    }
    return []
  }

  const type = primaryType(schema)

  if (type === 'string') {
    if (schema.format === 'binary') return []
    if (typeof value === 'string') return []
    if (value instanceof Date && (schema.format === 'date-time' || schema.format === 'date')) return []
    return [{ path, kind: 'type', message: `expected string, got ${typeof value}` }]
  }

  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number') {
      return [{ path, kind: 'type', message: `expected ${type}, got ${typeof value}` }]
    }
    return []
  }

  if (type === 'boolean') {
    if (typeof value !== 'boolean') {
      return [{ path, kind: 'type', message: `expected boolean, got ${typeof value}` }]
    }
    return []
  }

  if (type === 'array') {
    if (!Array.isArray(value)) {
      return [{ path, kind: 'type', message: `expected array, got ${typeof value}` }]
    }
    if (!schema.items) return []
    return value.flatMap((item, i) => validateSchema(table, schema.items!, item, `${path}[${i}]`))
  }

  if (type === 'object' || schema.properties) {
    if (typeof value !== 'object' || Array.isArray(value)) {
      return [
        { path, kind: 'type', message: `expected object, got ${Array.isArray(value) ? 'array' : typeof value}` }
      ]
    }
    const record = value as Record<string, unknown>
    const properties = schema.properties ?? {}
    const required = new Set(schema.required ?? [])
    const issues: SchemaIssue[] = []
    for (const [key, propSchema] of Object.entries(properties)) {
      if (record[key] === undefined) {
        if (required.has(key)) issues.push({ path: `${path}.${key}`, kind: 'missing', message: 'required field absent' })
        continue
      }
      issues.push(...validateSchema(table, propSchema, record[key], `${path}.${key}`))
    }
    const extra = schema.additionalProperties
    for (const key of Object.keys(record)) {
      if (key in properties || record[key] === undefined) continue
      if (extra === true || (!Object.keys(properties).length && extra === undefined)) continue
      if (extra && typeof extra === 'object') {
        issues.push(...validateSchema(table, extra, record[key], `${path}.${key}`))
      } else {
        issues.push({ path: `${path}.${key}`, kind: 'undeclared', message: 'field not declared in the schema' })
      }
    }
    return issues
  }

  return []
}

export interface SchemaFieldFact {
  name: string
  type: string
  required: boolean
  nullable: boolean
  format?: string
  enum?: readonly (string | number | boolean | null)[]
  items?: string
}

/**
 * Flattens an object schema's top-level fields into per-field facts —
 * the field list form layers render and diff from.
 */
export function fieldFacts(table: SchemaTable, target: SchemaObject | string): SchemaFieldFact[] {
  const schema = typeof target === 'string' ? table[target] : resolve(table, target)
  if (!schema?.properties) return []
  const required = new Set(schema.required ?? [])
  return Object.entries(schema.properties).map(([name, prop]) => {
    let type = primaryType(prop)
    if (!type) type = prop.$ref || prop.allOf || prop.oneOf || prop.anyOf ? 'object' : 'unknown'
    const fact: SchemaFieldFact = {
      name,
      type,
      required: required.has(name),
      nullable: allowsNull(prop)
    }
    if (prop.format) fact.format = prop.format
    if (prop.enum) fact.enum = prop.enum
    if (type === 'array') {
      const items = prop.items ?? {}
      fact.items = items.$ref ? 'object' : ((items.type as string) ?? 'unknown')
    }
    return fact
  })
}

export interface StandardSchemaIssue {
  message: string
  path?: readonly PropertyKey[]
}

export interface StandardSchemaLike {
  '~standard': {
    version: 1
    vendor: string
    validate: (value: unknown) => { value?: unknown; issues?: readonly StandardSchemaIssue[] }
  }
}

/**
 * Wraps a schema as a Standard Schema validator (standardschema.dev), so it
 * plugs into any consumer accepting one. Undeclared-field issues are dropped —
 * form values legitimately carry keys outside the wire schema.
 */
export function standardSchema(table: SchemaTable, target: SchemaObject | string): StandardSchemaLike {
  return {
    '~standard': {
      version: 1,
      vendor: 'nimquery',
      validate: (value: unknown) => {
        const issues = validateSchema(table, target, value)
          .filter((issue) => issue.kind !== 'undeclared' && issue.kind !== 'missing')
          .map((issue) => ({
            message: issue.message,
            path: issue.path
              .replace(/^\$\.?/, '')
              .split(/[.[\]]+/)
              .filter(Boolean)
          }))
        return issues.length ? { issues } : { value }
      }
    }
  }
}
