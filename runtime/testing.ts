import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OperationsMap } from './query'
import type { SchemaTable } from './validate'
import {
  coverage,
  createCoverageRecorder,
  htmlReport,
  type CoverageEvent,
  type CoverageManifest,
  type CoverageReport,
  type CoverageResult
} from './coverage'

export * from './coverage'

/** The slice of an automation response the session reads (Playwright and Puppeteer both satisfy it). */
export interface RecordableResponse {
  url(): string
  status(): number
  headers(): Record<string, string>
  request(): { method(): string }
  json(): Promise<unknown>
}

/** Anything that emits response events, structurally — no automation library is imported. */
export interface RecordablePage {
  on(event: 'response', handler: (response: RecordableResponse) => void): unknown
}

export interface CoverageSessionOptions {
  /** The generated operations map. */
  operations: OperationsMap
  /** The generated schema table; enables response validation. */
  schemas?: SchemaTable
  /** The API base URL. Only responses under it are recorded, and its path is stripped before matching. */
  baseURL: string
  /** Directory for the session's event log and report files, created if missing. */
  dir: string
  /** Where finish() prints its summary; defaults to console.log. */
  log?: (line: string) => void
}

export interface CoverageSession {
  /**
   * Attaches the response listener to a page. Call once per page, from a
   * fixture. Pass the current test's file as `source` (Playwright:
   * `testInfo.file`) to attribute traffic to it — that attribution is what
   * backs a manifest's `tested` claims.
   */
  watch(page: RecordablePage, source?: string): void
  /** Empties the event log. Call once at run start, from global setup. */
  reset(): void
  /** Tallies everything observed so far. */
  report(): CoverageReport
  /**
   * Tallies, writes the report files (json and html), and prints a summary.
   * Call once at run end, from global teardown. Pass a manifest to also
   * count undecided operations and stale claims into the output.
   */
  finish(manifest?: CoverageManifest): { report: CoverageReport; result: CoverageResult | undefined }
}

/**
 * Creates a coverage session: an observer for a whole test run, aggregating
 * across parallel workers through an event log on disk. The runner wiring is
 * three lines — watch every page, reset at start, finish at end:
 *
 * ```ts
 * export const session = createCoverageSession({ operations, schemas, baseURL, dir: 'e2e' })
 *
 * // a page fixture:      session.watch(page, testInfo.file)
 * // global setup:        session.reset()
 * // global teardown:     session.finish()
 * ```
 *
 * Tests themselves need no setup and no awareness of the session.
 */
export function createCoverageSession(options: CoverageSessionOptions): CoverageSession {
  const log = options.log ?? console.log
  const eventsFile = join(options.dir, '.api-coverage-events.jsonl')

  function record(): ReturnType<typeof createCoverageRecorder> {
    const recorder = createCoverageRecorder(options.operations, {
      baseURL: options.baseURL,
      schemas: options.schemas
    })
    for (const line of readLines()) recorder.record(JSON.parse(line) as CoverageEvent)
    return recorder
  }

  function readLines(): string[] {
    try {
      return readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean)
    } catch {
      return []
    }
  }

  return {
    watch(page, source) {
      page.on('response', async (response) => {
        try {
          if (!response.url().startsWith(options.baseURL)) return
          const event: CoverageEvent = {
            method: response.request().method(),
            url: response.url(),
            status: response.status()
          }
          if (source) event.source = source
          if ((response.headers()['content-type'] ?? '').includes('json')) {
            event.body = await response.json()
          }
          appendFileSync(eventsFile, JSON.stringify(event) + '\n')
        } catch {
          return
        }
      })
    },

    reset() {
      mkdirSync(options.dir, { recursive: true })
      writeFileSync(eventsFile, '')
    },

    report() {
      return record().report()
    },

    finish(manifest) {
      const events = readLines().length
      const report = record().report()
      const result = manifest ? coverage(options.operations, manifest, report) : undefined

      writeFileSync(join(options.dir, '.api-coverage.json'), JSON.stringify(report, null, 2))
      const htmlFile = join(options.dir, '.api-coverage.html')
      writeFileSync(htmlFile, htmlReport(report, result))

      const hit = report.operations.filter((op) => op.hits > 0).length
      const issues = report.operations.reduce((sum, op) => sum + op.issues.length, 0)
      log(`[coverage] ${hit}/${report.operations.length} operations hit (${events} events)`)
      if (issues || report.unmatched.length) {
        log(`[coverage] ${issues} validation issues, ${report.unmatched.length} unmatched requests`)
      }
      if (result) {
        const undecided = result.stats.operations - result.stats.tested - result.stats.skipped
        log(`[coverage] manifest: ${undecided} operations undecided, ${result.stale.length} stale claims`)
      }
      log(`[coverage] report: ${htmlFile}`)
      return { report, result }
    }
  }
}
