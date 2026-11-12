# nimquery

A typed API client and query engine for Vue 3, generated from an OpenAPI spec.

nimquery has two parts. A generator reads the spec and writes TypeScript types
together with a set of runtime facts about every operation. A runtime library
then uses those facts to provide a fully typed fetch client and a small query
engine with caching, background revalidation, mutations, optimistic updates,
and feeds, built on Vue reactivity.

The generated files describe the API. The runtime is generic and knows nothing
about any particular backend. Everything specific to an API is declared in a
config file (or in the spec itself) and verified against the spec at
generation time. A wrong declaration fails the build with an error naming the
operation, instead of producing wrong types.

## Getting started

Generate a client from a bundled spec, given as a file or a URL:

```
pnpm exec nimquery spec.json src/api
pnpm exec nimquery https://api.example.com/spec.json src/api
```

Optionally wire this up as a script:

```json
{ "scripts": { "generate:api": "nimquery https://api.example.com/spec.json src/api" } }
```

The input is a single OpenAPI 3 JSON file with component schemas under
`components.schemas` (referenced with `$ref`) and shared parameters already
inlined into each operation. Nimo or any standard bundler can produce this
format, and a server that serves its own bundled spec is a fine source.

A spec fetched from a URL is only as reproducible as the server behind it.
Naming a `spec` file in the config keeps a copy in the repository: a run with
a URL saves what it fetched there, and a run with no spec argument generates
from that file.

```
pnpm exec nimquery https://api.example.com/spec.json   # refresh the copy and generate
pnpm exec nimquery                                      # regenerate from the copy
```

Create the client once:

```ts
import { createClient, createQueryClient } from '@nimling/nimquery'
import { entities, operations } from './api/paths.gen'
import type { EntityTypes, Paths } from './api/paths.gen'

export const api = createClient<Paths>({
  baseURL: '/api',
  credentials: 'include',
  operations
})

export const { useQuery, useMutation, useInfiniteQuery, useWindowedQuery, hook } =
  createQueryClient<Paths, EntityTypes>(api, operations, { entities })
```

Then use it anywhere:

```ts
const { data, isLoading, error } = useQuery('get', '/bookable', {
  query: { limit: 50 }
})
```

## Generated files

Generation writes three files to the output directory. They are overwritten on
every run, so when something in them looks wrong, the fix belongs in the spec
or the config. Edit those and regenerate.

| File | Contents |
| --- | --- |
| `types.gen.ts` | Component schemas as interfaces and type aliases |
| `paths.gen.ts` | The `Paths` type describing every operation, the runtime `operations` facts, the declared `entities` with their `EntityTypes` map, and helper types (`ListPath`, `ListItemOf`, `BodyOf`, and friends) pre-bound to `Paths` |
| `schemas.gen.ts` | The schemas as runtime data, used for validation |

Types follow the schema. The `required` list decides which fields are
optional, `nullable` adds `| null`, date fields accept `string | Date`, and
binary fields become `Blob | File`.

## Working with a generated client

The generated files are a function of two inputs, the bundled spec and
`nimquery.config.json`. Keep both in the repository next to the output (the
`spec` config entry does this for a fetched spec) and regenerate with one
script, so every checkout produces the same files and a hand edit shows up
as a diff on the next run.

When a generated type disagrees with what the server actually sends, do not
edit the generated file. Work out which input is wrong:

1. Check what the server actually sends and accepts. The wire is the truth,
   not the server's own type declarations and not the spec. A field that may
   be null on input is not the same as a field that is nullable on output.
2. If the spec is wrong, fix the spec. With write access to the backend, that
   is a spec change and a fresh bundle. Without it, add an overlay action (see
   [overlays](#overlays)) and propose the same change upstream.
3. If the spec is right but cannot say what the type needs, such as which
   response variant a parameter selects or which fields an expansion fills,
   that is a config declaration.
4. Regenerate. Every declaration is checked against the spec and a wrong one
   fails the run.

A type that still reads too wide after this, for example a reactive init that
cannot resolve a variant, is narrowed at the call site with `narrow()`, never
in the generated file.

## Configuration

The CLI looks for `nimquery.config.json` in the working directory, or takes a
path with `--config`. The config declares the facts a plain OpenAPI spec
cannot express. Every entry is checked against the spec at generation time,
and every section is optional.

```json
{
  "outDir": "src/api",
  "spec": "src/api/spec.json",
  "overlays": ["spec-overlay.json"],
  "envelopes": [{ "component": "ReturnObject", "payload": "data" }],
  "variants": {
    "rules": [
      {
        "method": "get",
        "param": "compact",
        "cases": { "true": { "member": "*Compact" } },
        "default": { "member": "rest" }
      }
    ],
    "paths": { "/graph": { "get": false } }
  },
  "entities": {
    "Bookable": ["id"],
    "Organization": ["id"],
    "User": ["user_id"]
  },
  "expansions": {
    "rules": [
      {
        "param": "with",
        "components": {
          "Bookable": {
            "asset": ["assets"],
            "organization": ["owner"]
          }
        }
      }
    ]
  }
}
```

Each section follows the same grammar. Operation-scoped facts live in `rules`,
component-scoped facts live in component maps, and a `paths` block can
override any single operation or opt it out with `false`. A rule applies to
every operation that declares its parameter. When a rule cannot resolve for an
operation in its scope, generation fails and names the operation, so a rule
never silently skips or silently guesses.

### envelopes

Many APIs wrap every response in an envelope, something like
`{ count, data, request_id }`. Naming the envelope component and its payload
key splits responses automatically. The payload becomes the data, and the rest
of the envelope (counts, pagination, request ids) is available as metadata on
every result. Operations without an envelope are used as they are, with the
whole body as the data.

### variants

Some operations change their response type based on a request parameter. A
common example is `?compact=true` returning a slimmer version of a resource.
OpenAPI can declare the resulting union, but not which member goes with which
parameter value. A variant declaration adds that link, so a call site that
passes `compact: true` gets the compact type instead of the union.

A variant can only select among members the operation already declares. In the
example above, the `*Compact` glob and the `"rest"` keyword must each match
exactly one union member per operation.

Members are named by their component. A member that is an inline array of a
component is written with a suffix, `Search[]`, so a response declared as
"an array of Search or a SearchDistinct map" is selected like this:

```json
"paths": {
  "/search": {
    "post": { "param": "format", "cases": { "distinct": "SearchDistinct" }, "default": "Search[]" }
  }
}
```

The parameter may be a query parameter or a field of the request body; the
generator records which, and the engine reads the value from the same place.
Any other inline member has no name, and a declaration that targets such an
operation fails with a message asking for a component.

### entities

Being listed under `entities` is what makes a component an entity: a record
with durable identity that the cache can share across queries. The value is
the key, as an array to allow compound keys. Generation verifies the component
exists and the key fields are real properties.

Entities power normalization, optimistic updates, and the cache API. A
component that is not listed is still fully usable, it is just cached as plain
data. See [Entities and the cache](#entities-and-the-cache).

### expansions

Many APIs let a request embed related records, the way Stripe's `expand` and
JSON:API's `include` parameters work. A request for a bookable with
`?with=asset` comes back with its assets embedded. The expansion section
declares which parameter carries the tokens and which fields each token
fills.

Two things follow from the declaration. A request passing a literal
`with: ['asset']` gets the `assets` field typed as present rather than
optional. And the cache learns to tell "requested but empty" apart from "not
requested". When a response that asked for an expansion omits the field, the
engine stores an empty value instead of keeping a stale one.

Each rule carries its own component maps, so an API where some endpoints use
`with` and others use `include` declares one rule per parameter.

### overlays

A spec is sometimes wrong about the wire: a field the server always sends is
missing, a nullable value is declared non-nullable, a list operation lacks
its pagination parameters. The right fix is upstream, and when it is close,
waiting for it is the simplest path. When it is not, an overlay lets work
continue against the corrected spec in a committed, reviewable form, and
because an action that no longer matches fails the run, the correction
announces itself the moment upstream makes it unnecessary.

An overlay is an [OpenAPI Overlay](https://spec.openapis.org/overlay/v1.0.0)
document: a list of actions, each with a JSONPath `target` and either an
`update` to merge in or `remove: true`. The files listed under `overlays` are
applied in order, before anything else reads the spec.

```json
{
  "overlay": "1.0.0",
  "info": { "title": "Corrections pending upstream", "version": "1" },
  "actions": [
    {
      "target": "$.components.schemas.Bookable.properties.description",
      "description": "The server sends null when the description is unset",
      "update": { "nullable": true }
    },
    {
      "target": "$.paths['/bookable'].get.parameters",
      "description": "The list is paginated but the spec declares no page parameter",
      "update": [{ "$ref": "#/components/parameters/Page" }]
    },
    {
      "target": "$.components.schemas.Bookable.properties.legacy_id",
      "description": "Never present on the wire",
      "remove": true
    }
  ]
}
```

Merging follows the overlay specification: objects merge key by key, arrays
receive the update appended, scalars are replaced. Targets support child
access in dot or bracket form, `*` wildcards, numeric indexes, recursive
descent with `..`, and the equality filter `[?@.name=='q']`.

One rule is stricter than the specification. An action whose target matches
nothing fails the run. A target that stops matching usually means upstream
has fixed the spec and the action should be deleted, so the overlay shrinks
as fixes land instead of silently rotting. Each action's `description` is the
place to say what the server really does, which is also the text to put in
the upstream proposal.

### Spec annotations

Every config fact has a spec-side twin, for teams that own the backend. An
annotation lives where the fact lives and takes precedence over the config.

```yaml
# on the envelope component
ReturnObject:
  x-envelope: { payload: data }

# on a component with identity
Bookable:
  x-entity: { key: [id] }

# on an operation with a response variant
get:
  x-response-variants:
    param: compact
    cases: { "true": BookableCompact }
    default: Bookable

# on an operation with expansions
get:
  x-expansions:
    param: with
    tokens: { asset: [assets] }
```

When the spec declares these itself, the config shrinks toward just an
`outDir`. Note that the spec bundler must preserve `x-` keys.

## The client

Every call resolves to a result object and never throws:

```ts
const { data, error, meta } = await api.get('/bookable', { query: { limit: 50 } })

// data:  the response payload, typed for this operation
// error: null, or a NimError
// meta:  the rest of the envelope (counts, pagination) plus the raw Response

if (error) {
  console.warn(error.message)
} else {
  console.log(`${data.length} of ${meta.count}`)
}
```

Errors are discriminated by `kind`:

```ts
const { error } = await api.get('/bookable/{id}', { path: { id } })

if (error?.kind === 'network') {
  // the request never got a response
} else if (error?.kind === 'http') {
  // non-2xx, with error.status and the declared error body on error.body
} else if (error?.kind === 'api') {
  // a 2xx envelope that carried its declared error key
}
```

Uploads and downloads go through the same surface. An operation whose spec
declares a multipart body uploads as form data and reports progress:

```ts
await api.put('/asset/{id}/data', {
  path: { id },
  body: { file },
  onProgress: ({ percent }) => console.log(`${percent}%`)
})

// binary responses come back as a Blob
const { data: blob } = await api.get('/asset/{id}/data', { path: { id } })
```

Any request accepts an `AbortSignal` through the `signal` option.

## Queries

```ts
const { data, isLoading, error } = useQuery('get', '/bookable')
```

Query results are cached. A component that mounts an already-cached query
renders instantly and revalidates in the background once the data is stale.
Two components asking for the same thing share one request.

The init can be reactive:

```ts
// a getter re-runs when its refs change, and the query refetches on a new key
const { data } = useQuery('get', '/bookable', () => ({
  query: { q: search.value }
}))

// when the inputs are not ready yet, return the provided skip sentinel
// and the query waits
const { data: owner } = useQuery('get', '/organization/{id}', (skip) =>
  bookable.value ? { path: { id: bookable.value.owner_id } } : skip
)
```

Literal inits resolve variants and expansions in the types:

```ts
// compact=true is declared as a variant, so rows are typed BookableCompact
const { data } = useQuery('get', '/bookable', { query: { compact: true } })

// with=asset is declared as an expansion, so data.assets is typed present
const { data } = useQuery('get', '/bookable/{id}', {
  path: { id },
  query: { with: ['asset'] }
})
```

Reactive inits cannot carry literal types, so they keep the full declared
union. The `narrow()` method on a query result narrows within that union when
a call site knows more than the types do.

## Entities and the cache

Results are stored in one of two ways, decided by the `entities` declarations.

When an operation returns a declared entity, each row becomes a shared
reactive record, stored once under its type and key. A query result holds
references to those records. The same bookable read through a list and
through a detail page is one live object, so an update in one place shows up
in every place. Records live exactly as long as some cached query references
them and are garbage collected with it.

Everything else is a plain document cache. The response is stored as one value
under the query's key. That is correct for search results, computed reports,
and any shape without identity. Nothing is inferred from the data itself. An
object that happens to have an `id` field is still a document unless its
component is declared.

Staleness works the same in both modes. It is tracked per query key and
decides when a key refetches. The difference is what happens between
refetches: record fields update whenever any response carries the record,
while a document only changes when its own query refetches.

## Mutations

```ts
const { mutate, isPending } = useMutation('post', '/bookable')

async function create() {
  const { data: created, error } = await mutate({ body: { name: name.value, owner_id } })
  if (error) return
  router.push(`/bookables/${created.id}`)
}
```

On success the returned entity is written into the cache and every mounted
query refetches. Lists and detail views update on their own, with no manual
invalidation at call sites.

## Optimistic updates

Updates and deletes can apply to the cache before the server responds:

```ts
const { mutate: rename } = useMutation('put', '/bookable/{id}')
await rename({ path: { id }, body: { name } }, { optimistic: true })

const { mutate: remove } = useMutation('delete', '/bookable/{id}')
await remove({ path: { id } }, { optimistic: true })
```

With the flag set, an update applies the body onto the cached record
immediately and a delete removes the record from every cached list
immediately. On error the change rolls back. On success the normal refetch
confirms with server truth, so the cache always converges on what the server
says.

The flag engages when the operation's resource is a declared entity, its key
fields appear as path params, and the record is in the cache. Otherwise the
mutation logs a dev warning and runs normally. Creates are never optimistic
automatically, because there is no id yet and no way to know where the new
row belongs. For that case, see the cache API below.

## Working with the cache

The engine exposes typed cache operations. Each mutating operation returns an
undo function.

```ts
// read the cached data for an operation
const rows = queryClient.readQuery('get', '/bookable')

// transform a cached result in place
const undo = queryClient.updateQuery('get', '/bookable', undefined, (rows) => {
  rows.unshift(draftRow)
})

// patch a shared record, typed as Partial<Bookable>
queryClient.updateEntity('Bookable', id, { name: 'New name' })

// remove a record from every cached list
queryClient.detachEntity('Bookable', id)
```

Together with awaited mutations, this is how manual optimism works, for
example on a create:

```ts
const undo = queryClient.updateQuery('get', '/bookable', undefined, (rows) => {
  rows.unshift(temp)
})
const { data: created, error } = await mutate({ body })
if (error) undo()
// on success the refetch replaces the temp row with the real one
```

There are deliberately no `onMutate` or `onSettled` callbacks. A mutation
resolves a plain result, so the before, after, and error steps are ordinary
lines of code around `await`.

## Persistence

A query can opt into surviving reloads:

```ts
const { data } = useQuery('get', '/me', { query: { with: ['image'] } }, { persist: true })
```

Every successful fetch saves the raw payload and the envelope metadata to
localStorage. On the first mount of a later session the saved payload replays
through the normal result-write path, so entities normalize and the data
renders immediately. The rehydrated entry is stale, which means a
revalidation follows at once: the screen paints from the last known truth
and the server confirms it a moment later.

Persistence is per query and meant for the handful of boot-critical reads,
such as the current user or their settings. It is not an offline store.
Feeds and windowed queries do not persist, and binary (Blob) payloads are
skipped.

`createQueryClient` accepts a `persist` option to change where entries live:

```ts
createQueryClient(api, operations, {
  entities,
  persist: { storage: sessionStorage, prefix: 'myapp:' }
})
```

`clearStore()` (exported from the package) resets the in-memory cache and
removes every persisted entry under the prefix. Call it on logout.

## Hooks

Cross-cutting behavior registers once, globally:

```ts
// a before hook that throws cancels the mutation quietly:
// mutate() resolves { data: null, error: null } and no request is sent
hook('before', async (ctx) => {
  if (ctx.kind === 'mutation' && ctx.method === 'delete') {
    if (!(await confirmDialog(`Delete this ${ctx.resource}?`))) {
      throw new Error('cancelled')
    }
  }
})

hook('onError', (ctx, error) => toast.error(error.message))
```

### Typing meta

Queries and mutations accept a `meta` object that travels untouched to the
hooks. The library ships `QueryMeta` and `MutationMeta` as open interfaces so
an app can declare its own fields in a `.d.ts`:

```ts
declare module '@nimling/nimquery' {
  interface QueryMeta {
    /** Keep this query's failures out of the global error toast. */
    silent?: boolean
  }
  interface MutationMeta {
    /** Ask for confirmation before running. */
    confirm?: boolean
  }
}
```

From then on, meta is typed at every call site and in every hook:

```ts
useQuery('get', '/bookable', undefined, { meta: { silent: true } })

mutate({ path: { id } }, { confirm: true })

hook('before', async (ctx) => {
  if (ctx.kind === 'mutation' && ctx.meta.confirm) {
    if (!(await confirmDialog())) throw new Error('cancelled')
  }
})
```

## Infinite feeds

For "load more" lists. One cache entry holds all loaded pages, and the feed is
told how to find the next page in the response metadata:

```ts
const feed = useInfiniteQuery('post', '/search', { body: { q } }, {
  continuation: (meta) => meta.pagination?.next ?? null
})

feed.data       // all rows loaded so far, flattened
feed.hasNext    // is there another page?
feed.fetchNext  // load it (rows are deduped by id on append)
```

## Windowed queries

For virtualized tables that jump around a large dataset. A reactive index
range maps to block requests, and the engine works out which blocks to fetch:

```ts
const table = useWindowedQuery('get', '/bookable', { query: { q } }, {
  range: visibleRange,                                  // { start, end } of visible rows
  block: (index, size) => ({ page: index + 1, limit: size }),
  total: (meta) => meta.pagination?.total
})

// table.rows spans the whole dataset:
// loaded rows in place, undefined where nothing is loaded yet
```

Each block is an ordinary cached query. Revalidation and garbage collection
apply per block, so only what is on screen refreshes.

## Validation

The generated schema table can check values at runtime:

```ts
import { validateSchema, standardSchema } from '@nimling/nimquery'
import { schemas } from './api/schemas.gen'

// assert an API response matches the spec, for example in a test
const issues = validateSchema(schemas, 'Bookable', body)

// or wrap a schema as a validator for a form library
const validator = standardSchema(schemas, operations['/bookable'].post.body)
```

The full JSON Schema constraint vocabulary is enforced: types, enums,
nullability, required fields, string lengths and patterns, numeric ranges,
and item counts. Each issue carries a structured fact rather than only
prose, with a `kind` and its parameters:

```ts
{ path: '$.name', kind: 'minLength', limit: 10, message: 'must be at least 10 characters' }
```

Messages render through a swappable formatter. The built-in English is the
default; a custom formatter is the localization hook, and since the keyword
vocabulary is finite it amounts to a dozen messages written once:

```ts
standardSchema(schemas, body, {
  message: (issue) => (issue.kind === 'missing' ? t('form.required') : undefined),
  // form semantics: an emptied text input counts as absent
  emptyStringAsAbsent: true
})
```

`standardSchema` returns an object implementing the
[Standard Schema](https://standardschema.dev) interface, so it plugs into
anything that accepts one. It validates only. A schema's transformed output
is deliberately ignored, so values are never rewritten on the way through.

## Cookbook

The generated facts are meant to be composed into app-level layers. These
two sketches show the shape of a spec-informed form and table composable.
They are deliberately minimal and UI-free: the app owns the rendering and
the option names, nimquery supplies the facts, the validator, and the
engine underneath.

### A spec-informed form composable

One operation gives everything a form needs: the body schema drives
validation, its flattened facts drive rendering (labels get an asterisk
from `required`, a select gets its options from `enum`), and the typed
mutation submits. Form state is simply the request body being built.

```ts
import { reactive, ref } from 'vue'
import { fieldFacts, standardSchema } from '@nimling/nimquery'
import { operations } from './api/paths.gen'
import { schemas } from './api/schemas.gen'
import { useMutation } from './api'

export function useApiForm(method, path) {
  const op = operations[path][method]
  const facts = fieldFacts(schemas, op.body)
  const validator = standardSchema(schemas, op.body, {
    emptyStringAsAbsent: true
    // message: the i18n hook, see Validation
  })

  const values = reactive({})
  const errors = ref({})
  const { mutate } = useMutation(method, path)

  async function submit(params) {
    const result = await validator['~standard'].validate(values)
    errors.value = Object.fromEntries(
      (result.issues ?? []).map((issue) => [issue.path?.join('.'), issue.message])
    )
    if (result.issues?.length) return false
    const { error } = await mutate({ path: params, body: { ...values } })
    return !error
  }

  return { values, facts, errors, submit }
}
```

A template loops the facts and binds `values[fact.name]` per `fact.type`,
showing `errors[fact.name]` beside each control. Everything else (layouts,
custom widgets, wizard steps) is presentation the app layers on top.

### A spec-informed table composable

A list operation's compiled facts say what the table can do: `queryParams`
declares whether a search box makes sense, `queryEnums` supplies filter
options, and the envelope metadata carries the total. Reactive inputs go
into the query init and the engine refetches on change.

```ts
import { computed, ref } from 'vue'
import { operations } from './api/paths.gen'
import { useQuery } from './api'

export function useApiTable(path, limit = 25) {
  const op = operations[path].get
  const searchable = op.queryParams?.includes('q') ?? false

  const page = ref(1)
  const q = ref('')

  const { data: rows, meta, isLoading, isFetching } = useQuery('get', path, () => ({
    query: {
      page: page.value,
      limit,
      ...(searchable && q.value ? { q: q.value } : {})
    }
  }), { keepPreviousData: true })

  const total = computed(() => meta.value?.count ?? rows.value.length)
  const pageCount = computed(() => Math.max(1, Math.ceil(total.value / limit)))

  return { rows, total, page, pageCount, q, searchable, isLoading, isFetching }
}
```

For virtualized tables over large datasets, swap the paged query for
`useWindowedQuery` and feed it the visible index range. The rest of the
composable stays the same shape.

## Coverage

> [!NOTE]
> This part is exploratory, and seeks to put the generated facts to work
> for better tests and a better testing experience. Its surface may change
> more than the rest of the library.

The `@nimling/nimquery/testing` entry observes a test suite's API traffic
and reports how much of the API it exercises.

A session is created once and hooked into the runner's lifecycle; the
tests themselves are not involved:

```ts
// e2e/coverage.ts
import { createCoverageSession } from '@nimling/nimquery/testing'
import { operations } from '../src/api/paths.gen'
import { schemas } from '../src/api/schemas.gen'

export const session = createCoverageSession({
  operations,
  schemas,
  baseURL: 'http://localhost:4201/api',
  dir: 'e2e'
})
```

Three hookup points, shown here for Playwright:

```ts
// a page fixture, so every test's page is watched
export const test = base.extend({
  page: async ({ page }, use, testInfo) => {
    session.watch(page, testInfo.file)
    await use(page)
  }
})

// global setup            
session.reset()            

// global teardown
session.finish()
```

`finish()` prints a summary and writes a JSON report plus a self-contained
HTML page: every operation with its hit count, observed statuses, which
declared query params and enum values were exercised, and every response
that failed validation against its declared schema. Parallel workers
aggregate through an event log on disk, so the report covers the whole run.

```
[coverage] 95/291 operations hit (912 events)
[coverage] 25 validation issues, 0 unmatched requests
[coverage] report: e2e/.api-coverage.html
```

The session only reports. A rule is enforced by an ordinary test that
asserts on the session's data. Tests run in parallel and such a test sees
only what ran before it, so it should run last; in Playwright, a separate
project that depends on the main one:

```ts
import { session } from './coverage'

test('no contract violations', () => {
  const hard = session
    .report()
    .operations.flatMap((op) => op.issues)
    .filter((issue) => issue.kind !== 'undeclared')
  expect(hard).toEqual([])
})
```

A manifest records one decision per operation:

```ts
// e2e/coverage-manifest.ts
import type { CoverageManifest } from '@nimling/nimquery/testing'

export const manifest: CoverageManifest = {
  '/bookable': {
    get: { tested: 'flows/bookables.spec.ts' },
    post: { tested: 'flows/bookables.spec.ts' }
    // delete: undecided
  },
  '/report': {
    get: { skipped: 'computed export, no UI yet' }
  }
}
```

The CLI scaffolds and maintains the file, in the operations' own order:

```
pnpm exec nimquery manifest e2e/coverage-manifest.ts
```

Existing decisions are kept. Undecided operations are written as
comments, so the file is complete and searchable while the check keeps
reporting them as missing. Operations gone from the spec are demoted to
`// removed from spec` comments that carry the old decision; delete the
line to drop it.

The manifest check is another enforcing test:

```ts
import { coverage, formatCoverage } from '@nimling/nimquery/testing'

test('every operation is accounted for', () => {
  const result = coverage(operations, manifest, session.report())
  expect(formatCoverage(result)).toBe('')
})
```

The check fails on three conditions: an operation with no manifest entry,
a manifest entry for an operation the spec no longer declares, and a
`tested` claim not backed by the run. `watch` records which test file
caused each request, so a claim is backed only when the named file's tests
hit the operation; the failure message lists the files that actually hit
it. Typing the manifest as `CoverageManifest<typeof operations>` reports
missing entries at compile time.

The lower-level pieces (`createCoverageRecorder`, `formatReport`,
`htmlReport`) are exported too, for suites that intercept traffic some
other way, for example through the client's `onResponse` hook.

## Devtools

In development builds, a Vue DevTools inspector registers automatically. It
shows every query with its state, storage mode, and subscribers, the mutation
log with optimistic and rollback markers, and the entity store grouped by
type. Records can be edited live, and an entity can be detached from all
cached lists to see how the UI reacts.

## Design notes

A few behaviors are deliberate choices rather than missing features.

**Invalidation is all-or-nothing.** A successful mutation refetches every
mounted query. This sounds wasteful but rarely is. Only queries something is
currently observing refetch, and a typical page observes a handful. Unobserved
cached data is simply marked stale and refreshes when it is next used.
Fetching a little more than strictly necessary is a good trade against
maintaining a dependency map by hand and missing a refetch when the API
evolves. If one expensive query ever hurts, give it a long `staleTime`.
Targeted `invalidate(key)` exists for surgical cases.

**Normalization is declared and shallow.** Records exist only for declared
entities, and only at the top level of a response. A record embedded inside
another (an expanded `owner`, for example) stays nested for now. The
declarations already describe the full graph, so deeper normalization can be
added without changing any config.

**In-flight requests are not cancelled.** If a key is invalidated while its
request is in the air, the stale response lands and one fresh refetch follows.
Correct, at the cost of one extra request in that window.

## Not yet supported

Candidates for future versions. The engine works without them today.

- [ ] Deep normalization. Storing expanded records under their own identity,
      using the edges the expansion config already declares.
- [ ] Built-in optimistic creates. Manual optimism through the cache API
      covers this today.
- [ ] Request retries.
- [ ] Offline support. Persistence covers reload continuity, not working
      without a network.
- [ ] A `select`-style transform option. Derive from `data` with a Vue
      `computed` instead.

## Development

```
pnpm install
npm test          # vitest: generator, client, engine, feeds, validator + type tests
npm run typecheck # tsc over runtime, generator, and tests
npm run gen:test  # regenerate the committed test fixture output
```

Tests run against a synthetic spec in `test/fixtures/`. Its generated output
in `test/gen/` is committed, and a test regenerates it and asserts the result
is byte-identical, so regenerate after any generator change.

## License

MIT
