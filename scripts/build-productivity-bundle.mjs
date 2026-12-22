#!/usr/bin/env node
/**
 * Builds the vendored Super Productivity web bundle that EdgeEver serves from
 * apps/web/public/productivity.
 *
 * Usage:
 *   node scripts/build-productivity-bundle.mjs --source /path/to/super-productivity
 *   node scripts/build-productivity-bundle.mjs --source /path/to/sp --skip-install
 *
 * The upstream project is MIT licensed. Its source is deliberately kept out of
 * this repository (it ships thousands of Angular specs that are not part of
 * EdgeEver's test runner); only the reproducible production build is vendored.
 */
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_VERSION,
  injectProductivityBridge,
  validateProductivityBundle,
} from "./productivity-bridge/build-productivity-bridge.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputDirectory = resolve(repoRoot, "apps/web/public/productivity");
const EXPECTED_UPSTREAM_VERSION = "20.4.0";

const readArgument = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
};

const sourceDirectory = resolve(readArgument("--source") || process.env.SUPER_PRODUCTIVITY_DIR || "");
if (!readArgument("--source") && !process.env.SUPER_PRODUCTIVITY_DIR) {
  console.error("Pass --source /path/to/super-productivity (or set SUPER_PRODUCTIVITY_DIR).");
  process.exit(1);
}

const run = (command, args, cwd) => {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

const sourcePackage = JSON.parse(await readFile(resolve(sourceDirectory, "package.json"), "utf8"));
if (sourcePackage.name !== "superProductivity") {
  console.error("The --source directory must be a super-productivity checkout.");
  process.exit(1);
}

let upstreamCommit = process.env.SUPER_PRODUCTIVITY_COMMIT || null;
const gitResult = spawnSync("git", ["-C", sourceDirectory, "rev-parse", "HEAD"], { encoding: "utf8" });
if (!upstreamCommit && gitResult.status === 0) upstreamCommit = gitResult.stdout.trim();

if (!process.argv.includes("--skip-install")) {
  // CI and shared machines may need a writable npm cache directory.
  const cacheDirectory = process.env.NPM_CONFIG_CACHE;
  run(
    "npm",
    ["ci", "--no-audit", "--no-fund", ...(cacheDirectory ? ["--cache", cacheDirectory] : [])],
    sourceDirectory,
  );
}

// The EdgeEver ↔ Super Productivity task bridge is EdgeEver-owned code that
// must exist before the Angular build so AOT type-checking and bundling see
// it. Injection is idempotent and the upstream checkout stays otherwise untouched.
const bridgeInfo = await injectProductivityBridge(sourceDirectory);
console.log(
  `Injected EdgeEver productivity bridge v${bridgeInfo.bridgeVersion} (protocol ${bridgeInfo.bridgeProtocol}) into ${bridgeInfo.bridgeFile}.`,
);

run("npm", ["run", "buildFrontend:prodWeb"], sourceDirectory);

const builtDirectory = resolve(sourceDirectory, "dist/browser");
const builtIndex = await readFile(resolve(builtDirectory, "index.html"), "utf8");
if (!/<title>\s*Super Productivity\s*<\/title>/i.test(builtIndex)) {
  console.error("The production build does not look like the Super Productivity entry document.");
  process.exit(1);
}

// Fail the build if tree-shaking/minification dropped the bridge.
const bridgeValidation = await validateProductivityBundle(builtDirectory);
console.log(
  `Verified the productivity bridge markers in ${bridgeValidation.jsFiles} built JavaScript file(s).`,
);

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
await cp(builtDirectory, outputDirectory, { recursive: true });

// The productionWeb target emits source maps (33 MB for 20.4.0). They are
// development diagnostics, not runtime files, and would dominate the EdgeEver
// repository if committed. Drop them from the vendored bundle.
let removedSourceMaps = 0;
for await (const entry of await readdir(outputDirectory, { recursive: true, withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith(".map")) {
    await rm(resolve(entry.parentPath ?? entry.path, entry.name), { force: true });
    removedSourceMaps += 1;
  }
}
console.log(`Removed ${removedSourceMaps} source maps from the vendored bundle.`);

const licensePath = resolve(sourceDirectory, "LICENSE");
const licenseStat = await stat(licensePath).catch(() => null);
if (licenseStat?.isFile()) {
  await cp(licensePath, resolve(outputDirectory, "Super-Productivity-LICENSE.txt"));
}
await writeFile(
  resolve(outputDirectory, "EDGEEVER-BUNDLE.json"),
  `${JSON.stringify(
    {
      module: "super-productivity",
      upstream: "https://github.com/super-productivity/super-productivity",
      upstreamVersion: sourcePackage.version,
      upstreamCommit,
      license: "MIT",
      builtAt: new Date().toISOString(),
      entry: "index.html",
      sourceMapsIncluded: false,
      edgeeverBridge: {
        version: BRIDGE_VERSION,
        protocol: BRIDGE_PROTOCOL,
        file: bridgeInfo.bridgeFile,
        sha256: bridgeInfo.bridgeSha256,
        direction: "notes-to-productivity",
        projectId: "EDGEEVER_NOTES_PROJECT",
        projectTitle: "EdgeEver 笔记",
        source: "note checklist items (contentJson taskItem, markdown fallback)",
        fields: ["done", "due", "scheduled", "remind", "priority"],
        oneWay: true,
      },
      note: "Generated by scripts/build-productivity-bundle.mjs. Do not edit these files by hand.",
    },
    null,
    2,
  )}\n`,
);
console.log(`\nCopied the Super Productivity ${sourcePackage.version} bundle to ${outputDirectory}`);
