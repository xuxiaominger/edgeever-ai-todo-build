import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  PRODUCTIVITY_APP_PATH,
  PRODUCTIVITY_WORKSPACE_PATH,
  isProductivityAppDocument,
  resolveProductivityAppUrl,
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
    expect(app).toContain("<ProductivityWorkspacePage />");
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
