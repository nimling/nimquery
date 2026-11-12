const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseTarget(target) {
  if (typeof target !== 'string' || !target.startsWith('$')) {
    throw new Error(`target must be a JSONPath starting with "$", got ${JSON.stringify(target)}`)
  }
  const segments = []
  let i = 1
  let deep = false
  while (i < target.length) {
    if (target.startsWith('..', i)) {
      deep = true
      i += 2
      if (target[i] === '[') continue
      const name = readName(target, i)
      segments.push(name.text === '*' ? { kind: 'wildcard', deep } : { kind: 'child', name: name.text, deep })
      i = name.end
      deep = false
    } else if (target[i] === '.') {
      const name = readName(target, i + 1)
      if (!name.text) throw new Error(`empty segment in ${target}`)
      segments.push(name.text === '*' ? { kind: 'wildcard', deep } : { kind: 'child', name: name.text, deep })
      i = name.end
      deep = false
    } else if (target[i] === '[') {
      const close = findClose(target, i)
      const inner = target.slice(i + 1, close).trim()
      segments.push(bracketSegment(inner, target, deep))
      i = close + 1
      deep = false
    } else {
      throw new Error(`unsupported syntax at "${target.slice(i)}" in ${target}`)
    }
  }
  return segments
}

function readName(text, start) {
  let end = start
  while (end < text.length && text[end] !== '.' && text[end] !== '[') end++
  return { text: text.slice(start, end), end }
}

function findClose(text, open) {
  let quote = null
  for (let i = open + 1; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      if (char === quote) quote = null
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (char === ']') {
      return i
    }
  }
  throw new Error(`unclosed "[" in ${text}`)
}

function bracketSegment(inner, target, deep) {
  if (inner === '*') return { kind: 'wildcard', deep }
  if (/^\d+$/.test(inner)) return { kind: 'index', index: Number(inner), deep }
  const quoted = inner.match(/^(['"])(.*)\1$/)
  if (quoted) return { kind: 'child', name: quoted[2], deep }
  const filter = inner.match(/^\?\s*@\.([A-Za-z0-9_-]+)\s*==\s*(['"])(.*)\2$/)
  if (filter) return { kind: 'filter', key: filter[1], value: filter[3], deep }
  throw new Error(`unsupported selector [${inner}] in ${target}`)
}

function descendants(node) {
  const out = [node]
  const walk = (value) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        out.push({ parent: value, key: index, value: item })
        walk(item)
      })
    } else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        out.push({ parent: value, key, value: item })
        walk(item)
      }
    }
  }
  walk(node.value)
  return out
}

function select(root, segments) {
  let nodes = [{ parent: null, key: null, value: root }]
  for (const segment of segments) {
    const scope = segment.deep ? nodes.flatMap(descendants) : nodes
    const next = []
    for (const node of scope) {
      const { value } = node
      if (segment.kind === 'child') {
        if (isObject(value) && segment.name in value) {
          next.push({ parent: value, key: segment.name, value: value[segment.name] })
        }
      } else if (segment.kind === 'index') {
        if (Array.isArray(value) && segment.index < value.length) {
          next.push({ parent: value, key: segment.index, value: value[segment.index] })
        }
      } else if (segment.kind === 'wildcard') {
        if (Array.isArray(value)) {
          value.forEach((item, index) => next.push({ parent: value, key: index, value: item }))
        } else if (isObject(value)) {
          for (const [key, item] of Object.entries(value)) next.push({ parent: value, key, value: item })
        }
      } else if (segment.kind === 'filter') {
        if (Array.isArray(value)) {
          value.forEach((item, index) => {
            if (isObject(item) && String(item[segment.key]) === segment.value) {
              next.push({ parent: value, key: index, value: item })
            }
          })
        }
      }
    }
    nodes = next
  }
  return nodes
}

function merge(target, update) {
  if (Array.isArray(target)) return target.concat(Array.isArray(update) ? update : [update])
  if (isObject(target) && isObject(update)) {
    for (const [key, value] of Object.entries(update)) {
      target[key] = key in target ? merge(target[key], value) : structuredClone(value)
    }
    return target
  }
  return structuredClone(update)
}

/**
 * Applies an OpenAPI Overlay document to a spec and returns the patched copy.
 * Every action must match at least one node; a target that matches nothing
 * means the overlay is stale or wrong, and generation stops with an error
 * naming the action.
 */
export function applyOverlay(spec, overlay, label = 'overlay') {
  const errors = []
  if (!isObject(overlay) || typeof overlay.overlay !== 'string' || !overlay.overlay.startsWith('1.')) {
    throw new Error(`${label}: not an OpenAPI Overlay document (expected "overlay": "1.x")`)
  }
  if (!Array.isArray(overlay.actions) || !overlay.actions.length) {
    throw new Error(`${label}: "actions" must be a non-empty list`)
  }
  const result = structuredClone(spec)
  overlay.actions.forEach((action, index) => {
    const where = `${label}: action ${index + 1}`
    if (!isObject(action)) {
      errors.push(`${where} is not an object`)
      return
    }
    const hasUpdate = 'update' in action
    const hasRemove = action.remove === true
    if (hasUpdate === hasRemove) {
      errors.push(`${where} (${action.target}) needs exactly one of "update" or "remove": true`)
      return
    }
    let segments
    try {
      segments = parseTarget(action.target)
    } catch (cause) {
      errors.push(`${where}: ${cause.message}`)
      return
    }
    const matches = select(result, segments)
    if (!matches.length) {
      errors.push(`${where} (${action.target}) matched nothing — the overlay is stale or the target is wrong`)
      return
    }
    if (hasRemove) {
      if (matches.some((node) => node.parent === null)) {
        errors.push(`${where} cannot remove the document root`)
        return
      }
      for (const node of [...matches].reverse()) {
        if (Array.isArray(node.parent)) node.parent.splice(node.key, 1)
        else delete node.parent[node.key]
      }
      return
    }
    for (const node of matches) {
      if (node.parent === null) merge(result, action.update)
      else node.parent[node.key] = merge(node.value, action.update)
    }
  })
  if (errors.length) throw new Error(errors.join('\n'))
  return result
}
