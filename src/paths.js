import { tsType, refName } from './schema.js'
import { pruneSchema } from './schemas.js'

const METHODS = ['get', 'post', 'put', 'patch', 'delete']
const PREFIX = 't.'
const VALUE_INDENT = '      '

function envelopeOf(schema, spec, envelopes) {
  if (!schema || typeof schema !== 'object') return null
  const refs = []
  if (schema.$ref) refs.push(schema.$ref)
  for (const member of schema.allOf ?? []) {
    if (member.$ref) refs.push(member.$ref)
  }
  for (const ref of refs) {
    const name = refName(ref)
    const component = spec.components?.schemas?.[name]
    if (!component) continue
    const declared = component['x-envelope']
    if (declared) return { name, payload: declared.payload, error: declared.error, component }
    const configured = (envelopes ?? []).find((entry) => entry.component === name)
    if (configured) return { name, payload: configured.payload, error: undefined, component }
  }
  return null
}

function payloadSchema(schema, envelope) {
  for (const member of schema.allOf ?? []) {
    if (member.properties && envelope.payload in member.properties) {
      return member.properties[envelope.payload]
    }
  }
  return envelope.component.properties?.[envelope.payload] ?? {}
}

function metaType(schema, envelope, indent) {
  const omitted = [envelope.payload, envelope.error]
    .filter(Boolean)
    .map((key) => JSON.stringify(key))
    .join(' | ')
  let base = `Omit<${PREFIX}${envelope.name}, ${omitted}>`
  const extras = {}
  for (const member of schema.allOf ?? []) {
    if (!member.properties) continue
    for (const [key, value] of Object.entries(member.properties)) {
      if (key === envelope.payload || key === envelope.error) continue
      extras[key] = value
    }
  }
  if (Object.keys(extras).length) {
    base += ' & ' + tsType({ type: 'object', properties: extras }, indent, PREFIX)
  }
  return base
}

function hasBinaryContent(response) {
  for (const [contentType, media] of Object.entries(response?.content ?? {})) {
    if (contentType.includes('json')) continue
    if (
      media?.schema?.format === 'binary' ||
      contentType === 'application/octet-stream' ||
      contentType.startsWith('image/')
    ) {
      return true
    }
  }
  return false
}

function pickResponseSchema(op) {
  const responses = op.responses ?? {}
  const codes = Object.keys(responses)
  const is2xx = (c) => /^2\d\d$/.test(c) || c === '2XX' || c === 'default'
  const hasSchema = (c) => Boolean(responses[c]?.content?.['application/json']?.schema)
  const code = codes.find((c) => is2xx(c) && hasSchema(c)) ?? codes.find(is2xx) ?? codes[0]
  return responses[code]?.content?.['application/json']?.schema ?? null
}

function isArraySchema(schema) {
  if (!schema || typeof schema !== 'object') return false
  if (schema.type === 'array') return true
  if (Array.isArray(schema.type) && schema.type.includes('array')) return true
  if (schema.allOf) return schema.allOf.some(isArraySchema)
  return false
}

function binaryResponse(op) {
  const responses = op.responses ?? {}
  for (const [code, response] of Object.entries(responses)) {
    if (!/^2\d\d$/.test(code)) continue
    for (const [contentType, media] of Object.entries(response?.content ?? {})) {
      if (contentType.includes('json')) continue
      if (
        media?.schema?.format === 'binary' ||
        contentType === 'application/octet-stream' ||
        contentType.startsWith('image/')
      ) {
        return true
      }
    }
  }
  return false
}

function fullBodyType(schema, spec, envelopes, indent) {
  const envelope = envelopeOf(schema, spec, envelopes)
  if (!envelope) return tsType(schema, indent, PREFIX)
  const payloadType = tsType(payloadSchema(schema, envelope), indent, PREFIX)
  return `${metaType(schema, envelope, indent)} & { ${envelope.payload}: ${payloadType} }`
}

function responseEntries(op, spec, envelopes, indent) {
  const responses = op.responses ?? {}
  const success = []
  const errors = []
  for (const [code, response] of Object.entries(responses)) {
    const schema = response?.content?.['application/json']?.schema
    if (/^2\d\d$/.test(code)) {
      let type
      if (schema) type = fullBodyType(schema, spec, envelopes, indent)
      else if (hasBinaryContent(response)) type = 'Blob'
      else type = 'void'
      success.push([code, type, schema ? pruneSchema(schema) : null])
    } else if (/^3/.test(code) || /^2/.test(code)) {
      continue
    } else if (/^\d+$/.test(code)) {
      errors.push([code, schema ? tsType(schema, indent, PREFIX) : 'undefined', schema ? pruneSchema(schema) : null])
    } else {
      errors.push(['default', schema ? tsType(schema, indent, PREFIX) : 'unknown', schema ? pruneSchema(schema) : null])
    }
  }
  if (!success.length) {
    const fallback = pickResponseSchema(op)
    if (fallback) success.push(['200', fullBodyType(fallback, spec, envelopes, indent), pruneSchema(fallback)])
    else success.push(['200', binaryResponse(op) ? 'Blob' : 'void', null])
  }
  return { success, errors }
}

function responseIsArray(op, spec, envelopes) {
  const schema = pickResponseSchema(op)
  if (!schema) return false
  const envelope = envelopeOf(schema, spec, envelopes)
  return isArraySchema(envelope ? payloadSchema(schema, envelope) : schema)
}

function refNameDeep(schema) {
  if (!schema || typeof schema !== 'object') return null
  if (schema.$ref) return refName(schema.$ref)
  if (schema.allOf) {
    for (const member of schema.allOf) {
      const found = refNameDeep(member)
      if (found) return found
    }
    return null
  }
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type
  if (type === 'array') return refNameDeep(schema.items ?? {})
  return null
}

export function responseResource(op, spec, envelopes) {
  const schema = pickResponseSchema(op)
  if (!schema) return null
  const envelope = envelopeOf(schema, spec, envelopes)
  return refNameDeep(envelope ? payloadSchema(schema, envelope) : schema)
}

function inlineObject(params) {
  if (!params.length) return null
  const fields = params.map((p) => `${p.name}${p.required ? '' : '?'}: ${tsType(p.schema ?? {}, '', PREFIX)}`)
  return `{ ${fields.join('; ')} }`
}

function paramsIn(op, where) {
  return (op.parameters ?? []).filter((p) => p.in === where)
}

/**
 * The name a variant declaration can use for a union member: the component
 * name for a $ref, `Name[]` for an inline array of a component (any depth).
 * Any other inline shape has no name and yields null, which the variants
 * block reports when a declaration targets that operation.
 */
function memberName(schema) {
  if (!schema || typeof schema !== 'object') return null
  if (schema.$ref) return refName(schema.$ref)
  if (schema.type === 'array' && schema.items) {
    const inner = memberName(schema.items)
    return inner ? `${inner}[]` : null
  }
  return null
}

function unionMembers(op, spec, envelopes) {
  const schema = pickResponseSchema(op)
  if (!schema) return []
  const envelope = envelopeOf(schema, spec, envelopes)
  let payload = envelope ? payloadSchema(schema, envelope) : schema
  if (isArraySchema(payload)) {
    payload = payload.items ?? (payload.allOf ?? []).find(isArraySchema)?.items ?? {}
  }
  const members = payload.oneOf ?? payload.anyOf
  if (members) return members.map(memberName)
  if (payload.$ref) return [refName(payload.$ref)]
  return []
}

/** Top-level field names of the JSON request body, through $ref and allOf. */
function bodyFieldNames(op, spec) {
  const names = new Set()
  const walk = (schema, depth) => {
    if (!schema || typeof schema !== 'object' || depth > 8) return
    if (schema.$ref) return walk(spec.components?.schemas?.[refName(schema.$ref)], depth + 1)
    for (const part of schema.allOf ?? []) walk(part, depth + 1)
    for (const name of Object.keys(schema.properties ?? {})) names.add(name)
  }
  walk(op.requestBody?.content?.['application/json']?.schema, 0)
  return [...names]
}

function globMatch(pattern, name) {
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${escaped}$`).test(name)
}

/**
 * Resolves the consumer config's assertions (variants, entities, expansions)
 * against the spec. Every miss is FATAL and names the operation or entry —
 * an assertion is a declaration you wrote down, never a silent guess.
 * Spec-side x- annotations (x-response-variants, x-entity, x-expansions)
 * take precedence over the config.
 */
function resolveConfigFacts(spec, envelopes, config) {
  const errors = []
  const variantsByOp = new Map()
  const expandsByOp = new Map()
  const entities = new Map()

  const knownTop = ['outDir', 'spec', 'overlays', 'envelopes', 'variants', 'entities', 'expansions']
  for (const key of Object.keys(config)) {
    if (key === 'envelope') errors.push('config: "envelope" is not a section — use "envelopes" (a list)')
    else if (key === 'hydration') errors.push('config: "hydration" is not a section — use "expansions"')
    else if (!knownTop.includes(key)) errors.push(`config: unknown section "${key}"`)
  }
  const checkBlocks = (section, allowed, label) => {
    for (const key of Object.keys(section ?? {})) {
      if (key === 'defaults' && allowed.includes('rules')) {
        errors.push(`${label}: "defaults" is not a block — use "rules"`)
      } else if (!allowed.includes(key)) {
        errors.push(`${label}: unknown block "${key}"`)
      }
    }
  }
  checkBlocks(config.variants, ['rules', 'paths'], 'variants')
  checkBlocks(config.expansions, ['rules', 'paths'], 'expansions')

  const schemas = spec.components?.schemas ?? {}
  const propsOf = (name) => schemas[name]?.properties ?? {}

  const ops = []
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    const shared = item.parameters ?? []
    for (const method of METHODS) {
      const op = item[method]
      if (!op || typeof op !== 'object') continue
      const merged = { ...op, parameters: [...shared, ...(op.parameters ?? [])] }
      const queryParams = paramsIn(merged, 'query')
      ops.push({
        path,
        method,
        merged,
        params: queryParams,
        paramNames: queryParams.map((p) => p.name),
        bodyFields: bodyFieldNames(merged, spec),
        resource: responseResource(merged, spec, envelopes),
        members: unionMembers(merged, spec, envelopes)
      })
    }
  }
  const paramEnum = (entry, name) => {
    const param = entry.params.find((p) => p.name === name)
    return param?.schema?.items?.enum ?? param?.schema?.enum ?? []
  }

  /* ---- entities: component -> key fields (x-entity wins over config) ---- */
  const declareEntity = (name, key, source) => {
    const schema = schemas[name]
    if (!schema) {
      errors.push(`entities: component "${name}" not found in the spec`)
      return
    }
    if (!Array.isArray(key) || !key.length || !key.every((f) => typeof f === 'string')) {
      errors.push(`entities: ${name} ${source} key must be a non-empty array of field names`)
      return
    }
    let ok = true
    for (const field of key) {
      if (!schema.properties?.[field]) {
        ok = false
        errors.push(`entities: ${name} key field "${field}" is not a property of ${name}`)
      }
    }
    if (ok && !entities.has(name)) entities.set(name, { key })
  }
  for (const [name, schema] of Object.entries(schemas)) {
    if (schema['x-entity']) declareEntity(name, schema['x-entity'].key, 'x-entity')
  }
  for (const [name, key] of Object.entries(config.entities ?? {})) {
    if (entities.has(name)) continue
    declareEntity(name, key, 'config')
  }

  /* ---- variants: op-scoped rules + per-path overrides ---- */
  const vconf = config.variants ?? {}
  const vrules = vconf.rules ?? []
  const resolveMember = (specifier, members, used, label, what) => {
    if (typeof specifier === 'string') {
      if (!members.includes(specifier)) {
        errors.push(
          `variants: ${label} ${what} "${specifier}" is not a member of the declared union [${members.join(', ')}]`
        )
        return null
      }
      return specifier
    }
    const pattern = specifier?.member
    if (pattern === 'rest') {
      const rest = members.filter((m) => !used.has(m))
      if (rest.length !== 1) {
        errors.push(`variants: ${label} "rest" leaves [${rest.join(', ')}], expected exactly one`)
        return null
      }
      return rest[0]
    }
    const matches = members.filter((m) => globMatch(pattern ?? '', m))
    if (matches.length !== 1) {
      errors.push(
        `variants: ${label} ${what} pattern "${pattern}" matches [${matches.join(', ')}], expected exactly one — add a paths entry`
      )
      return null
    }
    return matches[0]
  }

  for (const entry of ops) {
    const label = `${entry.method.toUpperCase()} ${entry.path}`
    const pathSide = vconf.paths?.[entry.path]?.[entry.method]
    let decl = entry.merged['x-response-variants'] ?? null
    if (!decl) {
      if (pathSide === false) continue
      if (pathSide) {
        decl = pathSide
      } else {
        const matching = vrules.filter(
          (rule) =>
            (!rule.method || rule.method === entry.method) &&
            (entry.paramNames.includes(rule.param) || entry.bodyFields.includes(rule.param))
        )
        if (matching.length > 1) {
          errors.push(
            `variants: ${label} matches ${matching.length} rules (params ${matching.map((r) => `"${r.param}"`).join(', ')}) — add a paths entry`
          )
          continue
        }
        decl = matching[0] ?? null
      }
    }
    if (!decl) continue
    const where = entry.paramNames.includes(decl.param)
      ? 'query'
      : entry.bodyFields.includes(decl.param)
        ? 'body'
        : null
    if (!where) {
      errors.push(`variants: ${label} does not declare "${decl.param}" as a query param or body field`)
      continue
    }
    const unnamed = entry.members.indexOf(null)
    if (unnamed !== -1) {
      errors.push(
        `variants: ${label} union member ${unnamed + 1} is an inline shape with no name — give it a component`
      )
      continue
    }
    if (!entry.members.length) {
      errors.push(`variants: ${label} response is not a component union — nothing to select`)
      continue
    }
    const used = new Set()
    const cases = {}
    let failed = false
    for (const [key, specifier] of Object.entries(decl.cases ?? {})) {
      const member = resolveMember(specifier, entry.members, used, label, `case "${key}"`)
      if (!member) {
        failed = true
        continue
      }
      used.add(member)
      cases[key] = member
    }
    const fallback = resolveMember(decl.default, entry.members, used, label, 'default')
    if (failed || !fallback) continue
    variantsByOp.set(`${entry.path}|${entry.method}`, { param: decl.param, in: where, cases, default: fallback })
  }

  /* ---- expansions: op-scoped rules, each carrying its component maps ---- */
  const econf = config.expansions ?? {}
  const erules = econf.rules ?? []
  for (const rule of erules) {
    if (typeof rule.param !== 'string' || !rule.param) {
      errors.push('expansions: every rule must declare "param"')
      continue
    }
    for (const [component, tokens] of Object.entries(rule.components ?? {})) {
      const schema = schemas[component]
      if (!schema) {
        errors.push(`expansions: component "${component}" not found in the spec`)
        continue
      }
      for (const fields of Object.values(tokens)) {
        for (const field of fields) {
          if (!schema.properties?.[field]) {
            errors.push(
              `expansions: ${component}.${Object.keys(tokens).find((t) => tokens[t] === fields)} field "${field}" is not a property of ${component}`
            )
          }
        }
      }
    }
  }

  /* The honest empty for a requested-but-absent expansion field, from its
   * declared shape: non-nullable array -> [], nullable -> null, anything
   * else -> 'clear' (no representable empty; the stale value is only
   * removed, and the field keeps its `?` in the expanded type). */
  const emptyKindOf = (fieldSchema) => {
    if (!fieldSchema) return 'clear'
    const type = fieldSchema.type
    const isArray = type === 'array' || (Array.isArray(type) && type.includes('array'))
    const nullable = fieldSchema.nullable === true || (Array.isArray(type) && type.includes('null'))
    if (nullable) return 'null'
    if (isArray) return 'array'
    return 'clear'
  }
  const fieldEntriesFor = (entry, fields) => {
    // Union-resource ops resolve fields against the merged member properties.
    const props = entry.resource
      ? propsOf(entry.resource)
      : Object.assign({}, ...entry.members.map((m) => propsOf(m)))
    return fields.map((field) => ({ field, empty: emptyKindOf(props[field]) }))
  }

  const consumed = new Set()
  for (const entry of ops) {
    const label = `${entry.method.toUpperCase()} ${entry.path}`
    const opKey = `${entry.path}|${entry.method}`
    const pathSide = econf.paths?.[entry.path]?.[entry.method]
    if (pathSide === false) continue

    const declared = entry.merged['x-expansions'] ?? null
    let param = declared?.param ?? pathSide?.param
    let tokens = declared?.tokens ?? pathSide?.tokens
    let rule = null

    if (!param || !tokens) {
      const matching = erules.filter((r) => entry.paramNames.includes(r.param))
      if (param) {
        rule = matching.find((r) => r.param === param) ?? null
      } else if (matching.length > 1) {
        errors.push(
          `expansions: ${label} matches ${matching.length} rules (params ${matching.map((r) => `"${r.param}"`).join(', ')}) — add a paths entry`
        )
        continue
      } else {
        rule = matching[0] ?? null
        param = param ?? rule?.param
      }
    }
    if (!param) continue
    if (!entry.paramNames.includes(param)) {
      errors.push(`expansions: ${label} does not declare query param "${param}"`)
      continue
    }
    const enumValues = paramEnum(entry, param)

    let resolved
    if (tokens) {
      resolved = {}
      for (const [token, fields] of Object.entries(tokens)) {
        if (!enumValues.includes(token)) {
          errors.push(`expansions: ${label} does not declare ${param}=${token}`)
          continue
        }
        resolved[token] = fieldEntriesFor(entry, fields)
      }
    } else {
      const map = entry.resource ? rule?.components?.[entry.resource] : undefined
      if (!map) continue
      resolved = {}
      for (const [token, fields] of Object.entries(map)) {
        if (!enumValues.includes(token)) continue
        consumed.add(`${rule.param}|${entry.resource}|${token}`)
        resolved[token] = fieldEntriesFor(entry, fields)
      }
    }
    if (Object.keys(resolved).length) expandsByOp.set(opKey, { param, tokens: resolved })
  }
  for (const rule of erules) {
    for (const [component, tokens] of Object.entries(rule.components ?? {})) {
      for (const token of Object.keys(tokens)) {
        if (!consumed.has(`${rule.param}|${component}|${token}`)) {
          errors.push(
            `expansions: ${component}.${token} — no operation returning ${component} declares ${rule.param}=${token}`
          )
        }
      }
    }
  }

  if (errors.length) throw new Error(errors.join('\n'))
  return { variantsByOp, expandsByOp, entities }
}

export function emitPaths(spec, envelopes, config = {}) {
  const paths = spec.paths ?? {}
  const { variantsByOp, expandsByOp, entities } = resolveConfigFacts(spec, envelopes, config)
  let out = "import type * as t from './types.gen'\n\nexport type Paths = {\n"
  const routeEntries = []

  for (const [path, item] of Object.entries(paths)) {
    const shared = item.parameters ?? []
    const methods = []
    const routeMethods = []

    for (const method of METHODS) {
      const op = item[method]
      if (!op || typeof op !== 'object') continue
      const merged = { ...op, parameters: [...shared, ...(op.parameters ?? [])] }

      const parts = []
      const pathObj = inlineObject(paramsIn(merged, 'path'))
      const queryObj = inlineObject(paramsIn(merged, 'query'))
      const jsonBody = merged.requestBody?.content?.['application/json']?.schema
      const multipartBody = jsonBody
        ? null
        : merged.requestBody?.content?.['multipart/form-data']?.schema
      const bodySchema = jsonBody ?? multipartBody

      const responseSchema = pickResponseSchema(merged)
      const envelope = responseSchema ? envelopeOf(responseSchema, spec, envelopes) : null

      const entries = responseEntries(merged, spec, envelopes, VALUE_INDENT + '  ')

      const variant = variantsByOp.get(`${path}|${method}`)
      const expands = expandsByOp.get(`${path}|${method}`)

      if (pathObj) parts.push(`      path: ${pathObj}`)
      if (queryObj) parts.push(`      query?: ${queryObj}`)
      if (bodySchema) parts.push(`      body: ${tsType(bodySchema, VALUE_INDENT, PREFIX)}`)
      if (envelope) parts.push(`      payload: ${JSON.stringify(envelope.payload)}`)
      if (variant) {
        const caseFields = Object.entries(variant.cases)
          .map(([key, member]) => `${JSON.stringify(key)}: ${PREFIX}${member}`)
          .join('; ')
        parts.push(
          `      variants: {\n        param: ${JSON.stringify(variant.param)}\n        in: ${JSON.stringify(variant.in)}\n        cases: { ${caseFields} }\n        default: ${PREFIX}${variant.default}\n      }`
        )
      }
      if (expands) {
        // Only fields with a representable empty enter the TYPE map — the
        // `-?` transform must never promise a value the engine cannot write.
        const typed = Object.entries(expands.tokens)
          .map(([token, entries]) => [token, entries.filter((e) => e.empty !== 'clear')])
          .filter(([, entries]) => entries.length)
        if (typed.length) {
          const tokenFields = typed
            .map(
              ([token, entries]) =>
                `${JSON.stringify(token)}: ${entries.map((e) => JSON.stringify(e.field)).join(' | ')}`
            )
            .join('; ')
          parts.push(
            `      expands: {\n        param: ${JSON.stringify(expands.param)}\n        tokens: { ${tokenFields} }\n      }`
          )
        }
      }
      const responseLines = [...entries.success, ...entries.errors].map(
        ([code, type]) => `        ${code === 'default' ? '"default"' : code}: ${type}`
      )
      parts.push(`      responses: {\n${responseLines.join('\n')}\n      }`)

      methods.push(`    ${method}: {\n${parts.join('\n')}\n    }`)
      const resource = responseResource(merged, spec, envelopes)
      const contentType = multipartBody ? `, contentType: "multipart/form-data"` : ''
      const queryParams = paramsIn(merged, 'query').map((p) => p.name)
      const queryParamsPart = queryParams.length ? `, queryParams: ${JSON.stringify(queryParams)}` : ''
      const queryEnums = {}
      for (const p of paramsIn(merged, 'query')) {
        const enumValues = p.schema?.enum ?? p.schema?.items?.enum
        if (enumValues) queryEnums[p.name] = enumValues
      }
      const queryEnumsPart = Object.keys(queryEnums).length
        ? `, queryEnums: ${JSON.stringify(queryEnums)}`
        : ''
      const queryArrays = paramsIn(merged, 'query')
        .filter((p) => p.schema?.type === 'array')
        .map((p) => p.name)
      const queryArraysPart = queryArrays.length
        ? `, queryArrays: ${JSON.stringify(queryArrays)}`
        : ''
      const envelopePart = envelope
        ? `, payload: ${JSON.stringify(envelope.payload)}${envelope.error ? `, error: ${JSON.stringify(envelope.error)}` : ''}`
        : ''
      const bodySchemaPart = jsonBody ? `, body: ${JSON.stringify(pruneSchema(jsonBody))}` : ''
      const runtimeResponses = {}
      // Schema-less declared statuses (binary, empty) emit as {} so runtime
      // consumers can tell declared-without-schema apart from undeclared.
      for (const [code, , schema] of [...entries.success, ...entries.errors]) {
        runtimeResponses[code] = schema ?? {}
      }
      const responsesPart = Object.keys(runtimeResponses).length
        ? `, responses: ${JSON.stringify(runtimeResponses)}`
        : ''
      const variantsPart = variant ? `, variants: ${JSON.stringify(variant)}` : ''
      const expandsPart = expands ? `, expands: ${JSON.stringify(expands)}` : ''
      // A data-level variant op is a list when the member sent without the
      // param is an array; the engine re-decides per request from the init.
      const isArray = responseIsArray(merged, spec, envelopes) || variant?.default.endsWith('[]') === true
      routeMethods.push(`${method}: { array: ${isArray}, resource: ${resource ? JSON.stringify(resource) : 'null'}${contentType}${queryParamsPart}${queryEnumsPart}${queryArraysPart}${envelopePart}${bodySchemaPart}${responsesPart}${variantsPart}${expandsPart} }`)
    }

    if (methods.length) {
      out += `  ${JSON.stringify(path)}: {\n${methods.join('\n')}\n  }\n`
      routeEntries.push(`  ${JSON.stringify(path)}: { ${routeMethods.join(', ')} }`)
    }
  }

  out += '}\n\n'
  out += `export const operations = {\n${routeEntries.join(',\n')}\n} as const\n`
  if (entities.size) {
    const entityEntries = [...entities.entries()]
      .map(([name, fact]) => `  ${JSON.stringify(name)}: { key: ${JSON.stringify(fact.key)} }`)
      .join(',\n')
    out += `\nexport const entities = {\n${entityEntries}\n} as const\n`
    const typeEntries = [...entities.keys()]
      .map((name) => `  ${JSON.stringify(name)}: ${PREFIX}${name}`)
      .join('\n')
    out += `\n/** Declared entity components by name, for typed cache operations. */\nexport type EntityTypes = {\n${typeEntries}\n}\n`
  }
  out += '\n' + FITTED_TYPES
  return out
}

// nimquery's spec-shape utilities pre-applied to this spec's Paths, so
// consumers never write the binding lines themselves (TS cannot pre-bind
// generics at import; only generation can supply fitted aliases).
const FITTED_TYPES = `import type {
  BodyOf as _BodyOf,
  BodyPath as _BodyPath,
  DefaultItemOf as _DefaultItemOf,
  ListItemOf as _ListItemOf,
  ListPath as _ListPath,
  Method as _Method,
  PathParamsOf as _PathParamsOf,
  QueryParamsOf as _QueryParamsOf,
  VariantParamOf as _VariantParamOf
} from '@nimling/nimquery'

/** Paths whose GET declares an array response — the listable endpoints. */
export type ListPath = _ListPath<Paths>
/** The element type of a list endpoint's GET response. */
export type ListItemOf<K extends ListPath> = _ListItemOf<Paths, K>
/** The list item type when the variant param is not sent (table default). */
export type DefaultItemOf<K extends ListPath> = _DefaultItemOf<Paths, K>
/** The variant-selecting param of an operation (query or body field), if it declares one. */
export type VariantParamOf<K extends keyof Paths, M extends _Method = 'get'> = Paths[K] extends Record<
  M,
  infer O
>
  ? _VariantParamOf<O>
  : never
/** The declared query params of an operation. */
export type QueryParamsOf<K extends keyof Paths, M extends _Method = 'get'> = _QueryParamsOf<
  Paths,
  K,
  M
>
/** The declared path params of an operation; undefined when none are declared. */
export type PathParamsOf<K extends keyof Paths, M extends _Method = 'get'> = _PathParamsOf<
  Paths,
  K,
  M
>
/** Paths on which method M declares a request body — the operations a form can target. */
export type BodyPath<M extends _Method> = _BodyPath<Paths, M>
/** The declared request body of a write operation. */
export type BodyOf<M extends _Method, K extends BodyPath<M>> = _BodyOf<Paths, K, M>
`
