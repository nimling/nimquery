import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scaffoldManifest } from '../src/manifest.js'
import { operations } from './gen/paths.gen'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('scaffoldManifest', () => {
  it('emits every operation as an undecided comment when starting fresh', () => {
    const { text, stats } = scaffoldManifest(operations)
    expect(stats.decided).toBe(0)
    expect(stats.undecided).toBe(stats.operations)
    expect(text).toContain("import type { CoverageManifest } from '@nimling/nimquery/testing'")
    expect(text).toContain("  '/widget': {")
    expect(text).toContain('    // get: undecided')
    expect(text).toContain('    // delete: undecided')
    expect(text).not.toMatch(/^\s+\w+: \{ (tested|skipped):/m)
  })

  it('keeps decisions, comments the rest, and demotes removed operations', () => {
    const existing = {
      '/widget': { get: { tested: 'flows/widgets.spec.ts' } },
      '/retired': { get: { tested: 'flows/old.spec.ts' }, post: { skipped: 'never shipped' } }
    }
    const { text, stats } = scaffoldManifest(operations, existing)
    expect(text).toContain("    get: { tested: 'flows/widgets.spec.ts' },")
    expect(text).toContain('    // post: undecided')
    expect(text).toContain(
      "  // removed from spec: get /retired (was { tested: 'flows/old.spec.ts' })"
    )
    expect(text).toContain("  // removed from spec: post /retired (was { skipped: 'never shipped' })")
    expect(stats.decided).toBe(1)
    expect(stats.removed).toBe(2)
  })

  it('carries previous removal comments forward and drops them when the operation returns', () => {
    const previous = [
      "  // removed from spec: get /long-gone (was { tested: 'flows/gone.spec.ts' })",
      "  // removed from spec: get /widget (was { tested: 'flows/widgets.spec.ts' })"
    ].join('\n')
    const { text, stats } = scaffoldManifest(operations, {}, previous)
    expect(text).toContain('removed from spec: get /long-gone')
    expect(text).not.toContain('removed from spec: get /widget')
    expect(stats.removed).toBe(1)
  })

  it('escapes quotes in decision values', () => {
    const { text } = scaffoldManifest(operations, {
      '/widget': { get: { skipped: "it's covered elsewhere" } }
    })
    expect(text).toContain("{ skipped: 'it\\'s covered elsewhere' }")
  })
})

describe('nimquery manifest (cli)', () => {
  it('scaffolds a fresh manifest and keeps decisions on resync', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nimquery-manifest-'))
    const file = join(dir, 'coverage-manifest.ts')
    const opsFile = join(root, 'test/gen/paths.gen.ts')

    const first = execFileSync(
      process.execPath,
      [join(root, 'src/cli.js'), 'manifest', file, opsFile],
      { encoding: 'utf8', stdio: 'pipe' }
    ).toString()
    void first
    const fresh = readFileSync(file, 'utf8')
    expect(fresh).toContain('// get: undecided')

    writeFileSync(
      file,
      fresh.replace("    // get: undecided\n    // post: undecided", "    get: { tested: 'flows/widgets.spec.ts' },\n    // post: undecided")
    )
    execFileSync(process.execPath, [join(root, 'src/cli.js'), 'manifest', file, opsFile], {
      stdio: 'pipe'
    })
    const synced = readFileSync(file, 'utf8')
    expect(synced).toContain("    get: { tested: 'flows/widgets.spec.ts' },")
    expect(synced).toContain('    // post: undecided')
  })
})
