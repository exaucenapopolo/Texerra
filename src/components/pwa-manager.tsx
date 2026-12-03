
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Download, RefreshCw, Smartphone, X, BellRing } from "lucide-react";
import { useAuth } from "../lib/auth-context";
import { isWebPushConfigured, listenForForegroundPush, requestTexerraPush, syncExistingTexerraPush } from "../lib/push-notifications";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const DISMISS_KEY = "texerra:pwa-prompt-dismissed";
const PUSH_DISMISS_KEY = "texerra:push-prompt-dismissed";

function wasDismissed() {
  try { return window.localStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
}

function wasPushDismissed() {
  try {
    const dismissedAt = Number(window.localStorage.getItem(PUSH_DISMISS_KEY) || 0);
    return dismissedAt > 0 && Date.now() - dismissedAt < 7 * 24 * 60 * 60 * 1000;
  } catch { return false; }
}

export default function PwaManager() {
  const { user } = useAuth();
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [showInstall, setShowInstall] = useState(false);
  const [installDetectionComplete, setInstallDetectionComplete] = useState(false);
  const [installStepCompleted, setInstallStepCompleted] = useState(false);
  const [pushPromptPending, setPushPromptPending] = useState(false);
  const [showUpdate, setShowUpdate] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [iosHelpOpen, setIosHelpOpen] = useState(false);
  const [showPushPrompt, setShowPushPrompt] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState("");
  const waitingWorker = useRef<ServiceWorker | null>(null);
  const reloadAfterUpdate = useRef(false);
  const installOfferDetected = useRef(false);

  useEffect(() => {
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);

    const iosDevice =
      /iphone|ipad|ipod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

    if (standalone) {
      setInstallDetectionComplete(true);
      setInstallStepCompleted(true);
    } else if (iosDevice) {
      setIsIos(true);
      setInstallDetectionComplete(true);
      if (!wasDismissed()) setShowInstall(true);
      else setInstallStepCompleted(true);
    }

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      if (standalone) return;
      installOfferDetected.current = true;
      setInstallDetectionComplete(true);
      if (wasDismissed()) {
        setInstallStepCompleted(true);
        return;
      }
      setInstallStepCompleted(false);
      setShowPushPrompt(false);
      setInstallPrompt(event as InstallPromptEvent);
      setShowInstall(true);
    };

    const onAppInstalled = () => {
      setShowInstall(false);
      setInstallPrompt(null);
      setInstallStepCompleted(true);
    };

    // Certains navigateurs ne déclenchent pas beforeinstallprompt :
    // dans ce cas, on passe directement à l'étape notifications après détection.
    const installDetectionTimer = window.setTimeout(() => {
      if (!installOfferDetected.current && !iosDevice && !standalone) {
        setInstallDetectionComplete(true);
        setInstallStepCompleted(true);
      }
    }, 1800);

    const onControllerChange = () => {
      if (reloadAfterUpdate.current) window.location.reload();
    };

    let hubspotContainer: HTMLElement | null = null;
    let hubspotStyleObserver: MutationObserver | null = null;

    const applyHubspotPosition = () => {
      const container = document.getElementById("hubspot-messages-iframe-container");
      if (!container) return;

      if (container !== hubspotContainer) {
        hubspotStyleObserver?.disconnect();
        hubspotContainer = container;
        hubspotStyleObserver = new MutationObserver(applyHubspotPosition);
        hubspotStyleObserver.observe(container, {
          attributes: true,
          attributeFilter: ["style"],
        });
      }

      const mobile = window.matchMedia("(max-width: 1023px)").matches;
      const desiredBottom = mobile
        ? "calc(5.1rem + env(safe-area-inset-bottom))"
        : "6rem";
      const desiredRight = mobile ? "14px" : "24px";
      const bottomPriority = "important";
      const rightPriority = "important";

      if (
        container.style.getPropertyValue("bottom") !== desiredBottom ||
        container.style.getPropertyPriority("bottom") !== bottomPriority
      ) {
        if (desiredBottom) container.style.setProperty("bottom", desiredBottom, bottomPriority);
        else container.style.removeProperty("bottom");
      }

      if (
        container.style.getPropertyValue("right") !== desiredRight ||
        container.style.getPropertyPriority("right") !== rightPriority
      ) {
        if (desiredRight) container.style.setProperty("right", desiredRight, rightPriority);
        else container.style.removeProperty("right");
      }

      container.classList.add("texerra-hubspot-offset");
    };

    const hubspotDomObserver = new MutationObserver(applyHubspotPosition);
    if (document.body) {
      hubspotDomObserver.observe(document.body, { childList: true, subtree: true });
    }
    applyHubspotPosition();
    window.addEventListener("resize", applyHubspotPosition);

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt as EventListener);
    window.addEventListener("appinstalled", onAppInstalled);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

      navigator.serviceWorker.register(import.meta.env.BASE_URL + "sw.js", {
        scope: import.meta.env.BASE_URL,
      }).then((registration) => {
        const revealUpdate = () => {
          if (registration.waiting && navigator.serviceWorker.controller) {
            waitingWorker.current = registration.waiting;
            setShowUpdate(true);
          }
        };

        revealUpdate();
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              revealUpdate();
            }
          });
        });

        registration.update().catch(() => undefined);
      }).catch(() => undefined);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt as EventListener);
      window.removeEventListener("appinstalled", onAppInstalled);
      window.removeEventListener("resize", applyHubspotPosition);
      window.clearTimeout(installDetectionTimer);
      hubspotDomObserver.disconnect();
      hubspotStyleObserver?.disconnect();
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let stopForeground: (() => void) | undefined;
    if (!user) {
      setShowPushPrompt(false);
      setPushPromptPending(false);
      return;
    }
    const initialise = async () => {
      try {
        stopForeground = await listenForForegroundPush();
        if (cancelled || !("Notification" in window)) return;
        if (Notification.permission === "denied") {
          setPushPromptPending(false);
          return;
        }
        if (Notification.permission === "granted") {
          setPushPromptPending(false);
          await syncExistingTexerraPush().catch((error) => console.warn("[PWA] Push device sync skipped:", error));
          return;
        }
        if (!cancelled && !wasPushDismissed()) setPushPromptPending(true);
      } catch {
        // Le profil reste disponible pour gérer les préférences de notifications.
      }
    };
    initialise();
    return () => { cancelled = true; stopForeground?.(); };
  }, [user]);

  useEffect(() => {
    if (!user || !pushPromptPending || !installDetectionComplete || !installStepCompleted || showInstall) return;
    if ("Notification" in window && Notification.permission === "default" && !wasPushDismissed()) {
      setShowPushPrompt(true);
    }
  }, [user, pushPromptPending, installDetectionComplete, installStepCompleted, showInstall]);

  const completeInstallStep = () => {
    setShowInstall(false);
    setInstallStepCompleted(true);
  };

  const installApp = async () => {
    if (isIos) {
      setIosHelpOpen(true);
      return;
    }

    if (!installPrompt) {
      completeInstallStep();
      return;
    }
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      // L'étape suivante est proposée après la fermeture de la boîte native.
      if (choice.outcome === "accepted" || choice.outcome === "dismissed") {
        completeInstallStep();
      }
    } catch {
      // Même si le navigateur ferme son dialogue avec une erreur, on garde un parcours accessible.
      completeInstallStep();
    } finally {
      setInstallPrompt(null);
    }
  };

  const dismissInstall = () => {
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // Le stockage local peut être indisponible en navigation privée.
    }
    completeInstallStep();
  };

  const dismissPushPrompt = () => {
    try { window.localStorage.setItem(PUSH_DISMISS_KEY, String(Date.now())); } catch { /* optional storage */ }
    setShowPushPrompt(false);
    setPushPromptPending(false);
  };

  const activatePush = async () => {
    setPushBusy(true);
    setPushError("");
    try {
      await requestTexerraPush();
      setShowPushPrompt(false);
      setPushPromptPending(false);
      try { window.localStorage.removeItem(PUSH_DISMISS_KEY); } catch { /* optional storage */ }
    } catch (error) {
      setPushError(error instanceof Error ? error.message : "Impossible d’activer les notifications.");
    } finally {
      setPushBusy(false);
    }
  };

  const updateApp = () => {
    if (!waitingWorker.current) return;
    reloadAfterUpdate.current = true;
    waitingWorker.current.postMessage({ type: "SKIP_WAITING" });
    setShowUpdate(false);
  };

  return (
    <AnimatePresence initial={false}>
      {showUpdate && (
        <motion.div
          key="texerra-update"
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.98 }}
          transition={{ duration: 0.2 }}
          className="app-pwa-prompt"
          role="status"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#fff0e6] text-[#b9562d]">
              <RefreshCw className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-extrabold text-[#29231f]">Mise à jour disponible</p>
              <p className="mt-0.5 text-xs leading-relaxed text-[#84796f]">Une nouvelle version de Texerra est prête.</p>
            </div>
          </div>
          <div className="mt-3 flex items-center justify-end">
            <button type="button" onClick={updateApp} className="inline-flex items-center gap-2 rounded-xl bg-[#c55a34] px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-[#aa4828]">
              Actualiser <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </motion.div>
      )}

      {!showUpdate && showInstall && (
        <motion.div
          key="texerra-install"
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.98 }}
          transition={{ duration: 0.2 }}
          className="app-pwa-prompt"
          role="dialog"
          aria-label="Installer Texerra"
        >
          {showInstall && (
            <div className="flex min-w-0 items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#fff0e6] text-[#b9562d]">
                <Smartphone className="h-5 w-5" />
              </span>
              <div className="min-w-0 flex-1 pr-1">
                <p className="text-sm font-extrabold text-[#29231f]">Texerra, comme une vraie application</p>
                <p className="mt-0.5 text-xs leading-relaxed text-[#84796f]">
                  {isIos ? "Sur iPhone ou iPad, ouvrez le menu Partager puis choisissez « Sur l’écran d’accueil »." : "Installez Texerra sur votre appareil pour retrouver votre espace depuis l’écran d’accueil."}
                </p>
                {isIos && iosHelpOpen && (
                  <>
                    <p className="mt-2 rounded-lg bg-[#faf4ee] p-2 text-[11px] leading-relaxed text-[#75685e]">
                      1. Touchez l’icône Partager dans Safari. 2. Faites défiler les options. 3. Sélectionnez « Sur l’écran d’accueil », puis confirmez.
                    </p>
                    <button
                      type="button"
                      onClick={completeInstallStep}
                      className="mt-2 text-xs font-bold text-[#b9562d] underline underline-offset-2"
                    >
                      Continuer vers les notifications
                    </button>
                  </>
                )}
              </div>
              <button type="button" onClick={dismissInstall} aria-label="Fermer" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[#9a9187] transition-colors hover:bg-[#f4eee8] hover:text-[#51473f]">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button type="button" onClick={dismissInstall} className="px-2 py-2 text-xs font-semibold text-[#94877b]">Plus tard</button>
            {!isIos || !iosHelpOpen ? (
              <button type="button" onClick={installApp} className="inline-flex items-center gap-2 rounded-xl bg-[#c55a34] px-4 py-2.5 text-xs font-bold text-white">
                {isIos ? "Comment installer" : "Installer l’application"} <Download className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </motion.div>
      )}

      {!showUpdate && !showInstall && showPushPrompt && (
        <motion.div
          key="texerra-push"
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 10, scale: 0.98 }}
          transition={{ duration: 0.2 }}
          className="app-pwa-prompt"
          role="dialog"
          aria-label="Autoriser les notifications Texerra"
        >
          <div className="flex items-center gap-2 text-sm font-extrabold text-[#29231f]">
            <BellRing className="h-4 w-4 text-[#b9562d]" />
            Recevez vos codes directement
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[#75685e]">
            Activez les notifications pour être averti dès qu’un code SMS est disponible, même lorsque Texerra n’est pas au premier plan.
          </p>
          {pushError && <p className="mt-2 text-[11px] leading-relaxed text-red-700">{pushError}</p>}
          {!isWebPushConfigured() && <p className="mt-2 text-[11px] leading-relaxed text-amber-800">La configuration Web Push de Texerra doit être finalisée avant l’activation.</p>}
          <div className="mt-3 flex items-center justify-between gap-3">
            <button type="button" onClick={dismissPushPrompt} className="px-2 py-2 text-xs font-semibold text-[#94877b]">Plus tard</button>
            <button type="button" onClick={activatePush} disabled={pushBusy || !isWebPushConfigured()} className="inline-flex items-center gap-2 rounded-xl bg-[#c55a34] px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">
              {pushBusy ? "Activation…" : "Autoriser les notifications"} <BellRing className="h-3.5 w-3.5" />
            </button>
          </div>
        </motion.div>
      )}

    </AnimatePresence>
  );
}
