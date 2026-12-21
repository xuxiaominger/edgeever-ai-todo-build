import { describe, expect, test } from "bun:test";
import {
  MOBILE_PRODUCTIVITY_PATH,
  isSameProductivityOrigin,
  resolveMobileProductivityUrl,
} from "./productivity-url.ts";

describe("mobile productivity URL", () => {
  test("reuses the EdgeEver origin and its static productivity bundle", () => {
    expect(MOBILE_PRODUCTIVITY_PATH).toBe("/productivity/index.html");
    expect(resolveMobileProductivityUrl("https://demo.edgeever.org/")).toBe(
      "https://demo.edgeever.org/productivity/index.html",
    );
    expect(resolveMobileProductivityUrl("http://192.168.1.20:8787")).toBe(
      "http://192.168.1.20:8787/productivity/index.html",
    );
  });

  test("keeps hash routes inside the WebView and sends other sites outward", () => {
    const appUrl = "https://demo.edgeever.org/productivity/index.html";
    expect(isSameProductivityOrigin("https://demo.edgeever.org/productivity/index.html#/tag/TODAY/tasks", appUrl)).toBe(true);
    expect(isSameProductivityOrigin("https://example.com/oauth/authorize", appUrl)).toBe(false);
    expect(isSameProductivityOrigin("about:blank", appUrl)).toBe(true);
    expect(isSameProductivityOrigin("not a url", appUrl)).toBe(false);
  });
});
