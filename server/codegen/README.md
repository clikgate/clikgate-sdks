# Generated API layer (`clikgate.api.*`)

One command regenerates every SDK's `api.*` layer, and the shared enums (`GoalKind`, `GoalStatus`, `Provider`, `ExportColumn`), from the
backend's public OpenAPI document:

```bash
node server/codegen/generate.mjs --from <path to the backend repository>   # copy docs/openapi-public.json, then regenerate
node server/codegen/generate.mjs                          # regenerate from the vendored copy in server/openapi/
node server/codegen/generate.mjs --check                  # CI drift check (exit 1 if anything differs)
node server/codegen/generate.mjs --lang node              # one language
```

You need Java 11+ for every language except Go. The pinned OpenAPI Generator JAR is downloaded to `server/codegen/.cache/` once and verified
against the SHA-256 in `generator.json`. For Go, `gofmt` (part of Go) is used to check the output when it is installed.

## The pipeline

1. **Sync (`--from`).** Copies the backend's public document `docs/openapi-public.json` (the `public` and `sdk` routes only) to `server/openapi/openapi-public.json` and removes the legacy `server/openapi/openapi.json`. A backend checkout from before the public document existed has none: then `docs/openapi.json` is copied to `server/openapi/openapi.json` as before. The generator reads `server/openapi/openapi-public.json` when it exists, else `openapi.json` (`source.mjs`). The copy is committed, so CI doesn't need the backend repository. Only the public document is used: `generate.mjs` (and `--check`) fails if the copy contains any `/v1/staff` path, `x-clikgate-auth: staff` operation or `x-audience` `staff`, `internal` or `webhook` operation. Never copy `openapi-dashboard.json`, `openapi-staff.json` or the old `openapi.staff.json`.
2. **Filter (`filter.mjs`, shared by all languages).** The backend marks every operation with `x-clikgate-auth` (`api_key`, `dashboard_session`, `staff`, `public`, `sdk_key`, `cli` or `plugin_key`, the WordPress plugin key). The filter keeps the `api_key` operations only, and drops those with non-JSON request bodies. When the document declares audiences (`x-audience`), it also keeps only `x-audience: public`: `sdk` routes (the mobile and web SDK protocol, published in the API reference's "SDK protocol (advanced)" section) are never in the server SDKs, and an operation without an audience is hidden. `/v1/staff`, `/internal` and `/v1/sdk` paths are never generated, whatever their labels. `node --test server/codegen/filter.test.mjs` proves it (also in the drift workflow).

   It also:
   - names each operation from its summary (`List Links` becomes `listLinks`);
   - keeps the schemas reachable from the kept operations;
   - **down-converts OpenAPI 3.1 to 3.0**: `anyOf: [X, null]` becomes `X` + `nullable`; `const` becomes `enum`; numeric `exclusiveMinimum` is rewritten; `examples` are dropped. OpenAPI Generator's 3.1 support is beta and 3.0 is its mature path.

   - marks the query parameters of `LATE_QUERY` (added to an operation after its method was published) with `x-cg-late`. PHP puts them after `$options`, so a call with arguments by position keeps its meaning. **List a new query parameter of an existing operation there**; the other languages take query parameters by name.
   - marks an operation whose query parameters are **all** late (it took none when it was published) with `x-cg-late-query`, so the method keeps the arguments it had: Node and .NET take `query` after the options, Java keeps the overloads without `query` and adds the ones with it, and Go keeps the method and adds `<Name>WithParams`. Python takes them by keyword.

   What was skipped, and why, is in `server/openapi/filter-report.txt`.
3. **Generate.** OpenAPI Generator runs with **custom templates only** (`templates/<lang>/`). Go is the exception: `go.mjs` writes it from the filtered document (see [Go](#go)). The generated methods call the SDK's own request function, so the transport, User-Agent, retries, idempotency keys, typed errors and logging are the hand-written ones (SPEC section 16).
4. **Post-process.** `POSTPROCESS.<lang>` in `generate.mjs` maps the raw output to the files that are committed, each with an `ApiClient` aggregator. Node gets one module, `server/node/src/generated/index.ts`. PHP, Java and .NET get one class per resource (`server/php/src/Generated`, `com.clikgate.api`, `server/dotnet/src/Clikgate/Api`), and Python gets `ApiClient` and `AsyncApiClient` in `server/python/src/clikgate/api.py`. Go gets `server/go/api/*_gen.go`: one file per resource, `models_gen.go` and `client_gen.go`. Resource names come from the tags, through `filter.mjs` `resourceName`. The shared enums are written from the document directly, without the generator.

## Adding a language

All six languages (Node, Python, PHP, Java, .NET, Go) are configured. To add another:

1. Add an entry under `languages` in `generator.json`: `generator` (e.g. `python`, `php`, `java`, `csharp`), `templates`, `output`, `type_mappings` and `additional_properties`.
2. Write `templates/<lang>/` so models are plain typed data and every operation calls the SDK's request function. For a starting point, export the stock templates with `java -jar .cache/openapi-generator-cli-*.jar author template -g <generator> -o /tmp/t`.
3. Add a `POSTPROCESS.<lang>` function in `generate.mjs` that maps the raw output to the files to commit.
4. Use the same operation names. They come from `filter.mjs`; don't rename per language beyond the case convention (`listLinks` / `list_links` / `ListLinksAsync` / `ListLinks`).
5. Add the language to the drift-check workflow (`.github/workflows/server-codegen.yml` runs `--check` for every configured language).

## Generator choice

| | OpenAPI Generator 7.26.0 | Kiota 1.36.1 | Speakeasy |
|---|---|---|---|
| Licence and cost | Apache 2.0, free, self-hosted | MIT, free | Commercial SaaS; the free tier is 1 SDK and 50 methods; hooks need Business or Enterprise |
| Our 5 languages | yes (`typescript-fetch`, `python`, `php`, `java`, `csharp`), with Java 8 and .NET Standard 2.0 options | yes, but TypeScript is still "preview" | yes |
| Runtime dependencies | **none**, with custom templates | **required** runtime packages (`@microsoft/kiota-abstractions`, HTTP and serialisation libraries per language). That breaks the SDK spec's dependency budget (SPEC section 1: Node none, Python `httpx` only, PHP PSR interfaces, Java Jackson only, .NET none on .NET 8) | Zod and decimal.js in TypeScript, and its own runtime per language |
| Using our transport, retries and errors | full control: the templates call our request function | through Kiota's `RequestAdapter` abstraction (an extra layer per language) | through hooks (`beforeRequest`, `afterError`) on top of its own HTTP layer |
| OpenAPI 3.1 | beta, so we down-convert to 3.0 in `filter.mjs` | supported since 1.24 | supported |
| Runs offline in CI, reproducibly | yes: a pinned JAR with a checked SHA-256 | yes | needs the Speakeasy CLI and an account |

**Choice: OpenAPI Generator with custom templates.**

- It is the only option that meets the dependency budget of the SDK spec for all five languages.
- It lets the generated layer reuse the hand-written transport, so there is one HTTP stack per SDK.
- It is free and reproducible offline.

The costs are the Java requirement at generation time (not at runtime) and the 3.1 down-conversion, which `filter.mjs` handles.

## Go

The Go layer (package `api`, `server/go/api/`) is written by `go.mjs` straight from the filtered document, not by
OpenAPI Generator. `generator.json` marks it `"generator": "builtin"`, so `--lang go` needs no Java. The shared enums
go to `server/go/enums_gen.go` (package `clikgate`), like the other languages' enum files.

**Why not OpenAPI Generator's `go` generator with custom templates:**

- Go needs a decision per schema that a template can't make cleanly: `number` must be `json.Number` (never `float32`
  or `float64`), `integer` is `int64`, an optional value is a pointer with `omitempty` (so "not set" is never sent), a
  required one is a plain value, and a union of objects is `json.RawMessage`. The backend writes almost every optional
  field as `anyOf: [X, null]`; after down-conversion the stock generator turns these into `NullableX` wrapper types or
  `oneOf` wrapper structs with their own JSON code.
- The output must be gofmt-clean. `go.mjs` writes it so (every field has a doc comment and a blank line, so there is
  nothing to align) and `generate.mjs` runs each file through `gofmt` and fails if gofmt would change it.
- It is one plain JavaScript file (about 650 lines) that a reviewer can read, next to the filter it builds on.

**What is generated:**

- `client_gen.go`: `api.Client` with one field per tag (`client.API.Links`, `client.API.AdSpend`, …) and `NewClient`.
- `<tag>_gen.go`: the resource type (`LinksAPI`) and one method per operation, named from the summary in PascalCase
  (`ListLinks`). Arguments: `ctx`, the path parameters (strings, percent-encoded with RFC 3986 unreserved characters
  kept), a `*<Operation>Params` struct when there are query parameters, a body (`*<Schema>`) when there is a JSON body,
  then `opts ...RequestOption`. Each method builds an `*api.Call` and calls the Requester (`clikgate`'s own request
  function); there is no other HTTP code. Results are a typed pointer (`*LinkInfoResponse`), a slice or map, or
  `*api.Result` (status, headers, body) for empty and non-JSON answers. An operation whose 2xx answers differ by status
  (200 the link, 202 a change request awaiting approval) returns a small struct with one field per status.
- Query parameters: `true`/`false` for booleans, lists repeat the key, the `metadata` map (filter.mjs
  `METADATA_FILTER_OPERATIONS`) is sent as `metadata[key]=value` in key order, `time.Time` as RFC 3339 UTC, and a
  parameter that is not set (nil, "", zero time) is left out.
- `models_gen.go`: every component schema. Objects are plain structs with `json` tags; string enums are named
  string types with constants (`AppBannerStatusLive`). Unknown fields in answers are ignored, and answers are read
  with `UseNumber`, so a number inside an `any` or `map[string]any` is a `json.Number`.
- **Explicit null:** a field that is nil is left out. A request body type with optional nullable fields also has
  `SendNull []string`: the JSON names listed there are sent as `null` (e.g. to clear `expires_at` in an update).
- Doc comments come from the summaries and descriptions (scrubbed by `filter.mjs`), with a usage example on every method.

The hand-written parts of the package are `call.go` (Call, Requester, options) and `encoding.go` (path and query
encoding, decoding, explicit nulls). The drift check deletes or reports only `*_gen.go` files there.
