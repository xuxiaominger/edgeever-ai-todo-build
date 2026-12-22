import type { MobileEdgeEverClient } from "@edgeever/client/mobile";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { ActivityIndicator, AlertTriangle, ChevronLeft, RefreshCw } from "../components/icons";
import { Pressable, Text } from "../components/LocalizedText";
import { SAFE_DOM_WEBVIEW_PROPS } from "../lib/mobile-dom";
import { getMobileCatalog, useMobileLocale } from "../lib/mobile-locale";
import { isSameProductivityOrigin, resolveMobileProductivityUrl } from "../lib/productivity-url";
import {
  EDGE_EVER_HOST_MARKER_SCRIPT,
  buildMobileProductivitySnapshot,
  createProductivityBridgeInjectScript,
  loadMobileProductivityTaskMemos,
  parseMobileProductivityBridgeEvent,
} from "../lib/productivity-task-source";

type ProductivityScreenProps = {
  baseUrl: string;
  onClose: () => void;
  /** Client used for the one-time mirror bootstrap when needed. */
  client?: MobileEdgeEverClient | null;
  /** Mobile data scope (`createMobileDataScope(baseUrl, userId)`). */
  dataScope?: string;
};

const FALLBACK_REFRESH_MS = 15_000;
const READY_RETRY_MS = 2_500;
const READY_RETRIES = 4;

/**
 * EdgeEver's mobile entry point for Super Productivity. The full upstream web
 * app runs in a WebView on the EdgeEver origin, so its task/project/time data
 * uses the same IndexedDB implementation and the same sync providers as the
 * web and desktop clients. The thin native header mirrors EdgeEver's mobile
 * chrome; everything below it is the untouched Super Productivity UI.
 *
 * Note checklist items are pushed one-way into Super Productivity's
 * "EdgeEver 笔记" project through the bridge bundled in the static app.
 */
export const ProductivityScreen = ({ baseUrl, onClose, client = null, dataScope = "" }: ProductivityScreenProps) => {
  const { resolvedLocale } = useMobileLocale();
  const copy = getMobileCatalog(resolvedLocale).productivity;
  const appUrl = useMemo(() => resolveMobileProductivityUrl(baseUrl), [baseUrl]);
  const webViewRef = useRef<WebView>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Refs keep the latest state for async reads and WebView callbacks.
  const mountedRef = useRef(true);
  const bridgeReadyRef = useRef(false);
  const lastDigestRef = useRef<string | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const queuedRef = useRef(false);
  const requestCounterRef = useRef(0);
  const pendingRequestIdRef = useRef<string | null>(null);
  const readyTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clientRef = useRef(client);
  const scopeRef = useRef(dataScope);
  clientRef.current = client;
  scopeRef.current = dataScope;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const injectMessage = useCallback((message: ReturnType<typeof buildMobileProductivitySnapshot>["message"]) => {
    const view = webViewRef.current;
    if (!view) return;
    try {
      // react-native-webview may return a promise-like on some versions.
      const result: unknown = view.injectJavaScript(createProductivityBridgeInjectScript(message));
      if (result && typeof (result as Promise<unknown>).then === "function") {
        void (result as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      // The WebView is between documents; the ready event will retry.
    }
  }, []);

  const startSync = useCallback(
    async (force: boolean): Promise<void> => {
      if (!mountedRef.current) return;
      // A forced push also runs before the bridge announced ready: the injected
      // call is a harmless no-op until the bridge exists, and it guarantees a
      // freshly loaded WebView gets its snapshot even if the ready message was
      // lost (for example when ReactNativeWebView is unavailable).
      if (!bridgeReadyRef.current && !force) return;
      const scope = scopeRef.current;
      if (!scope) return;
      try {
        const memos = await loadMobileProductivityTaskMemos(clientRef.current, scope);
        if (!mountedRef.current) return;
        const requestId = `ee-m-${reloadKey}-${++requestCounterRef.current}`;
        const built = buildMobileProductivitySnapshot(memos, requestId);
        const shouldPost = force || built.digest !== lastDigestRef.current || lastDigestRef.current === null;
        if (!shouldPost) return;
        lastDigestRef.current = built.digest;
        pendingRequestIdRef.current = requestId;
        injectMessage(built.message);
      } catch {
        // Keep the tasks already in Super Productivity untouched; the next
        // visibility change / interval / ready event retries automatically.
      }
    },
    [injectMessage, reloadKey],
  );

  const requestSync = useCallback(
    (force = false) => {
      if (inFlightRef.current) {
        queuedRef.current = true;
        return;
      }
      const run = startSync(force).finally(() => {
        inFlightRef.current = null;
        if (queuedRef.current && mountedRef.current) {
          queuedRef.current = false;
          requestSync(force);
        }
      });
      inFlightRef.current = run;
    },
    [startSync],
  );
  const requestSyncRef = useRef(requestSync);
  useEffect(() => {
    requestSyncRef.current = requestSync;
  }, [requestSync]);

  // While visible in the WebView, re-check the local mirror periodically and
  // whenever the app returns to the foreground (a sync may have delivered new
  // note tasks meanwhile).
  useEffect(() => {
    const onAppState = (next: string) => {
      if (next === "active") requestSyncRef.current(false);
    };
    const subscription = AppState.addEventListener("change", onAppState);
    const timer = setInterval(() => {
      if (AppState.currentState === "active") requestSyncRef.current(false);
    }, FALLBACK_REFRESH_MS);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, []);

  const markReadyAndSync = useCallback(() => {
    for (const timer of readyTimersRef.current) clearTimeout(timer);
    readyTimersRef.current = [];
    bridgeReadyRef.current = true;
    // A freshly loaded WebView must receive the full snapshot even if notes
    // did not change since the last document was alive.
    lastDigestRef.current = null;
    requestSyncRef.current(true);
  }, []);

  const handleMessage = useCallback(
    (event: { nativeEvent: { data: string } }) => {
      const parsed = parseMobileProductivityBridgeEvent(event.nativeEvent.data);
      if (parsed.type === "ready") {
        markReadyAndSync();
        return;
      }
      if (parsed.type === "applied") {
        if (parsed.requestId && pendingRequestIdRef.current && parsed.requestId !== pendingRequestIdRef.current) return;
        if (parsed.error) return;
        return;
      }
    },
    [markReadyAndSync],
  );

  const scheduleReadyRetries = useCallback(() => {
    for (const timer of readyTimersRef.current) clearTimeout(timer);
    readyTimersRef.current = [];
    for (let index = 1; index <= READY_RETRIES; index += 1) {
      readyTimersRef.current.push(
        setTimeout(() => {
          if (!bridgeReadyRef.current) requestSyncRef.current(true);
        }, READY_RETRY_MS * index),
      );
    }
  }, []);

  useEffect(
    () => () => {
      for (const timer of readyTimersRef.current) clearTimeout(timer);
      readyTimersRef.current = [];
    },
    [],
  );

  const reload = useCallback(() => {
    setError(null);
    setLoading(true);
    setReloadKey((value) => value + 1);
    bridgeReadyRef.current = false;
    lastDigestRef.current = null;
    pendingRequestIdRef.current = null;
  }, []);

  // Every reload mounts a new WebView document: clear readiness for it.
  useEffect(() => {
    bridgeReadyRef.current = false;
    lastDigestRef.current = null;
    pendingRequestIdRef.current = null;
  }, [reloadKey, appUrl]);

  const handleShouldStartLoad = useCallback(
    (request: { url: string }) => {
      if (isSameProductivityOrigin(request.url, appUrl)) {
        return true;
      }
      void Linking.openURL(request.url).catch(() => undefined);
      return false;
    },
    [appUrl],
  );

  return (
    <View style={styles.screen} testID="mobile-productivity-screen">
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.backToNotes}
          onPress={onClose}
          style={styles.headerButton}
        >
          <ChevronLeft color="#334155" size={22} />
        </Pressable>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>{copy.pageTitle}</Text>
          <Text style={styles.subtitle}>{copy.navTitle}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.reload}
          onPress={reload}
          style={styles.headerButton}
        >
          <RefreshCw color="#334155" size={20} />
        </Pressable>
      </View>

      <View style={styles.body}>
        {error ? (
          <View style={styles.fallback} accessibilityRole="alert">
            <AlertTriangle color="#d97706" size={28} />
            <Text style={styles.fallbackTitle}>{copy.missingTitle}</Text>
            <Text style={styles.fallbackBody}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={reload} style={styles.retryButton}>
              <Text style={styles.retryText}>{copy.retry}</Text>
            </Pressable>
          </View>
        ) : (
          <>
            {loading ? (
              <View style={styles.loadingOverlay} pointerEvents="none">
                <ActivityIndicator color="#10b981" />
                <Text style={styles.loadingText}>{copy.loading}</Text>
              </View>
            ) : null}
            <WebView
              key={reloadKey}
              ref={webViewRef}
              {...SAFE_DOM_WEBVIEW_PROPS}
              source={{ uri: appUrl }}
              injectedJavaScriptBeforeContentLoaded={EDGE_EVER_HOST_MARKER_SCRIPT}
              style={styles.webView}
              javaScriptEnabled
              domStorageEnabled
              sharedCookiesEnabled
              thirdPartyCookiesEnabled
              setSupportMultipleWindows={false}
              allowsBackForwardNavigationGestures
              originWhitelist={["*"]}
              onLoadStart={() => setLoading(true)}
              onLoadEnd={() => {
                setLoading(false);
                scheduleReadyRetries();
              }}
              onMessage={handleMessage}
              onError={(event) => {
                setLoading(false);
                setError(event.nativeEvent.description || copy.missingDescription);
              }}
              onHttpError={(event) => {
                setLoading(false);
                setError(`${event.nativeEvent.statusCode} · ${event.nativeEvent.description || copy.missingDescription}`);
              }}
              onShouldStartLoadWithRequest={handleShouldStartLoad}
            />
          </>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#ffffff",
  },
  header: {
    alignItems: "center",
    borderBottomColor: "#e2e8f0",
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  headerButton: {
    alignItems: "center",
    borderRadius: 10,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: "#0f172a",
    fontSize: 15,
    fontWeight: "600",
  },
  subtitle: {
    color: "#64748b",
    fontSize: 11,
    marginTop: 1,
  },
  body: {
    flex: 1,
  },
  webView: {
    backgroundColor: "#ffffff",
    flex: 1,
  },
  loadingOverlay: {
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.92)",
    gap: 8,
    inset: 0,
    justifyContent: "center",
    position: "absolute",
    zIndex: 2,
  },
  loadingText: {
    color: "#475569",
    fontSize: 13,
  },
  fallback: {
    alignItems: "center",
    flex: 1,
    gap: 10,
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  fallbackTitle: {
    color: "#0f172a",
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  fallbackBody: {
    color: "#64748b",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  retryButton: {
    backgroundColor: "#10b981",
    borderRadius: 10,
    marginTop: 4,
    paddingHorizontal: 18,
    paddingVertical: 9,
  },
  retryText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
  },
});
