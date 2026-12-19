/**
 * The order packages are published in, and the version arithmetic a
 * release relies on.
 *
 * @module
 */

import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Package } from "./packages.ts";
import {
  compareVersions,
  inPublishOrder,
  publishedPackages,
} from "./packages.ts";

const pkg = (name: string, needs: string[] = []): Package => ({
  dir: `/packages/${name}`,
  name,
  version: "0.1.0",
  needs,
});

test("a package comes after the packages it needs", () => {
  const ordered = inPublishOrder([
    pkg("rate-limit", ["core", "openapi"]),
    pkg("openapi", ["core"]),
    pkg("cors", ["core"]),
    pkg("core"),
  ]);

  expect(ordered.map((p) => p.name)).toEqual([
    "core",
    "openapi",
    "rate-limit",
    "cors",
  ]);
});

test("a dependency from outside the repository does not hold a package back", () => {
  const ordered = inPublishOrder([
    pkg("typebox", ["core", "typebox-runtime"]),
    pkg("core"),
  ]);

  expect(ordered.map((p) => p.name)).toEqual(["core", "typebox"]);
});

test("a cycle is refused rather than guessed", () => {
  expect(() => inPublishOrder([pkg("a", ["b"]), pkg("b", ["a"])])).toThrow(
    "cycle: a, b",
  );
});

test("this repository publishes each package after the packages it needs", async () => {
  const packages = await publishedPackages();
  const names = packages.map((p) => p.name);

  for (const [index, pkg] of packages.entries()) {
    for (const need of pkg.needs.filter((name) => names.includes(name))) {
      expect(names.indexOf(need)).toBeLessThan(index);
    }
  }

  expect(names.indexOf("@tetsujs/core")).toBeLessThan(
    names.indexOf("@tetsujs/openapi"),
  );
  expect(names.indexOf("@tetsujs/openapi")).toBeLessThan(
    names.indexOf("@tetsujs/rate-limit"),
  );
  expect(names.indexOf("@tetsujs/openapi")).toBeLessThan(
    names.indexOf("@tetsujs/static"),
  );
  expect(names).toHaveLength(13);
});

test("every published package shares one version", async () => {
  const versions = new Set((await publishedPackages()).map((p) => p.version));

  expect(versions.size).toBe(1);
});

test("versions compare part by part, as numbers", () => {
  expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
  expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
  expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  expect(compareVersions("11.5.0", "11.5.1")).toBeLessThan(0);
});

test("core bundles as pure ESM without import.meta.require or node:crypto", async () => {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "../packages/core/src/index.ts")],
    target: "bun",
    format: "esm",
    packages: "external",
  });

  expect(result.success).toBe(true);
  expect(result.outputs.length).toBeGreaterThan(0);

  for (const output of result.outputs) {
    const text = await output.text();

    expect(text).not.toContain("import.meta.require");
    expect(text).not.toContain("node:crypto");
  }
});
