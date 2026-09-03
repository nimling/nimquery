const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/

export function refName(ref) {
  return ref.split('/').pop()
}

function jsdoc(description, indent = '') {
  if (!description) return ''
  const text = description.replace(/\*\//g, '*\\/').replace(/\s*\n\s*/g, ' ').trim()
  return `${indent}/** ${text} */\n`
}

function propKey(key) {
  return IDENT.test(key) ? key : JSON.stringify(key)
}

function wrapItem(type) {
  return /[ |&]/.test(type) ? `(${type})` : type
}

function enumType(values) {
  return values.map((v) => (typeof v === 'string' ? JSON.stringify(v) : String(v))).join(' | ')
}

function objectLiteral(schema, indent = '', prefix = '') {
  const required = new Set(schema.required ?? [])
  const props = schema.properties ?? {}
  const inner = indent + '  '
  const lines = Object.entries(props).map(([key, value]) => {
    const optional = required.has(key) ? '' : '?'
    return `${jsdoc(value.description, inner)}${inner}${propKey(key)}${optional}: ${tsType(value, inner, prefix)}`
  })
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    lines.push(`${inner}[key: string]: ${tsType(schema.additionalProperties, inner, prefix)}`)
  }
  if (!lines.length) return 'Record<string, unknown>'
  return `{\n${lines.join('\n')}\n${indent}}`
}

/** Renders an OpenAPI schema as a TS type expression ($refs become `<prefix>Name`). */
export function tsType(schema, indent = '', prefix = '') {
  if (!schema || typeof schema !== 'object') return 'unknown'

  let type = schema.type
  let nullable = schema.nullable === true
  if (Array.isArray(type)) {
    nullable = nullable || type.includes('null')
    type = type.find((t) => t !== 'null')
  }

  let base
  if (schema.$ref) {
    base = prefix + refName(schema.$ref)
  } else if (schema.enum) {
    base = enumType(schema.enum)
  } else if (schema.allOf) {
    base = schema.allOf.map((s) => wrapItem(tsType(s, indent, prefix))).join(' & ')
  } else if (schema.oneOf) {
    base = schema.oneOf.map((s) => wrapItem(tsType(s, indent, prefix))).join(' | ')
  } else if (schema.anyOf) {
    base = schema.anyOf.map((s) => wrapItem(tsType(s, indent, prefix))).join(' | ')
  } else if (type === 'array') {
    base = `${wrapItem(tsType(schema.items ?? {}, indent, prefix))}[]`
  } else if (type === 'string') {
    if (schema.format === 'binary') {
      base = 'Blob | File'
    } else {
      base = schema.format === 'date-time' || schema.format === 'date' ? 'string | Date' : 'string'
    }
  } else if (type === 'integer' || type === 'number') {
    base = 'number'
  } else if (type === 'boolean') {
    base = 'boolean'
  } else if (type === 'object' || schema.properties) {
    base = objectLiteral(schema, indent, prefix)
  } else {
    base = 'unknown'
  }

  return nullable ? `${base} | null` : base
}

/** Emits one named component schema as an exported interface or type alias. */
export function emitNamed(name, schema) {
  const doc = jsdoc(schema.description)
  const isInterface =
    schema.properties && !schema.allOf && !schema.oneOf && !schema.anyOf && !schema.$ref
  if (isInterface) {
    return `${doc}export interface ${name} ${objectLiteral(schema)}\n`
  }
  return `${doc}export type ${name} = ${tsType(schema)}\n`
}
