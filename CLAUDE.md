# nimquery

OpenAPI → typed TS generator + Vue query engine. README.md explains what it
does; this file is the working agreement.

## Layout

- `src/`: the generator CLI. Plain JavaScript, ESM, zero dependencies.
  `cli.js` (arg/config handling) → `overlay.js` (applies the config's
  OpenAPI Overlay documents to the spec first) → `schema.js` (schemas → types),
  `paths.js` (operations → `Paths` type + runtime `operations` + declared
  `entities` + fitted aliases), `schemas.js` (runtime schema table),
  `manifest.js` (`nimquery manifest`: scaffolds/syncs a coverage manifest —
  undecided ops as comments, removed ops demoted, decisions never deleted).
- `runtime/`: the library consumers import. TypeScript, shipped as source
  (`exports` points at `runtime/*.ts`). `client.ts` (fetch client + the
  Paths-interrogation utility types), `query.ts` (the engine),
  `store.ts` (entity cache), `validate.ts` (schema interpreter),
  `devtools.ts` (dev-only inspector). Test-only surface ships as the
  `./testing` entry: `testing.ts` (the coverage session) + `coverage.ts`
  (manifest check, traffic recorder, report formatters) — never exported
  from the main barrel.
- `test/`: vitest. `fixtures/spec.json` is a synthetic spec exercising every
  generator feature; `gen/` is its committed generated output.

## Gates

- `npm test`: the full suite including type tests (`test-d` files run under
  `vitest --typecheck`).
- `npm run typecheck`: `tsc --noEmit` over everything.
- After touching the generator: `npm run gen:test` and commit the diff in
  `test/gen/` (a test asserts byte-identity with a fresh run).

## Rules

- Generation is declaration-driven: facts come from the spec or from config
  assertions validated fatally against it. Never infer; a miss must fail
  generation with an error naming the operation.
- The runtime contains no knowledge of any specific API. Anything
  app-specific rides the generated `operations`/config, never the library.
- Generated files are never hand-edited.
- Every consumer-facing behavior gets a test; every consumer-facing TYPE
  shape (argument forms included: literal, variable, as-const, getter,
  skip-getter, ref, undefined-with-options) belongs in `test/types.test-d.ts`.
  A type-level change is not done until the consuming app's gate is also
  clean.
- `useQuery`'s overload order and parameter shapes exist to make type
  inference work; the comments at their definitions explain the constraints.
  Re-verify the type tests after any change there.
- Comments: TSDoc on public APIs; otherwise only notes explaining a quirk or
  a why.
