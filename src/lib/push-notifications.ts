import { getMessaging, getToken, deleteToken, isSupported, onMessage } from "firebase/messaging";
import { toast } from "sonner";
import { app, auth, firebaseConfig } from "./firebase";

const vapidKey = String(import.meta.env.VITE_FIREBASE_VAPID_KEY ?? "").trim();
let foregroundUnsubscribe: (() => void) | null = null;

export function isWebPushConfigured(): boolean {
  return Boolean(vapidKey && firebaseConfig.apiKey);
}

async function getSupportedMessaging() {
  if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) {
    throw new Error("Ce navigateur ne prend pas en charge les notifications push Texerra.");
  }
  if (!(await isSupported())) {
    throw new Error("Les notifications push ne sont pas prises en charge par ce navigateur ou cet appareil.");
  }
  if (!isWebPushConfigured()) {
    throw new Error("La clé Web Push Firebase n’est pas encore configurée pour Texerra.");
  }
  return getMessaging(app);
}

async function reportPushReceipt(receiptKey:unknown,event:"received"|"opened"):Promise<void>{
 const key=String(receiptKey??"");if(!/^[a-f0-9]{48}$/.test(key))return;
 try{await fetch("/api/notifications/push-receipt",{method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({receiptKey:key,event}),keepalive:true});}catch{/* Le suivi ne bloque pas l'interface. */}
}

export async function listenForForegroundPush(): Promise<() => void> {
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") {
    return () => undefined;
  }
  try {
    const messaging = await getSupportedMessaging();
    foregroundUnsubscribe?.();
    foregroundUnsubscribe = onMessage(messaging, (payload) => {
      const data = payload.data ?? {};
      void reportPushReceipt(data.receiptKey,"received");
      toast(data.title || "Texerra SMS", {
        description: data.body || "Une nouvelle notification est disponible.",
        action: {
          label: "Ouvrir",
          onClick: () => {
            void reportPushReceipt(data.receiptKey,"opened");
            try {
              const target = new URL(String(data.url || "/dashboard"), window.location.origin);
              if (target.origin !== window.location.origin) return;
              window.location.assign(target.pathname + target.search + target.hash);
            } catch {
              window.location.assign("/dashboard");
            }
          },
        },
      });
      window.dispatchEvent(new CustomEvent("texerra:push-received", { detail: data }));
    });
    return () => {
      foregroundUnsubscribe?.();
      foregroundUnsubscribe = null;
    };
  } catch {
    return () => undefined;
  }
}

const PUSH_SERVICE_WORKER_ACTIVATION_TIMEOUT_MS = 20000;

/**
 * Firebase PushManager.subscribe() exige un Service Worker déjà actif.
 * navigator.serviceWorker.register() peut toutefois se résoudre pendant
 * que le worker est encore en cours d'installation.
 */
function waitForActivePushServiceWorker(
  registration: ServiceWorkerRegistration
): Promise<ServiceWorkerRegistration> {
  if (registration.active?.state === "activated") {
    return Promise.resolve(registration);
  }

  return new Promise((resolve, reject) => {
    const observedWorkers = new Set<ServiceWorker>();
    let timeoutId = 0;

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      registration.removeEventListener("updatefound", checkActivation);
      observedWorkers.forEach((worker) => {
        worker.removeEventListener("statechange", checkActivation);
      });
    };

    const fail = (message: string) => {
      cleanup();
      reject(new Error(message));
    };

    const checkActivation = () => {
      if (registration.active?.state === "activated") {
        cleanup();
        resolve(registration);
        return;
      }

      const workers = [
        registration.installing,
        registration.waiting,
        registration.active,
      ];

      for (const worker of workers) {
        if (!worker) continue;

        if (worker.state === "redundant" && !registration.active) {
          fail("Le Service Worker des notifications n’a pas pu démarrer. Actualisez Texerra puis réessayez.");
          return;
        }

        if (!observedWorkers.has(worker)) {
          observedWorkers.add(worker);
          worker.addEventListener("statechange", checkActivation);
        }
      }
    };

    registration.addEventListener("updatefound", checkActivation);
    timeoutId = window.setTimeout(() => {
      fail("Le Service Worker des notifications met trop de temps à démarrer. Actualisez Texerra puis réessayez.");
    }, PUSH_SERVICE_WORKER_ACTIVATION_TIMEOUT_MS);
    checkActivation();
  });
}

async function getPushServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  const base = import.meta.env.BASE_URL || "/";
  const workerUrl = base + "push/firebase-messaging-sw.js?apiKey=" +
    encodeURIComponent(String(firebaseConfig.apiKey ?? ""));
  const registration = await navigator.serviceWorker.register(workerUrl, {
    scope: base + "push/",
  });

  return waitForActivePushServiceWorker(registration);
}

/** À appeler depuis un clic utilisateur : le navigateur exige un geste explicite pour demander la permission. */
export async function requestTexerraPush(): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error("Connectez-vous à votre compte avant d’activer les notifications.");
  if (!isWebPushConfigured()) {
    throw new Error("La clé Web Push Firebase n’est pas encore configurée pour Texerra.");
  }
  const messaging = await getSupportedMessaging();
  if (Notification.permission === "denied") {
    throw new Error("Les notifications sont bloquées dans les réglages de votre navigateur. Autorisez-les pour texerra.site, puis réessayez.");
  }
  const permission = Notification.permission === "granted"
    ? "granted"
    : await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Vous n’avez pas autorisé les notifications.");

  const registration = await getPushServiceWorkerRegistration();
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (!token) throw new Error("Firebase n’a pas pu enregistrer cet appareil pour les notifications.");

  const idToken = await user.getIdToken();
  const response = await fetch("/api/me/push-token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + idToken,
    },
    body: JSON.stringify({
      token,
      platform: /android/i.test(navigator.userAgent)
        ? "android-web"
        : /iphone|ipad|ipod/i.test(navigator.userAgent) ? "ios-web" : "web",
    }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Impossible d’enregistrer cet appareil.");
  await listenForForegroundPush();
}


/** Réenregistre silencieusement un appareil dont la permission est déjà accordée. */
export async function syncExistingTexerraPush(): Promise<void> {
  if (
    typeof window === "undefined" ||
    !auth.currentUser ||
    !("Notification" in window) ||
    Notification.permission !== "granted" ||
    !("serviceWorker" in navigator) ||
    !isWebPushConfigured()
  ) return;

  const messaging = await getSupportedMessaging();
  const registration = await getPushServiceWorkerRegistration();
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (!token) return;
  const idToken = await auth.currentUser.getIdToken();
  const response = await fetch("/api/me/push-token", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken },
    body: JSON.stringify({
      token,
      platform: /android/i.test(navigator.userAgent) ? "android-web" : /iphone|ipad|ipod/i.test(navigator.userAgent) ? "ios-web" : "web",
    }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "Impossible de synchroniser cet appareil pour les notifications.");
  }
  await listenForForegroundPush();
}
export async function disableTexerraPush(): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error("Connectez-vous à votre compte.");
  const idToken = await user.getIdToken();
  const response = await fetch("/api/me/push-token", {
    method: "DELETE",
    headers: { Authorization: "Bearer " + idToken },
  });
  if (!response.ok) throw new Error("Impossible de désactiver les notifications sur ce compte.");
  try {
    if (await isSupported()) await deleteToken(getMessaging(app));
  } catch {
    // La préférence serveur est déjà désactivée.
  }
  foregroundUnsubscribe?.();
  foregroundUnsubscribe = null;
}
