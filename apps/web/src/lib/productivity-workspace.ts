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
