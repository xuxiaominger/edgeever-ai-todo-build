import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

// The Super Productivity bundle is generated from a separate upstream checkout
// (scripts/build-productivity-bundle.mjs). Cloudflare's build only has this
// repository, so download the pinned static bundle from the release asset.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = join(root, "apps", "web", "public");
const target = join(publicDir, "productivity");
const defaultUrl = "https://github.com/xuxiaominger/edgeever-ai-todo-build/releases/download/v2.57.0-local-todo.1/EdgeEver-2.57.0-productivity-bundle.zip";
const url = process.env.EDGE_EVER_PRODUCTIVITY_BUNDLE_URL?.trim() || defaultUrl;

if (existsSync(join(target, "index.html")) && existsSync(join(target, "EDGEEVER-BUNDLE.json"))) {
  console.log("Using the existing Super Productivity bundle.");
} else {
  console.log(`Downloading the Super Productivity bundle from ${url}`);
  let archive = null;
  const errors = [];
  for (let attempt = 1; attempt <= 4 && !archive; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: "follow",
        headers: { "user-agent": "EdgeEver productivity bundle fetcher" },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      archive = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
    }
  }
  if (!archive) {
    try {
      const temporary = join(tmpdir(), `edgeever-productivity-${process.pid}.zip`);
      execFileSync("curl", ["--http1.1", "-fsSL", "--retry", "5", "--retry-all-errors", "--retry-delay", "3", "--connect-timeout", "30", "--max-time", "300", "-o", temporary, url], { stdio: "ignore" });
      const { readFileSync } = await import("node:fs");
      archive = new Uint8Array(readFileSync(temporary));
      rmSync(temporary, { force: true });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!archive) throw new Error(`Could not download the Super Productivity bundle: ${errors.join(" | ")}`);
  rmSync(target, { recursive: true, force: true });
  const files = unzipSync(archive);
  let count = 0;
  for (const [name, data] of Object.entries(files)) {
    const normalized = name.replaceAll("\\", "/");
    if (!normalized.startsWith("productivity/") || normalized.split("/").includes("..")) continue;
    const destination = resolve(publicDir, normalized);
    if (!destination.startsWith(publicDir + sep)) throw new Error(`Refusing to extract ${name}`);
    if (normalized.endsWith("/")) continue;
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, data);
    count += 1;
  }
  if (!count || !existsSync(join(target, "index.html"))) {
    throw new Error("Super Productivity bundle archive does not contain productivity/index.html");
  }
  console.log(`Installed the Super Productivity bundle (${count} files).`);
}
