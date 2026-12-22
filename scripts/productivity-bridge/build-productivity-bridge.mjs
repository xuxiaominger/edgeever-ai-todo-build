/**
 * Injects the EdgeEver-owned bridge into a Super Productivity source checkout
 * before its Angular production build, and verifies the resulting bundle.
 * Shared by `scripts/build-productivity-bundle.mjs` and its tests.
 */
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bridgeDirectory = dirname(fileURLToPath(import.meta.url));
export const BRIDGE_SOURCE_FILE = resolve(bridgeDirectory, "productivity-bridge.ts");
export const BRIDGE_SOURCE_RELATIVE = "src/app/edgeever/productivity-bridge.ts";
export const BRIDGE_VERSION = 1;
export const BRIDGE_PROTOCOL = 1;
export const BRIDGE_IMPORT_MARKER = "EDGEEVER_PRODUCTIVITY_BRIDGE_IMPORT";
export const BRIDGE_CALL_MARKER = "EDGEEVER_PRODUCTIVITY_BRIDGE_INSTALL";

/** Protocol strings that must survive the Angular production build. */
export const REQUIRED_BUNDLE_MARKERS = [
  "edgeever:productivity:bridge-ready",
  "edgeever:productivity:task-snapshot",
  "edgeever:productivity:task-snapshot-applied",
  "EDGEEVER_NOTES_PROJECT",
  "EdgeEver \u7b14\u8bb0",
  "__edgeeverProductivityBridge",
];

export const BRIDGE_IMPORT_LINE = `import { installEdgeEverProductivityBridge } from './app/edgeever/productivity-bridge'; // ${BRIDGE_IMPORT_MARKER}`;
export const BRIDGE_CALL_LINE = `  installEdgeEverProductivityBridge(appRef.injector); // ${BRIDGE_CALL_MARKER}`;

const IMPORT_ANCHOR = "import { markBoot, reportBootTimingsOnFirstRender } from './app/core/startup/boot-timing';";
const CALL_ANCHOR = "  appInjector = appRef.injector;";

/**
 * Make the upstream `src/main.ts` install our bridge right after Angular has
 * created the application injector. Idempotent: rerunning on an already
 * patched checkout leaves exactly one import and one call.
 */
export const patchMainForBridge = (source) => {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const hasImport = source.includes(BRIDGE_IMPORT_MARKER);
  const hasCall = source.includes(BRIDGE_CALL_MARKER);
  let next = source;

  if (!hasImport) {
    const anchorIndex = next.indexOf(IMPORT_ANCHOR);
    if (anchorIndex === -1) {
      throw new Error("Super Productivity main.ts no longer matches the bridge import anchor.");
    }
    const insertAt = anchorIndex + IMPORT_ANCHOR.length;
    next = `${next.slice(0, insertAt)}${newline}${BRIDGE_IMPORT_LINE}${next.slice(insertAt)}`;
  }

  if (!hasCall) {
    const anchorIndex = next.indexOf(CALL_ANCHOR);
    if (anchorIndex === -1 || next.indexOf(CALL_ANCHOR, anchorIndex + 1) !== -1) {
      throw new Error("Super Productivity main.ts no longer has a unique bridge install anchor.");
    }
    const insertAt = anchorIndex + CALL_ANCHOR.length;
    next = `${next.slice(0, insertAt)}${newline}${BRIDGE_CALL_LINE}${next.slice(insertAt)}`;
  }

  const importCount = next.split(BRIDGE_IMPORT_MARKER).length - 1;
  const callCount = next.split(BRIDGE_CALL_MARKER).length - 1;
  if (importCount !== 1 || callCount !== 1) {
    throw new Error(`Unexpected bridge patch counts: imports=${importCount}, calls=${callCount}`);
  }
  return next;
};

/** Copy the bridge source into the upstream tree and patch main.ts. */
export const injectProductivityBridge = async (sourceDirectory) => {
  const bridgeSource = await readFile(BRIDGE_SOURCE_FILE, "utf8");
  if (!bridgeSource.includes("export const installEdgeEverProductivityBridge")) {
    throw new Error("The EdgeEver productivity bridge source is missing its installer export.");
  }
  const target = resolve(sourceDirectory, BRIDGE_SOURCE_RELATIVE);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bridgeSource, "utf8");

  const mainPath = resolve(sourceDirectory, "src/main.ts");
  const mainSource = await readFile(mainPath, "utf8");
  const patched = patchMainForBridge(mainSource);
  if (patched !== mainSource) await writeFile(mainPath, patched, "utf8");
  return {
    bridgeFile: BRIDGE_SOURCE_RELATIVE,
    bridgeVersion: BRIDGE_VERSION,
    bridgeProtocol: BRIDGE_PROTOCOL,
    bridgeSha256: createHash("sha256").update(bridgeSource).digest("hex"),
  };
};

/** Scan the built JS files for every protocol marker the host relies on. */
export const validateProductivityBundle = async (bundleDirectory) => {
  const jsFiles = (await readdir(bundleDirectory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => resolve(entry.parentPath ?? entry.path, entry.name));
  if (jsFiles.length === 0) {
    throw new Error(`No JavaScript files found in the built bundle at ${bundleDirectory}.`);
  }
  const contents = await Promise.all(jsFiles.map((file) => readFile(file, "utf8")));
  const joined = contents.join("\n");
  const missing = REQUIRED_BUNDLE_MARKERS.filter((marker) => !joined.includes(marker));
  if (missing.length > 0) {
    throw new Error(
      `The production bundle is missing the EdgeEver productivity bridge markers: ${missing.join(", ")}. ` +
        "The injected bridge was tree-shaken or the upstream build changed.",
    );
  }
  return { jsFiles: jsFiles.length, markers: REQUIRED_BUNDLE_MARKERS };
};

export const readBridgeSourceSha256 = async () =>
  createHash("sha256").update(await readFile(BRIDGE_SOURCE_FILE, "utf8")).digest("hex");

export const assertBridgeSourceExists = () => {
  if (!existsSync(BRIDGE_SOURCE_FILE)) {
    throw new Error(`Missing bridge source at ${BRIDGE_SOURCE_FILE}`);
  }
};
