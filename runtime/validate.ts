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
  minLength?: number
  maxLength?: number
  pattern?: string
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
}

/** The spec's named component schemas, keyed by name. */
export type SchemaTable = Record<string, SchemaObject>

export type SchemaIssueKind =
  | 'missing'
  | 'null'
  | 'type'
  | 'enum'
  | 'undeclared'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  | 'minimum'
  | 'maximum'
  | 'minItems'
  | 'maxItems'

/**
 * One violation. `kind` plus the optional parameters carry the structured
 * fact (what rule failed, with what limit); `message` is a rendering of it —
 * the built-in English by default, or a custom formatter's output.
 */
export interface SchemaIssue {
  path: string
  /** `undeclared` marks a field present on the wire but absent from the schema. */
  kind: SchemaIssueKind
  message: string
  /** The numeric bound for length/range/items kinds. */
  limit?: number
  /** The allowed values for `enum`. */
  allowed?: readonly (string | number | boolean | null)[]
  /** The expected type name for `type`, or the pattern source for `pattern`. */
  expected?: string
  /** The offending value's type name for `type`. */
  actual?: string
}

/** Renders an issue's structured fact as an English sentence (the default formatter). */
export function formatIssue(issue: Omit<SchemaIssue, 'message'>): string {
  switch (issue.kind) {
    case 'missing':
      return 'required field absent'
    case 'null':
      return 'null but not nullable'
    case 'type':
      return `expected ${issue.expected}, got ${issue.actual}`
    case 'enum':
      return `not one of [${(issue.allowed ?? []).join(', ')}]`
    case 'undeclared':
      return 'field not declared in the schema'
    case 'minLength':
      return `must be at least ${issue.limit} characters`
    case 'maxLength':
      return `must be at most ${issue.limit} characters`
    case 'pattern':
      return `must match ${issue.expected}`
    case 'minimum':
      return `must be at least ${issue.limit}`
    case 'maximum':
      return `must be at most ${issue.limit}`
    case 'minItems':
      return `must have at least ${issue.limit} items`
    case 'maxItems':
      return `must have at most ${issue.limit} items`
  }
}

const issueOf = (fact: Omit<SchemaIssue, 'message'>): SchemaIssue => ({
  ...fact,
  message: formatIssue(fact)
})

export interface ValidateOptions {
  /**
   * Treat `""` exactly like an absent value: a required field holding it is
   * `missing`, an optional field holding it skips its checks. Form semantics
   * (an emptied text input), not wire semantics — leave off for responses.
   */
  emptyStringAsAbsent?: boolean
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
  path = '$',
  options?: ValidateOptions
): SchemaIssue[] {
  const original = typeof target === 'string' ? table[target] : target
  const schema = typeof target === 'string' ? table[target] : resolve(table, target)
  if (!schema) return []

  if (value === null || value === undefined) {
    // The nullable flag may sit beside a $ref ({ $ref, nullable: true }) and
    // would be lost by resolution — check the unresolved schema too.
    if (allowsNull(schema) || (original !== undefined && allowsNull(original))) return []
    return [issueOf({ path, kind: 'null' })]
  }

  if (schema.allOf) {
    const issues = schema.allOf.flatMap((part) => validateSchema(table, part, value, path, options))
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
      const issues = validateSchema(table, variant, value, path, options)
      if (!issues.some((i) => i.kind !== 'undeclared')) return issues
      if (!best || issues.length < best.length) best = issues
    }
    return best ?? []
  }

  if (schema.enum) {
    if (!schema.enum.includes(value as string | number)) {
      return [issueOf({ path, kind: 'enum', allowed: schema.enum })]
    }
    return []
  }

  const type = primaryType(schema)

  if (type === 'string') {
    if (schema.format === 'binary') return []
    if (value instanceof Date && (schema.format === 'date-time' || schema.format === 'date')) return []
    if (typeof value !== 'string') {
      return [issueOf({ path, kind: 'type', expected: 'string', actual: typeof value })]
    }
    const issues: SchemaIssue[] = []
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push(issueOf({ path, kind: 'minLength', limit: schema.minLength }))
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push(issueOf({ path, kind: 'maxLength', limit: schema.maxLength }))
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      issues.push(issueOf({ path, kind: 'pattern', expected: schema.pattern }))
    }
    return issues
  }

  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number') {
      return [issueOf({ path, kind: 'type', expected: type, actual: typeof value })]
    }
    const issues: SchemaIssue[] = []
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(issueOf({ path, kind: 'minimum', limit: schema.minimum }))
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(issueOf({ path, kind: 'maximum', limit: schema.maximum }))
    }
    return issues
  }

  if (type === 'boolean') {
    if (typeof value !== 'boolean') {
      return [issueOf({ path, kind: 'type', expected: 'boolean', actual: typeof value })]
    }
    return []
  }

  if (type === 'array') {
    if (!Array.isArray(value)) {
      return [issueOf({ path, kind: 'type', expected: 'array', actual: typeof value })]
    }
    const issues: SchemaIssue[] = []
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(issueOf({ path, kind: 'minItems', limit: schema.minItems }))
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push(issueOf({ path, kind: 'maxItems', limit: schema.maxItems }))
    }
    if (!schema.items) return issues
    issues.push(
      ...value.flatMap((item, i) => validateSchema(table, schema.items!, item, `${path}[${i}]`, options))
    )
    return issues
  }

  if (type === 'object' || schema.properties) {
    if (typeof value !== 'object' || Array.isArray(value)) {
      return [
        issueOf({ path, kind: 'type', expected: 'object', actual: Array.isArray(value) ? 'array' : typeof value })
      ]
    }
    const record = value as Record<string, unknown>
    const properties = schema.properties ?? {}
    const required = new Set(schema.required ?? [])
    const issues: SchemaIssue[] = []
    for (const [key, propSchema] of Object.entries(properties)) {
      const absent =
        record[key] === undefined || (options?.emptyStringAsAbsent === true && record[key] === '')
      if (absent) {
        if (required.has(key)) issues.push(issueOf({ path: `${path}.${key}`, kind: 'missing' }))
        continue
      }
      issues.push(...validateSchema(table, propSchema, record[key], `${path}.${key}`, options))
    }
    const extra = schema.additionalProperties
    for (const key of Object.keys(record)) {
      if (key in properties || record[key] === undefined) continue
      if (extra === true || (!Object.keys(properties).length && extra === undefined)) continue
      if (extra && typeof extra === 'object') {
        issues.push(...validateSchema(table, extra, record[key], `${path}.${key}`, options))
      } else {
        issues.push(issueOf({ path: `${path}.${key}`, kind: 'undeclared' }))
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

export interface StandardSchemaOptions extends ValidateOptions {
  /**
   * Renders each issue's structured fact (kind, limits, allowed values) as a
   * display message — the i18n hook. Returning undefined falls back to the
   * built-in English. The vocabulary is finite: one message per
   * {@link SchemaIssueKind}.
   */
  message?: (issue: SchemaIssue) => string | undefined
}

/**
 * Wraps a schema as a Standard Schema validator (standardschema.dev), so it
 * plugs into any consumer accepting one. The schema is the whole judge:
 * missing required fields are reported (kind `missing`). Undeclared-field
 * issues are dropped — form values legitimately carry keys outside the wire
 * schema. Validate-only: the returned `value` is never transformed.
 */
export function standardSchema(
  table: SchemaTable,
  target: SchemaObject | string,
  options?: StandardSchemaOptions
): StandardSchemaLike {
  return {
    '~standard': {
      version: 1,
      vendor: 'nimquery',
      validate: (value: unknown) => {
        const issues = validateSchema(table, target, value, '$', options)
          .filter((issue) => issue.kind !== 'undeclared')
          .map((issue) => ({
            message: options?.message?.(issue) ?? issue.message,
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
