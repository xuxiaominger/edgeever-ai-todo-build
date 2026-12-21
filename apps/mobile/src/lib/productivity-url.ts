/**
 * The Super Productivity production bundle is served as a static sub-app of
 * the EdgeEver web origin. The mobile client already knows that origin as the
 * session base URL, so the embedded WebView reuses the same bundle as the web
 * and desktop clients instead of maintaining a separate mobile port.
 */
export const MOBILE_PRODUCTIVITY_PATH = "/productivity/index.html";

export const resolveMobileProductivityUrl = (baseUrl: string): string => {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed ? `${trimmed}${MOBILE_PRODUCTIVITY_PATH}` : MOBILE_PRODUCTIVITY_PATH;
};

/**
 * Keep same-origin navigation (including the Super Productivity hash routes)
 * inside the WebView and hand any other destination to the system browser.
 */
export const isSameProductivityOrigin = (candidateUrl: string, appUrl: string): boolean => {
  if (candidateUrl === "about:blank" || candidateUrl.startsWith("data:")) return true;
  try {
    return new URL(candidateUrl).origin === new URL(appUrl).origin;
  } catch {
    return false;
  }
};
