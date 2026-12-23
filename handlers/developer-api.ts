import { Router, type Request, type Response, type NextFunction } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { firestoreDb } from "../lib/firebase-admin.js";
import { requireAuth } from "../lib/requireAuth.js";
import { getCachedPrices, sellingPrice, grizzlyIdFromIso } from "../lib/priceCache.js";
import {
  GRIZZLY_COUNTRIES,
  buyNumber,
  checkOrder,
  cancelOrder,
  finishOrder,
  getServiceList,
} from "../lib/grizzlysms.js";
import { getEnabledServices, getServiceMeta, resolveServiceMeta } from "../lib/serviceRegistry.js";
import { serviceIconUrl, serviceIconSources } from "../lib/service-branding.js";
import { getServiceCountryPerformance, publicPerformance } from "../lib/order-performance.js";
import { getActivationTiming } from "../lib/activation-timing.js";
import {
  DEVELOPER_WEBHOOK_EVENTS,
  encryptWebhookSecret,
  validateDeveloperWebhookUrl,
  type DeveloperWebhookEvent,
  dispatchDeveloperWebhook,
} from "../lib/developer-webhooks.js";
import { atomicRefundOrder, providerRefundDocumentId, type ProviderCancellationProof } from "./orders.js";
import { getOrderCancellationRemainingMs } from "../lib/order-cancellation.js";
import { createCommissionForOrder } from "../lib/affiliate-commission.js";

const API_KEY_PREFIX = "tx_live_";
const API_RATE_LIMIT_PER_MINUTE = 120;
const USD_TO_EUR = 0.92;
const MARGIN_RATIO = 3;
const developerRouter = Router();
const apiV1Router = Router();

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function apiError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ ok: false, error: { code, message } });
}

async function getCurrentServiceMetadata() {
  try {
    const remote = await getServiceList();
    const resolved = remote.map((item) => resolveServiceMeta(item.code, item.name)).filter((item): item is NonNullable<typeof item> => Boolean(item));
    return resolved.length ? resolved : getEnabledServices();
  } catch (error) {
    console.error("[developer-api] service list unavailable; using the verified local catalogue:", error);
    return getEnabledServices();
  }
}

function getApiKeyFromRequest(req: Request): string {
  const authorization = String(req.headers.authorization ?? "");
  const bearer = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  const alternate = String(req.headers["x-texerra-key"] ?? "").trim();
  return bearer || alternate;
}

async function requireApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
  const secret = getApiKeyFromRequest(req);
  if (!secret.startsWith(API_KEY_PREFIX) || secret.length < 40 || secret.length > 100) {
    apiError(res, 401, "invalid_api_key", "Clé API absente ou invalide.");
    return;
  }

  const keyHash = sha256(secret);
  const keyRef = firestoreDb.collection("api_keys").doc(keyHash);
  try {
    let ownerId = "";
    let usageSnapshot: { totalRequests: number; requestsToday: number; requestsThisMinute: number; minuteResetsAt: string } | null = null;
    await firestoreDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(keyRef);
      if (!snapshot.exists) throw new Error("invalid_api_key");
      const keyData = snapshot.data() ?? {};
      if (keyData.revokedAt || !keyData.userId) throw new Error("invalid_api_key");

      const currentWindow = Math.floor(Date.now() / 60_000);
      const previousWindow = Number(keyData.rateWindow ?? 0);
      const previousCount = previousWindow === currentWindow ? Number(keyData.rateCount ?? 0) : 0;
      if (previousCount >= API_RATE_LIMIT_PER_MINUTE) throw new Error("api_rate_limit");

      ownerId = String(keyData.userId);
      const nowIso = new Date().toISOString();
      const usageDate = nowIso.slice(0, 10);
      const usageDayCount = String(keyData.usageDate ?? "") === usageDate ? Number(keyData.usageDayCount ?? 0) + 1 : 1;
      usageSnapshot = {
        totalRequests: Number(keyData.totalRequests ?? 0) + 1,
        requestsToday: usageDayCount,
        requestsThisMinute: previousCount + 1,
        minuteResetsAt: new Date((currentWindow + 1) * 60_000).toISOString(),
      };
      transaction.update(keyRef, {
        lastUsedAt: nowIso,
        rateWindow: currentWindow,
        rateCount: previousCount + 1,
        totalRequests: FieldValue.increment(1),
        usageDate,
        usageDayCount,
      });
    });

    (req as any).userId = ownerId;
    (req as any).apiKeyId = keyHash;
    (req as any).apiUsage = usageSnapshot;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-RateLimit-Limit", String(API_RATE_LIMIT_PER_MINUTE));
    next();
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "api_rate_limit") {
      res.setHeader("Retry-After", "60");
      apiError(res, 429, "rate_limit_exceeded", "Limite de 120 requêtes par minute atteinte. Réessayez dans une minute.");
      return;
    }
    if (code === "invalid_api_key") {
      apiError(res, 401, "invalid_api_key", "Clé API invalide ou révoquée.");
      return;
    }
    console.error("[developer-api] key validation failed:", error);
    apiError(res, 503, "authentication_unavailable", "Authentification temporairement indisponible.");
  }
}

/* Gestion des clés : les secrets ne sont jamais stockés en clair. */
developerRouter.get("/key", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const userSnapshot = await firestoreDb.collection("users").doc(userId).get();
    const keyHash = String(userSnapshot.data()?.apiKeyHash ?? "");
    if (!keyHash) {
      res.json({ ok: true, data: { active: false } });
      return;
    }

    const keySnapshot = await firestoreDb.collection("api_keys").doc(keyHash).get();
    const keyData = keySnapshot.data() ?? {};
    const active = keySnapshot.exists && !keyData.revokedAt;
    res.json({
      ok: true,
      data: active ? {
        active: true,
        prefix: String(keyData.keyPrefix ?? userSnapshot.data()?.apiKeyPrefix ?? ""),
        createdAt: keyData.createdAt ?? null,
        lastUsedAt: keyData.lastUsedAt ?? null,
        totalRequests: Number(keyData.totalRequests ?? 0),
        requestsToday: String(keyData.usageDate ?? "") === new Date().toISOString().slice(0, 10) ? Number(keyData.usageDayCount ?? 0) : 0,
        rateLimitPerMinute: API_RATE_LIMIT_PER_MINUTE,
      } : { active: false },
    });
  } catch (error) {
    console.error("[developer-api] key status failed:", error);
    apiError(res, 500, "key_status_failed", "Impossible de récupérer l’état de votre clé API.");
  }
});

developerRouter.post("/key", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const secret = API_KEY_PREFIX + randomBytes(32).toString("base64url");
  const keyHash = sha256(secret);
  const keyPrefix = secret.slice(0, 16);
  const now = new Date().toISOString();
  const userRef = firestoreDb.collection("users").doc(userId);
  const keyRef = firestoreDb.collection("api_keys").doc(keyHash);

  try {
    await firestoreDb.runTransaction(async (transaction) => {
      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists) throw new Error("user_not_found");

      const previousHash = String(userSnapshot.data()?.apiKeyHash ?? "");
      let previousRef: any = null;
      let previousSnapshot: any = null;
      if (previousHash) {
        previousRef = firestoreDb.collection("api_keys").doc(previousHash);
        previousSnapshot = await transaction.get(previousRef);
      }

      if (previousRef && previousSnapshot?.exists && !previousSnapshot.data()?.revokedAt) {
        transaction.update(previousRef, { revokedAt: now, updatedAt: now });
      }
      transaction.set(keyRef, {
        userId,
        keyPrefix,
        createdAt: now,
        lastUsedAt: null,
        revokedAt: null,
        rateWindow: 0,
        rateCount: 0,
        totalRequests: 0,
        usageDayCount: 0,
        usageDate: null,
      });
      transaction.set(userRef, {
        apiKeyHash: keyHash,
        apiKeyPrefix: keyPrefix,
        apiKeyCreatedAt: now,
        updatedAt: now,
      }, { merge: true });
    });

    res.status(201).json({
      ok: true,
      data: {
        key: secret,
        prefix: keyPrefix,
        createdAt: now,
        message: "Copiez cette clé maintenant : elle ne sera plus affichée intégralement.",
      },
    });
  } catch (error) {
    console.error("[developer-api] key creation failed:", error);
    apiError(res, 500, "key_creation_failed", "Impossible de créer votre clé API pour le moment.");
  }
});

developerRouter.delete("/key", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const userRef = firestoreDb.collection("users").doc(userId);
  const now = new Date().toISOString();

  try {
    await firestoreDb.runTransaction(async (transaction) => {
      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists) return;
      const keyHash = String(userSnapshot.data()?.apiKeyHash ?? "");
      let keyRef: any = null;
      let keySnapshot: any = null;
      if (keyHash) {
        keyRef = firestoreDb.collection("api_keys").doc(keyHash);
        keySnapshot = await transaction.get(keyRef);
      }
      if (keyRef && keySnapshot?.exists) {
        transaction.update(keyRef, { revokedAt: now, updatedAt: now });
      }
      transaction.set(userRef, {
        apiKeyHash: FieldValue.delete(),
        apiKeyPrefix: FieldValue.delete(),
        apiKeyCreatedAt: FieldValue.delete(),
        updatedAt: now,
      }, { merge: true });
    });
    res.json({ ok: true, data: { revoked: true } });
  } catch (error) {
    console.error("[developer-api] key revocation failed:", error);
    apiError(res, 500, "key_revocation_failed", "Impossible de révoquer la clé API.");
  }
});

/* Configuration des webhooks depuis une session utilisateur authentifiée. */
developerRouter.get("/webhook", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const snapshot = await firestoreDb.collection("users").doc(userId).get();
    const config = snapshot.data()?.developerWebhook ?? {};
    res.json({ ok: true, data: {
      enabled: config.enabled === true,
      url: String(config.url ?? ""),
      events: Array.isArray(config.events) ? config.events : [],
      secretConfigured: Boolean(config.secretCiphertext && config.secretIv && config.secretTag),
    }});
  } catch (error) {
    console.error("[developer-api] webhook config read failed:", error);
    apiError(res, 500, "webhook_config_failed", "Impossible de lire la configuration du webhook.");
  }
});

developerRouter.post("/webhook", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const url = await validateDeveloperWebhookUrl(req.body?.url);
    const requested = req.body?.events;
    if (!Array.isArray(requested) || requested.length === 0 || requested.length > DEVELOPER_WEBHOOK_EVENTS.length ||
        requested.some((event: unknown) => !DEVELOPER_WEBHOOK_EVENTS.includes(event as DeveloperWebhookEvent))) {
      apiError(res, 400, "invalid_webhook_events", "Sélectionnez au moins un événement valide.");
      return;
    }
    const userRef = firestoreDb.collection("users").doc(userId);
    const previousSnapshot = await userRef.get();
    const previous = previousSnapshot.data()?.developerWebhook ?? {};
    const rotate = req.body?.rotateSecret === true;
    let secret: string | undefined;
    let encrypted = {
      secretCiphertext: String(previous.secretCiphertext ?? ""),
      secretIv: String(previous.secretIv ?? ""),
      secretTag: String(previous.secretTag ?? ""),
    };
    if (rotate || !encrypted.secretCiphertext || !encrypted.secretIv || !encrypted.secretTag) {
      secret = "txwhsec_" + randomBytes(32).toString("base64url");
      encrypted = encryptWebhookSecret(secret);
    }
    const now = new Date().toISOString();
    await userRef.set({ developerWebhook: {
      enabled: true,
      url,
      events: [...new Set(requested as DeveloperWebhookEvent[])],
      ...encrypted,
      createdAt: previous.createdAt ?? now,
      updatedAt: now,
    }, updatedAt: now }, { merge: true });
    res.json({ ok: true, data: { enabled: true, ...(secret ? { secret } : {}) } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Configuration invalide.";
    if (message === "webhook_encryption_not_configured") {
      apiError(res, 503, "webhook_encryption_not_configured", "La configuration sécurisée des webhooks doit être finalisée par l’administrateur.");
      return;
    }
    apiError(res, 400, "webhook_configuration_invalid", message);
  }
});

developerRouter.delete("/webhook", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    await firestoreDb.collection("users").doc(userId).set({ developerWebhook: { enabled: false, updatedAt: new Date().toISOString() } }, { merge: true });
    res.json({ ok: true, data: { enabled: false } });
  } catch (error) {
    console.error("[developer-api] webhook disable failed:", error);
    apiError(res, 500, "webhook_disable_failed", "Impossible de désactiver le webhook.");
  }
});

developerRouter.get("/webhook/deliveries", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const snapshot = await firestoreDb.collection("webhook_deliveries").where("userId", "==", userId).orderBy("createdAt", "desc").limit(20).get();
    const deliveries = snapshot.docs.map((doc) => {
      const data = doc.data();
      return { id: doc.id, event: String(data.event ?? ""), status: String(data.status ?? "failed"), httpStatus: data.httpStatus ?? null, createdAt: data.createdAt ?? null };
    });
    res.json({ ok: true, data: deliveries });
  } catch (error) {
    console.error("[developer-api] webhook history failed:", error);
    apiError(res, 500, "webhook_history_failed", "Impossible de récupérer l’historique des webhooks.");
  }
});

apiV1Router.use(requireApiKey);

apiV1Router.get("/usage", async (req, res) => {
  const usage = (req as any).apiUsage as { totalRequests: number; requestsToday: number; requestsThisMinute: number; minuteResetsAt: string } | null;
  if (!usage) {
    apiError(res, 503, "usage_unavailable", "Les informations d’utilisation sont momentanément indisponibles.");
    return;
  }
  res.json({ ok: true, data: {
    ...usage,
    rateLimitPerMinute: API_RATE_LIMIT_PER_MINUTE,
    requestsRemainingThisMinute: Math.max(0, API_RATE_LIMIT_PER_MINUTE - usage.requestsThisMinute),
  }});
});

apiV1Router.get("/account", async (req, res) => {
  try {
    const userSnapshot = await firestoreDb.collection("users").doc((req as any).userId as string).get();
    if (!userSnapshot.exists) {
      apiError(res, 404, "account_not_found", "Compte Texerra introuvable.");
      return;
    }
    const user = userSnapshot.data() ?? {};
    const balance = Number.parseFloat(String(user.balance ?? "0"));
    res.json({
      ok: true,
      data: {
        balance: Number.isFinite(balance) ? balance : 0,
        currency: "EUR",
        displayCurrency: String(user.currency ?? "EUR"),
      },
    });
  } catch (error) {
    console.error("[developer-api] account read failed:", error);
    apiError(res, 500, "account_unavailable", "Impossible de récupérer votre compte.");
  }
});

apiV1Router.get("/countries", async (req, res) => {
  const requestedService = String(req.query.service ?? "").trim().toLowerCase();
  try {
    const [prices, serviceMetadata] = await Promise.all([getCachedPrices(), getCurrentServiceMetadata()]);
    const selectedService = requestedService
      ? serviceMetadata.find((item) => item.serviceId.toLowerCase() === requestedService || item.providerCode.toLowerCase() === requestedService)
      : null;
    if (requestedService && !selectedService) {
      apiError(res, 400, "unknown_service", "Identifiant de service inconnu. Consultez GET /services et utilisez le champ id.");
      return;
    }

    const performance = selectedService
      ? await getServiceCountryPerformance(selectedService.providerCode)
      : new Map<string, { attempts: number; successes: number; failures: number }>();
    const seen = new Set<string>();
    const countries: Array<Record<string, any>> = [];

    for (const country of Object.values(GRIZZLY_COUNTRIES)) {
      const code = country.iso.toUpperCase();
      if (seen.has(code)) continue;
      seen.add(code);
      const countryId = grizzlyIdFromIso(code);
      if (countryId === null) continue;
      const countryPrices = prices[String(countryId)] ?? {};
      let availableServices = 0;
      let priceFrom: number | null = null;
      for (const service of serviceMetadata) {
        const entry = countryPrices[service.providerCode];
        if (!entry || entry.count <= 0) continue;
        const price = sellingPrice(prices, countryId, service.providerCode);
        if (price === null) continue;
        availableServices += 1;
        if (priceFrom === null || price < priceFrom) priceFrom = price;
      }

      if (selectedService) {
        const servicePrice = sellingPrice(prices, countryId, selectedService.providerCode);
        countries.push({
          code,
          name: country.fr,
          available: servicePrice !== null,
          servicePrice,
          currency: "EUR",
          ...publicPerformance(performance.get(String(countryId))),
          recommended: false,
        });
      } else {
        countries.push({
          code,
          name: country.fr,
          available: availableServices > 0,
          availableServices,
          priceFrom,
          currency: "EUR",
        });
      }
    }

    if (selectedService) {
      const ranked = countries
        .filter((country) => country.available && country.reliable && typeof country.successRate === "number")
        .sort((a, b) => Number(b.successRate) - Number(a.successRate) || Number(a.servicePrice ?? Infinity) - Number(b.servicePrice ?? Infinity));
      if (ranked.length && Number(ranked[0].successRate) >= 60) ranked[0].recommended = true;
      countries.sort((a, b) => {
        if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
        if (a.available !== b.available) return a.available ? -1 : 1;
        if (a.reliable && b.reliable && a.successRate !== b.successRate) return Number(b.successRate) - Number(a.successRate);
        return String(a.name).localeCompare(String(b.name), "fr");
      });
      res.json({ ok: true, data: countries });
      return;
    }

    countries.sort((a, b) => String(a.name).localeCompare(String(b.name), "fr"));
    res.json({ ok: true, data: countries.filter((country) => country.available) });
  } catch (error) {
    console.error("[developer-api] countries read failed:", error);
    apiError(res, 503, "catalog_unavailable", "Le catalogue des pays est temporairement indisponible.");
  }
});

apiV1Router.get("/services", async (req, res) => {
  const requestedCountry = String(req.query.country ?? "").trim().toUpperCase();
  let selectedCountryId: number | null = null;

  if (requestedCountry) {
    if (!/^[A-Z]{2}$/.test(requestedCountry)) {
      apiError(res, 400, "invalid_country", "Utilisez un code pays ISO à deux lettres, par exemple CM.");
      return;
    }
    selectedCountryId = grizzlyIdFromIso(requestedCountry);
    if (selectedCountryId === null || GRIZZLY_COUNTRIES[selectedCountryId]?.iso !== requestedCountry) {
      apiError(res, 400, "unsupported_country", "Ce pays n’est pas pris en charge.");
      return;
    }
  }

  try {
    const [prices, serviceMetadata] = await Promise.all([getCachedPrices(), getCurrentServiceMetadata()]);
    const countryIds = selectedCountryId !== null
      ? [selectedCountryId]
      : Object.keys(prices).map((id) => Number(id)).filter((id) => !!GRIZZLY_COUNTRIES[id]);
    const services = serviceMetadata.map((service) => {
      let minPrice: number | null = null;
      let exactPrice: number | null = null;
      const availableIso = new Set<string>();

      for (const countryId of countryIds) {
        const entry = prices[String(countryId)]?.[service.providerCode];
        if (!entry || entry.count <= 0) continue;
        const price = sellingPrice(prices, countryId, service.providerCode);
        if (price === null) continue;
        const country = GRIZZLY_COUNTRIES[countryId];
        if (country) availableIso.add(country.iso);
        if (minPrice === null || price < minPrice) minPrice = price;
        if (selectedCountryId === countryId) exactPrice = price;
      }

      return {
        id: service.serviceId,
        name: service.displayName,
        category: service.category,
        iconUrl: serviceIconUrl(service.iconKey, service.displayName, service.providerCode),
        iconFallbackUrl: serviceIconSources(service.iconKey, service.displayName, service.providerCode)[1] ?? null,
        available: availableIso.size > 0,
        price: selectedCountryId !== null ? exactPrice : null,
        priceFrom: minPrice,
        availableCountries: availableIso.size,
        currency: "EUR",
      };
    });

    services.sort((a, b) => {
      if (a.available !== b.available) return a.available ? -1 : 1;
      const priceA = a.price ?? a.priceFrom ?? Number.MAX_SAFE_INTEGER;
      const priceB = b.price ?? b.priceFrom ?? Number.MAX_SAFE_INTEGER;
      if (priceA !== priceB) return priceA - priceB;
      return a.name.localeCompare(b.name, "fr");
    });
    res.json({ ok: true, data: services });
  } catch (error) {
    console.error("[developer-api] services read failed:", error);
    apiError(res, 503, "catalog_unavailable", "Le catalogue des services est temporairement indisponible.");
  }
});

const CreateApiOrderSchema = z.object({
  country: z.string().regex(/^[A-Za-z]{2}$/),
  service: z.string().min(2).max(80),
}).strict();

function publicOrder(orderId: string, order: Record<string, any>) {
  const service = getServiceMeta(String(order.serviceCode ?? ""));
  const country = GRIZZLY_COUNTRIES[Number(order.countryCode)];
  const numericPrice = Number.parseFloat(String(order.price ?? order.priceNum ?? "0"));
  return {
    id: orderId,
    service: String(order.serviceId ?? service?.serviceId ?? "unknown"),
    serviceName: String(order.serviceName ?? service?.displayName ?? "Service"),
    smsText: order.smsText ?? order.smsCode ?? null,
    smsReceivedAt: order.smsReceivedAt ?? null,
    country: country ? { code: country.iso, name: country.fr } : null,
    phoneNumber: order.phoneNumber ?? null,
    smsCode: order.smsCode ?? null,
    status: String(order.status ?? "unknown"),
    price: Number.isFinite(numericPrice) ? numericPrice : 0,
    currency: "EUR",
    expiresAt: order.expiresAt ?? null,
    createdAt: order.createdAt ?? null,
    updatedAt: order.updatedAt ?? null,
  };
}

async function refreshApiOrder(orderId: string, userId: string): Promise<Record<string, any> | null> {
  const orderRef = firestoreDb.collection("orders").doc(orderId);
  const snapshot = await orderRef.get();
  if (!snapshot.exists || snapshot.data()?.userId !== userId) return null;

  const order = snapshot.data() ?? {};
  if (order.status !== "active" || !order.externalOrderId) return order;

  const expiresAt = order.expiresAt ? new Date(String(order.expiresAt)).getTime() : 0;
  const isExpired = expiresAt > 0 && Date.now() > expiresAt;
  const externalOrderId = Number(order.externalOrderId);

  let providerStatus: { status: "waiting" | "received" | "cancelled"; code?: string; text?: string; dateTime?: string };
  try {
    providerStatus = await checkOrder(externalOrderId);
  } catch (error) {
    console.error("[developer-api] order status check failed:", error);
    return order;
  }

  if (providerStatus.status === "received" && providerStatus.code) {
    const userRef = firestoreDb.collection("users").doc(userId);
    let completedOrder: Record<string, any> | null = null;
    let newlyCompleted = false;
    await firestoreDb.runTransaction(async (transaction) => {
      completedOrder = null;
      newlyCompleted = false;
      const latestSnapshot = await transaction.get(orderRef);
      if (!latestSnapshot.exists) return;
      const latest = latestSnapshot.data() ?? {};
      if (latest.status !== "active" || latest.smsCode) {
        completedOrder = latest;
        return;
      }
      const now = new Date().toISOString();
      const patch = {
        smsCode: providerStatus.code,
        smsText: providerStatus.text || providerStatus.code,
        smsReceivedAt: now,
        ...(providerStatus.dateTime ? { providerSmsDateTime: providerStatus.dateTime } : {}),
        status: "completed",
        updatedAt: now,
      };
      transaction.update(orderRef, patch);
      transaction.set(userRef, {
        successfulOrdersCount: FieldValue.increment(1),
        totalSuccessfulSpend: FieldValue.increment(Number(latest.priceNum ?? latest.price ?? 0)),
        updatedAt: now,
      }, { merge: true });
      completedOrder = { ...latest, ...patch };
      newlyCompleted = true;
    });

    if (newlyCompleted && completedOrder) {
      const completed = completedOrder;
      await dispatchDeveloperWebhook(userId, "sms.received", {
        orderId,
        service: String(order.serviceId || order.serviceCode || ""),
        serviceName: String(order.serviceName || getServiceMeta(String(order.serviceCode || ""))?.displayName || "Service"),
        countryCode: String(order.countryCode || ""),
        phoneNumber: String(order.phoneNumber || ""),
        smsCode: String(providerStatus.code),
        smsText: String(providerStatus.text || providerStatus.code),
        receivedAt: String(completed.smsReceivedAt || new Date().toISOString()),
      });
      await finishOrder(externalOrderId).catch((error) => {
        console.error("[developer-api] finish-order notification failed:", error);
      });
      const price = Number(order.priceNum ?? order.price ?? 0);
      const margin = Number(order.marginNum);
      if (price > 0) {
        await createCommissionForOrder(
          orderId,
          userId,
          price,
          Number.isFinite(margin) ? margin : null
        ).catch((error) => console.error("[developer-api] commission recording failed:", error));
      }
    }
    return completedOrder ?? order;
  }

  if (providerStatus.status === "cancelled") {
    const refund = Number.parseFloat(String(order.price ?? order.priceNum ?? "0"));
    if (refund > 0) {
      const newStatus = isExpired ? "expired" : "cancelled";
      const providerProof: ProviderCancellationProof = {
        provider: "grizzlysms",
        externalOrderId,
        confirmation: "status_cancelled",
      };
      const refunded = await atomicRefundOrder(orderId, userId, newStatus, providerProof);
      if (refunded) return { ...order, status: newStatus, updatedAt: new Date().toISOString() };
      // If another request changed the order concurrently, read only on this conflict path.
      const latest = await orderRef.get();
      return latest.exists ? latest.data() ?? order : null;
    }
  } else if (isExpired && providerStatus.status === "waiting") {
    // L'expiration locale seule ne confirme pas la fermeture du numéro.
    // Le prochain contrôle attendra le statut terminal du fournisseur.
  }

  return order;
}

apiV1Router.post("/orders", async (req, res) => {
  const parsed = CreateApiOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    apiError(res, 400, "invalid_request", "Renseignez un code pays ISO et un identifiant de service valides.");
    return;
  }

  const idempotencyKey = String(req.headers["idempotency-key"] ?? "").trim();
  if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
    apiError(res, 400, "idempotency_key_required", "Ajoutez un en-tête Idempotency-Key unique pour chaque nouvelle commande.");
    return;
  }

  const userId = (req as any).userId as string;
  const countryIso = parsed.data.country.toUpperCase();
  const countryId = grizzlyIdFromIso(countryIso);
  if (countryId === null || GRIZZLY_COUNTRIES[countryId]?.iso !== countryIso) {
    apiError(res, 400, "unsupported_country", "Ce pays n’est pas pris en charge.");
    return;
  }

  const service = (await getCurrentServiceMetadata()).find((entry) => entry.serviceId === parsed.data.service.trim().toLowerCase());
  if (!service) {
    apiError(res, 400, "unknown_service", "Identifiant de service inconnu. Consultez le catalogue Texerra.");
    return;
  }

  let prices;
  try {
    prices = await getCachedPrices();
  } catch (error) {
    console.error("[developer-api] order price lookup failed:", error);
    apiError(res, 503, "catalog_unavailable", "Les tarifs sont temporairement indisponibles.");
    return;
  }

  const priceEur = sellingPrice(prices, countryId, service.providerCode);
  if (priceEur === null) {
    apiError(res, 409, "service_unavailable", "Ce service n’est pas disponible dans ce pays actuellement.");
    return;
  }
  const entry = prices[String(countryId)]?.[service.providerCode];
  const costUsd = entry && Number.isFinite(Number(entry.cost)) && Number(entry.cost) > 0 ? Number(entry.cost) : null;
  const marginEur = costUsd !== null ? priceEur - costUsd * USD_TO_EUR : null;

  const requestHash = sha256(userId + "|" + idempotencyKey);
  const requestFingerprint = sha256(countryIso + "|" + service.serviceId);
  const idempotencyRef = firestoreDb.collection("api_idempotency").doc(requestHash);
  const userRef = firestoreDb.collection("users").doc(userId);
  const orderId = randomBytes(16).toString("hex");
  const orderRef = firestoreDb.collection("orders").doc(orderId);
  const now = new Date().toISOString();
  let existingOrderId = "";
  let transactionError = "";

  try {
    await firestoreDb.runTransaction(async (transaction) => {
      existingOrderId = "";
      transactionError = "";
      const idempotencySnapshot = await transaction.get(idempotencyRef);
      if (idempotencySnapshot.exists) {
        const existing = idempotencySnapshot.data() ?? {};
        if (existing.requestFingerprint && existing.requestFingerprint !== requestFingerprint) {
          transactionError = "idempotency_payload_mismatch";
        } else if (existing.status === "completed" && existing.orderId) {
          existingOrderId = String(existing.orderId);
        } else {
          transactionError = existing.status === "processing" ? "idempotency_in_progress" : "idempotency_key_used";
        }
        return;
      }

      const userSnapshot = await transaction.get(userRef);
      if (!userSnapshot.exists) {
        transactionError = "account_not_found";
        return;
      }

      const balance = Number.parseFloat(String(userSnapshot.data()?.balance ?? "0"));
      if (!Number.isFinite(balance) || balance < priceEur) {
        transactionError = "insufficient_balance";
        return;
      }

      transaction.update(userRef, {
        balance: (balance - priceEur).toFixed(4),
        updatedAt: now,
      });
      transaction.set(orderRef, {
        id: orderId,
        userId,
        countryCode: String(countryId),
        serviceCode: service.providerCode,
        serviceId: service.serviceId,
        serviceName: service.displayName,
        status: "processing",
        price: priceEur.toFixed(4),
        priceNum: priceEur,
        chargedAmount: priceEur.toFixed(4),
        chargedCurrency: "EUR",
        currency: "EUR",
        orderSource: "api",
        createdAt: now,
        updatedAt: now,
      });
      transaction.set(idempotencyRef, {
        userId,
        orderId,
        status: "processing",
        priceEur,
        requestFingerprint,
        createdAt: now,
      });
    });
  } catch (error) {
    console.error("[developer-api] balance reservation failed:", error);
    apiError(res, 500, "order_reservation_failed", "Impossible de réserver le montant de cette commande.");
    return;
  }

  if (existingOrderId) {
    const existingSnapshot = await firestoreDb.collection("orders").doc(existingOrderId).get();
    if (existingSnapshot.exists) {
      res.status(200).json({ ok: true, data: publicOrder(existingOrderId, existingSnapshot.data() ?? {}), idempotent: true });
      return;
    }
    apiError(res, 409, "idempotency_conflict", "Cette clé de requête a déjà été utilisée.");
    return;
  }
  if (transactionError) {
    const messages: Record<string, { status: number; message: string }> = {
      idempotency_in_progress: { status: 409, message: "Cette requête est déjà en cours." },
      idempotency_key_used: { status: 409, message: "Cette clé de requête a déjà été utilisée. Utilisez une nouvelle clé pour une nouvelle commande." },
      idempotency_payload_mismatch: { status: 409, message: "Cette clé d’idempotence est déjà associée à une autre combinaison pays/service. Utilisez une nouvelle clé pour cette commande." },
      account_not_found: { status: 404, message: "Compte Texerra introuvable." },
      insufficient_balance: { status: 402, message: "Votre solde Texerra est insuffisant. Rechargez votre portefeuille avant de commander." },
    };
    const mapped = messages[transactionError] ?? { status: 409, message: "La requête ne peut pas être exécutée." };
    apiError(res, mapped.status, transactionError, mapped.message);
    return;
  }

  let providerOrder: { id: number; phone: string };
  try {
    providerOrder = await buyNumber(countryId, service.providerCode);
  } catch (error) {
    console.error("[developer-api] number allocation failed:", error);
    try {
      await firestoreDb.runTransaction(async (transaction) => {
        const [userSnapshot, idempotencySnapshot, orderSnapshot] = await Promise.all([
          transaction.get(userRef),
          transaction.get(idempotencyRef),
          transaction.get(orderRef),
        ]);
        const idempotency = idempotencySnapshot.data() ?? {};
        if (!idempotencySnapshot.exists || idempotency.status !== "processing" || !orderSnapshot.exists) return;
        if (userSnapshot.exists) {
          const balance = Number.parseFloat(String(userSnapshot.data()?.balance ?? "0"));
          transaction.update(userRef, {
            balance: (balance + priceEur).toFixed(4),
            updatedAt: new Date().toISOString(),
          });
        }
        transaction.delete(orderRef);
        transaction.update(idempotencyRef, {
          status: "failed",
          failedAt: new Date().toISOString(),
          failureCode: error instanceof Error && error.message === "no_numbers" ? "no_stock" : "allocation_failed",
        });
      });
    } catch (refundError) {
      console.error("[developer-api] failed-order refund error:", refundError);
      apiError(res, 500, "refund_pending", "La commande n’a pas abouti. Le traitement du remboursement doit être vérifié.");
      return;
    }

    if (error instanceof Error && error.message === "no_numbers") {
      apiError(res, 503, "no_stock", "Aucun numéro n’est disponible pour ce service dans ce pays.");
    } else {
      apiError(res, 503, "service_temporarily_unavailable", "Le service de commande est temporairement indisponible. Votre solde a été recrédité.");
    }
    return;
  }

  const activationTiming = getActivationTiming(providerOrder);
  const orderData: Record<string, any> = {
    id: orderId,
    userId,
    countryCode: String(countryId),
    serviceCode: service.providerCode,
    serviceId: service.serviceId,
    serviceName: service.displayName,
    phoneNumber: "+" + providerOrder.phone,
    externalOrderId: String(providerOrder.id),
    status: "active",
    price: priceEur.toFixed(4),
    priceNum: priceEur,
    chargedAmount: priceEur.toFixed(4),
    chargedCurrency: "EUR",
    currency: "EUR",
    expiresAt: activationTiming.expiresAt,
    cancelAvailableAt: activationTiming.cancelAvailableAt,
    createdAt: now,
    updatedAt: new Date().toISOString(),
    orderSource: "api",
  };
  if (costUsd !== null && marginEur !== null) {
    orderData.costUsd = costUsd.toFixed(6);
    orderData.costUsdNum = costUsd;
    orderData.margin = marginEur.toFixed(4);
    orderData.marginNum = marginEur;
    orderData.marginRatio = MARGIN_RATIO;
  }

  try {
    await firestoreDb.runTransaction(async (transaction) => {
      const idempotencySnapshot = await transaction.get(idempotencyRef);
      if (!idempotencySnapshot.exists || idempotencySnapshot.data()?.status !== "processing") {
        throw new Error("idempotency_state_changed");
      }
      transaction.set(orderRef, orderData);
      transaction.set(userRef, {
        totalOrdersCount: FieldValue.increment(1),
        updatedAt: new Date().toISOString(),
      }, { merge: true });
      transaction.update(idempotencyRef, {
        status: "completed",
        completedAt: new Date().toISOString(),
      });
    });
  } catch (error) {
    console.error("[developer-api] allocated order persistence failed:", error);

    // Compensation : remboursement uniquement après confirmation que le numéro
    // a bien été libéré chez le fournisseur.
    let providerCancellationConfirmed = false;
    try {
      await cancelOrder(Number(providerOrder.id));
      providerCancellationConfirmed = true;
    } catch (cancelError) {
      console.error("[developer-api] allocated number cancellation failed:", cancelError);
      try {
        const providerStatus = await checkOrder(Number(providerOrder.id));
        providerCancellationConfirmed = providerStatus.status === "cancelled";
      } catch (statusError) {
        console.error("[developer-api] allocated number release status unavailable:", statusError);
      }
    }

    if (providerCancellationConfirmed) {
      try {
        const providerRefundRef = firestoreDb.collection("provider_refunds")
          .doc(providerRefundDocumentId(Number(providerOrder.id)));
        await firestoreDb.runTransaction(async (transaction) => {
          const [userSnapshot, idempotencySnapshot, orderSnapshot, providerRefundSnapshot] = await Promise.all([
            transaction.get(userRef),
            transaction.get(idempotencyRef),
            transaction.get(orderRef),
            transaction.get(providerRefundRef),
          ]);
          const idempotency = idempotencySnapshot.data() ?? {};
          if (!idempotencySnapshot.exists || idempotency.status !== "processing" || !orderSnapshot.exists) return;

          if (providerRefundSnapshot.exists) {
            transaction.update(idempotencyRef, {
              status: "failed",
              failedAt: new Date().toISOString(),
              failureCode: "provider_activation_already_refunded",
            });
            return;
          }
          if (!userSnapshot.exists) throw new Error("refund_user_not_found");
          const balance = Number.parseFloat(String(userSnapshot.data()?.balance ?? "0"));
          if (!Number.isFinite(balance) || balance < 0) throw new Error("refund_balance_invalid");

          const nowIso = new Date().toISOString();
          transaction.update(userRef, {
            balance: (balance + priceEur).toFixed(4),
            updatedAt: nowIso,
          });
          transaction.create(providerRefundRef, {
            provider: "grizzlysms",
            externalOrderId: String(providerOrder.id),
            orderId,
            userId,
            amount: priceEur.toFixed(4),
            currency: "EUR",
            status: "completed",
            reason: "persistence_failed",
            providerCancellationConfirmed: true,
            providerCancellationConfirmation: "set_status_access_cancel",
            createdAt: nowIso,
          });
          transaction.delete(orderRef);
          transaction.update(idempotencyRef, {
            status: "failed",
            failedAt: nowIso,
            failureCode: "persistence_failed",
          });
        });
        apiError(res, 503, "order_persistence_failed", "La commande n’a pas pu être enregistrée. Le numéro a été annulé et votre solde recrédité.");
      } catch (rollbackError) {
        console.error("[developer-api] allocation compensation failed:", rollbackError);
        apiError(res, 500, "refund_pending", "La commande doit être vérifiée par le support avant une nouvelle tentative. Communiquez votre clé Idempotency-Key.");
      }
      return;
    }

    // Le fournisseur n'a pas confirmé la libération du numéro : conserver le
    // débit réservé et enregistrer les détails pour que la commande soit visible
    // et récupérable, plutôt que rembourser un numéro qui pourrait rester actif.
    try {
      await firestoreDb.runTransaction(async (transaction) => {
        const idempotencySnapshot = await transaction.get(idempotencyRef);
        if (!idempotencySnapshot.exists || idempotencySnapshot.data()?.status !== "processing") {
          throw new Error("idempotency_state_changed");
        }
        transaction.set(orderRef, {
          ...orderData,
          phoneNumber: "+" + providerOrder.phone,
          externalOrderId: String(providerOrder.id),
          status: "active",
          cancellationPending: true,
          persistenceWarning: "L'annulation fournisseur doit être vérifiée par le support.",
          updatedAt: new Date().toISOString(),
        });
        transaction.set(userRef, {
          totalOrdersCount: FieldValue.increment(1),
          updatedAt: new Date().toISOString(),
        }, { merge: true });
        transaction.update(idempotencyRef, {
          status: "completed",
          completedAt: new Date().toISOString(),
          recoveryRequired: true,
        });
      });
      const recoverableOrder = {
        ...orderData,
        phoneNumber: "+" + providerOrder.phone,
        externalOrderId: String(providerOrder.id),
        status: "active",
        cancellationPending: true,
      };
      res.status(201).json({
        ok: true,
        data: publicOrder(orderId, recoverableOrder),
        warning: {
          code: "provider_release_pending",
          message: "Le numéro a été attribué et reste visible dans votre historique. L'annulation n'a pas été confirmée ; le montant reste réservé et le support doit vérifier cette commande.",
        },
      });
    } catch (recoveryError) {
      console.error("[developer-api] recoverable order persistence failed:", recoveryError);
      apiError(res, 500, "refund_pending", "Un numéro a été attribué mais sa sauvegarde doit être vérifiée par le support. Le montant reste réservé. Communiquez votre clé Idempotency-Key.");
    }
    return;
  }

  await dispatchDeveloperWebhook(userId, "order.created", {
    orderId,
    service: service.serviceId,
    serviceName: service.displayName,
    country: { code: countryIso, name: GRIZZLY_COUNTRIES[countryId]?.fr ?? countryIso },
    phoneNumber: orderData.phoneNumber,
    price: priceEur,
    currency: "EUR",
    expiresAt: orderData.expiresAt,
  });
  res.status(201).json({ ok: true, data: publicOrder(orderId, orderData) });
});

apiV1Router.get("/orders", async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const limitValue = Number(req.query.limit ?? 50);
    const limit = Number.isInteger(limitValue) ? Math.max(1, Math.min(100, limitValue)) : 50;
    const status = String(req.query.status ?? "").trim();
    const snapshot = await firestoreDb.collection("orders").where("userId", "==", userId).get();
    const orders = snapshot.docs
      .map((document) => ({ id: document.id, data: document.data() }))
      .sort((a, b) => String(b.data.createdAt ?? "").localeCompare(String(a.data.createdAt ?? "")))
      .filter((entry) => !status || String(entry.data.status) === status)
      .slice(0, limit)
      .map((entry) => publicOrder(entry.id, entry.data));
    res.json({ ok: true, data: orders, pagination: { limit, returned: orders.length } });
  } catch (error) {
    console.error("[developer-api] order history failed:", error);
    apiError(res, 500, "orders_unavailable", "Impossible de récupérer l’historique des commandes.");
  }
});

apiV1Router.get("/orders/:id", async (req, res) => {
  const orderId = String(req.params.id ?? "");
  if (!/^[a-fA-F0-9-]{16,64}$/.test(orderId)) {
    apiError(res, 400, "invalid_order_id", "Identifiant de commande invalide.");
    return;
  }
  try {
    const order = await refreshApiOrder(orderId, (req as any).userId as string);
    if (!order) {
      apiError(res, 404, "order_not_found", "Commande introuvable.");
      return;
    }
    res.json({ ok: true, data: publicOrder(orderId, order) });
  } catch (error) {
    console.error("[developer-api] order read failed:", error);
    apiError(res, 500, "order_unavailable", "Impossible de récupérer cette commande.");
  }
});

apiV1Router.post("/orders/:id/cancel", async (req, res) => {
  const orderId = String(req.params.id ?? "");
  if (!/^[a-fA-F0-9-]{16,64}$/.test(orderId)) {
    apiError(res, 400, "invalid_order_id", "Identifiant de commande invalide.");
    return;
  }

  const userId = (req as any).userId as string;
  try {
    const orderRef = firestoreDb.collection("orders").doc(orderId);
    const snapshot = await orderRef.get();
    if (!snapshot.exists || snapshot.data()?.userId !== userId) {
      apiError(res, 404, "order_not_found", "Commande introuvable.");
      return;
    }
    const order = snapshot.data() ?? {};
    if (order.status !== "active") {
      res.json({ ok: true, data: publicOrder(orderId, order) });
      return;
    }

    // Même règle serveur sur l'API développeur : aucun contournement du délai.
    const cancellationRemainingMs = getOrderCancellationRemainingMs(order.createdAt, Date.now(), order.cancelAvailableAt);
    if (cancellationRemainingMs === null) {
      apiError(res, 409, "order_creation_date_invalid", "La date de création ne permet pas de vérifier le délai d'annulation.");
      return;
    }
    if (cancellationRemainingMs > 0) {
      apiError(res, 409, "cancellation_too_early", "Le délai d’annulation de cette activation n’est pas encore atteint. Réessayez lorsque le compte à rebours sera terminé.");
      return;
    }
    const refundAmount = Number.parseFloat(String(order.price ?? order.priceNum ?? ""));
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      apiError(res, 409, "refund_amount_invalid", "Le montant réellement payé n'est pas vérifiable ; aucun remboursement n'a été effectué.");
      return;
    }

    const externalOrderId = Number(order.externalOrderId);
    if (!Number.isSafeInteger(externalOrderId) || externalOrderId <= 0) {
      apiError(res, 409, "provider_order_reference_missing", "La référence fournisseur est absente. Aucun remboursement automatique n'a été effectué ; contactez le support.");
      return;
    }

    let providerProof: ProviderCancellationProof;
    try {
      const providerStatus = await checkOrder(externalOrderId);
      if (providerStatus.status === "received" && providerStatus.code) {
        await refreshApiOrder(orderId, userId);
        const completed = await orderRef.get();
        res.json({ ok: true, data: publicOrder(orderId, completed.data() ?? order) });
        return;
      }
      if (providerStatus.status === "cancelled") {
        providerProof = { provider: "grizzlysms", externalOrderId, confirmation: "status_cancelled" };
      } else {
        await cancelOrder(externalOrderId);
        providerProof = { provider: "grizzlysms", externalOrderId, confirmation: "set_status_access_cancel" };
      }
    } catch (error) {
      console.error("[developer-api] provider cancellation was not confirmed; refund withheld:", error);
      apiError(res, 503, "provider_cancel_failed", "Le fournisseur n'a pas confirmé l'annulation. Votre solde n'a pas été recrédité ; réessayez ou contactez le support.");
      return;
    }

    const refund = Number.parseFloat(String(order.price ?? order.priceNum ?? "0"));
    if (refund > 0) {
      const refunded = await atomicRefundOrder(orderId, userId, "cancelled", providerProof);
      if (!refunded) {
        const latest = await orderRef.get();
        res.json({ ok: true, data: publicOrder(orderId, latest.data() ?? order), alreadyProcessed: true });
        return;
      }
    }
    const updated = await orderRef.get();
    res.json({
      ok: true,
      data: publicOrder(orderId, updated.data() ?? order),
      providerAlreadyCancelled: providerProof.confirmation === "status_cancelled",
    });
  } catch (error) {
    console.error("[developer-api] order cancellation failed:", error);
    apiError(res, 500, "cancellation_failed", "Impossible de traiter l’annulation de cette commande.");
  }
});

export { apiV1Router, developerRouter };
