/**
 * Bundles each package's JavaScript into one file per entry point.
 *
 * `tsc -b` writes the declarations; this writes the code. One file instead
 * of a module per source file because Bun's loader costs about a quarter
 * of a megabyte resident per module: the core as twenty modules took
 * 18–20 MB idle, bundled 13.5 MB, and imported half a millisecond faster.
 *
 * A package's entry points are bundled in one call with code splitting, so
 * what they share lands in one chunk they both import. Built apart, the
 * core's `testing` entry would carry a second copy of the core — its own
 * route brand, its own classes — and nothing built with one copy would be
 * recognized by the other.
 *
 * A package that does not name Bun in its `engines` runs elsewhere too —
 * `@tetsujs/client` in a browser, Node or Deno — and is built for the
 * browser, so nothing Bun-only can reach its bundle. What of it runs on
 * Bun all the same — a command, an export under the `bun` condition — is
 * built apart, for Bun, and without splitting: the generator finds the
 * command beside itself through `import.meta.url`, which a shared chunk
 * would move. Without a shared chunk, an entry that imports another
 * imports it as published — `@tetsujs/client/tanstack` from `./index.js`
 * — rather than carry a copy: the `ClientError` a query fails with is the
 * one `@tetsujs/client` exports.
 *
 * Every other package is external: `@tetsujs/core` in `cors` stays an
 * import of the core, and TypeBox stays the application's. `@tetsujs/*`
 * is named outright, because `packages: "external"` alone does not hold
 * here: the repository's `paths` resolve those imports to source files,
 * which the bundler then inlines — and a `typebox` carrying its own copy
 * of the core's `ValidationError` throws errors the core does not
 * recognize.
 *
 * Run through `bun run build`, after `tsc -b`.
 *
 * @module
 */

import { readdir, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { BunPlugin } from "bun";
import { Glob } from "bun";

const root = join(import.meta.dir, "..");
const packages = join(root, "packages");

/**
 * A package's entry points, relative to its directory, each with what it
 * runs on: the sources of what its `exports` and `bin` name —
 * `./dist/src/index.js` is built from `src/index.ts`. The manifest says
 * what a package publishes, and the build follows it rather than keeping
 * a list of its own.
 *
 * An entry runs on Bun when the package asks for Bun in its `engines`,
 * when it is a `bin`, or when its export names it under the `bun`
 * condition alone — the generator of `@tetsujs/client`, in a package
 * whose client runs anywhere.
 */
async function entries(directory: string): Promise<Entry[]> {
  const manifest = await Bun.file(join(directory, "package.json")).json();
  const own: Target = manifest.engines?.bun === undefined ? "browser" : "bun";
  const exports = Object.values(
    manifest.exports as Record<
      string,
      { readonly default?: string; readonly bun?: string }
    >,
  ).map((conditions) =>
    conditions.default === undefined
      ? { file: conditions.bun ?? "", target: "bun" as const }
      : { file: conditions.default, target: own },
  );
  const bins = Object.values(
    (manifest.bin ?? {}) as Record<string, string>,
  ).map((file) => ({ file, target: "bun" as const }));

  return [...exports, ...bins].map(({ file, target }) => ({
    path: file.replace(/^\.\/dist\//, "").replace(/\.js$/, ".ts"),
    target,
  }));
}

/**
 * Keeps an import of one entry point from another an import of its built
 * file, for a build without splitting — where it would otherwise be a copy.
 */
function entriesApart(directory: string, all: Entry[]): BunPlugin {
  const sources = new Set(all.map((entry) => join(directory, entry.path)));

  return {
    name: "entries-apart",
    setup(build) {
      build.onResolve({ filter: /^\.\.?\// }, (args) => {
        const path = resolve(dirname(args.importer), args.path);

        if (!sources.has(path) || path === args.importer) {
          return undefined;
        }

        const built = relative(dirname(args.importer), path).replace(
          /\.ts$/,
          ".js",
        );

        return {
          path: built.startsWith(".") ? built : `./${built}`,
          external: true,
        };
      });
    },
  };
}

type Target = "bun" | "browser";

interface Entry {
  readonly path: string;
  readonly target: Target;
}

/**
 * Removes the JavaScript an earlier build left behind — a module-per-file
 * emit would otherwise be packed next to the bundle — and keeps the
 * declarations `tsc -b` just wrote.
 */
async function clearJavaScript(dist: string): Promise<void> {
  for await (const file of new Glob("**/*.{js,js.map}").scan(dist)) {
    await rm(join(dist, file));
  }
}

/**
 * The source files a package's bundles were built from that lie outside
 * the package, read from the source maps — each one a copy of another
 * package's code, which the `external` list exists to prevent.
 *
 * Before Bun 1.5, `Bun.build` wrote a map's `sources` relative to the
 * output directory rather than to the map itself. From 1.5 on they follow
 * the source map specification, relative to the map's own directory.
 */
async function foreignSources(directory: string): Promise<string[]> {
  const dist = join(directory, "dist");
  const fromMap = Bun.semver.order(Bun.version, "1.5.0") >= 0;
  const foreign: string[] = [];

  for await (const file of new Glob("**/*.js.map").scan(dist)) {
    const mapPath = join(dist, file);
    const base = fromMap ? dirname(mapPath) : dist;
    const map = (await Bun.file(mapPath).json()) as {
      sources: string[];
    };

    for (const source of map.sources) {
      const path = resolve(base, source);

      if (!path.startsWith(directory + sep)) {
        foreign.push(path);
      }
    }
  }

  return foreign;
}

let failed = false;

for (const name of await readdir(packages)) {
  const directory = join(packages, name);
  const dist = join(directory, "dist");

  await clearJavaScript(dist);

  const all = await entries(directory);
  const targets = new Set(all.map((entry) => entry.target));
  let built = true;

  for (const target of targets) {
    const result = await Bun.build({
      entrypoints: all
        .filter((entry) => entry.target === target)
        .map((entry) => join(directory, entry.path)),
      root: directory,
      outdir: dist,
      target,
      format: "esm",
      splitting: targets.size === 1,
      plugins: targets.size === 1 ? [] : [entriesApart(directory, all)],
      packages: "external",
      external: ["@tetsujs/*"],
      sourcemap: "linked",
      naming: {
        entry: "[dir]/[name].[ext]",
        chunk: "[name]-[hash].[ext]",
      },
    });

    if (!result.success) {
      built = false;
      console.error(`packages/${name}:`, ...result.logs);
    }
  }

  if (!built) {
    failed = true;

    continue;
  }

  const foreign = await foreignSources(directory);

  if (foreign.length > 0) {
    failed = true;
    console.error(
      `packages/${name} bundles code that is not its own:\n  ${foreign.join("\n  ")}`,
    );
  }
}

if (failed) {
  process.exit(1);
}
