#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyOverlay } from './overlay.js'
import { emitNamed } from './schema.js'
import { emitPaths } from './paths.js'
import { emitSchemas, generatedHeader } from './schemas.js'

const args = process.argv.slice(2)
const cliEnvelopes = []
const positional = []
let configArg = null
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--envelope') {
    const value = args[++i]
    const [component, payload] = (value ?? '').split(':')
    if (!component || !payload) {
      console.error(`--envelope expects Component:payloadProp, got "${value}"`)
      process.exit(1)
    }
    cliEnvelopes.push({ component, payload })
  } else if (args[i] === '--config') {
    configArg = args[++i]
  } else {
    positional.push(args[i])
  }
}
const [specArg, outArg] = positional

const usage = () => {
  console.error(
    'usage: nimquery [spec.json | https://host/spec.json] [out-dir] [--config nimquery.config.json] [--envelope Component:payloadProp]\n' +
      '       nimquery manifest <manifest-file.ts> [paths.gen.ts]\n' +
      '       (the spec may be omitted when the config names one under "spec")'
  )
  process.exit(1)
}
if (!specArg && !(configArg || existsSync(resolve('nimquery.config.json')))) usage()

/* The consumer's assertions about ITS api (envelopes, variants, entities, expansions)
 * live in a committed config next to the generated output; the CLI stays a
 * generic tool. CLI flags override the config for one-off runs. */
const configPath = resolve(configArg ?? 'nimquery.config.json')
let config = {}
if (configArg || existsSync(configPath)) {
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch (cause) {
    console.error(`nimquery: cannot read config ${configPath}: ${cause.message}`)
    process.exit(1)
  }
}

/* `nimquery manifest <file>` scaffolds or syncs a coverage manifest against the
 * generated operations (imported via node's TypeScript type stripping). */
if (specArg === 'manifest') {
  const manifestArg = outArg
  if (!manifestArg) {
    console.error('usage: nimquery manifest <manifest-file.ts> [paths.gen.ts]')
    process.exit(1)
  }
  const { pathToFileURL } = await import('node:url')
  const { scaffoldManifest } = await import('./manifest.js')

  const opsPath = resolve(positional[2] ?? join(config.outDir ?? 'src/api', 'paths.gen.ts'))
  let operations
  try {
    ;({ operations } = await import(pathToFileURL(opsPath).href))
  } catch (cause) {
    console.error(
      `nimquery: cannot import operations from ${opsPath} (node >=22.18 strips types): ${cause.message}`
    )
    process.exit(1)
  }

  const manifestPath = resolve(manifestArg)
  let existing = {}
  let previousText = ''
  if (existsSync(manifestPath)) {
    previousText = readFileSync(manifestPath, 'utf8')
    try {
      ;({ manifest: existing } = await import(pathToFileURL(manifestPath).href))
    } catch (cause) {
      console.error(`nimquery: cannot import existing manifest ${manifestPath}: ${cause.message}`)
      process.exit(1)
    }
    if (!existing || typeof existing !== 'object') {
      console.error(`nimquery: ${manifestPath} must export "manifest"`)
      process.exit(1)
    }
  }

  const { text, stats } = scaffoldManifest(operations, existing, previousText)
  writeFileSync(manifestPath, text)
  console.error(
    `nimquery: manifest ${stats.operations} operations — ${stats.decided} decided, ` +
      `${stats.undecided} undecided, ${stats.removed} removed -> ${manifestPath}`
  )
  process.exit(0)
}

const envelopes = cliEnvelopes.length ? cliEnvelopes : (config.envelopes ?? [])

/* The spec comes from a file or a URL. When the config names a `spec` file,
 * a fetched spec is saved there so the repository keeps the input of record,
 * and a run without a spec argument reads that file. */
if (config.spec !== undefined && typeof config.spec !== 'string') {
  console.error('nimquery: config "spec" must be a file path')
  process.exit(1)
}
const specFile = config.spec ? resolve(dirname(configPath), config.spec) : null
const specSource = specArg ?? specFile
if (!specSource) usage()

let specText
if (/^https?:\/\//.test(specSource)) {
  let response
  try {
    response = await fetch(specSource)
  } catch (cause) {
    console.error(`nimquery: cannot fetch spec ${specSource}: ${cause.cause?.message ?? cause.message}`)
    process.exit(1)
  }
  if (!response.ok) {
    console.error(`nimquery: cannot fetch spec ${specSource}: HTTP ${response.status}`)
    process.exit(1)
  }
  specText = await response.text()
} else {
  try {
    specText = readFileSync(resolve(specSource), 'utf8')
  } catch (cause) {
    console.error(`nimquery: cannot read spec ${specSource}: ${cause.message}`)
    process.exit(1)
  }
}
let spec
try {
  spec = JSON.parse(specText)
} catch (cause) {
  console.error(`nimquery: spec ${specSource} is not JSON: ${cause.message}`)
  process.exit(1)
}
if (!spec?.openapi || typeof spec.paths !== 'object') {
  console.error(`nimquery: spec ${specSource} is not an OpenAPI document (no "openapi" and "paths")`)
  process.exit(1)
}
if (specFile && specSource !== specFile) {
  mkdirSync(dirname(specFile), { recursive: true })
  writeFileSync(specFile, specText)
  console.error(`nimquery: saved spec -> ${specFile}`)
}

/* Overlays are the consumer's spec corrections while upstream catches up:
 * standard OpenAPI Overlay documents, applied in order before anything reads
 * the spec, each action required to match. Paths resolve from the config file. */
if (config.overlays !== undefined && !Array.isArray(config.overlays)) {
  console.error('nimquery: config "overlays" must be a list of overlay file paths')
  process.exit(1)
}
for (const entry of config.overlays ?? []) {
  const overlayPath = resolve(dirname(configPath), entry)
  let overlay
  try {
    overlay = JSON.parse(readFileSync(overlayPath, 'utf8'))
  } catch (cause) {
    console.error(`nimquery: cannot read overlay ${overlayPath}: ${cause.message}`)
    process.exit(1)
  }
  try {
    spec = applyOverlay(spec, overlay, entry)
  } catch (cause) {
    console.error(`nimquery: overlay does not hold against the spec:\n${cause.message}`)
    process.exit(1)
  }
  console.error(`nimquery: applied overlay ${entry} (${overlay.actions.length} actions)`)
}

const outDir = resolve(outArg ?? config.outDir ?? 'src/api')
mkdirSync(outDir, { recursive: true })

/* The header points at the real README: the installed package when the
 * consumer depends on it, else wherever this CLI actually runs from. Paths are
 * relative to the working directory, where the regenerate command runs. */
const installedReadme = 'node_modules/@nimling/nimquery/README.md'
const ownReadme = resolve(dirname(fileURLToPath(import.meta.url)), '../README.md')
const header = generatedHeader(
  relative(process.cwd(), configPath),
  existsSync(resolve(installedReadme)) ? installedReadme : relative(process.cwd(), ownReadme)
)

const schemas = spec.components?.schemas ?? {}
let types = header + '\n'
for (const [name, schema] of Object.entries(schemas)) {
  types += emitNamed(name, schema) + '\n'
}
writeFileSync(join(outDir, 'types.gen.ts'), types)

for (const { component, payload } of envelopes) {
  const target = schemas[component]
  if (!target) {
    console.error(`envelope: component "${component}" not found in the spec`)
    process.exit(1)
  }
  if (!target.properties?.[payload]) {
    console.error(`envelope: component "${component}" has no property "${payload}"`)
    process.exit(1)
  }
}

let paths
try {
  paths = header + emitPaths(spec, envelopes, config)
} catch (cause) {
  console.error(`nimquery: config does not hold against the spec:\n${cause.message}`)
  process.exit(1)
}
writeFileSync(join(outDir, 'paths.gen.ts'), paths)

writeFileSync(join(outDir, 'schemas.gen.ts'), emitSchemas(spec, header))

const pathCount = Object.keys(spec.paths ?? {}).length
console.error(`nimquery: ${Object.keys(schemas).length} schemas, ${pathCount} paths -> ${outDir}`)
