---
title: Performance
description: What Tetsu costs over raw Bun, compared with Elysia and Hono — processor time per request, startup, memory, ahead-of-time compilation and the cost of the types — what a database query costs through @tetsujs/sql, and how it is measured.
---

Tetsu adds a fraction of a microsecond of processor time per request over a
handler written for `Bun.serve` directly. This page shows the numbers and
what they do not cover. The full method and every reading are in
[`bench/README.md`](https://github.com/tetsujs/tetsu/blob/main/bench/README.md).

## Processor time per request

Four routes, the same in every target: `GET /ping`; `GET /users/:id` behind
a hook that adds `user` and an observer after the response; `POST /items`
with a validated JSON body; and a `404`. Microseconds per request, lower is
better — Bun 1.5.0 on an Apple M5 Pro, medians of three rounds with rotated
target order (2026-12-19):

| | ping | users + 2 hooks | POST, validated | 404 |
| --- | --- | --- | --- | --- |
| raw Bun | 5.23 | 5.26 | 6.02 | 5.27 |
| **Tetsu** | **5.37** | **5.48** | **6.77** | **5.48** |
| **Tetsu, AOT (`bun compile`)** | **5.26** | **5.39** | **6.37** | **5.24** |
| Elysia 1.4.34 | 5.32 | 5.52 | 6.42 | 5.31 |
| Elysia 2.0.0-rc.10 | 5.45 | 5.83 | 6.42 | 5.50 |
| Elysia 2 RC, AOT (`bun compile`) | 5.26 | 5.62 | 6.16 | 5.30 |
| Hono 5.0.3 | 5.46 | 6.16 | 7.14 | 5.70 |
| Hono 5.0.3, AOT (`bun compile`) | 5.36 | 5.91 | 6.80 | 5.63 |

On JIT, Tetsu adds 0.14–0.75 µs a request over raw Bun and keeps 90–98% of
its throughput. It is ahead of Hono 5 on every route. Against Elysia 1.4,
which compiles a function per route, it is level on the `GET`s and
0.17–0.35 µs behind on the `404` and the validated `POST`; against Elysia
2 RC it is ahead on the `GET`s, level on the `404` and 0.35 µs behind on
the `POST`. Under Bun 1.5's `bun compile` (AOT), Tetsu drops `POST /items`
to 6.37 µs and matches raw Bun on `/ping` and `404`.

Processor time is the number to compare, because it does not depend on
whether the load generators kept up. Requests per second, bundled targets
and latency are in the full report.

## Startup, memory and AOT binaries

| | startup | slowest first request | idle RSS | peak RSS under load |
| --- | --- | --- | --- | --- |
| raw Bun | 3 ms | 0.39 ms | 5.7 MB | 14.5–23.2 MB |
| **Tetsu** | **5 ms** | **0.63 ms** | **10.1 MB** | **23.3–28.9 MB** |
| Tetsu, bundled | 4 ms | 0.59 ms | 6.3 MB | 20.9–26.4 MB |
| **Tetsu, AOT (`bun compile`)** | **2 ms** | **0.52 ms** | **5.6 MB** | **13.8–18.7 MB** |
| Hono 5.0.3 | 6 ms | 1.32 ms | 11.9 MB | 22.6–32.1 MB |
| Elysia 1.4.34 | 22 ms | 1.83 ms | 27.7 MB | 29.8–36.1 MB |
| Elysia 2.0.0-rc.10 | 13 ms | 8.73 ms | 15.4 MB | 35.3–40.6 MB |
| Elysia 2 RC, AOT (`bun compile`) | 3 ms | 0.43 ms | 6.0 MB | 14.8–18.6 MB |

The `Tetsu` row reads the core from its sources; `Tetsu, bundled` matches
published packages and idles at 6.3 MB. Under `bun compile`, Tetsu starts
in 2 ms, idles at 5.6 MB RSS, and produces a 58.2 MiB binary (51.8 MiB with
`--trim`, against ~133 MiB for `bun build --compile --no-aot`); with
`@tetsujs/typebox`, AOT cuts startup from 29 ms to 3 ms and idle RSS from
34.0 MB to 5.9 MB. No target grows its heap after load. See
[Ahead-of-time compilation](/docs/guides/deploy/#ahead-of-time-compilation-bun-15).

## The cost of the types

On every change, CI measures the compiler's work for a generated application
of 200 routes and fails if it goes over budget:

| routes | types | instantiations | memory | check (`tsc`) | `bun check` |
| --- | --- | --- | --- | --- | --- |
| 2 | 9 493 | 23 061 | 35 MB | 0.014 s | 0.019 s |
| 200 | 29 702 | 232 057 | 48 MB | 0.061 s | 0.050 s |
| 800 | 90 902 | 865 357 | 86 MB | 0.219 s | 0.140 s |

TypeScript 7.1.2 and Bun 1.5.0. The cost grows linearly, about 800
instantiations a route. The historical comparison with other frameworks
(2026-09-23) uses an earlier version of these routes, without an
`afterResponse` observer and an `onError` mapper. Written as one chain, the
shape Elysia's and Hono's typed clients need, they cost 330–408 thousand
instantiations at 200 routes and 2.75–3.04 million at 800, against 196 and
733 thousand in Tetsu.

## Validation

Validation goes through Standard Schema, so its cost is the library's. From
`bun run --cwd bench validators` on Bun 1.5.0, in nanoseconds per check:

| | Zod 4.6.7 | ArkType 3.0.11 | Valibot 1.6.0 | TypeBox via [`tb()`](/docs/packages/typebox/) |
| --- | --- | --- | --- | --- |
| small body, valid | 21.4 | 9.5 | 20.2 | **7.2** |
| 20-item body, valid | 753 | **27.5** | 692 | 38.6 |
| 20-item body, one item invalid | 906 | **231** | 874 | 19,260 |
| memory to import | +13.3 MB | +13.3 MB | +1.1 MB | +27.9 MB |

TypeBox's error path is the slowest of them: with `issues: "summary"` the
invalid body above takes 66 ns.

## Database queries

What a query costs through [`@tetsujs/sql`](/docs/database/), next to
Bun.SQL alone and to Drizzle on the same client. Processor microseconds per
operation, with 32 operations in flight on a pool of 10 connections — Bun
1.5.0 and Postgres 18.6 in Docker on the same Apple M5 Pro, medians of five
interleaved rounds (2026-12-19):

| | one row | 100 rows | insert | transaction |
| --- | --- | --- | --- | --- |
| Bun.SQL | 5.73 | 17.19 | 7.90 | 41.11 |
| **`@tetsujs/sql`, query files** | **6.85** | **20.57** | **9.03** | **48.75** |
| **`@tetsujs/sql`, builder** | **8.34** | **23.77** | **10.39** | **53.06** |
| Drizzle 0.45.4 | 14.00 | 48.00 | 13.19 | 55.93 |
| Drizzle, prepared | 6.04 | 34.69 | 8.41 | 56.31 |

Query files add 1.1 µs to a one-row read over Bun.SQL alone, and keep 93%
of its throughput. The builder adds 2.6 µs, of which 1.5 is Kysely building
and compiling the query, and uses 40% less processor time than Drizzle's. A
query runs on Bun's pool, which sends the queries of many callers down one
connection, so one-row reads reach 131,000 a second through query files on
10 connections, and 119,500 through the builder. One at a time, a one-row
read takes 56.5–64.7 µs for every target: most of it is the round trip to
the server.

## Reproducing

```bash
git clone https://github.com/tetsujs/tetsu && cd tetsu
bun install
bun run --cwd bench http
```

Every target and every load generator runs in its own process. `ROUNDS=3`
rotates target order between rounds and reports medians; `ONLY=` picks
targets; `LOADERS` and `CONCURRENCY` override load generation.
`bun run --cwd bench types`, `validators`, `cost` and `refusal` run the
other measurements, and `DATABASE_URL=postgres://… bun run --cwd bench sql`
the database's, on a server where it may create a database of its own.

## What these numbers do not say

- They come from one machine and one level of concurrency.
- Every target's response statuses, JSON bodies and invalid-body rejection
  are verified before timing, and `loader.ts` checks the HTTP status of
  every response under load, but does not parse every response body at
  ~190k req/s.
- The routes are small. In an application that talks to a database, the
  framework's share of each request is smaller still.
- Two runs back to back behave like two different machines. Compare targets
  within one run, with the baseline in it.
