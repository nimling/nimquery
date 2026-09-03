const quote = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

function entryText(entry) {
  if (typeof entry?.tested === 'string') return `{ tested: ${quote(entry.tested)} }`
  if (typeof entry?.skipped === 'string') return `{ skipped: ${quote(entry.skipped)} }`
  return null
}

const HEADER = `import type { CoverageManifest } from '@nimling/nimquery/testing'

/*
 * The API coverage manifest: one decision per operation, either
 *   { tested: '<the spec file whose tests hit it>' }
 * or { skipped: '<why it is deliberately untested>' }
 * Undecided operations are listed as comments; uncomment and decide.
 *
 * Regenerate after the API changes (decisions are kept, new operations
 * appear as comments, vanished ones are demoted to "removed" comments):
 *   nimquery manifest <this-file>
 */
export const manifest: CoverageManifest = {`

/**
 * Produces the coverage-manifest file text for the given operations,
 * carrying over the decisions of an existing manifest. Undecided operations
 * emit as comments (the coverage check still reports them as missing), and
 * decisions for operations the spec no longer declares are demoted to
 * "removed from spec" comments that keep the old value. Removal comments in
 * `previousText` are carried forward until their operation returns.
 */
export function scaffoldManifest(operations, existing = {}, previousText = '') {
  const lines = [HEADER]
  const stats = { operations: 0, decided: 0, undecided: 0, removed: 0 }

  for (const [path, methods] of Object.entries(operations)) {
    lines.push(`  ${quote(path)}: {`)
    for (const method of Object.keys(methods)) {
      stats.operations++
      const decided = entryText(existing[path]?.[method])
      if (decided) {
        stats.decided++
        lines.push(`    ${method}: ${decided},`)
      } else {
        stats.undecided++
        lines.push(`    // ${method}: undecided`)
      }
    }
    lines.push('  },')
  }

  const removals = new Map()
  for (const [path, methods] of Object.entries(existing)) {
    for (const method of Object.keys(methods ?? {})) {
      if (operations[path]?.[method]) continue
      const was = entryText(existing[path][method])
      if (!was) continue
      removals.set(`${method} ${path}`, `  // removed from spec: ${method} ${path} (was ${was})`)
    }
  }
  for (const match of previousText.matchAll(/^ *\/\/ removed from spec: (\S+) (\S+).*$/gm)) {
    const key = `${match[1]} ${match[2]}`
    if (operations[match[2]]?.[match[1]] || removals.has(key)) continue
    removals.set(key, match[0])
  }
  stats.removed = removals.size
  lines.push(...removals.values())

  lines.push('}\n')
  return { text: lines.join('\n'), stats }
}
