import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
const specPath = join(root, 'test/fixtures/spec.json')
const specText = readFileSync(specPath, 'utf8')
const fixtureConfig = JSON.parse(readFileSync(join(root, 'test/fixtures/nimquery.config.json'), 'utf8'))
// The header names the config path relative to cwd, which differs per temp dir.
const body = (text: string) => text.replace(/^(\/\/.*\n)+/, '')
const committed = (file: string) => body(readFileSync(join(root, 'test/gen', file), 'utf8'))
const exec = promisify(execFile)

let base = ''
const server = createServer((req, res) => {
  if (req.url === '/spec.json') return res.writeHead(200, { 'content-type': 'application/json' }).end(specText)
  if (req.url === '/text') return res.writeHead(200).end('not json')
  res.writeHead(404).end()
})

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => server.close())

// The CLI must run asynchronously: a synchronous child would block this
// process, and with it the HTTP server the child fetches from.
async function run(args: string[], config: object, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nimquery-spec-'))
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    writeFileSync(
      join(dir, 'nimquery.config.json'),
      JSON.stringify({ ...fixtureConfig, outDir: join(dir, 'out'), ...config })
    )
    const { stderr } = await exec(process.execPath, [
      join(root, 'src/cli.js'),
      ...args.map((arg) => arg.replace('{dir}', dir)),
      '--config',
      join(dir, 'nimquery.config.json')
    ])
    const out: Record<string, string> = {}
    for (const file of ['out/types.gen.ts', 'out/paths.gen.ts', 'out/schemas.gen.ts', 'api/spec.json', 'spec.json']) {
      if (existsSync(join(dir, file))) out[file] = readFileSync(join(dir, file), 'utf8')
    }
    return { stderr, out }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('cli spec source', () => {
  it('fetches the spec from a URL and generates the same output as from the file', async () => {
    const { out } = await run([`${base}/spec.json`], {})
    for (const file of ['types.gen.ts', 'paths.gen.ts', 'schemas.gen.ts']) {
      expect(body(out[`out/${file}`]), file).toBe(committed(file))
    }
  })

  it('saves a fetched spec to the configured file', async () => {
    const { stderr, out } = await run([`${base}/spec.json`], { spec: 'api/spec.json' })
    expect(stderr).toMatch(/saved spec -> .*api\/spec\.json/)
    expect(out['api/spec.json']).toBe(specText)
  })

  it('generates from the configured file when no spec is given, without rewriting it', async () => {
    const { stderr, out } = await run([], { spec: 'spec.json' }, { 'spec.json': specText })
    expect(stderr).not.toMatch(/saved spec/)
    expect(body(out['out/types.gen.ts'])).toBe(committed('types.gen.ts'))
  })

  it('does not rewrite the configured file when it is passed explicitly', async () => {
    const { stderr } = await run(['{dir}/spec.json'], { spec: 'spec.json' }, { 'spec.json': specText })
    expect(stderr).not.toMatch(/saved spec/)
  })

  it('fails loudly on a missing URL, a non-JSON body, a refused connection, a missing file and a non-OpenAPI document', async () => {
    await expect(run([`${base}/nope.json`], {})).rejects.toThrow(/cannot fetch spec .*HTTP 404/)
    await expect(run([`${base}/text`], {})).rejects.toThrow(/is not JSON/)
    await expect(run(['http://127.0.0.1:1/spec.json'], {})).rejects.toThrow(/cannot fetch spec/)
    await expect(run(['/nonexistent/spec.json'], {})).rejects.toThrow(/cannot read spec/)
    await expect(run(['{dir}/other.json'], {}, { 'other.json': '{"hello": 1}' })).rejects.toThrow(
      /not an OpenAPI document/
    )
  })

  it('refuses to run without any spec source', async () => {
    await expect(run([], {})).rejects.toThrow(/usage/)
    await expect(run([], { spec: 42 })).rejects.toThrow(/"spec" must be a file path/)
  })
})
