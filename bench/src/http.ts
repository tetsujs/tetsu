/**
 * HTTP load: throughput, latency, processor time and memory, per target.
 *
 * Every target is a process of its own (`targets/`), and so is every load
 * generator (`loader.ts`). An earlier version ran the servers and the
 * load inside one process: the generator shared the thread it measured,
 * which capped raw Bun at about 135 000 requests a second where it
 * actually serves about 220 000, and no target's memory could be told
 * from another's.
 *
 * What is read, and why each:
 *
 * - **req/s and latency** (p50, p99) over the measured window — the
 *   headline, and the one that depends on the machine. Every response's
 *   status is checked in `loader.ts`; mismatches count as failures.
 * - **processor time per request**, read by the server from its own
 *   `process.cpuUsage()` — what a request costs, independent of whether
 *   the load generators could keep up.
 * - **memory**: resident set at rest after a collection, its peak under
 *   load, and the heap after the load and a collection, which is what a
 *   leak would grow.
 * - **startup** to listening, module loading included, and the **first
 *   request** to each route — where lazy compilation shows. Every route's
 *   status and JSON body (plus an invalid `POST /items` rejection) are
 *   verified before load starts.
 * - **AOT binaries** (Bun 1.5+): `bun compile` and `bun compile --trim`
 *   on-disk sizes (MiB) and build times for each compiled target.
 *
 * Elysia is run in the configurations it offers for speed. Elysia 2's
 * ahead-of-time plugin is a build step, so `elysia 2 plugin-AOT` is a JS
 * bundle built first, next to `elysia 2 bundle` (plain bundle) and
 * `tetsu bundle`. On Bun 1.5+, `bun compile` builds native AOT binaries
 * for raw Bun, Tetsu, Tetsu + TypeBox, Hono and Elysia 2 (from its
 * plugin-AOT bundle).
 *
 * Run: `bun run --cwd bench http`. `ROUNDS=3` repeats the whole matrix,
 * rotating target order between rounds, and reports medians;
 * `ONLY=tetsu,raw Bun` restricts it to some targets; `LOADERS` and
 * `CONCURRENCY` override the load generator count and connections.
 *
 * @module
 */

import { statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { aot } from "elysia/plugin/aot/bun";
import type { LoaderJob, LoaderResult } from "./loader.ts";
import { bucketCount, bucketMicros } from "./loader.ts";
import type { TargetReady, TargetStats } from "./targets/host.ts";

const here = import.meta.dir;
const root = join(here, "..", "..");
const out = join(here, "..", "out");
const bun = process.execPath;

const hasBunCompile = Bun.semver.satisfies(Bun.version, ">=1.5.0");

/** Load generators run at once; tuned to saturate raw Bun on this machine. */
const loaders = Number(Bun.env.LOADERS ?? 3);

/** Keep-alive connections per load generator. */
const concurrency = Number(Bun.env.CONCURRENCY ?? 32);

const warmupMs = 1_000;

const durationMs = 5_000;

/** Interval between memory readings while a profile is under load. */
const sampleMs = 250;

const rounds = Number(Bun.env.ROUNDS ?? 1);

const only = Bun.env.ONLY?.split(",");

interface AotSpec {
  readonly slug: string;
  readonly entry: string;
}

interface Target {
  readonly name: string;
  readonly command: readonly string[];
  readonly variant?: string;
  readonly needsTetsuBundle?: boolean;
  readonly needsElysiaBundles?: boolean;
  readonly aot?: AotSpec;
}

interface Profile {
  readonly name: string;
  readonly path: string;
  readonly method: string;
  readonly body?: string;
  readonly expectedStatus: number;
  readonly expectedBody?: unknown;
}

const profiles: readonly Profile[] = [
  {
    name: "GET /ping",
    path: "/ping",
    method: "GET",
    expectedStatus: 200,
    expectedBody: { pong: true },
  },
  {
    name: "GET /users/:id + 2 hooks",
    path: "/users/42",
    method: "GET",
    expectedStatus: 200,
    expectedBody: { id: "42", by: "u1" },
  },
  {
    name: "POST /items, validated",
    path: "/items",
    method: "POST",
    body: JSON.stringify({ name: "pen", qty: 3 }),
    expectedStatus: 200,
    expectedBody: { name: "pen", qty: 3 },
  },
  {
    name: "GET 404",
    path: "/missing",
    method: "GET",
    expectedStatus: 404,
  },
];

function script(file: string): readonly string[] {
  return [bun, join(here, "targets", file)];
}

function aotBinary(slug: string): string {
  return join(out, "aot", slug);
}

const elysiaPluginAotEntry = join(out, "elysia2-aot", "elysia2.js");

const targets: readonly Target[] = [
  { name: "raw Bun", command: script("raw.ts") },
  {
    name: "raw Bun AOT",
    command: [aotBinary("raw")],
    aot: { slug: "raw", entry: join(here, "targets", "raw.ts") },
  },
  { name: "tetsu", command: script("tetsu.ts") },
  {
    name: "tetsu bundle",
    command: [bun, join(out, "tetsu-bundle", "tetsu.js")],
    needsTetsuBundle: true,
  },
  {
    name: "tetsu AOT",
    command: [aotBinary("tetsu")],
    aot: { slug: "tetsu", entry: join(here, "targets", "tetsu.ts") },
  },
  { name: "tetsu + typebox", command: script("tetsu-typebox.ts") },
  {
    name: "tetsu + typebox AOT",
    command: [aotBinary("tetsu-typebox")],
    aot: {
      slug: "tetsu-typebox",
      entry: join(here, "targets", "tetsu-typebox.ts"),
    },
  },
  { name: "hono", command: script("hono.ts") },
  {
    name: "hono AOT",
    command: [aotBinary("hono")],
    aot: { slug: "hono", entry: join(here, "targets", "hono.ts") },
  },
  { name: "hono/quick", command: script("hono-quick.ts") },
  { name: "elysia 1", command: script("elysia1.ts"), variant: "default" },
  {
    name: "elysia 1 aot:false",
    command: script("elysia1.ts"),
    variant: "no-aot",
  },
  {
    name: "elysia 1 precompile",
    command: script("elysia1.ts"),
    variant: "precompile",
  },
  { name: "elysia 2", command: script("elysia2.ts"), variant: "default" },
  {
    name: "elysia 2 precompile",
    command: script("elysia2.ts"),
    variant: "precompile",
  },
  {
    name: "elysia 2 bundle",
    command: [bun, join(out, "elysia2-bundle", "elysia2.js")],
    needsElysiaBundles: true,
  },
  {
    name: "elysia 2 plugin-AOT",
    command: [bun, elysiaPluginAotEntry],
    needsElysiaBundles: true,
  },
  {
    name: "elysia 2 AOT",
    command: [aotBinary("elysia2")],
    needsElysiaBundles: true,
    aot: { slug: "elysia2", entry: elysiaPluginAotEntry },
  },
];

interface ProfileReading {
  readonly rps: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly cpuMicros: number;
  readonly peakRssMb: number;
  readonly failures: number;
}

interface TargetReading {
  readonly startupMs: number;
  readonly firstRequestMs: number;
  readonly idleRssMb: number;
  readonly retainedHeapMb: number;
  readonly profiles: Record<string, ProfileReading>;
}

interface BinaryReading {
  readonly aotMb: number;
  readonly trimMb: number;
  readonly savedMb: number;
  readonly compileMs: number;
  readonly trimCompileMs: number;
}

function megabytes(bytes: number): number {
  return Math.round((bytes / 1_048_576) * 10) / 10;
}

async function buildTetsuBundle(): Promise<void> {
  const entry = join(here, "targets", "tetsu.ts");
  const built = await Bun.build({
    entrypoints: [entry],
    outdir: join(out, "tetsu-bundle"),
    target: "bun",
  });

  if (!built.success) {
    throw new Error(
      `building the Tetsu bundle failed:\n${built.logs.join("\n")}`,
    );
  }
}

async function buildElysiaBundles(): Promise<void> {
  const entry = join(here, "targets", "elysia2.ts");

  const plain = await Bun.build({
    entrypoints: [entry],
    outdir: join(out, "elysia2-bundle"),
    target: "bun",
  });

  const compiled = await Bun.build({
    entrypoints: [entry],
    outdir: join(out, "elysia2-aot"),
    target: "bun",
    plugins: [aot(entry)],
  });

  if (!plain.success || !compiled.success) {
    throw new Error(
      `building the Elysia 2 bundles failed:\n${[...plain.logs, ...compiled.logs].join("\n")}`,
    );
  }
}

async function compileOne(
  entry: string,
  outfile: string,
  trim: boolean,
): Promise<{ sizeMb: number; compileMs: number }> {
  const args = [
    bun,
    "compile",
    "--no-script",
    ...(trim ? ["--trim"] : []),
    entry,
    "--outfile",
    outfile,
  ];
  const started = performance.now();
  const child = Bun.spawn(args, {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  if (exitCode !== 0) {
    throw new Error(
      `bun compile${trim ? " --trim" : ""} failed for ${entry}:\n${stdout}${stderr}`,
    );
  }

  return {
    sizeMb: megabytes(statSync(outfile).size),
    compileMs: Math.round(performance.now() - started),
  };
}

async function buildArtifacts(
  selected: readonly Target[],
): Promise<Record<string, BinaryReading>> {
  if (selected.some((target) => target.needsTetsuBundle)) {
    await buildTetsuBundle();
  }

  if (selected.some((target) => target.needsElysiaBundles)) {
    await buildElysiaBundles();
  }

  const aotTargets = selected.filter(
    (target): target is Target & { readonly aot: AotSpec } =>
      target.aot !== undefined,
  );
  const binaries: Record<string, BinaryReading> = {};

  if (aotTargets.length === 0) {
    return binaries;
  }

  await mkdir(join(out, "aot"), { recursive: true });

  for (const target of aotTargets) {
    const plain = await compileOne(
      target.aot.entry,
      aotBinary(target.aot.slug),
      false,
    );
    const trimmed = await compileOne(
      target.aot.entry,
      aotBinary(`${target.aot.slug}-trim`),
      true,
    );

    binaries[target.name] = {
      aotMb: plain.sizeMb,
      trimMb: trimmed.sizeMb,
      savedMb: Math.round((plain.sizeMb - trimmed.sizeMb) * 10) / 10,
      compileMs: plain.compileMs,
      trimCompileMs: trimmed.compileMs,
    };
  }

  return binaries;
}

/** A spawned target and a way to ask it for its readings. */
interface Running {
  readonly ready: TargetReady;
  readonly ask: (gc: boolean) => Promise<TargetStats>;
  readonly stop: () => void;
}

async function start(target: Target): Promise<Running> {
  const waiting: ((stats: TargetStats) => void)[] = [];

  let announce!: (ready: TargetReady) => void;

  const announced = new Promise<TargetReady>((resolve) => {
    announce = resolve;
  });

  const child = Bun.spawn([...target.command], {
    env: { ...process.env, BENCH_VARIANT: target.variant ?? "" },
    stdout: "ignore",
    stderr: "inherit",
    ipc(message: TargetReady | TargetStats) {
      if (message.type === "ready") {
        announce(message);

        return;
      }

      waiting.shift()?.(message);
    },
  });

  let timeout: ReturnType<typeof setTimeout> | undefined;

  const ready = await Promise.race([
    announced,
    new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`${target.name} did not start`));
      }, 15_000);
    }),
  ]);

  clearTimeout(timeout);

  return {
    ready,
    ask: (gc) =>
      new Promise<TargetStats>((resolve) => {
        waiting.push(resolve);
        child.send({ type: "stats", gc });
      }),
    stop: () => child.kill(),
  };
}

async function load(job: LoaderJob): Promise<LoaderResult[]> {
  return Promise.all(
    Array.from({ length: loaders }, async () => {
      const child = Bun.spawn([bun, join(here, "loader.ts")], {
        env: { ...process.env, LOADER: JSON.stringify(job) },
        stdout: "pipe",
        stderr: "inherit",
      });

      return JSON.parse(
        await new Response(child.stdout).text(),
      ) as LoaderResult;
    }),
  );
}

function percentile(histogram: readonly number[], fraction: number): number {
  const total = histogram.reduce((sum, n) => sum + n, 0);
  const wanted = total * fraction;

  let seen = 0;

  for (let bucket = 0; bucket < histogram.length; bucket += 1) {
    seen += histogram[bucket] ?? 0;

    if (seen >= wanted) {
      return ((bucket + 1) * bucketMicros) / 1000;
    }
  }

  return (bucketCount * bucketMicros) / 1000;
}

const decoder = new TextDecoder();

async function firstRequests(
  targetName: string,
  base: string,
): Promise<number> {
  let slowest = 0;

  for (const profile of profiles) {
    const started = performance.now();
    const res = await fetch(base + profile.path, requestInit(profile));
    const bytes = await res.arrayBuffer();

    slowest = Math.max(slowest, performance.now() - started);

    if (res.status !== profile.expectedStatus) {
      throw new Error(
        `${targetName}: ${profile.name} returned status ${res.status}, expected ${profile.expectedStatus}`,
      );
    }

    if (profile.expectedBody !== undefined) {
      const parsed: unknown = JSON.parse(decoder.decode(bytes));

      if (!Bun.deepEquals(parsed, profile.expectedBody)) {
        throw new Error(
          `${targetName}: ${profile.name} answered ${Bun.inspect(parsed)}, expected ${Bun.inspect(profile.expectedBody)}`,
        );
      }
    }
  }

  const invalid = await fetch(`${base}/items`, {
    method: "POST",
    body: JSON.stringify({ name: "pen" }),
    headers: { "content-type": "application/json" },
  });

  await invalid.arrayBuffer();

  if (invalid.status !== 400 && invalid.status !== 422) {
    throw new Error(
      `${targetName}: invalid POST /items returned status ${invalid.status}, expected 400 or 422`,
    );
  }

  return Math.round(slowest * 100) / 100;
}

function requestInit(profile: Profile): RequestInit {
  return profile.body === undefined
    ? { method: profile.method }
    : {
        method: profile.method,
        body: profile.body,
        headers: { "content-type": "application/json" },
      };
}

async function measureProfile(
  running: Running,
  base: string,
  profile: Profile,
): Promise<ProfileReading> {
  const job: LoaderJob = {
    url: base + profile.path,
    method: profile.method,
    expectedStatus: profile.expectedStatus,
    concurrency,
    durationMs,
    ...(profile.body === undefined ? {} : { body: profile.body }),
  };

  await load({ ...job, durationMs: warmupMs });

  const before = await running.ask(false);

  let peakRss = before.rss;
  let sampling = true;

  const sampler = (async () => {
    while (sampling) {
      await Bun.sleep(sampleMs);
      peakRss = Math.max(peakRss, (await running.ask(false)).rss);
    }
  })();

  const results = await load(job);

  sampling = false;
  await sampler;

  const after = await running.ask(false);
  const count = results.reduce((sum, r) => sum + r.count, 0);
  const histogram = Array.from({ length: bucketCount }, (_, bucket) =>
    results.reduce((sum, r) => sum + (r.histogram[bucket] ?? 0), 0),
  );

  return {
    rps: Math.round(count / (durationMs / 1000)),
    p50Ms: percentile(histogram, 0.5),
    p99Ms: percentile(histogram, 0.99),
    cpuMicros:
      count === 0
        ? 0
        : Math.round(((after.cpuMicros - before.cpuMicros) / count) * 100) /
          100,
    peakRssMb: megabytes(Math.max(peakRss, after.rss)),
    failures: results.reduce((sum, r) => sum + r.failures, 0),
  };
}

async function measureTarget(target: Target): Promise<TargetReading> {
  const running = await start(target);
  const base = `http://127.0.0.1:${running.ready.port}`;

  try {
    const idle = await running.ask(true);
    const firstRequestMs = await firstRequests(target.name, base);
    const readings: Record<string, ProfileReading> = {};

    for (const profile of profiles) {
      readings[profile.name] = await measureProfile(running, base, profile);
    }

    const settled = await running.ask(true);

    return {
      startupMs: Math.round(running.ready.startupMs),
      firstRequestMs,
      idleRssMb: megabytes(idle.rss),
      retainedHeapMb: megabytes(settled.heapUsed),
      profiles: readings,
    };
  } finally {
    running.stop();
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function summarize(readings: readonly TargetReading[]): TargetReading {
  const pick = (read: (reading: TargetReading) => number) =>
    median(readings.map(read));

  const profileNames = Object.keys(readings[0]?.profiles ?? {});

  return {
    startupMs: pick((r) => r.startupMs),
    firstRequestMs: pick((r) => r.firstRequestMs),
    idleRssMb: pick((r) => r.idleRssMb),
    retainedHeapMb: pick((r) => r.retainedHeapMb),
    profiles: Object.fromEntries(
      profileNames.map((name) => {
        const of = (read: (p: ProfileReading) => number) =>
          median(readings.map((r) => read(r.profiles[name] as ProfileReading)));

        return [
          name,
          {
            rps: of((p) => p.rps),
            p50Ms: of((p) => p.p50Ms),
            p99Ms: of((p) => p.p99Ms),
            cpuMicros: of((p) => p.cpuMicros),
            peakRssMb: of((p) => p.peakRssMb),
            failures: of((p) => p.failures),
          },
        ];
      }),
    ),
  };
}

const available = targets.filter(
  (target) => hasBunCompile || target.aot === undefined,
);
const chosen = available.filter(
  (target) => only === undefined || only.includes(target.name),
);

if (chosen.length === 0) {
  throw new Error(`no targets matched ONLY=${Bun.env.ONLY ?? ""}`);
}

const binaries = await buildArtifacts(chosen);
const collected = new Map<string, TargetReading[]>();

console.log(
  `bun ${Bun.version}, ${loaders} load processes × ${concurrency} connections, ${warmupMs} ms warmup + ${durationMs} ms per profile, ${rounds} round(s)\n`,
);

for (let round = 0; round < rounds; round += 1) {
  const offset = Math.floor((round * chosen.length) / rounds);
  const order = [...chosen.slice(offset), ...chosen.slice(0, offset)];

  for (const target of order) {
    const reading = await measureTarget(target);

    collected.set(target.name, [
      ...(collected.get(target.name) ?? []),
      reading,
    ]);
    console.log(`round ${round + 1}: ${target.name} done`);
  }
}

const summary = Object.fromEntries(
  chosen.map((target) => [
    target.name,
    summarize(collected.get(target.name) ?? []),
  ]),
);

for (const profile of profiles) {
  console.log(`\n${profile.name}`);
  console.table(
    Object.fromEntries(
      Object.entries(summary).map(([name, reading]) => {
        const p = reading.profiles[profile.name] as ProfileReading;

        return [
          name,
          {
            "req/s": p.rps,
            "p50 ms": p.p50Ms,
            "p99 ms": p.p99Ms,
            "cpu µs/req": p.cpuMicros,
            "peak RSS MB": p.peakRssMb,
            failures: p.failures,
          },
        ];
      }),
    ),
  );
}

console.log("\nstartup and memory");
console.table(
  Object.fromEntries(
    Object.entries(summary).map(([name, reading]) => [
      name,
      {
        "startup ms": reading.startupMs,
        "slowest first request ms": reading.firstRequestMs,
        "idle RSS MB": reading.idleRssMb,
        "heap after load MB": reading.retainedHeapMb,
      },
    ]),
  ),
);

if (Object.keys(binaries).length > 0) {
  console.log("\nAOT binaries (MiB on disk)");
  console.table(
    Object.fromEntries(
      Object.entries(binaries).map(([name, binary]) => [
        name,
        {
          "AOT MB": binary.aotMb,
          "AOT --trim MB": binary.trimMb,
          "saved MB": binary.savedMb,
          "compile ms": binary.compileMs,
          "trim compile ms": binary.trimCompileMs,
        },
      ]),
    ),
  );
}

await mkdir(out, { recursive: true });
await Bun.write(
  join(out, "http.json"),
  JSON.stringify(
    {
      bun: Bun.version,
      loaders,
      concurrency,
      rounds,
      binaries,
      summary,
      collected: Object.fromEntries(
        chosen.map((target) => [target.name, collected.get(target.name) ?? []]),
      ),
    },
    null,
    2,
  ),
);
