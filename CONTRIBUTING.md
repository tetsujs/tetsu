# Contributing

Thanks for looking. This file is how the repository works and what a change
is expected to come with.

For anything larger than a fix, open an issue first and describe the
design: most decisions here were made by comparing options before writing
code, and a pull request is easier to agree on when the shape is agreed.

## Setup

```bash
bun install
bun run ci
```

Nothing has to be built to work here: `paths` in `tsconfig.json` point
every package at its sources, for `tsc` and for Bun alike.

## Checks

Developing in this repository uses Bun 1.5 or later for its built-in type
checker, linter and formatter (`bunfig.toml`); the published packages still
support Bun 1.4 (`@tetsujs/sql` 1.4.4), and CI checks both.

```bash
bun run ci                          # bun check, bun lint, bun fmt --check, bun test
bun run check:strictest             # sources and type tests under @tsconfig/strictest
bun run --cwd bench types --check   # the compiler's work for 200 routes, against a budget
bun run verify:packages             # pack every package; publint, attw, and a fresh consumer
```

All four run in CI. `bun check` is not a formality: the `.test-d.ts` files
are the contract tests for type inference and for the compile errors the
framework promises. `bun run lint:fix` fixes lint issues and formats the
tree.

The tests of `@tetsujs/sql` run against a real Postgres, so `bun test`
leaves them out, and they need Bun 1.4.4 or later, as the package does.
Start a server in one terminal and run them in another, with
`DATABASE_URL` pointing at it; each test file creates a database of its
own and drops it when it ends:

```bash
docker run --rm -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18
```

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres bun run test:sql
```

`test:sql` takes `bun test`'s flags, such as `-t`. A plain `bun test` of
one of these files reports no match: the root `bunfig.toml` leaves them
out, and `test:sql` puts them back. CI runs them on the oldest Postgres the
package supports and the newest.

`verify:packages` installs the packed tarballs into a project outside the
repository, imports every entry point, serves a request and type-checks it
with `skipLibCheck` off. `--typescript 5.7` runs that last step with an
older compiler; CI does it for every TypeScript version it supports.

## Layout

| Path | What is there |
| --- | --- |
| `packages/core` | the framework: routes, hooks, validation, WebSockets, and `testing` |
| `packages/*` | one package each, built on the core |
| `packages/sql` | Postgres: migrations, types from the database, Kysely on Bun.SQL; its tests need a server |
| `examples/` | a runnable file per feature, tested by `examples/recipes.test.ts`, and `examples/app` |
| `bench/` | HTTP, per-request, validation and type-cost benchmarks, and their numbers |
| `scripts/` | the build, the package check, and the core's README |
| `site/` | the documentation at [tetsujs.com](https://tetsujs.com), a project of its own |

The documentation is the site in `site/`: a change in behaviour updates its
pages in the same pull request. Every TypeScript example there is compiled
against the packages while the site is built, so `bun run --cwd site build`
fails on one that no longer holds. The site goes out with each release, so
it describes the version on npm rather than `main`; a change to the site
alone can go out sooner by running the Site workflow by hand. The READMEs only point at the site; the
core's is generated from the root one — after editing that, run
`bun run readme`; a test fails when they differ.

## Building

Packages are published as `dist`: `tsc -b tsconfig.build.json` writes the
declarations, then `scripts/build.ts` bundles each package's JavaScript
into one file per entry point. `bun run build` does both, and packing a
package runs it first.

| File | What it is for |
| --- | --- |
| `tsconfig.json` | development: `bun check`, `tsc --noEmit`, the editor, `paths` to the sources |
| `tsconfig.lib.json` | shared build settings: declarations only, no `paths` |
| `tsconfig.build.json` | the packages `tsc -b` builds, in dependency order |
| `tsconfig.strictest.json` | the sources and type tests under a strict user's flags |
| `packages/*/tsconfig.build.json` | where one package builds to, and what it depends on |

## Conventions

- **English only**, in code, comments and documentation.
- **No ordinary comments.** Exported symbols carry TSDoc saying what the
  thing does, what it costs and what was rejected to get there. That is the
  only place reasoning is written down, so read it before changing
  something.
- **Flat code.** Early returns, blank lines between logical blocks, no
  clever brevity. Explicit beats DRY when the repetition is what makes a
  piece readable on its own.
- **A fix starts with a failing test.** Write the regression test, see it
  fail, then fix — and afterwards undo the fix for a moment to confirm the
  test catches it.
- **Integration tests go through a live server**, `serve()` from
  `@tetsujs/core/testing`: Bun's router is only reachable over a socket.
- **A type rule gets several negative cases**, not one `@ts-expect-error`:
  one example proves only that one example fails.
- **Measure before claiming performance.** Compare against a baseline in
  the same run, alternating rounds — see `bench/README.md`. A change to
  `stack.ts`, `route.ts`, `path.ts` or `context.ts` runs the type-cost
  benchmark.
- **The framework reads no environment variables.** Behaviour is set by
  options only, and a test enforces it.

## Commits

One change per commit. The subject is one line in the imperative, saying
what changed:

```
describe every package for npm
```

Add a body only when the reason is not obvious from the diff — a bug with
a subtle cause, a choice that looks wrong without context — and keep it to
a few sentences:

```
check a path's rules at startup in the compiler's order

The compiler and the runtime checked the rules in different orders, so a
path breaking two of them got a different error from each.
```

Pull requests are squash-merged, so a pull request is one change and
lands on `main` as one commit. Its title becomes that commit's subject and
follows the rules above; the description is the body, and is kept to what
a body would say. Commits inside the branch are for review and do not
reach `main`.

A change users will notice adds a line under `## Unreleased` in
`CHANGELOG.md`, in the same pull request, in one of its sections:
`### Breaking changes` first, then `### Added`, `### Changed`, `### Fixed`.
A breaking change also says, under `### Moving from <previous version>`,
what to write instead.

## Releasing

All packages share one version and are released together.

Until `1.0`, the version follows what `^0.x` lets npm install: a **minor**
version (`0.5.0`) is for a change that breaks something, and a **patch**
(`0.4.1`) for anything that does not — a fix, or an addition that changes
nothing already there. A user on `^0.4.0` gets every patch without asking
and no minor without choosing to.

1. `bun run release <version>` on a branch sets every package's version,
   turns `## Unreleased` into the version and today's date, and updates
   `bun.lock`. It goes in as a pull request titled `release <version>`.
2. Once that is merged, tag the merge commit `v<version>` and push the
   tag.
3. The tag starts `.github/workflows/release.yml`. It waits for approval
   in the `npm` environment, then checks, packs and publishes the packages
   in dependency order through npm's trusted publishing, with provenance.
   After that it creates the GitHub release from the version's changelog
   section and deploys the site.

A publish that fails half-way is finished by re-running the workflow:
packages already in the registry at that version are skipped. A deploy of
the site that fails goes out on its own: run the Site workflow by hand on
the version's tag.
`bun run scripts/publish.ts <version> --dry-run` shows what would be
published without uploading anything.

## Security

Please do not open a public issue for a vulnerability. Report it privately
through GitHub's **Report a vulnerability** button on the repository's
Security tab.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
