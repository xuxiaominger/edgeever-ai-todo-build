/**
 * Static location of the bundled Super Productivity app. Keep these path
 * constants import-free so the web shell, the desktop protocol handler and
 * the build verification script can all share the same contract.
 */
export const PRODUCTIVITY_WORKSPACE_PATH = "/productivity";
export const PRODUCTIVITY_APP_PATH = "/productivity/index.html";

const SUPER_PRODUCTIVITY_DOCUMENT_TITLE = /<title>\s*Super Productivity\s*<\/title>/i;

/**
 * A missing bundle falls through to the EdgeEver single-page-app shell, so a
 * 200 response is not enough: the returned document has to be the upstream
 * Angular entry document.
 */
export const isProductivityAppDocument = (html: string): boolean =>
  SUPER_PRODUCTIVITY_DOCUMENT_TITLE.test(html);

export const resolveProductivityAppUrl = (baseUrl: string): string =>
  `${baseUrl.replace(/\/+$/, "")}${PRODUCTIVITY_APP_PATH}`;

/** BroadcastChannel name used by other tabs to announce local mirror writes. */
export const PRODUCTIVITY_MIRROR_CHANNEL = "edgeever:mirror";

/**
 * Pick the strict target origin for `iframe.contentWindow.postMessage`.
 * Desktop builds serve both the shell and the bundle from `edgeever-app://app`
 * (opaque origin), where `"*"` is the only deliverable target; the bundle is
 * local static content either way.
 */
export const resolveProductivityPostTargetOrigin = (origin: string): string =>
  origin === "null" || origin === "edgeever-app://app" ? "*" : origin;

/**
 * The bundled Super Productivity app is served same-origin at /productivity/.
 * Desktop builds serve the shell and the bundle from `edgeever-app://app`
 * (both opaque `"null"` origins), so the scheme/host/path are compared as well.
 */
export const isProductivityBundleFrameUrl = (candidateUrl: string, hostOrigin: string): boolean => {
  try {
    const target = new URL(candidateUrl);
    // Desktop shells report an opaque ("null") origin for edgeever-app://app.
    const base =
      hostOrigin === "null" || hostOrigin === "edgeever-app://app"
        ? "edgeever-app://app"
        : hostOrigin;
    const expected = new URL(PRODUCTIVITY_APP_PATH, base);
    const originMatches =
      target.origin === expected.origin ||
      (expected.protocol === "edgeever-app:" && target.protocol === "edgeever-app:");
    return originMatches && target.host === expected.host && target.pathname === expected.pathname;
  } catch {
    return false;
  }
};

/**
 * Only the exact Super Productivity document counts as a ready bridge
 * announcement; anything else arriving from the iframe is ignored.
 */
export const isProductivityBridgeReadyMessage = (
  data: unknown,
  expectedProtocol: number,
): boolean => {
  if (!data || typeof data !== "object") return false;
  const record = data as { type?: unknown; protocol?: unknown };
  return record.type === "edgeever:productivity:bridge-ready" && record.protocol === expectedProtocol;
};
