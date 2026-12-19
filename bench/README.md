# Benchmarks

`bun run --cwd bench http` — throughput, latency, processor time and
memory of equivalent applications.

Every target (`src/targets/`) runs in its own process, and so does every
load generator (`src/loader.ts`: keep-alive `fetch` loops, latencies in a
10 µs histogram, checking `res.status` on every response). A generator
sharing the server's process competes with it for the thread and hides the
difference between servers. Three generators × 32 connections saturate raw
Bun on the machine below: two to four reach the same 185–192 k req/s
plateau on Bun 1.5, five and six fall back as they compete for cores.
`LOADERS` and `CONCURRENCY` override those defaults.

Before load starts against a target, `http.ts` checks each route's status
and JSON body against the expected response, plus an invalid `POST /items`
request to verify that validation rejects it.

What each target reports, read inside its own process:

- **req/s, p50, p99** over a 5 s window after a 1 s warm-up, with status
  mismatches counted in `failures`;
- **processor µs per request**, from `process.cpuUsage()` — the reading to
  compare, independent of whether the generators kept up. It varies between
  rounds by ±0.02 µs on a quiet machine and up to ±0.2 µs on a busy one —
  see [Comparing results](#comparing-results);
- **idle RSS** after a collection, **peak RSS** under load, and the **heap
  after the load** and a collection, where a leak would show;
- **startup** to listening, module loading included, and the **slowest
  first request** over the four routes, where lazy compilation shows;
- **AOT binary size** (Bun 1.5+): `bun compile` and `bun compile --trim`
  sizes on disk (MiB) and build times for each compiled target.

Routing is Bun's native router for every target that uses it, and only a
real socket reaches it — which is why none of this runs in process.

`ROUNDS=3` repeats the matrix, rotating target order between rounds so no
target always runs cold or hot, and reports medians; `ONLY=` takes a
comma-separated list of target names. Raw readings land in `out/http.json`.

## Snapshot (Bun 1.5.0, Apple M5 Pro, 2026-12-19, 3 rounds)

Four routes, the same in every target: `GET /ping`; `GET /users/:id`
behind a hook contributing `user` and an observer after the response;
`POST /items` with a JSON body validated as `{ name: string, qty: number }`
— a hand-written Standard Schema for Tetsu and Hono, `t.Object` for Elysia,
which is what an Elysia application would write; and a `404`. All targets
finished all three rounds with zero failures.

Processor time per request, µs, lower is better:

| | ping | users + 2 hooks | POST, validated | 404 |
| --- | --- | --- | --- | --- |
| raw Bun | 5.23 | 5.26 | 6.02 | 5.27 |
| raw Bun, AOT (`bun compile`) | 5.08 | 5.44 | 5.79 | 5.08 |
| **Tetsu** | **5.37** | **5.48** | **6.77** | **5.48** |
| Tetsu, bundled | 5.36 | 5.49 | 6.72 | 5.84 |
| **Tetsu, AOT (`bun compile`)** | **5.26** | **5.39** | **6.37** | **5.24** |
| Tetsu + TypeBox DTO | 5.47 | 5.60 | 6.84 | 5.61 |
| Tetsu + TypeBox DTO, AOT | 5.37 | 5.53 | 6.53 | 5.29 |
| Hono 5.0.3 | 5.46 | 6.16 | 7.14 | 5.70 |
| Hono 5.0.3, AOT | 5.36 | 5.91 | 6.80 | 5.63 |
| Hono, `hono/quick` | 5.78 | 6.54 | 7.19 | 5.96 |
| Elysia 1.4.34 | 5.32 | 5.52 | 6.42 | 5.31 |
| Elysia 1.4.34, `aot: false` | 7.02 | 7.38 | 8.27 | 6.27 |
| Elysia 1.4.34, `precompile` | 5.36 | 5.53 | 6.44 | 5.32 |
| Elysia 2.0.0-rc.10 | 5.45 | 5.83 | 6.42 | 5.50 |
| Elysia 2.0.0-rc.10, `precompile` | 5.46 | 5.83 | 6.41 | 5.47 |
| Elysia 2 RC, bundled | 5.43 | 5.82 | 6.41 | 5.42 |
| Elysia 2 RC, plugin-AOT | 5.37 | 5.83 | 6.36 | 5.41 |
| Elysia 2 RC, AOT (`bun compile`) | 5.26 | 5.62 | 6.16 | 5.30 |

req/s, and Tetsu's share of raw Bun:

| | ping | users + 2 hooks | POST, validated | 404 |
| --- | --- | --- | --- | --- |
| raw Bun | 192,170 | 191,167 | 167,095 | 190,617 |
| Tetsu | 187,959 (97.8%) | 184,911 (96.7%) | 150,828 (90.3%) | 184,492 (96.8%) |
| Hono 5.0.3 | 184,416 | 166,262 | 143,784 | 178,062 |
| Elysia 1.4.34 | 190,895 | 185,033 | 158,791 | 190,299 |
| Elysia 2 RC, plugin-AOT | 187,946 | 174,600 | 159,759 | 186,603 |
| raw Bun, AOT | 195,595 | 181,883 | 171,832 | 196,003 |
| Tetsu, AOT | 189,273 (96.8%) | 184,691 | 156,120 (90.9%) | 189,740 (96.8%) |
| Hono 5.0.3, AOT | 185,691 | 168,542 | 145,638 | 176,417 |
| Elysia 2 RC, AOT | 189,320 | 177,040 | 161,489 | 187,755 |

p50 is 0.45–0.63 ms and p99 0.95–1.32 ms for every target except Elysia 1
with `aot: false` (up to 0.71 / 1.55 ms): with 96 connections in a closed
loop, latency is mostly queueing, and it ranks the targets as req/s does.

Startup and memory:

| | startup | slowest first request | idle RSS | peak RSS under load | heap after load |
| --- | --- | --- | --- | --- | --- |
| raw Bun | 3 ms | 0.39 ms | 5.7 MB | 14.5–23.2 MB | 0.2 MB |
| raw Bun, AOT | 2 ms | 0.42 ms | 5.1 MB | 12.8–20.2 MB | 0.2 MB |
| **Tetsu** | **5 ms** | **0.63 ms** | **10.1 MB** | **23.3–28.9 MB** | **0.6 MB** |
| Tetsu, bundled | 4 ms | 0.59 ms | 6.3 MB | 20.9–26.4 MB | 0.6 MB |
| **Tetsu, AOT** | **2 ms** | **0.52 ms** | **5.6 MB** | **13.8–18.7 MB** | **0.2 MB** |
| Tetsu + TypeBox DTO | 29 ms | 0.62 ms | 34.0 MB | 36.6–40.0 MB | 2.1 MB |
| Tetsu + TypeBox DTO, AOT | 3 ms | 0.43 ms | 5.9 MB | 14.3–18.8 MB | 0.2 MB |
| Hono 5.0.3 | 6 ms | 1.32 ms | 11.9 MB | 22.6–32.1 MB | 0.7 MB |
| Hono 5.0.3, AOT | 2 ms | 0.59 ms | 5.4 MB | 14.3–17.1 MB | 0.2 MB |
| Elysia 1.4.34 | 22 ms | 1.83 ms | 27.7 MB | 29.8–36.1 MB | 1.4 MB |
| Elysia 1.4.34, `precompile` | 24 ms | 0.49 ms | 29.1 MB | 28.9–37.0 MB | 1.4 MB |
| Elysia 2.0.0-rc.10 | 13 ms | 8.73 ms | 15.4 MB | 35.3–40.6 MB | 2.3 MB |
| Elysia 2.0.0-rc.10, `precompile` | 13 ms | 13.21 ms | 15.3 MB | 35.4–39.8 MB | 2.0 MB |
| Elysia 2 RC, bundled | 12 ms | 2.39 ms | 10.6 MB | 23.4–30.8 MB | 1.7 MB |
| Elysia 2 RC, plugin-AOT | 8 ms | 1.06 ms | 8.5 MB | 21.1–27.6 MB | 0.9 MB |
| Elysia 2 RC, AOT | 3 ms | 0.43 ms | 6.0 MB | 14.8–18.6 MB | 0.3 MB |

AOT binaries (`bun compile`, MiB on disk; `bun build --compile --no-aot` is
~133 MiB on Bun 1.5.0):

| | `--aot` | `--aot --trim` | saved | compile | `--trim` compile |
| --- | ---: | ---: | ---: | ---: | ---: |
| raw Bun, AOT | 58.0 MB | 48.8 MB | 9.2 MB | 214 ms | 210 ms |
| **Tetsu, AOT** | **58.2 MB** | **51.8 MB** | **6.4 MB** | **236 ms** | **230 ms** |
| Tetsu + TypeBox DTO, AOT | 59.2 MB | 52.9 MB | 6.3 MB | 293 ms | 297 ms |
| Hono 5.0.3, AOT | 58.3 MB | 49.7 MB | 8.6 MB | 243 ms | 242 ms |
| Elysia 2 RC, AOT | 59.2 MB | 52.9 MB | 6.3 MB | 302 ms | 306 ms |

The benchmark targets share `targets/host.ts`, whose `process.send()` IPC
channel keeps dynamic-loading APIs in `--trim` for every target; TypeBox
(`evaluate.mjs`) and Elysia also call `new Function` at runtime. Even with
that kept, `--trim` trims 6.3–9.2 MiB off every binary. `Elysia 2 RC, AOT`
compiles the output of `elysia/plugin/aot/bun` rather than raw `elysia2.ts`
(which builds to 64.4 MiB / 58.6 MiB trimmed and warns on `sync-require`).

Reading:

- **0.14–0.75 µs a request over raw Bun** on JIT, 90–98% of its throughput;
  ahead of Hono 5 on every route; ahead of Elysia 2 RC on the `GET`s (by
  0.08–0.35 µs) and level on the `404`, while 0.35 µs behind on the
  validated `POST`; level with Elysia 1.4.34 on the `GET`s and 0.17–0.35 µs
  behind it on the `404` and the `POST`.
- **`bun compile` (AOT) cuts startup and memory sharply, and shaves
  0.1–0.4 µs per request.** `Tetsu, AOT` starts in 2 ms, idles at 5.6 MB
  RSS, peaks at 13.8–18.7 MB under load, and drops `POST /items` from 6.77
  to 6.37 µs. `Tetsu + TypeBox DTO, AOT` sees the biggest jump: startup
  drops from 29 ms to 3 ms and idle RSS from 34.0 MB to 5.9 MB (peak from
  36.6–40.0 to 14.3–18.8 MB), because TypeBox's modules are compiled ahead
  of time instead of parsed and kept in JS heap at boot.
- **Bundling Tetsu (`tetsu bundle`)** drops idle RSS from 10.1 MB (reading
  core from sources) to 6.3 MB, close to raw Bun's 5.7 MB, matching what
  published single-file `dist` packages do.
- **The `404` of an application without `onError` hooks is answered
  straight away.** With such a hook it takes the error path instead, so
  the hook sees it and formats it like every other failure — about 0.2 µs
  more in process. The error path is what every failure costs: see
  [A refusal](#per-request-overhead-in-process).
- **The fastest start and least memory of the frameworks** in JIT (5 ms,
  10.1 MB from sources / 6.3 MB bundled) and level at the floor in AOT
  (2 ms, 5.6 MB), with no heap growth after load for any target.
- **A TypeBox DTO is the heavy part of a JIT application that uses one:**
  nearly all of the 24 MB it adds is `import "typebox"` itself, and the
  heavier heap makes every route slightly slower. On a two-field body it
  loses to a hand-written check; on larger bodies, and against Zod or
  Valibot, its compiled check wins by up to 19.5×
  ([What validation costs](#what-validation-costs)). Under `bun compile`,
  that startup and RSS penalty nearly disappears.

## What Elysia's and Hono's options do

- **`aot` in Elysia 1.x is not optional in practice.** `aot: false` costs
  29–35% more processor time a request on the routes and 21–23% of the
  throughput.
- **`precompile` in Elysia 1.x** changes nothing under load; it moves
  compilation from the first request (1.83 ms) to startup (0.49 ms), for
  1.4 MB and 2 ms.
- **Elysia 2.x has no `aot` option: ahead-of-time compilation is a build
  plugin** (`elysia/plugin/aot/bun`), so `http.ts` builds that target
  first (`elysia 2 plugin-AOT`). On 2.0.0-rc.10 it trims idle RSS from
  15.4 MB to 8.5 MB (bundling alone accounts for 4.8 MB of that) and drops
  the slowest first request from 8.73 ms to 1.06 ms. Passing that bundle to
  `bun compile` (`elysia 2 AOT`) brings it down to 3 ms startup, 6.0 MB
  idle RSS and 5.26–6.16 µs/req.
- **`precompile: true` now runs on 2.0.0-rc.10** (it failed on beta.16),
  matching default throughput and memory.
- **Hono's `hono/quick`** (LinearRouter) is slower on every route than the
  default SmartRouter; it trades matching speed for registration speed,
  which three routes do not show.

## What validation costs

`bun run --cwd bench validators` — each library through `~standard.validate`,
in process, on a two-field body and on an order of twenty lines; every
validator is checked to accept the valid input and reject the invalid one
before anything is timed. Bun 1.5.0, Apple M5 Pro (2026-12-19). Nanoseconds:

| | Zod 4.6.7 | ArkType 3.0.11 | Valibot 1.6.0 | TypeBox 1.4.10 via `tb()` |
| --- | --- | --- | --- | --- |
| small body, valid | 21.4 | 9.5 | 20.2 | 7.2 |
| nested body, valid | 753 | 27.5 | 692 | 38.6 |
| nested body, one item invalid | 906 | 231 | 874 | 19,260 |
| the same, `issues: "summary"` | — | — | — | 66 |
| declaring the nested schema | 4,020 | 736 | 198 | 13,400 |
| resident memory to import | +13.3 MB | +13.3 MB | +1.1 MB | +27.9 MB |

TypeBox's compiled check is 3.0× Zod on the small body and 19.5× on the
nested one; ArkType 3.0 is now even faster on the nested valid body (27.5
ns, 1.4× TypeBox and 27× Zod) and cut its import RSS from +57 MB in 2.2 to
+13.3 MB. TypeBox's error path is the other way round: ~18 µs of the 19.3
a rejected body costs are TypeBox's `Errors()`, which walks the value
uncompiled. `issues: "summary"` skips it and reports one issue for the
whole value (66 ns).

## Per-request overhead in process

`bun run --cwd bench cost` measures the pipeline without a socket, in
nanoseconds per request, including the two comparisons below (Bun 1.5.0,
Apple M5 Pro, 2026-12-19).

**Request-scoped context.** What an `AsyncLocalStorage` holding the request
id costs, entered from a hook and read back by a service, over three runs:

| | run 1 | run 2 | run 3 |
| --- | --- | --- | --- |
| `/ping`, no hooks | 216.1 | 209.0 | 209.9 |
| + a hook that does nothing | 227.4 | 221.6 | 226.5 |
| + the hook enters the store | 238.1 | 241.4 | 235.8 |
| + a service reads it back | 238.6 | 240.2 | 236.4 |

Entering the store adds about 10–20 ns — comparable to the hook that
carries it — and reading it back is within noise. The whole thing is under
half a percent of the processor time a request costs over a socket.

**A refusal.** `bun run --cwd bench refusal` — a hook that refuses by
returning a `Response` against one that throws an `HttpError`:

| | ns/iter |
| --- | --- |
| build a `Response` | 124 |
| build an `HttpError`, never thrown | 155–161 |
| throw and catch an `HttpError` | 199–201 |
| refuse by returning, through the pipeline | 199–202 |
| refuse by throwing, through the pipeline | 667–671 |

Throwing is about 3.3× the cost end to end. Building the error adds ~35 ns
over `Response`, unwinding adds ~40 ns, and the rest is the longer error
path — the one any refusal the application's `onError` sees has to take,
returned or thrown. The rate limiter throws for that reason. The error
path is synchronous until something on it waits, as the success path is;
before it was, a refusal by throwing cost 880–892 ns (on Bun 1.4.2).

## What the types cost

`bun run --cwd bench types` — the compiler's work for a generated
application, read from `tsc --extendedDiagnostics`. `--check` is what CI
runs: it fails when 200 routes cost more instantiations than the budget in
`src/types.ts`.

Each controller — declared with `controller()` — is a `GET` with `params`,
`query`, a status map and four hooks — one contributing, one reading
through `Requires`, an `afterResponse` observer and an `onError` mapper —
and a `POST` with a `body`; the core is read from `dist`, as a user's
compiler reads it. The application is measured mounted two ways:
`flat`, every controller straight into `createApp`, and `grouped`, each in
a group of its own with a prefix and two group hooks, the second reading
what the first contributed. The third scenario, `client`, is the flat
application read by `@tetsujs/client` off `typeof app`, with a call of
every route that narrows its result by status; the fourth, `query`, reads
it through `@tetsujs/client/tanstack` — a query and a mutation of every
route, the data and the narrowed error as a query library infers them.
Each has its budget, and the client's own share — the scenario less
`flat` — has one too.

| scenario | routes | types | instantiations | memory | check | `bun check` |
| --- | --- | --- | --- | --- | --- | --- |
| flat | 2 | 9 493 | 23 061 | 35 MB | 0.014 s | 0.019 s |
| flat | 200 | 29 702 | 232 057 | 48 MB | 0.061 s | 0.050 s |
| flat | 800 | 90 902 | 865 357 | 86 MB | 0.219 s | 0.140 s |
| grouped | 2 | 10 094 | 25 265 | 35 MB | 0.010 s | 0.021 s |
| grouped | 200 | 33 273 | 245 844 | 49 MB | 0.064 s | 0.054 s |
| grouped | 800 | 103 471 | 914 244 | 93 MB | 0.241 s | 0.152 s |
| client | 2 | 11 137 | 28 260 | 36 MB | 0.012 s | 0.021 s |
| client | 200 | 41 641 | 358 333 | 54 MB | 0.083 s | 0.062 s |
| client | 800 | 134 036 | 1 358 533 | 110 MB | 0.410 s | 0.204 s |
| query | 2 | 11 047 | 28 317 | 37 MB | 0.011 s | 0.021 s |
| query | 200 | 43 827 | 386 110 | 56 MB | 0.086 s | 0.064 s |
| query | 800 | 143 122 | 1 470 310 | 116 MB | 0.377 s | 0.191 s |

TypeScript 7.1.2 and Bun 1.5.0, 2026-12-19. A call of the client costs
about 630 instantiations, the same at 200 routes and at 800: the client
reads its contract off the object it is called on, so a call does not walk
every route — kept in the type of its methods instead, the contract cost
1.76 million at 200 routes and did not compile at 1 600. On TypeScript
5.7 a call still walks the contract, in the inference of its type
arguments: 17 million instantiations and twice the time at 1 600 routes
and 800 calls; 5.9 and later do not. The TanStack Query options cost about
770 a call and read the contract the same way; kept in the type of their
methods, they cost 574 232 at 200 routes and 4.6 million at 800. `bun
check` is printed for reading: it counts nothing, and passes types that
`tsc` refuses as too deep. A response or error hook costs about 250
instantiations — the observer and the mapper added 49 390 at 200 routes —
and several times that on TypeScript 5.7; they are in the application
because nothing measured them before. `rawBody` added about 33
instantiations a route, the routes that do not ask for it included — the
option is a type parameter of every route. A group costs about 130
instantiations. It cost about 1 090 when the variant was first measured —
288 115 at 200 routes, 1 084 315 and 296 MB at 800: `group()` typed its
children as the intersection of two array types, and the checker built
every method of an array for each group. The same routes in controller
classes cost 198 615 instantiations at 200 routes and 740 115 at 800: every
class is a type of its own for the checker, an object a factory returns is
not. Types and instantiations are the same on every machine for a given
compiler and number of checkers, which the bench fixes at four, and that is
why they are the gate; memory and time are not.

The same application in the other frameworks, written the way their typed
clients need it — one chain — with the same parts: `params`, `query`, a
`body`, a status map, a contributed `user` and a field derived from it
(historical comparison, 2026-09-23). Instantiations, then memory:

| routes | Tetsu | Elysia 2.0.0-beta.16 | Elysia 1.4.30 | Hono 4.13.8 |
| --- | --- | --- | --- | --- |
| 2, TS 7 | 18.7 k / 51 MB | 14.4 k / 89 MB | 12.7 k / 77 MB | 5.9 k / 67 MB |
| 200, TS 7 | 196 k / 80 MB | 408 k / 118 MB | 359 k / 102 MB | 330 k / 116 MB |
| 800, TS 7 | 733 k / 165 MB | 3.04 M / 205 MB | 2.85 M / 183 MB | 2.75 M / 271 MB |
| 200, TS 5.6 | 259 k / 156 MB | 1.37 M / 211 MB | 1.12 M / 185 MB | 686 k / 204 MB |
| 800, TS 5.6 | 979 k / 287 MB | stack overflow | stack overflow | stack overflow |

Tetsu's column was measured on 2026-09-23 with controller classes; the
`controller()` form above costs 12–13% less. Past a few routes Tetsu is the
cheapest of the four, and it grows linearly — about 800 instantiations a
route — where a chain grows faster, because each call's type carries every
route before it. On TypeScript 5.6, whose checker runs on Node as the
editor's language server does, an 800-call chain exceeds the checker's
stack in all three; controllers in an array have no such limit. The 2-route
row is the one place the others are cheaper: the first routes build the
inference machinery once, and every later one reuses it.

## What the types of `@tetsujs/sql` cost

`bun run --cwd bench sql-types` — the compiler's work for a project of the
database package: a schema of 200 tables and N statements written against
it, read from `tsc --extendedDiagnostics`. `--check`, which CI runs, fails
when 200 statements cost more instantiations than the budget in
`src/sql-types.ts`.

The files are the generator's: `render()` and `renderQueries()` write them
from a model of the schema, byte for byte what the generator writes for
the tables `src/sql-types.ts` shows, which are alike: an identity key, a
reference, text, a nullable column, an enum, a `numeric`, an array, a
`jsonb` and a timestamp with a default. The statements take turns, each
kind on tables of its own: a select with a join, an insert that returns,
an update, a delete whose violation `isViolation()` tells, a unit of
`atomic()` inside another, a function of a query file run in a unit, one
that counts the rows it updates run on the database, and a unit on a
controlled transaction. The package is read from `dist`.

| statements | types | instantiations | memory | check |
| --- | --- | --- | --- | --- |
| 0 | 3 752 | 389 | 42 MB | 0.002 s |
| 200 | 53 195 | 442 238 | 63 MB | 0.104 s |
| 800 | 96 569 | 1 239 694 | 88 MB | 0.355 s |

TypeScript 7.1.2 with four checkers, Kysely 0.29.10, 2026-12-19. A schema
costs nothing until a statement reads it, and a statement costs more the
more tables the schema has: Kysely's inference is most of the bill, and
much of it is paid once, for the first statement of each kind.

Before the bench, `atomic()`, `queryRows()` and `queryCount()` took a
union of Kysely's classes, `Kysely<DB> | Transaction<DB> |
ControlledTransaction<DB>`, and the checker matched each call's argument
with all three. At 200 statements the old `atomic()` cost 1 827 635
instantiations and 6.6 s of checking, the old `queryRows()` 2 005 770, and
the old `queryCount()` 2 005 650. `atomic()` now reads the database from
the type of its executor's `dynamic` module, which the three classes
share, and `queryRows()` and `queryCount()` take anything with Kysely's
`executeQuery`, the one method they call. The instantiations a run counts
change with the number of checkers, so the bench passes `--checkers 4`.

## Database queries

`DATABASE_URL=postgres://… bun run --cwd bench sql` — what an operation
costs through `@tetsujs/sql`, next to Bun.SQL alone and to Drizzle on the
same client.

The script creates a database of its own on the server `DATABASE_URL`
names, fills it with 10 000 items and the accounts its transactions move
units between, and drops it once done. Commits on it do not wait for the
disk (`synchronous_commit = off`), so that a write measures the clients
and the server rather than a flush. Every target is a process of its own
(`src/sql/worker.ts`), on a pool of 10 connections, Bun's default, and
makes the same four operations (`src/sql/targets.ts`) the way an
application on its library writes them: one row by its primary key; 100
rows in order from a key on; an insert that returns its key; and a
transaction of two updates. Each operation's answer is checked against
the rows the database holds before anything is timed.

| target | what it runs |
| --- | --- |
| `bun` | Bun.SQL's tagged templates, and `sql.begin()` |
| `tetsu` | `database()`: Kysely's builder, and `atomic()` |
| `tetsu-files` | query files: the functions generated from them, on `queryRows` and `queryCount` |
| `kysely` | Kysely on the package's driver alone, without what `database()` adds |
| `drizzle` | Drizzle 0.45.4 on the same Bun.SQL client |
| `drizzle-prepared` | the same, each query prepared once; its transaction is `drizzle`'s, as a query prepared on the database runs outside a transaction |

Each target reads, inside its own process, the **processor µs per
operation**, from `process.cpuUsage()` with 32 operations in flight — what
the client side costs, and the reading to compare; the **operations a
second** with those 32 in flight; and the **p50 latency** of one operation
at a time. `ROUNDS=5` repeats the targets, each round in another order,
and reports medians; `ONLY=` takes a comma-separated list of target names.
Raw readings land in `out/sql.json`.

### Snapshot (Bun 1.5.0, Postgres 18.6 in Docker on the same machine, Apple M5 Pro, 2026-12-19, 5 rounds)

Processor µs per operation, lower is better:

| | one row | 100 rows | insert | transaction |
| --- | --- | --- | --- | --- |
| Bun.SQL | 5.73 | 17.19 | 7.90 | 41.11 |
| **`@tetsujs/sql`, query files** | **6.85** | **20.57** | **9.03** | **48.75** |
| **`@tetsujs/sql`, builder** | **8.34** | **23.77** | **10.39** | **53.06** |
| Kysely on the driver alone | 7.98 | 23.68 | 10.15 | 50.79 |
| Drizzle 0.45.4 | 14.00 | 48.00 | 13.19 | 55.93 |
| Drizzle, prepared | 6.04 | 34.69 | 8.41 | 56.31 |

Operations a second, 32 in flight:

| | one row | 100 rows | insert | transaction |
| --- | --- | --- | --- | --- |
| Bun.SQL | 140,422 | 64,410 | 99,535 | 15,651 |
| `@tetsujs/sql`, query files | 131,152 | 56,602 | 94,962 | 14,480 |
| `@tetsujs/sql`, builder | 119,539 | 47,994 | 89,916 | 14,404 |
| Kysely on the driver alone | 123,519 | 48,574 | 90,261 | 14,138 |
| Drizzle 0.45.4 | 81,703 | 28,428 | 81,142 | 14,701 |
| Drizzle, prepared | 138,697 | 38,161 | 98,051 | 14,527 |

One at a time, every target's p50 is 56.5–64.7 µs for one row, 79.1–104.6
µs for 100 rows, 60.4–68.0 µs for an insert and 229.9–255.8 µs for a
transaction: a round trip to the server is most of it. A target's readings
move by about ±5% between rounds, and by up to ±10% on a busy machine, so
a fraction of a microsecond on one row is within the noise.

Reading:

- **Query files cost 1.1 µs over Bun.SQL on one row**, 1.1 on an insert
  and 3.4 on 100 rows, for 93% of its throughput on one row: Kysely's
  executor and the driver's handling of the result. They are 0.8 µs
  behind prepared Drizzle on one row and 0.6 on an insert, and well ahead
  of it on 100 rows, which Drizzle maps column by column.
- **The builder costs 2.6 µs over Bun.SQL on one row:** the 1.1 query
  files pay too, and 1.5 for Kysely building and compiling the query, the
  plugins of `database()` included. The builder uses 40% less processor
  time than Drizzle's (8.34 vs 14.00 µs on one row, 23.77 vs 48.00 on 100
  rows).
- **Transactions are level**, 14–16 k a second for every target: each holds
  a connection for four round trips, and the server sets the pace.
- **Pipelining is what keeps a query cheap under load.** A query runs on
  Bun's pool, which sends the queries of many callers down one
  connection; reserving a connection for each query, as the driver did at
  first, held one-row reads here to about 42 k a second. A transaction,
  `db.connection()` and a query that may be cancelled reserve one, taking
  turns at all of the pool's connections but one, which is left to the
  other queries.

## A load probe of the database driver

`DATABASE_URL=postgres://… bun run --cwd bench sql-load` — not a
measurement, a check: many workers on one pool of `@tetsujs/sql`, for a
while, each answer compared with what was asked. It looks for what a
benchmark misses: an answer handed to another caller, a transaction left
open, a reservation never given back, a promise rejected with nobody to
catch it, a pool that does not close.

Each of 64 workers runs a mix, drawn by weight, on a pool of 10: a query
that echoes a marker of its own, and a burst of 20; a read by key; an
insert that returns its key; a transfer between two accounts in a
transaction; a unit of work that nests another with `atomic()`, which
breaks a unique key; a transaction that fails, and one whose failure is
caught before its commit; a session of `db.connection()` that sets a
setting and reads it back; a query given up by its signal with `cancel
query`; a write that breaks a unique key; and a fraction written to an
integer column. The mix runs alone, then again while the server ends a
backend of the pool every half second or so, where a lost connection is
the only failure taken.

After each run: the accounts still hold what they held; each worker's
counter is what its units of work made it; its inserts are there; no
session of the pool is left in a transaction or running; and the pool
answers. At the end, `db.destroy()` resolves, no promise was rejected
unhandled, and the heap, once collected, is weighed after each run.
`WORKERS`, `POOL`, `MIX_SECONDS` (60) and `KILL_SECONDS` (30) change the
run; it exits with 1 when a check fails.

### Snapshot (Bun 1.5.0, Postgres 18.6 in Docker, Apple M5 Pro, 2026-12-19)

Every check held over 60 s of the mix and 30 s with backends ended: 1.05
million operations, none answered wrong and none failed unexpectedly; 64
backends ended, every failure of those 30 s a lost connection (60
tolerated); `db.destroy()` resolved with zero unhandled rejections; the
heap, collected, stayed at 7.4 MB after the mix and 7.2 MB after backends
ended (2.5 MB at the start). A plain query kept a p50 of 0.1–0.2 ms and a
p99 of 0.7–0.8 ms while transactions, sessions and cancels took turns at
the reserved connections, at a p50 of 10.9–11.6 ms.

An earlier ten-minute run on Postgres 18.6 (Bun 1.4.3, 2026-10-14, 480 s
of the mix and 120 s with backends ended) held every check as well: about
6.4 million operations, 239 backends ended, and the heap, collected, 7.2
MB after the mix and 7.4 MB after the rest.

## Comparing results

Two runs back to back are two different machines: the baseline drifts
between them by as much as most changes move a target. So:

- interleave rounds (`ROUNDS`), and put the baseline in the same run as a
  target of its own;
- compare processor time a request rather than req/s;
- look for a cause when a ratio improves, as much as when it regresses.
