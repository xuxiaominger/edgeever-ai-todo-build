import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  BRIDGE_CALL_MARKER,
  BRIDGE_IMPORT_MARKER,
  REQUIRED_BUNDLE_MARKERS,
  injectProductivityBridge,
  patchMainForBridge,
  validateProductivityBundle,
} from "./build-productivity-bridge.mjs";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIN_SOURCE = [
  "import { bootstrapApplication } from '@angular/platform-browser';",
  "import { markBoot, reportBootTimingsOnFirstRender } from './app/core/startup/boot-timing';",
  "",
  "bootstrapApplication(AppComponent, {}).then((appRef) => {",
  "  markBoot('bootstrapped');",
  "  appInjector = appRef.injector;",
  "  // rest",
  "});",
  "",
].join("\n");

let tempDirs = [];
afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
  tempDirs = [];
});

describe("Super Productivity bridge build injection", () => {
  test("patches main.ts once and is idempotent", () => {
    const once = patchMainForBridge(MAIN_SOURCE);
    expect(once.split(BRIDGE_IMPORT_MARKER).length - 1).toBe(1);
    expect(once.split(BRIDGE_CALL_MARKER).length - 1).toBe(1);
    expect(once).toContain("installEdgeEverProductivityBridge(appRef.injector);");
    expect(once).toContain("import { installEdgeEverProductivityBridge } from './app/edgeever/productivity-bridge';");
    const importIndex = once.indexOf("import { installEdgeEverProductivityBridge }");
    expect(importIndex).toBeGreaterThan(-1);
    expect(importIndex).toBeGreaterThan(once.indexOf("boot-timing';"));
    expect(importIndex).toBeLessThan(once.indexOf("bootstrapApplication(AppComponent"));
    const callIndex = once.indexOf("installEdgeEverProductivityBridge(appRef.injector);");
    expect(callIndex).toBeGreaterThan(once.indexOf("appInjector = appRef.injector;"));
    expect(callIndex).toBeLessThan(once.indexOf("});", callIndex));
    expect(patchMainForBridge(once)).toBe(once);
  });

  test("handles CRLF sources and fails loudly when upstream anchors change", () => {
    const crlf = MAIN_SOURCE.replace(/\n/g, "\r\n");
    const patched = patchMainForBridge(crlf);
    expect(patched.split(BRIDGE_IMPORT_MARKER).length - 1).toBe(1);
    expect(patched.split(BRIDGE_CALL_MARKER).length - 1).toBe(1);
    expect(() => patchMainForBridge("no anchors here")).toThrow(/import anchor/);
    expect(() => patchMainForBridge(MAIN_SOURCE.replace("  appInjector = appRef.injector;", ""))).toThrow(/install anchor/);
    // Ambiguous anchors are rejected rather than patching the wrong place.
    expect(() => patchMainForBridge(MAIN_SOURCE.replace("  // rest", "  appInjector = appRef.injector;"))).toThrow(/unique/);
  });

  test("injects the bridge source into a checkout and validates built bundles", async () => {
    const dir = await mkdtemp(join(tmpdir(), "edgeever-bridge-test-"));
    tempDirs.push(dir);
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src/main.ts"), MAIN_SOURCE);
    const info = await injectProductivityBridge(dir);
    expect(info).toMatchObject({ bridgeFile: "src/app/edgeever/productivity-bridge.ts", bridgeVersion: 1, bridgeProtocol: 1 });
    expect(info.bridgeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(join(dir, "src/app/edgeever/productivity-bridge.ts"), "utf8"))
      .toBe(readFileSync(new URL("./productivity-bridge.ts", import.meta.url), "utf8"));
    // Re-injection is a no-op for main.ts.
    const second = await injectProductivityBridge(dir);
    expect(second.bridgeSha256).toBe(info.bridgeSha256);
    const main = await readFile(join(dir, "src/main.ts"), "utf8");
    expect(main.split(BRIDGE_CALL_MARKER).length - 1).toBe(1);

    // Bundle validation: all markers in a JS file passes; missing markers fail.
    const bundle = join(dir, "dist");
    await mkdir(bundle, { recursive: true });
    await writeFile(join(bundle, "main.js"), JSON.stringify(REQUIRED_BUNDLE_MARKERS));
    expect((await validateProductivityBundle(bundle)).jsFiles).toBe(1);
    await writeFile(join(bundle, "main.js"), "const x = 1;");
    await expect(validateProductivityBundle(bundle)).rejects.toThrow(/missing the EdgeEver productivity bridge markers/);
    const empty = join(dir, "empty");
    await mkdir(empty, { recursive: true });
    await expect(validateProductivityBundle(empty)).rejects.toThrow(/No JavaScript files/);
  });

  test("the bundle builder injects before building and records bridge metadata", () => {
    const script = readFileSync(new URL("../build-productivity-bundle.mjs", import.meta.url), "utf8");
    expect(script.indexOf("await injectProductivityBridge(sourceDirectory)")).toBeGreaterThan(-1);
    expect(script.indexOf("await injectProductivityBridge(sourceDirectory)")).toBeLessThan(script.indexOf('"buildFrontend:prodWeb"'));
    expect(script).toContain("await validateProductivityBundle(builtDirectory)");
    expect(script).toContain("edgeeverBridge:");
    expect(script).toContain("protocol: BRIDGE_PROTOCOL");
  });
});

describe("injected bridge source contract", () => {
  const bridge = readFileSync(new URL("./productivity-bridge.ts", import.meta.url), "utf8");
  test("uses the shared protocol strings and project id", () => {
    for (const marker of REQUIRED_BUNDLE_MARKERS) expect(bridge).toContain(marker.replace("__edgeeverProductivityBridge", ""));
    expect(bridge).toContain("EDGEEVER_NOTES_PROJECT");
    expect(bridge).toContain("'edgeever:productivity:bridge-ready'");
    expect(bridge).toContain("'edgeever:productivity:task-snapshot'");
    expect(bridge).toContain("'edgeever:productivity:task-snapshot-applied'");
  });
  test("only accepts snapshots from the parent window or its own validated receiver", () => {
    expect(bridge).toContain("if (event.source !== window.parent) return;");
    expect(bridge).toContain("__edgeeverProductivityHost");
    expect(bridge).toContain("if (!embedded && !reactNativeWebView && !edgeEverHost) return;");
    expect(bridge).not.toContain("eval(");
  });
});
