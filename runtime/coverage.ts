import type { OperationsMap } from './query'
import type { SchemaIssue, SchemaTable } from './validate'
import { validateSchema } from './validate'

/**
 * One manifest decision: an operation is either tested (naming the spec file
 * that covers it) or deliberately skipped (naming the reason). The `never`
 * members forbid entries that claim both.
 */
export type CoverageEntry =
  | { tested: string; skipped?: never }
  | { skipped: string; tested?: never }

/**
 * A coverage manifest: one {@link CoverageEntry} per operation, mirroring the
 * shape of the generated `operations` map.
 *
 * Annotate a manifest with `CoverageManifest<typeof operations>` to make it
 * exhaustive at compile time; `coverage()` reports the gaps at runtime either
 * way.
 */
export type CoverageManifest<Ops extends OperationsMap = OperationsMap> = {
  [P in keyof Ops]: { [M in keyof Ops[P]]: CoverageEntry }
}

export interface CoverageGap {
  method: string
  path: string
}

export interface StaleClaim extends CoverageGap {
  /** The spec file the manifest credits, whose tests did not hit the operation. */
  tested: string
  /** The files that actually hit it (empty when nothing did). */
  hitBy: string[]
}

export interface CoverageResult {
  /** Operations with no manifest entry: nobody has decided about them. */
  missing: CoverageGap[]
  /** Manifest entries naming an operation the spec no longer declares. */
  unknown: CoverageGap[]
  /**
   * `tested` claims the supplied report does not back. When the report
   * carries source attribution (events with a `source`), the named file's
   * tests must have hit the operation; without attribution, any hit counts.
   */
  stale: StaleClaim[]
  stats: {
    operations: number
    tested: number
    skipped: number
    /** Operations hit at least once, or null when no report was supplied. */
    hit: number | null
  }
}

/**
 * Checks a hand-written coverage manifest against the generated operations:
 * every operation must be declared tested or skipped, and every entry must
 * still name a real operation. Pass a recorder report to also flag `tested`
 * claims for operations the run never actually hit.
 *
 * Pure bookkeeping — assert on the result from any test runner:
 *
 * ```ts
 * const result = coverage(operations, manifest, recorder.report())
 * expect(formatCoverage(result)).toBe('')
 * ```
 */
export function coverage(
  operations: OperationsMap,
  manifest: CoverageManifest,
  report?: CoverageReport
): CoverageResult {
  const missing: CoverageGap[] = []
  const unknown: CoverageGap[] = []
  const stale: StaleClaim[] = []
  let total = 0
  let tested = 0
  let skipped = 0

  const hitOps = new Map<string, OperationHits>()
  for (const op of report?.operations ?? []) hitOps.set(`${op.method} ${op.path}`, op)
  const attributed = [...hitOps.values()].some((op) => op.sources.length > 0)

  for (const [path, methods] of Object.entries(operations)) {
    for (const method of Object.keys(methods)) {
      total++
      const entry = manifest[path]?.[method]
      if (typeof entry?.tested === 'string') {
        tested++
        if (report) {
          const op = hitOps.get(`${method} ${path}`)
          const claimed = entry.tested
          const backed = attributed
            ? (op?.sources ?? []).some(
                (source) => source === claimed || source.endsWith('/' + claimed)
              )
            : (op?.hits ?? 0) > 0
          if (!backed) stale.push({ method, path, tested: claimed, hitBy: op?.sources ?? [] })
        }
      } else if (typeof entry?.skipped === 'string') {
        skipped++
      } else {
        missing.push({ method, path })
      }
    }
  }

  for (const [path, methods] of Object.entries(manifest)) {
    for (const method of Object.keys(methods)) {
      if (!operations[path]?.[method]) unknown.push({ method, path })
    }
  }

  const hit = report
    ? report.operations.filter((op) => op.hits > 0).length
    : null
  return { missing, unknown, stale, stats: { operations: total, tested, skipped, hit } }
}

/** One observed request/response pair fed to the recorder. */
export interface CoverageEvent {
  method: string
  /** Absolute URL or path (query string included either way). */
  url: string
  status: number
  /** The parsed JSON response body; omit for non-JSON responses. */
  body?: unknown
  /** The test file that caused the request; backs the manifest's `tested` claims. */
  source?: string
}

/** A response that failed validation against its declared schema. */
export interface RecordedIssue extends SchemaIssue {
  url: string
  status: number
}

/** What one operation saw over a run. */
export interface OperationHits {
  method: string
  path: string
  hits: number
  /** Observed response statuses and how often each occurred. */
  statuses: Record<number, number>
  /** Test files whose runs hit this operation (from event `source`s). */
  sources: string[]
  /** Declared query params sent at least once. */
  params: string[]
  /** Query params sent that the operation does not declare. */
  undeclaredParams: string[]
  /** Observed statuses the operation's responses do not declare. */
  undeclaredStatuses: number[]
  /** Declared query params never sent (empty until the operation is hit). */
  unexercisedParams: string[]
  /** Values observed per enum-declared query param. */
  enumValues: Record<string, string[]>
  /**
   * Response validation issues (only when the recorder has `schemas`).
   * `kind: 'undeclared'` marks spec-should-declare drift; treat it as soft.
   */
  issues: RecordedIssue[]
}

export interface CoverageReport {
  /** Every declared operation, zero-hit ones included. */
  operations: OperationHits[]
  /** Requests that matched no declared operation (deduped by method+path). */
  unmatched: { method: string; url: string }[]
}

export interface CoverageRecorder {
  record: (event: CoverageEvent) => void
  report: () => CoverageReport
}

export interface RecorderOptions {
  /** Prefix stripped from event URLs before path matching (the API base). */
  baseURL?: string
  /** The generated schema table; enables response validation. */
  schemas?: SchemaTable
}

interface Accumulator {
  hits: number
  statuses: Map<number, number>
  sources: Set<string>
  params: Set<string>
  undeclaredParams: Set<string>
  enumValues: Map<string, Set<string>>
  issues: RecordedIssue[]
}

/** Declared response schema for a status: exact code, then 4XX range, then default. */
function declaredSchema(info: OperationsMap[string][string], status: number) {
  const responses = info.responses
  if (!responses) return undefined
  return (
    responses[String(status)] ??
    responses[`${Math.floor(status / 100)}XX`] ??
    responses.default
  )
}

/**
 * Creates an accumulator for observed API traffic. Feed it every
 * request/response pair from wherever interception happens (a Playwright
 * response listener, the client's `onResponse` hook, a service worker) and it
 * matches each event to its operation by path template, counting hits,
 * statuses, and query-param usage, and validating JSON responses against
 * their declared schemas when `schemas` is provided.
 *
 * ```ts
 * const recorder = createCoverageRecorder(operations, { baseURL, schemas })
 * page.on('response', async (response) => {
 *   recorder.record({
 *     method: response.request().method(),
 *     url: response.url(),
 *     status: response.status(),
 *     body: await response.json().catch(() => undefined)
 *   })
 * })
 * ```
 */
export function createCoverageRecorder(
  operations: OperationsMap,
  options: RecorderOptions = {}
): CoverageRecorder {
  const prefix = options.baseURL
    ? new URL(options.baseURL, 'http://relative.invalid').pathname.replace(/\/+$/, '')
    : ''

  const templates = Object.entries(operations).map(([path, methods]) => ({
    path,
    segments: path.split('/').filter(Boolean),
    params: path.split('/').filter((segment) => segment.startsWith('{')).length,
    methods
  }))

  const accumulators = new Map<string, Accumulator>()
  const unmatched = new Map<string, { method: string; url: string }>()

  function match(method: string, pathname: string) {
    const segments = pathname.split('/').filter(Boolean).map(decodeURIComponent)
    let best: (typeof templates)[number] | undefined
    for (const template of templates) {
      if (!template.methods[method]) continue
      if (template.segments.length !== segments.length) continue
      const fits = template.segments.every(
        (segment, index) => segment.startsWith('{') || segment === segments[index]
      )
      if (fits && (!best || template.params < best.params)) best = template
    }
    return best
  }

  function record(event: CoverageEvent): void {
    const method = event.method.toLowerCase()
    let parsed: URL
    try {
      parsed = new URL(event.url)
    } catch {
      parsed = new URL(event.url, 'http://relative.invalid')
    }
    let pathname = parsed.pathname
    if (prefix && pathname.startsWith(prefix)) pathname = pathname.slice(prefix.length)

    const template = match(method, pathname)
    if (!template) {
      unmatched.set(`${method} ${pathname}`, { method, url: pathname })
      return
    }

    const key = `${method} ${template.path}`
    let acc = accumulators.get(key)
    if (!acc) {
      acc = {
        hits: 0,
        statuses: new Map(),
        sources: new Set(),
        params: new Set(),
        undeclaredParams: new Set(),
        enumValues: new Map(),
        issues: []
      }
      accumulators.set(key, acc)
    }

    acc.hits++
    acc.statuses.set(event.status, (acc.statuses.get(event.status) ?? 0) + 1)
    if (event.source) acc.sources.add(event.source)

    const info = template.methods[method]
    const declared = new Set(info.queryParams ?? [])
    for (const name of new Set(parsed.searchParams.keys())) {
      if (declared.has(name)) acc.params.add(name)
      else acc.undeclaredParams.add(name)
    }
    for (const name of Object.keys(info.queryEnums ?? {})) {
      for (const value of parsed.searchParams.getAll(name)) {
        let values = acc.enumValues.get(name)
        if (!values) acc.enumValues.set(name, (values = new Set()))
        values.add(value)
      }
    }

    const schema = declaredSchema(info, event.status)
    if (options.schemas && schema && event.body !== undefined) {
      for (const issue of validateSchema(options.schemas, schema, event.body)) {
        acc.issues.push({ ...issue, url: event.url, status: event.status })
      }
    }
  }

  function report(): CoverageReport {
    const result: OperationHits[] = []
    for (const [path, methods] of Object.entries(operations)) {
      for (const method of Object.keys(methods)) {
        const acc = accumulators.get(`${method} ${path}`)
        const info = methods[method]
        result.push({
          method,
          path,
          hits: acc?.hits ?? 0,
          statuses: Object.fromEntries(acc?.statuses ?? []),
          sources: [...(acc?.sources ?? [])],
          params: [...(acc?.params ?? [])],
          undeclaredParams: [...(acc?.undeclaredParams ?? [])],
          undeclaredStatuses: [...(acc?.statuses.keys() ?? [])].filter(
            (status) => info.responses !== undefined && declaredSchema(info, status) === undefined
          ),
          unexercisedParams: acc
            ? (methods[method].queryParams ?? []).filter((name) => !acc.params.has(name))
            : [],
          enumValues: Object.fromEntries(
            [...(acc?.enumValues ?? [])].map(([name, values]) => [name, [...values]])
          ),
          issues: acc?.issues ?? []
        })
      }
    }
    return { operations: result, unmatched: [...unmatched.values()] }
  }

  return { record, report }
}

/**
 * Renders a coverage() result as a readable text block for assertion
 * messages. Returns an empty string when there is nothing to complain about,
 * so `expect(formatCoverage(result)).toBe('')` is a complete gate.
 */
export function formatCoverage(result: CoverageResult): string {
  const lines: string[] = []
  if (result.missing.length) {
    lines.push(`${result.missing.length} operation(s) missing from the manifest:`)
    for (const gap of result.missing) lines.push(`  ${gap.method} ${gap.path}`)
  }
  if (result.unknown.length) {
    lines.push(`${result.unknown.length} manifest entr(ies) for unknown operations:`)
    for (const gap of result.unknown) lines.push(`  ${gap.method} ${gap.path}`)
  }
  if (result.stale.length) {
    lines.push(`${result.stale.length} tested claim(s) not backed by the run:`)
    for (const claim of result.stale) {
      const actual = claim.hitBy.length ? `hit by ${claim.hitBy.join(', ')}` : 'never hit'
      lines.push(`  ${claim.method} ${claim.path} (claimed ${claim.tested}; ${actual})`)
    }
  }
  return lines.join('\n')
}

const esc = (value: unknown) =>
  String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/**
 * Renders a recorder report as a self-contained HTML page: summary counts,
 * a filterable table of every operation with hits, statuses, and param
 * usage, and the full validation-issue and unmatched-request lists. Pass the
 * coverage() result to also tag rows as undecided or stale. Write the
 * string to a file, or attach it to a test report.
 */
export function htmlReport(report: CoverageReport, result?: CoverageResult): string {
  const undecided = new Set(result?.missing.map((gap) => `${gap.method} ${gap.path}`))
  const stale = new Set(result?.stale.map((claim) => `${claim.method} ${claim.path}`))
  const hit = report.operations.filter((op) => op.hits > 0).length
  const issueCount = report.operations.reduce((sum, op) => sum + op.issues.length, 0)

  const chips = [
    `<span class="chip">${hit}/${report.operations.length} operations hit</span>`,
    issueCount ? `<span class="chip bad">${issueCount} validation issues</span>` : '',
    report.unmatched.length ? `<span class="chip bad">${report.unmatched.length} unmatched</span>` : '',
    result ? `<span class="chip${result.missing.length ? ' bad' : ''}">${result.missing.length} undecided</span>` : '',
    result?.stale.length ? `<span class="chip bad">${result.stale.length} stale claims</span>` : ''
  ].filter(Boolean)

  const rows = report.operations.map((op) => {
    const key = `${op.method} ${op.path}`
    const tags = [
      undecided.has(key) ? '<span class="tag">undecided</span>' : '',
      stale.has(key) ? '<span class="tag bad">stale</span>' : ''
    ].join('')
    const statuses = Object.entries(op.statuses)
      .map(([status, count]) => {
        const flag = op.undeclaredStatuses.includes(Number(status))
        return `<span${flag ? ' class="bad" title="status not declared"' : ''}>${status}&times;${count}</span>`
      })
      .join(' ')
    const params = [
      ...op.params.map(esc),
      ...op.undeclaredParams.map((name) => `<span class="bad" title="param not declared">${esc(name)}</span>`)
    ].join(', ')
    const enums = Object.entries(op.enumValues)
      .map(([name, values]) => `${esc(name)}: ${values.map(esc).join('|')}`)
      .join('<br>')
    const sources = op.sources
      .map((source) => `<span title="${esc(source)}">${esc(source.split('/').pop())}</span>`)
      .join(', ')
    return (
      `<tr data-hits="${op.hits}">` +
      `<td><span class="m ${op.method}">${op.method}</span></td>` +
      `<td class="p">${esc(op.path)}${tags}</td>` +
      `<td class="n">${op.hits || ''}</td>` +
      `<td>${statuses}</td>` +
      `<td class="dim">${sources}</td>` +
      `<td>${params}</td>` +
      `<td class="dim">${op.unexercisedParams.map(esc).join(', ')}</td>` +
      `<td>${enums}</td>` +
      `<td class="n">${op.issues.length || ''}</td>` +
      `</tr>`
    )
  })

  const issues = report.operations.flatMap((op) =>
    op.issues.map(
      (issue) =>
        `<li><span class="m ${op.method}">${op.method}</span> <span class="p">${esc(op.path)}</span> ` +
        `${issue.status} <span class="p">${esc(issue.path)}</span>: ${esc(issue.message)} <span class="dim">(${issue.kind})</span></li>`
    )
  )
  const unmatched = report.unmatched.map(
    (entry) => `<li><span class="m ${entry.method}">${esc(entry.method)}</span> <span class="p">${esc(entry.url)}</span></li>`
  )

  return `<!doctype html>
<meta charset="utf-8">
<title>API coverage</title>
<style>
  body { font: 13px/1.5 system-ui, sans-serif; margin: 2rem; color: #222; }
  h1 { font-size: 1.2rem; } h2 { font-size: 1rem; margin-top: 2rem; }
  .chip { display: inline-block; background: #eee; border-radius: 999px; padding: 0.15rem 0.7rem; margin-right: 0.4rem; }
  .chip.bad { background: #fde8e8; color: #b42318; }
  .controls { margin: 1rem 0; display: flex; gap: 1rem; align-items: center; }
  input[type=text] { padding: 0.3rem 0.6rem; border: 1px solid #ccc; border-radius: 6px; width: 16rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 0.3rem 0.6rem; border-bottom: 1px solid #eee; vertical-align: top; }
  th { position: sticky; top: 0; background: #fff; }
  tr[data-hits="0"] td { opacity: 0.45; }
  .m { font-family: ui-monospace, monospace; font-size: 11px; text-transform: uppercase; border-radius: 4px; padding: 0 0.3rem; }
  .m.get { background: #e6f4ea; color: #137333; } .m.post { background: #e8f0fe; color: #1a56db; }
  .m.put, .m.patch { background: #fef3e2; color: #b45309; } .m.delete { background: #fde8e8; color: #b42318; }
  .p { font-family: ui-monospace, monospace; }
  .n { text-align: right; font-variant-numeric: tabular-nums; }
  .dim { color: #999; } .bad { color: #b42318; }
  .tag { font-size: 11px; margin-left: 0.4rem; background: #eee; border-radius: 4px; padding: 0 0.3rem; }
  .tag.bad { background: #fde8e8; color: #b42318; }
</style>
<h1>API coverage</h1>
<p>${chips.join(' ')}</p>
<div class="controls">
  <input type="text" id="q" placeholder="Filter operations">
  <label><input type="checkbox" id="hide"> hide unhit</label>
</div>
<table>
  <thead><tr><th></th><th>Operation</th><th>Hits</th><th>Statuses</th><th>Hit by</th><th>Params sent</th><th>Never sent</th><th>Enum values</th><th>Issues</th></tr></thead>
  <tbody>${rows.join('\n')}</tbody>
</table>
${issues.length ? `<h2>Validation issues</h2><ul>${issues.join('\n')}</ul>` : ''}
${unmatched.length ? `<h2>Unmatched requests</h2><ul>${unmatched.join('\n')}</ul>` : ''}
<script>
  const q = document.getElementById('q'), hide = document.getElementById('hide')
  function apply() {
    const needle = q.value.toLowerCase()
    for (const row of document.querySelectorAll('tbody tr')) {
      row.hidden = !row.textContent.toLowerCase().includes(needle) ||
        (hide.checked && row.dataset.hits === '0')
    }
  }
  q.addEventListener('input', apply)
  hide.addEventListener('change', apply)
</script>
`
}

/**
 * Renders a recorder report as a readable summary: hit ratio, unhit
 * operations, unmatched requests, validation issues, and declared params
 * never exercised. Informational — nothing in it is a failure by itself.
 */
export function formatReport(report: CoverageReport): string {
  const hit = report.operations.filter((op) => op.hits > 0)
  const lines = [`${hit.length}/${report.operations.length} operations hit`]

  const unhit = report.operations.filter((op) => op.hits === 0)
  if (unhit.length) {
    lines.push('', 'Never hit:')
    for (const op of unhit) lines.push(`  ${op.method} ${op.path}`)
  }
  if (report.unmatched.length) {
    lines.push('', 'Requests matching no operation:')
    for (const entry of report.unmatched) lines.push(`  ${entry.method} ${entry.url}`)
  }
  const issues = report.operations.flatMap((op) =>
    op.issues.map((issue) => `  ${op.method} ${op.path} ${issue.status} ${issue.path}: ${issue.message}`)
  )
  if (issues.length) lines.push('', `Validation issues (${issues.length}):`, ...issues)

  const unexercised = hit.filter((op) => op.unexercisedParams.length)
  if (unexercised.length) {
    lines.push('', 'Declared params never sent:')
    for (const op of unexercised) {
      lines.push(`  ${op.method} ${op.path}: ${op.unexercisedParams.join(', ')}`)
    }
  }
  return lines.join('\n')
}
