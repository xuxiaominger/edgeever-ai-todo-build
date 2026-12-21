import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  PRODUCTIVITY_APP_PATH,
  isProductivityAppDocument,
} from "@/lib/productivity-workspace";

/**
 * The Super Productivity bundle is a self-contained static app served from
 * /productivity/. It owns its own hash routes, persistence (IndexedDB) and
 * service worker, exactly as it does upstream. EdgeEver only provides the
 * authenticated shell and the navigation affordance around it.
 */
const LOAD_CHECK_TIMEOUT_MS = 15_000;

type AssetState = "checking" | "available" | "missing";

export const ProductivityWorkspacePage = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [assetState, setAssetState] = useState<AssetState>("checking");
  const [frameLoaded, setFrameLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), LOAD_CHECK_TIMEOUT_MS);
    setAssetState("checking");
    setFrameLoaded(false);

    void fetch(PRODUCTIVITY_APP_PATH, { credentials: "same-origin", signal: controller.signal })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
      .then((html) => {
        if (cancelled) return;
        setAssetState(isProductivityAppDocument(html) ? "available" : "missing");
      })
      .catch(() => {
        if (cancelled) return;
        setAssetState("missing");
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [attempt]);

  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  const backToNotes = useCallback(() => navigate("/"), [navigate]);

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col bg-slate-100" data-productivity-workspace>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-slate-200 bg-card px-2 sm:px-3">
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2 text-xs text-slate-700"
          onClick={backToNotes}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {t("productivity.backToNotes")}
        </Button>
        <div className="mx-auto flex min-w-0 items-center gap-2 text-xs text-slate-500">
          <span className="truncate font-medium text-slate-700">{t("productivity.pageTitle")}</span>
          <span className="hidden rounded-full border border-slate-200 px-2 py-0.5 text-[10px] uppercase tracking-wide sm:inline">
            EdgeEver
          </span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-slate-600"
          aria-label={t("productivity.reload")}
          onClick={reload}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </Button>
      </header>

      <div className="relative min-h-0 flex-1">
        {assetState === "available" ? (
          <>
            {!frameLoaded && (
              <div
                className="absolute inset-0 z-10 flex items-center justify-center bg-slate-50 text-slate-600"
                role="status"
                aria-live="polite"
              >
                <div className="flex flex-col items-center gap-2 text-sm">
                  <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-hidden="true" />
                  <span>{t("productivity.loading")}</span>
                </div>
              </div>
            )}
            <iframe
              key={attempt}
              ref={iframeRef}
              title={t("productivity.pageTitle")}
              src={PRODUCTIVITY_APP_PATH}
              onLoad={() => setFrameLoaded(true)}
              className="h-full w-full border-0"
              allow="clipboard-read; clipboard-write; fullscreen; notifications; microphone; camera; autoplay; geolocation"
              allowFullScreen
            />
          </>
        ) : assetState === "checking" ? (
          <div
            className="flex h-full items-center justify-center text-slate-600"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center gap-2 text-sm">
              <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-hidden="true" />
              <span>{t("productivity.loading")}</span>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-4" role="alert">
            <section className="w-full max-w-md rounded-xl border border-slate-200 bg-card p-6 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <TriangleAlert className="h-4 w-4 text-amber-600" aria-hidden="true" />
                {t("productivity.missingTitle")}
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {t("productivity.missingDescription")}
              </p>
              <Button className="mt-4" size="sm" variant="outline" onClick={reload}>
                {t("productivity.retry")}
              </Button>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
