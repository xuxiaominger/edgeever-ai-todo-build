import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  PRODUCTIVITY_APP_PATH,
  PRODUCTIVITY_WORKSPACE_PATH,
  isProductivityAppDocument,
  isProductivityBridgeReadyMessage,
  isProductivityBundleFrameUrl,
  resolveProductivityAppUrl,
  resolveProductivityPostTargetOrigin,
} from "./productivity-workspace.ts";

const read = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), "utf8");

describe("productivity workspace", () => {
  test("exposes the bundled Angular app under the EdgeEver origin", () => {
    expect(PRODUCTIVITY_WORKSPACE_PATH).toBe("/productivity");
    expect(PRODUCTIVITY_APP_PATH).toBe("/productivity/index.html");
    expect(resolveProductivityAppUrl("https://demo.edgeever.org/")).toBe(
      "https://demo.edgeever.org/productivity/index.html",
    );
    expect(resolveProductivityAppUrl("http://127.0.0.1:8787")).toBe(
      "http://127.0.0.1:8787/productivity/index.html",
    );
  });

  test("distinguishes the Super Productivity document from the EdgeEver SPA fallback", () => {
    expect(
      isProductivityAppDocument("<!doctype html><html><head><title>Super Productivity</title></head></html>"),
    ).toBe(true);
    expect(isProductivityAppDocument("<html><head><title>EdgeEver</title></head></html>")).toBe(false);
    expect(isProductivityAppDocument("")).toBe(false);
  });

  const bundleIndexFile = new URL("../../public/productivity/index.html", import.meta.url);
  const hasGeneratedBundle = existsSync(bundleIndexFile);
  test.skipIf(!hasGeneratedBundle)("ships the Super Productivity production bundle in the public directory", () => {
    expect(existsSync(bundleIndexFile)).toBe(true);
    const html = readFileSync(bundleIndexFile, "utf8");
    expect(isProductivityAppDocument(html)).toBe(true);
    expect(html).toContain("main-");
    expect(html).toContain("<base href=");
  });

  test("mounts the workspace behind the authenticated shell and returns to notes", () => {
    const app = read("../app/App.tsx");
    const page = read("../components/ProductivityWorkspacePage.tsx");

    expect(app).toContain('path={PRODUCTIVITY_WORKSPACE_PATH} element={<AuthenticatedWorkspace productivity />}');
    expect(app).toContain("<ProductivityWorkspacePage userId={session.user?.id ?? null} />");
    expect(page).toContain('src={PRODUCTIVITY_APP_PATH}');
    expect(page).toContain('navigate("/")');
    expect(page).toContain('t("productivity.missingTitle")');
  });

  test("links to Productivity from both expanded and collapsed notebook navigation", () => {
    const pane = read("../components/NotebookPane.tsx");
    const workspace = read("../components/WorkspaceApp.tsx");
    const hook = read("../hooks/useWorkspaceRoute.ts");

    expect(pane).toContain('label={t("productivity.navTitle")}');
    expect(pane).toContain("onOpenProductivity");
    expect(pane.match(/onOpenProductivity\?: \(\) => void;/g)?.length).toBe(1);
    expect(workspace).toContain("navigateProductivity: navigateWorkspaceProductivity");
    expect(workspace).toContain("onOpenProductivity={navigateWorkspaceProductivity}");
    expect(hook).toContain('WORKSPACE_PRODUCTIVITY_PATH = "/productivity"');
  });

  test("keeps every locale able to label the entry point", () => {
    for (const locale of ["en-US", "zh-CN", "zh-TW", "ja", "pl", "ru", "es", "de", "fr"]) {
      const catalog = read(`../../../../packages/shared/src/i18n/${locale}.ts`);
      expect(catalog).toContain("productivity: {");
      expect(catalog).toContain("navTitle:");
      expect(catalog).toContain("backToNotes:");
    }
  });
});

describe("productivity task bridge wiring", () => {
  test("the authenticated shell passes the user id to the workspace page", () => {
    expect(read("../app/App.tsx")).toContain("<ProductivityWorkspacePage userId={session.user?.id ?? null} />");
  });

  test("the page pushes note task snapshots to the iframe bridge", () => {
    const page = read("../components/ProductivityWorkspacePage.tsx");
    expect(page).toContain("PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE");
    expect(page).toContain("isProductivityBridgeReadyMessage");
    expect(read("./productivity-workspace.ts")).toContain("edgeever:productivity:bridge-ready");
    expect(page).toContain("subscribeRepositoryMutations");
    expect(page).toContain("loadProductivityTaskMemos");
    expect(page).toContain("buildProductivitySnapshotFromMemos");
    expect(page).toContain("target.postMessage(message, resolveProductivityPostTargetOrigin");
    expect(page).not.toMatch(/\btitle="/);
  });

  test("the mobile screen injects snapshots into the WebView bridge", () => {
    const screen = read("../../../mobile/src/screens/ProductivityScreen.tsx");
    expect(screen).toContain("loadMobileProductivityTaskMemos");
    expect(screen).toContain("parseMobileProductivityBridgeEvent");
    expect(screen).toContain("onMessage={handleMessage}");
  });

  test("only the exact same-protocol bridge-ready message is accepted", () => {
    expect(isProductivityBridgeReadyMessage({ type: "edgeever:productivity:bridge-ready", protocol: 1 }, 1)).toBe(true);
    expect(isProductivityBridgeReadyMessage({ type: "edgeever:productivity:bridge-ready", protocol: 2 }, 1)).toBe(false);
    expect(isProductivityBridgeReadyMessage({ type: "edgeever:productivity:task-snapshot", protocol: 1 }, 1)).toBe(false);
    expect(isProductivityBridgeReadyMessage(null, 1)).toBe(false);
    expect(resolveProductivityPostTargetOrigin("https://demo.edgever.org")).toBe("https://demo.edgever.org");
    expect(resolveProductivityPostTargetOrigin("null")).toBe("*");
    expect(resolveProductivityPostTargetOrigin("edgeever-app://app")).toBe("*");
  });
});

describe("productivity bridge message source validation", () => {
  test("accepts only the same-origin /productivity/index.html document", () => {
    expect(isProductivityBundleFrameUrl("http://127.0.0.1:5173/productivity/index.html", "http://127.0.0.1:5173")).toBe(true);
    expect(isProductivityBundleFrameUrl("https://demo.edgeever.org/productivity/index.html", "https://demo.edgeever.org")).toBe(true);
    expect(isProductivityBundleFrameUrl("https://evil.example/productivity/index.html", "https://demo.edgeever.org")).toBe(false);
    expect(isProductivityBundleFrameUrl("https://demo.edgeever.org/assets/x.html", "https://demo.edgeever.org")).toBe(false);
    expect(isProductivityBundleFrameUrl("https://demo.edgeever.org/productivity/other.html", "https://demo.edgeever.org")).toBe(false);
    expect(isProductivityBundleFrameUrl("not a url", "https://demo.edgeever.org")).toBe(false);
  });

  test("accepts the desktop edgeever-app://app scheme (opaque null origins)", () => {
    expect(isProductivityBundleFrameUrl("edgeever-app://app/productivity/index.html", "null")).toBe(true);
    expect(isProductivityBundleFrameUrl("edgeever-app://app/productivity/index.html", "edgeever-app://app")).toBe(true);
    expect(isProductivityBundleFrameUrl("edgeever-app://evil/productivity/index.html", "null")).toBe(false);
    expect(isProductivityBundleFrameUrl("edgeever-app://app/other.html", "null")).toBe(false);
    expect(isProductivityBundleFrameUrl("https://evil.example/productivity/index.html", "null")).toBe(false);
  });

  test("the page rejects messages whose event.origin is not the bundled document", () => {
    expect(read("../../src/components/ProductivityWorkspacePage.tsx")).toContain("isProductivityBundleFrameUrl(event.origin, window.location.origin)");
  });
});
