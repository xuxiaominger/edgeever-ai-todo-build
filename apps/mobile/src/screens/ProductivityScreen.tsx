import { useCallback, useMemo, useRef, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { ActivityIndicator, AlertTriangle, ChevronLeft, RefreshCw } from "../components/icons";
import { Pressable, Text } from "../components/LocalizedText";
import { SAFE_DOM_WEBVIEW_PROPS } from "../lib/mobile-dom";
import { getMobileCatalog, useMobileLocale } from "../lib/mobile-locale";
import { isSameProductivityOrigin, resolveMobileProductivityUrl } from "../lib/productivity-url";

type ProductivityScreenProps = {
  baseUrl: string;
  onClose: () => void;
};

/**
 * EdgeEver's mobile entry point for Super Productivity. The full upstream web
 * app runs in a WebView on the EdgeEver origin, so its task/project/time data
 * uses the same IndexedDB implementation and the same sync providers as the
 * web and desktop clients. The thin native header mirrors EdgeEver's mobile
 * chrome; everything below it is the untouched Super Productivity UI.
 */
export const ProductivityScreen = ({ baseUrl, onClose }: ProductivityScreenProps) => {
  const { resolvedLocale } = useMobileLocale();
  const copy = getMobileCatalog(resolvedLocale).productivity;
  const appUrl = useMemo(() => resolveMobileProductivityUrl(baseUrl), [baseUrl]);
  const webViewRef = useRef<WebView>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(() => {
    setError(null);
    setLoading(true);
    setReloadKey((value) => value + 1);
  }, []);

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
              style={styles.webView}
              javaScriptEnabled
              domStorageEnabled
              sharedCookiesEnabled
              thirdPartyCookiesEnabled
              setSupportMultipleWindows={false}
              allowsBackForwardNavigationGestures
              originWhitelist={["*"]}
              onLoadStart={() => setLoading(true)}
              onLoadEnd={() => setLoading(false)}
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
