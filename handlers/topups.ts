import { Router } from "express";
import { FieldPath } from "firebase-admin/firestore";
import { firestoreDb } from "../lib/firebase-admin.js";
import crypto from "crypto";
import { createPaymentLink, verifyPayment } from "../lib/accountpe.js";
import {
  createCheckout,
  getPaymentStatus,
  convertToXaf,
  NELSIUS_FX_RATES,
  getNelsiusPublicPaymentCountries,
} from "../lib/nelsiuspay.js";
import * as requireAuthModule from "../lib/requireAuth.js";
import { requireAdmin } from "../lib/requireAuth.js";
import { sendTopupEmail, sendAdminContactEmail } from "../lib/mailer.js";
import { recordUserCommunication } from "../lib/user-communication-history.js";
import { sendUserPush } from "../lib/push-notifications.js";
import { getCurrency } from "../src/lib/currencies.js";

const router = Router();

async function sendTopupEmailWithHistory(
  topup: any,
  user: any,
  status: "credited" | "failed"
): Promise<void> {
  if (!user?.email) return;
  const amountEur = Number.parseFloat(String(topup.amountEur ?? 0));
  const sent = await sendTopupEmail({
    to: String(user.email),
    name: String(user.name || "Utilisateur"),
    amountEur: Number.isFinite(amountEur) ? amountEur : 0,
    status,
  });
  const amountLabel = (Number.isFinite(amountEur) ? amountEur : 0).toFixed(2).replace(".", ",") + " €";
  await recordUserCommunication(String(topup.userId), {
    channel: "email",
    status: sent ? "sent" : "failed",
    eventKey: "topup-" + status + "-" + String(topup.id),
    templateId: "topup_" + status,
    subject: status === "credited"
      ? "Recharge confirmée — " + amountLabel + " crédités"
      : "Paiement non abouti — " + amountLabel,
    message: status === "credited"
      ? "Votre recharge de " + amountLabel + " a été créditée sur votre solde Texerra."
      : "Votre paiement de " + amountLabel + " n'a pas pu être confirmé. Votre solde n'a pas été modifié.",
    recipient: String(user.email),
    recipientName: String(user.name ?? ""),
    topupId: String(topup.id),
  }).catch((historyError) => console.error("[topups] Email history error:", historyError));
}

const requireAuth =
  (requireAuthModule as any).default ??
  (requireAuthModule as any).requireAuth;

if (typeof requireAuth !== "function") {
  throw new Error(
    'Le middleware "../lib/requireAuth.js" doit exporter une fonction valide (default ou requireAuth).'
  );
}

/* ────────────────────────────────────────────────────────────────── */
/* Helpers                                                            */
/* ────────────────────────────────────────────────────────────────── */

function getAppBaseUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (process.env.REPLIT_DOMAINS)
    return `https://${process.env.REPLIT_DOMAINS.split(",")[0]}`;
  if (process.env.REPLIT_DEV_DOMAIN)
    return `https://${process.env.REPLIT_DEV_DOMAIN}`;
  return "http://localhost:8080";
}

function getServerUrl(): string {
  return getAppBaseUrl();
}

const PAYMENT_FEE_RATE = 1.015;

const ASHTECH_API_BASE_URL = String(process.env.ASHTECH_API_BASE_URL || "https://www.ashtechpay.com").trim().replace(/\/+$/, "");
const ASHTECH_MERCHANT_USER_ID = String(process.env.ASHTECH_MERCHANT_USER_ID || "ASHTECH63564017").trim();
const ASHTECH_FAILED_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const PAYMENT_AVAILABILITY_REF = () => firestoreDb.collection("platformSettings").doc("paymentMethods");
const PAYMENT_METHOD_CATALOG = {
  payment_mobile_money: {
    label: "Mobile Money (AccountPe)",
    message: "Le paiement Mobile Money est temporairement indisponible.",
  },
  payment_card: {
    label: "Carte bancaire / PayPal (NelsiusPay)",
    message: "Le paiement par carte bancaire et PayPal est temporairement indisponible.",
  },
  payment_ashtech: {
    label: "Paiement Afrique et cryptomonnaie",
    message: "Le paiement Afrique & cryptomonnaie est temporairement indisponible.",
  },
} as const;

type PaymentAvailabilityKey = keyof typeof PAYMENT_METHOD_CATALOG;
type PaymentAvailabilityItem = { key: PaymentAvailabilityKey; label: string; enabled: boolean; message: string };

function normalizePaymentAvailability(raw: any = {}) {
  const source = raw.items && typeof raw.items === "object" ? raw.items : {};
  const items = {} as Record<PaymentAvailabilityKey, PaymentAvailabilityItem>;
  for (const key of Object.keys(PAYMENT_METHOD_CATALOG) as PaymentAvailabilityKey[]) {
    const saved = source[key] && typeof source[key] === "object" ? source[key] : {};
    const customMessage = typeof saved.message === "string" ? saved.message.trim().slice(0, 250) : "";
    const safeMessage = key === "payment_ashtech" && /ash\s?tech/i.test(customMessage)
      ? PAYMENT_METHOD_CATALOG[key].message
      : customMessage;
    items[key] = {
      key,
      label: PAYMENT_METHOD_CATALOG[key].label,
      enabled: saved.enabled !== false,
      message: safeMessage || PAYMENT_METHOD_CATALOG[key].message,
    };
  }
  return items;
}

async function readPaymentAvailabilitySettings(): Promise<any> {
  const snap = await PAYMENT_AVAILABILITY_REF().get();
  return snap.exists ? (snap.data() || {}) : {};
}

async function readPaymentAvailability() {
  return normalizePaymentAvailability(await readPaymentAvailabilitySettings());
}

async function assertPaymentMethodEnabled(key: PaymentAvailabilityKey) {
  const items = await readPaymentAvailability();
  const item = items[key];
  if (!item.enabled) {
    const error = new Error(item.message || PAYMENT_METHOD_CATALOG[key].message) as Error & { maintenance?: boolean };
    error.maintenance = true;
    throw error;
  }
}

async function assertPaymentCountryMethodEnabled(providerKey: PaymentAvailabilityKey, countryIso: string, methodKey?: string): Promise<void> {
  const code = String(countryIso || "").trim().toUpperCase();
  const settings = await readPaymentAvailabilitySettings();
  const scope = settings.countryScopes?.[providerKey] || {};
  if (scope.mode === "selected") {
    if (!code) {
      const error = new Error("Le pays de votre compte doit être renseigné pour utiliser ce moyen de paiement.") as Error & { maintenance?: boolean };
      error.maintenance = true;
      throw error;
    }
    const allowed = new Set((Array.isArray(scope.allowedCountryCodes) ? scope.allowedCountryCodes : [])
      .map((value: unknown) => String(value).trim().toUpperCase()));
    if (!allowed.has(code)) {
      const error = new Error("Ce moyen de paiement n'est pas disponible dans le pays sélectionné pour le moment.") as Error & { maintenance?: boolean };
      error.maintenance = true;
      throw error;
    }
  }
  if (!code) return;
  const country = settings.countries?.[providerKey]?.[code];
  if (scope.mode !== "selected" && country?.enabled === false) {
    const error = new Error("Les paiements sont temporairement indisponibles dans ce pays.") as Error & { maintenance?: boolean };
    error.maintenance = true;
    throw error;
  }
  if (methodKey && country?.methods?.[methodKey] === false) {
    const error = new Error("Ce moyen de paiement est temporairement indisponible dans ce pays.") as Error & { maintenance?: boolean };
    error.maintenance = true;
    throw error;
  }
}

const ASHTECH_COUNTRIES_CACHE_TTL_MS = 10 * 60 * 1000;
const ASHTECH_COUNTRIES_STALE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ASHTECH_COUNTRIES_CACHE_REF = () => firestoreDb.collection("platformSettings").doc("ashtechCountries");
let ashtechCountriesCache: { expiresAt: number; countries: Array<{ code: string; name: string; currency: string; operators: string[] }> } = {
  expiresAt: 0,
  countries: [],
};

function getAshtechApiKey(): string {
  const key = String(process.env.ASTECH_API || process.env.ASHTECH_API_KEY || "").trim();
  if (!key) throw new Error("La clé Direct API AshTech est absente de la configuration serveur.");
  if (!key.startsWith("ak_")) throw new Error("La variable ASTECH_API doit contenir une clé Direct API AshTech de type ak_.");
  return key;
}

function ashtechWebhookRequestAuthenticated(req: any): boolean {
  const expected = String(process.env.ASHTECH_WEBHOOK_SECRET || "").trim();
  if (!expected) return false;
  const timestamp = String(req.headers?.["x-ashtech-timestamp"] || "").trim();
  const signature = String(req.headers?.["x-ashtech-signature"] || "").trim();
  if (timestamp || signature) {
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString("utf8")
      : (typeof req.rawBody === "string" ? req.rawBody : "");
    const seconds = Number(timestamp);
    if (!rawBody || !timestamp || !signature || !Number.isFinite(seconds)) return false;
    if (Math.abs(Math.floor(Date.now() / 1000) - seconds) > 300) return false;
    const expectedSignature = "sha256=" + crypto.createHmac("sha256", expected)
      .update(timestamp + "." + rawBody, "utf8").digest("hex");
    const a = Buffer.from(expectedSignature, "utf8");
    const b = Buffer.from(signature, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const provided = req.query?.token || req.headers?.["x-ashtech-webhook-secret"];
  if (!provided) return false;
  const a = Buffer.from(String(provided), "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function callAshtechPay(endpoint: string, method = "GET", body: unknown = null): Promise<{ ok: boolean; status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetch(ASHTECH_API_BASE_URL + endpoint, {
      method,
      headers: {
        Authorization: "Bearer " + getAshtechApiKey(),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    const raw = await response.text();
    let data: any;
    try { data = raw ? JSON.parse(raw) : {}; }
    catch { data = { message: raw || "Réponse AshTech Pay invalide." }; }
    return { ok: response.ok, status: response.status, data };
  } catch (error: any) {
    if (error?.name === "AbortError") throw new Error("Délai dépassé lors de la communication avec AshTech Pay.");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function unwrapAshtechData(payload: any): any {
  return payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data)
    ? payload.data
    : payload || {};
}

async function getAshtechCountries(forceRefresh = false, allowStale = true) {
  const now = Date.now();
  if (!forceRefresh && ashtechCountriesCache.expiresAt > now && ashtechCountriesCache.countries.length) return ashtechCountriesCache.countries;

  let persistedCountries: Array<{ code: string; name: string; currency: string; operators: string[] }> = [];
  let persistedAge = Number.POSITIVE_INFINITY;
  try {
    const cacheSnapshot = await ASHTECH_COUNTRIES_CACHE_REF().get();
    if (cacheSnapshot.exists) {
      const cached = cacheSnapshot.data() || {};
      persistedCountries = (Array.isArray(cached.countries) ? cached.countries : []).map((row: any) => ({
        code: String(row.code || "").trim().toUpperCase(),
        name: String(row.name || "").trim(),
        currency: String(row.currency || "").trim().toUpperCase(),
        operators: Array.isArray(row.operators) ? row.operators.map((value: unknown) => String(value).trim()).filter(Boolean) : [],
      })).filter((row: any) => row.code && row.name && row.currency && row.operators.length);
      const updatedAtMs = Number(cached.updatedAtMs || 0);
      if (updatedAtMs > 0) persistedAge = Math.max(0, now - updatedAtMs);
    }
  } catch (cacheError) {
    console.warn("[Payment countries] Shared catalogue cache unavailable:", cacheError);
  }

  if (!forceRefresh && persistedCountries.length && persistedAge <= ASHTECH_COUNTRIES_CACHE_TTL_MS) {
    ashtechCountriesCache = { countries: persistedCountries, expiresAt: now + ASHTECH_COUNTRIES_CACHE_TTL_MS };
    return persistedCountries;
  }

  try {
    const response = await callAshtechPay("/v1/countries", "GET");
    if (!response.ok) throw new Error(response.data?.message || response.data?.error || "Payment country catalogue temporarily unavailable.");
    const raw = Array.isArray(response.data)
      ? response.data
      : (Array.isArray(response.data?.data) ? response.data.data : (Array.isArray(response.data?.countries) ? response.data.countries : []));
    const countries = raw.map((row: any) => ({
      code: String(row.code || row.country_code || "").trim().toUpperCase(),
      name: String(row.name || row.country_name || row.code || "").trim(),
      currency: String(row.currency || "").trim().toUpperCase(),
      operators: Array.isArray(row.operators)
        ? row.operators.map((op: any) => String(typeof op === "string" ? op : (op.name || op.operator || "")).trim()).filter(Boolean)
        : [],
    })).filter((row: any) => row.code && row.name && row.currency && row.operators.length);
    if (!countries.length) throw new Error("Payment country catalogue is empty or malformed.");

    const updatedAtMs = Date.now();
    ashtechCountriesCache = { countries, expiresAt: updatedAtMs + ASHTECH_COUNTRIES_CACHE_TTL_MS };
    await ASHTECH_COUNTRIES_CACHE_REF().set({
      countries, updatedAtMs, updatedAt: new Date().toISOString(),
    }, { merge: true }).catch((cacheError: unknown) => {
      console.warn("[Payment countries] Unable to save shared catalogue cache:", cacheError);
    });
    return countries;
  } catch (error) {
    if (allowStale && persistedCountries.length && persistedAge <= ASHTECH_COUNTRIES_STALE_TTL_MS) {
      ashtechCountriesCache = { countries: persistedCountries, expiresAt: Date.now() + 60 * 1000 };
      console.warn("[Payment countries] Using the last saved catalogue:", error);
      return persistedCountries;
    }
    throw error;
  }
}

function sanitizeAshtechPublicMessage(value: unknown, fallback = "Votre paiement est en cours de traitement."): string {
  const sanitized = String(value || "")
    .replace(/ash\s*tech\s*pay/gi, "le prestataire de paiement")
    .replace(/ash\s*tech/gi, "le prestataire de paiement")
    .replace(/wave/gi, "la page de paiement")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return sanitized || fallback;
}

function normalizeAshtechStatus(value: unknown): "completed" | "failed" | "pending" | "otp_required" {
  const status = String(value || "").trim().toLowerCase();
  if (["success", "completed", "successful", "paid", "confirmed"].includes(status)) return "completed";
  if (["failed", "expired", "cancelled", "canceled", "rejected", "declined"].includes(status)) return "failed";
  if (["otp_required", "otp-required", "otp"].includes(status)) return "otp_required";
  return "pending";
}

function getAshtechCurrencyRate(currency: string): number {
  const info = getCurrency(currency);
  const rate = Number(info?.rateFromEur);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error("Le taux de conversion Texerra n’est pas configuré pour " + currency + ".");
  return rate;
}

async function applyAshtechProviderStatus(topup: any, providerData: any, fallbackNetAmount: unknown = null): Promise<"completed" | "failed" | "pending" | "otp_required"> {
  const normalized = normalizeAshtechStatus(providerData?.status);
  const topupRef = firestoreDb.collection("topups").doc(String(topup.id));
  if (normalized === "pending" || normalized === "otp_required") {
    let safeStatus: "pending" | "otp_required" | "completed" | "failed" = normalized;
    await firestoreDb.runTransaction(async (transaction) => {
      const snap = await transaction.get(topupRef);
      if (!snap.exists) throw new Error("Recharge AshTech introuvable.");
      const current = snap.data() || {};
      if (current.status === "completed" || current.status === "failed") {
        safeStatus = current.status;
        return;
      }
      transaction.update(topupRef, {
        status: normalized,
        lastCheckedAt: new Date().toISOString(),
        ...(providerData?.message ? { providerMessage: sanitizeAshtechPublicMessage(providerData.message) } : {}),
      });
    });
    return safeStatus;
  }

  if (normalized === "failed") {
    let changed = false;
    await firestoreDb.runTransaction(async (transaction) => {
      changed = false;
      const snap = await transaction.get(topupRef);
      if (!snap.exists) return;
      const current = snap.data() || {};
      if (current.status === "completed" || current.creditedAt || current.status === "failed") return;
      const failedAt = new Date().toISOString();
      transaction.update(topupRef, {
        status: "failed",
        failedAt,
        ashtechRetryUntil: new Date(Date.now() + ASHTECH_FAILED_RETRY_WINDOW_MS).toISOString(),
        updatedAt: failedAt,
        failureReason: sanitizeAshtechPublicMessage(providerData?.message || providerData?.reason, "Paiement refusé ou expiré."),
      });
      changed = true;
    });
    const finalDoc = await topupRef.get();
    if (changed && finalDoc.data()?.status === "failed") {
      const data = { id: finalDoc.id, ...finalDoc.data(), name: topup.name, email: topup.email };
      await notifyTopupStatus(data, "failed");
      const userDoc = await firestoreDb.collection("users").doc(String(topup.userId)).get();
      if (userDoc.exists && userDoc.data()?.email) await sendTopupEmailWithHistory(data, userDoc.data(), "failed");
    }
    return finalDoc.data()?.status === "completed" ? "completed" : "failed";
  }

  const remoteId = String(providerData?.transaction_id || providerData?.id || topup.ashtechTransactionId || "").trim();
  if (!remoteId) throw new Error("AshTech n’a pas fourni d’identifiant de transaction vérifiable.");
  if (topup.ashtechTransactionId && String(topup.ashtechTransactionId) !== remoteId) {
    throw new Error("L’identifiant de transaction AshTech ne correspond pas à la recharge enregistrée.");
  }
  const currency = String(providerData?.currency || topup.providerCurrency || "").trim().toUpperCase();
  if (!currency || currency !== String(topup.providerCurrency || "").toUpperCase()) {
    throw new Error("La devise confirmée par AshTech ne correspond pas à la devise demandée.");
  }
  const grossRaw = providerData?.total_amount;
  if (grossRaw != null && Number.isFinite(Number(grossRaw)) &&
      Math.round(Number(grossRaw)) !== Math.round(Number(topup.providerAmount))) {
    throw new Error("Le montant brut confirmé par AshTech ne correspond pas au montant demandé.");
  }
  const netRaw = providerData?.credited_amount != null
    ? providerData.credited_amount
    : (fallbackNetAmount != null ? fallbackNetAmount : providerData?.amount);
  const netAmount = Number(netRaw);
  if (!Number.isFinite(netAmount) || netAmount <= 0) {
    throw new Error("Le montant net après frais est absent de la confirmation AshTech.");
  }
  const creditedEur = Number((netAmount / getAshtechCurrencyRate(currency)).toFixed(4));
  if (!Number.isFinite(creditedEur) || creditedEur <= 0) throw new Error("Le montant net converti en euros est invalide.");

  let creditedNow = false;
  await firestoreDb.runTransaction(async (transaction) => {
    creditedNow = false;
    const freshTopup = await transaction.get(topupRef);
    if (!freshTopup.exists) throw new Error("Recharge AshTech introuvable.");
    const current = freshTopup.data() || {};
    if (current.status === "completed" || current.creditedAt) return;
    // Une ancienne erreur provisoire ne bloque pas une confirmation AshTech ultérieure.
    if (String(current.userId) !== String(topup.userId)) throw new Error("Le propriétaire de la recharge ne correspond pas.");
    const userRef = firestoreDb.collection("users").doc(String(topup.userId));
    const userDoc = await transaction.get(userRef);
    const balanceBefore = userDoc.exists ? Number(userDoc.data()?.balance ?? 0) : 0;
    const newBalance = Number((balanceBefore + creditedEur).toFixed(4));
    if (userDoc.exists) transaction.update(userRef, { balance: newBalance.toFixed(4), updatedAt: new Date().toISOString() });
    else transaction.set(userRef, { balance: newBalance.toFixed(4), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    transaction.update(topupRef, {
      status: "completed",
      amountEur: creditedEur.toFixed(4),
      amountEurNum: creditedEur,
      requestedAmountEur: current.requestedAmountEur ?? current.amountEur,
      netProviderAmount: netAmount,
      grossProviderAmount: grossRaw == null ? Number(current.providerAmount) : Number(grossRaw),
      providerCurrency: currency,
      ashtechTransactionId: remoteId,
      creditedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      newBalanceAfterCredit: newBalance,
      providerResponse: JSON.stringify(providerData || {}).slice(0, 2000),
    });
    creditedNow = true;
  });

  if (creditedNow) {
    const fresh = await topupRef.get();
    const data = { id: fresh.id, ...fresh.data(), name: topup.name, email: topup.email };
    await notifyTopupStatus(data, "completed");
    const userDoc = await firestoreDb.collection("users").doc(String(topup.userId)).get();
    if (userDoc.exists && userDoc.data()?.email) await sendTopupEmailWithHistory(data, userDoc.data(), "credited");
  }
  const result = await topupRef.get();
  return result.data()?.status === "completed" ? "completed" : "failed";
}


/** Marques de paiement carte acceptées (métadonnée UX uniquement) */
const ALLOWED_BRANDS = ["visa", "mastercard", "paypal"] as const;
type AllowedBrand = (typeof ALLOWED_BRANDS)[number];

function sanitizeBrand(input: unknown): AllowedBrand | undefined {
  if (typeof input !== "string") return undefined;
  const v = input.trim().toLowerCase();
  return (ALLOWED_BRANDS as readonly string[]).includes(v)
    ? (v as AllowedBrand)
    : undefined;
}

/* ────────────────────────────────────────────────────────────────── */
/* Devises / pays (AccountPe)                                        */
/* ────────────────────────────────────────────────────────────────── */

const BUYER_CURRENCY: Record<string, { currency: string; eurRate: number }> = {
  CM: { currency: "XAF", eurRate: 655.96 },
  CG: { currency: "XAF", eurRate: 655.96 },
  CD: { currency: "CDF", eurRate: 2800 },
  SN: { currency: "XOF", eurRate: 655.96 },
  CI: { currency: "XOF", eurRate: 655.96 },
  GA: { currency: "XAF", eurRate: 655.96 },
  NG: { currency: "NGN", eurRate: 1750 },
  TG: { currency: "XOF", eurRate: 655.96 },
  BJ: { currency: "XOF", eurRate: 655.96 },
  ML: { currency: "XOF", eurRate: 655.96 },
  NE: { currency: "XOF", eurRate: 655.96 },
  GH: { currency: "GHS", eurRate: 16 },
  KE: { currency: "KES", eurRate: 140 },
  UG: { currency: "UGX", eurRate: 3900 },
  TZ: { currency: "TZS", eurRate: 2700 },
  ZM: { currency: "ZMW", eurRate: 27 },
  RW: { currency: "RWF", eurRate: 1350 },
  BF: { currency: "XOF", eurRate: 655.96 },
};

const PAYMENT_COUNTRY_NAMES: Record<string, string> = {
  CM: "Cameroun", CG: "Congo-Brazzaville", CD: "République démocratique du Congo",
  SN: "Sénégal", CI: "Côte d'Ivoire", GA: "Gabon", NG: "Nigéria", TG: "Togo",
  BJ: "Bénin", ML: "Mali", NE: "Niger", GH: "Ghana", KE: "Kenya", UG: "Ouganda",
  TZ: "Tanzanie", ZM: "Zambie", RW: "Rwanda", BF: "Burkina Faso",
};

type AdminPaymentMethod = { key: string; label: string; enabled: boolean };
type AdminPaymentCountry = { code: string; name: string; currency: string; enabled: boolean; methods: AdminPaymentMethod[] };
type AdminPaymentProvider = { key: PaymentAvailabilityKey; label: string; description: string; availabilityMode: "all" | "selected"; allowedCountryCodes: string[]; countries: AdminPaymentCountry[] };
const NELSIUS_COUNTRIES_CACHE_REF = () => firestoreDb.collection("platformSettings").doc("nelsiusCountries");
let nelsiusCountriesCache: {
  expiresAt: number;
  countries: Array<{ code: string; name: string; currency: string; operators: string[] }>;
} = { expiresAt: 0, countries: [] };

async function getNelsiusCountries(forceRefresh = false, allowStale = true) {
  const now = Date.now();
  if (!forceRefresh && nelsiusCountriesCache.expiresAt > now && nelsiusCountriesCache.countries.length) {
    return nelsiusCountriesCache.countries;
  }

  let persistedCountries: Array<{ code: string; name: string; currency: string; operators: string[] }> = [];
  let persistedAge = Number.POSITIVE_INFINITY;
  try {
    const snapshot = await NELSIUS_COUNTRIES_CACHE_REF().get();
    if (snapshot.exists) {
      const cached = snapshot.data() || {};
      persistedCountries = (Array.isArray(cached.countries) ? cached.countries : []).map((row: any) => ({
        code: String(row.code || "").trim().toUpperCase(),
        name: String(row.name || "").trim(),
        currency: String(row.currency || "").trim().toUpperCase(),
        operators: Array.isArray(row.operators) ? row.operators.map((value: unknown) => String(value).trim()).filter(Boolean) : [],
      })).filter((row: any) => row.code && row.name && row.currency);
      const updatedAtMs = Number(cached.updatedAtMs || 0);
      if (updatedAtMs > 0) persistedAge = Math.max(0, now - updatedAtMs);
    }
  } catch (error) {
    console.warn("[Payment countries] NelsiusPay shared cache unavailable:", error);
  }

  if (!forceRefresh && persistedCountries.length && persistedAge <= ASHTECH_COUNTRIES_CACHE_TTL_MS) {
    nelsiusCountriesCache = { countries: persistedCountries, expiresAt: now + ASHTECH_COUNTRIES_CACHE_TTL_MS };
    return persistedCountries;
  }

  try {
    const countries = await getNelsiusPublicPaymentCountries();
    const updatedAtMs = Date.now();
    nelsiusCountriesCache = { countries, expiresAt: updatedAtMs + ASHTECH_COUNTRIES_CACHE_TTL_MS };
    await NELSIUS_COUNTRIES_CACHE_REF().set({
      countries, updatedAtMs, updatedAt: new Date().toISOString(),
    }, { merge: true }).catch((error: unknown) => {
      console.warn("[Payment countries] NelsiusPay shared cache save failed:", error);
    });
    return countries;
  } catch (error) {
    if (allowStale && persistedCountries.length && persistedAge <= ASHTECH_COUNTRIES_STALE_TTL_MS) {
      nelsiusCountriesCache = { countries: persistedCountries, expiresAt: Date.now() + 60 * 1000 };
      console.warn("[Payment countries] Using the last saved NelsiusPay catalogue:", error);
      return persistedCountries;
    }
    throw error;
  }
}


export async function getPaymentProviderCatalogsForAdmin(): Promise<AdminPaymentProvider[]> {
  const settings = await readPaymentAvailabilitySettings();
  const savedCountries = settings.countries || {};
  const savedScopes = settings.countryScopes || {};
  const localCountries = Object.entries(BUYER_CURRENCY).map(([code, info]) => ({
    code, name: PAYMENT_COUNTRY_NAMES[code] || code, currency: info.currency,
  }));
  const withStoredAvailability = (
    providerKey: PaymentAvailabilityKey,
    country: { code: string; name: string; currency: string },
    methods: Array<{ key: string; label: string }>
  ): AdminPaymentCountry => {
    const stored = savedCountries?.[providerKey]?.[country.code] || {};
    const storedMethods = stored.methods || {};
    const scope = savedScopes?.[providerKey] || {};
    const availabilityMode = scope.mode === "selected" ? "selected" : "all";
    const allowedCountryCodes = Array.isArray(scope.allowedCountryCodes)
      ? scope.allowedCountryCodes.map((value: unknown) => String(value).trim().toUpperCase())
      : [];
    return {
      ...country,
      enabled: availabilityMode === "selected"
        ? allowedCountryCodes.includes(country.code)
        : stored.enabled !== false,
      methods: methods.map(method => ({ ...method, enabled: storedMethods[method.key] !== false })),
    };
  };
  const providerScope = (providerKey: PaymentAvailabilityKey) => {
    const scope = savedScopes?.[providerKey] || {};
    return {
      availabilityMode: scope.mode === "selected" ? "selected" as const : "all" as const,
      allowedCountryCodes: Array.isArray(scope.allowedCountryCodes)
        ? scope.allowedCountryCodes.map((value: unknown) => String(value).trim().toUpperCase())
        : [],
    };
  };

  let nelsiusCountries: Array<{ code: string; name: string; currency: string; operators: string[] }> = [];
  let thirdProviderCountries: Array<{ code: string; name: string; currency: string; operators: string[] }> = [];
  const [nelsiusResult, thirdProviderResult] = await Promise.allSettled([
    getNelsiusCountries(false, true),
    getAshtechCountries(false, true),
  ]);
  if (nelsiusResult.status === "fulfilled") nelsiusCountries = nelsiusResult.value;
  else console.warn("[Payment countries] NelsiusPay catalogue unavailable to admin:", nelsiusResult.reason);
  if (thirdProviderResult.status === "fulfilled") thirdProviderCountries = thirdProviderResult.value;
  else console.warn("[Payment countries] Third-provider country catalogue unavailable to admin:", thirdProviderResult.reason);

  return [
    {
      key: "payment_mobile_money",
      label: "Mobile Money — AccountPe",
      description: "Pays et disponibilité du paiement Mobile Money.",
      ...providerScope("payment_mobile_money"),
      countries: localCountries.map(country => withStoredAvailability("payment_mobile_money", country, [
        { key: "mobile_money", label: "Mobile Money" },
      ])),
    },
    {
      key: "payment_card",
      label: "Cartes bancaires — NelsiusPay",
      description: "Pays chargés en temps réel depuis le catalogue du fournisseur, avec réglage par marque.",
      ...providerScope("payment_card"),
      countries: nelsiusCountries.map(country => withStoredAvailability("payment_card", country, [
        { key: "visa", label: "Visa" },
        { key: "mastercard", label: "Mastercard" },
        { key: "paypal", label: "PayPal" },
      ])),
    },
    {
      key: "payment_ashtech",
      label: "Paiement Afrique et cryptomonnaie — AshTech Pay",
      description: "Pays et moyens de paiement chargés depuis le catalogue du fournisseur.",
      ...providerScope("payment_ashtech"),
      countries: thirdProviderCountries.map(country => withStoredAvailability("payment_ashtech", country, country.operators.map(operator => ({
        key: operator, label: operator,
      })))),
    },
  ];
}


function formatTopup(t: any) {
  const { provider, providerResponse, providerReference, ashtechTransactionId, externalId, ...publicTopup } = t;
  const safeTopup = provider === "ashtechpay"
    ? {
        ...publicTopup,
        method: "africa_crypto",
        ...(publicTopup.providerMessage
          ? { providerMessage: sanitizeAshtechPublicMessage(publicTopup.providerMessage) }
          : {}),
        ...(publicTopup.failureReason
          ? { failureReason: sanitizeAshtechPublicMessage(publicTopup.failureReason, "Le paiement n'a pas abouti.") }
          : {}),
      }
    : { ...publicTopup, externalId };
  return {
    ...safeTopup,
    amountEur:
      typeof t.amountEur === "string"
        ? parseFloat(t.amountEur)
        : t.amountEur ?? 0,
  };
}

async function atomicFail(topupId: string): Promise<boolean> {
  const ref = firestoreDb.collection("topups").doc(topupId);
  try {
    return await firestoreDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data()?.status !== "pending") return false;
      transaction.update(ref, { status: "failed", failedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return true;
    });
  } catch (error) {
    console.error("[topups] Atomic failure transition error:", topupId, error);
    return false;
  }
}

async function notifyTopupStatus(topup: any, status: "completed" | "failed"): Promise<void> {
  const userId = String(topup.userId ?? "");
  const topupId = String(topup.id ?? "");
  if (!userId || !topupId) return;
  const amount = Number.parseFloat(String(topup.amountEur ?? 0));
  const amountLabel = (Number.isFinite(amount) ? amount : 0).toFixed(2).replace(".", ",") + " €";
  const completed = status === "completed";
  const title = completed ? "Recharge confirmée" : "Paiement non abouti";
  const message = completed
    ? "Votre recharge de " + amountLabel + " a été confirmée et créditée sur votre solde Texerra."
    : "Votre paiement de " + amountLabel + " n’a pas abouti. Votre solde n’a pas été modifié.";
  const url = "/wallet?topup=" + encodeURIComponent(topupId) + "&result=" + (completed ? "credited" : "failed");
  const userRef = firestoreDb.collection("users").doc(userId);
  const notificationRef = userRef.collection("notifications").doc("topup-" + topupId + "-" + status);
  const now = new Date().toISOString();

  const created = await firestoreDb.runTransaction(async (transaction) => {
    const existing = await transaction.get(notificationRef);
    if (existing.exists) return false;
    transaction.set(notificationRef, {
      id: notificationRef.id, type: "topup_status", title, message, url,
      topupId, status, source: "automatic", read: false, createdAt: now,
    });
    return true;
  });
  if (!created) return;

  await recordUserCommunication(userId, {
    channel: "in_app", status: "sent", source: topup.creditSource === "manual_admin" ? "manual" : "automatic",
    eventKey: "topup-in-app-" + topupId + "-" + status,
    templateId: "topup_" + status, subject: title, message,
    recipient: String(topup.email ?? ""), recipientName: String(topup.name ?? ""),
    notificationId: notificationRef.id, topupId,
  }).catch((error) => console.error("[topups] In-app status history error:", error));

  try {
    const result=await sendUserPush(userId,{title,body:message,url,type:"topup_status",
      tag:"topup-"+topupId+"-"+status,notificationId:notificationRef.id});
    if(result.successCount>0)await notificationRef.set({pushSentAt:new Date().toISOString()},{merge:true});
    if(result.successCount>0||result.failureCount>0){
      await recordUserCommunication(userId,{channel:"push",status:result.successCount>0?"sent":"failed",source:topup.creditSource === "manual_admin" ? "manual" : "automatic",
        eventKey:"topup-push-"+topupId+"-"+status,templateId:"topup_"+status,subject:title,message,
        notificationId:notificationRef.id,topupId,pushSuccessCount:result.successCount,pushFailureCount:result.failureCount,
        ...(result.receiptKey?{pushReceiptKey:result.receiptKey}:{})})
        .catch(error=>console.error("[topups] Push status history error:",error));
    }
  } catch (error) {
    console.error("[topups] Status push failed:", topupId, error);
  }
}

function isAuthorizedTopupSchedule(req: any): boolean {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.authorization === "Bearer " + secret);
}

router.get("/availability", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  try {
    const settings = await readPaymentAvailabilitySettings();
    res.json({ items: normalizePaymentAvailability(settings), countries: settings.countries || {}, countryScopes: settings.countryScopes || {} });
  } catch (error) {
    console.error("[topups] Payment availability read error:", error);
    res.status(503).json({ error: "Impossible de charger les moyens de paiement." });
  }
});

router.get("/ashtech/countries", requireAuth, async (_req, res) => {
  try {
    const countries = await getAshtechCountries(false, true);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.json({ countries });
  } catch (error) {
    console.error("[Payment countries] Countries:", error);
    res.status(502).json({ error: "Impossible de charger les pays et moyens de paiement pour le moment." });
  }
});

router.post("/ashtech/checkout", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  let createdTopupRef: any = null;
  try {
    await assertPaymentMethodEnabled("payment_ashtech");
    if (!process.env.ASHTECH_WEBHOOK_SECRET) {
      res.status(503).json({ error: "Le paiement n'est pas disponible pour le moment. Veuillez réessayer plus tard." });
      return;
    }
    const amountEur = Number(req.body?.amountEur);
    const name = String(req.body?.name || "").trim().slice(0, 120);
    const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 180);
    const mobile = String(req.body?.mobile || "").replace(/[^0-9]/g, "");
    const countryIso = String(req.body?.countryIso || "").trim().toUpperCase();
    const operator = String(req.body?.operator || "").trim();
    if (!Number.isFinite(amountEur) || amountEur < 0.5 || amountEur > 500) {
      res.status(400).json({ error: "Montant invalide (min 0,50 €, max 500 €)." });
      return;
    }
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || mobile.length < 7 || mobile.length > 15 || !countryIso || !operator) {
      res.status(400).json({ error: "Nom, email, téléphone, pays et opérateur sont requis." });
      return;
    }
    const countries = await getAshtechCountries(true, false);
    const country = countries.find((item: any) => item.code === countryIso);
    if (!country || !country.operators.includes(operator)) {
      res.status(400).json({ error: "Pays ou moyen de paiement non pris en charge." });
      return;
    }
    await assertPaymentCountryMethodEnabled("payment_ashtech", countryIso, operator);
    const rate = getAshtechCurrencyRate(country.currency);
    const providerAmount = Math.ceil(amountEur * rate * PAYMENT_FEE_RATE);
    const topupId = crypto.randomUUID();
    const reference = "TEX-AST-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex").toUpperCase();
    const topupRef = firestoreDb.collection("topups").doc(topupId);
    createdTopupRef = topupRef;
    const notifyUrl = getAppBaseUrl() + "/api/topups/ashtech/webhook?token=" + encodeURIComponent(process.env.ASHTECH_WEBHOOK_SECRET);
    const topupData = {
      id: topupId, userId, name, email,
      amountEur: amountEur.toFixed(4), amountEurNum: amountEur, requestedAmountEur: amountEur,
      provider: "ashtechpay", method: "ashtechpay",
      providerAmount, providerCurrency: country.currency,
      countryIso, countryName: country.name, operator, mobile,
      reference, externalId: reference, notifyUrl,
      status: "pending",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    await topupRef.set(topupData);
    const response = await callAshtechPay("/v1/collect", "POST", {
      user_id: ASHTECH_MERCHANT_USER_ID,
      amount: providerAmount,
      currency: country.currency,
      phone: mobile,
      operator,
      country_code: countryIso,
      reference,
      notify_url: notifyUrl,
    });

    if (response.status === 400 && String(response.data?.error || "").toLowerCase() === "otp_required") {
      const providerReference = String(response.data?.reference || reference).trim();
      await topupRef.set({
        status: "otp_required",
        providerReference,
        ussdCode: response.data?.ussd_code || null,
        providerMessage: "Un code de validation est requis.",
        providerResponse: JSON.stringify(response.data).slice(0, 2000),
        updatedAt: new Date().toISOString(),
      }, { merge: true });
      res.json({ topupId, status: "otp_required", providerMessage: "Un code de validation est requis.", ussdCode: response.data?.ussd_code || null });
      return;
    }
    if (!response.ok) throw new Error("Le paiement n'a pas pu être initié. Vérifiez les informations et réessayez.");
    const data = unwrapAshtechData(response.data);
    const transactionId = String(data.transaction_id || data.id || "").trim();
    if (!transactionId) throw new Error("AshTech Pay n’a pas retourné d’identifiant de transaction.");
    const flow = String(data.flow || "").toLowerCase() === "wave" ? "wave" : "ussd_push";
    await topupRef.set({
      status: "pending",
      ashtechTransactionId: transactionId,
      providerReference: data.reference || reference,
      flow,
      waveUrl: data.wave_url || null,
      paymentUrl: data.wave_url || null,
      providerResponse: JSON.stringify(data).slice(0, 2000),
      updatedAt: new Date().toISOString(),
    }, { merge: true });
    res.json({ topupId, status: "pending", flow, waveUrl: data.wave_url || null, message: flow === "wave" ? "Ouvrez la page de paiement pour terminer la transaction." : "Validez la demande sur votre téléphone." });
  } catch (error: any) {
    console.error("[AshTech Pay] Checkout:", error);
    if (createdTopupRef) {
      await createdTopupRef.set({
        status: "failed",
        failureReason: String(error?.message || "Impossible d'initier le paiement AshTech.").slice(0, 300),
        failedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }, { merge: true }).catch((saveError: unknown) => console.error("[AshTech Pay] Failed-init record update:", saveError));
    }
    res.status(error?.maintenance ? 503 : 502).json({
      error: error?.maintenance ? error.message : "Impossible d'initier le paiement. Veuillez réessayer.",
    });
  }
});

router.post("/ashtech/otp", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const topupId = String(req.body?.topupId || "").trim();
  const otp = String(req.body?.otp || "").trim();
  if (!topupId || !/^[0-9]{3,10}$/.test(otp)) {
    res.status(400).json({ error: "Référence et code OTP valide requis." });
    return;
  }
  try {
    const topupRef = firestoreDb.collection("topups").doc(topupId);
    const snap = await topupRef.get();
    if (!snap.exists || snap.data()?.userId !== userId) {
      res.status(404).json({ error: "Recharge introuvable." });
      return;
    }
    const topup = { id: snap.id, ...snap.data() } as any;
    if (topup.provider !== "ashtechpay" || topup.status !== "otp_required" || !topup.providerReference) {
      res.status(409).json({ error: "Cette recharge n’attend pas de code OTP." });
      return;
    }
    const response = await callAshtechPay("/v1/collect", "POST", {
      user_id: ASHTECH_MERCHANT_USER_ID,
      amount: Number(topup.providerAmount),
      currency: topup.providerCurrency,
      phone: topup.mobile,
      operator: topup.operator,
      country_code: topup.countryIso,
      otp,
      reference: topup.providerReference,
      notify_url: topup.notifyUrl || (getAppBaseUrl() + "/api/topups/ashtech/webhook?token=" + encodeURIComponent(process.env.ASHTECH_WEBHOOK_SECRET || "")),
    });
    if (!response.ok) {
      if (String(response.data?.error || "").toLowerCase() === "otp_required") {
        await topupRef.set({ providerMessage: sanitizeAshtechPublicMessage(response.data?.message, "Code incorrect ou validation supplémentaire requise."), ussdCode: response.data?.ussd_code || topup.ussdCode || null, updatedAt: new Date().toISOString() }, { merge: true });
      }
      res.status(response.status >= 500 ? 502 : 400).json({ error: "Le code de validation n'a pas été accepté. Vérifiez-le et réessayez." });
      return;
    }
    const data = unwrapAshtechData(response.data);
    const transactionId = String(data.transaction_id || data.id || "").trim();
    if (!transactionId) throw new Error("AshTech Pay n’a pas retourné d’identifiant après validation OTP.");
    const flow = String(data.flow || "").toLowerCase() === "wave" ? "wave" : "ussd_push";
    await topupRef.set({
      status: "pending", ashtechTransactionId: transactionId,
      providerReference: data.reference || topup.providerReference,
      flow, waveUrl: data.wave_url || null, paymentUrl: data.wave_url || null,
      otpSubmittedAt: new Date().toISOString(),
      providerResponse: JSON.stringify(data).slice(0, 2000), updatedAt: new Date().toISOString(),
    }, { merge: true });
    res.json({ success: true, status: "pending", flow, waveUrl: data.wave_url || null, message: flow === "wave" ? "Ouvrez la page de paiement pour terminer la transaction." : "Code accepté. Validez la demande sur votre téléphone." });
  } catch (error: any) {
    console.error("[AshTech Pay] OTP:", error);
    res.status(502).json({ error: "La validation n'a pas pu être effectuée. Vérifiez le code et réessayez." });
  }
});

router.post("/ashtech/webhook", async (req, res) => {
  if (!ashtechWebhookRequestAuthenticated(req)) {
    res.status(401).json({ received: false, error: "Webhook AshTech non authentifié." });
    return;
  }
  const event = String(req.body?.event || "").trim().toLowerCase();
  const eventId = String(req.headers?.["x-ashtech-event-id"] || req.body?.event_id || "").trim();
  const reference = String(req.body?.merchant_reference || req.body?.reference || "").trim();
  const transactionId = String(req.body?.transaction_id || "").trim();
  if (!reference && !transactionId) {
    res.status(200).json({ received: true, ignored: true });
    return;
  }
  try {
    let topupDoc: any = null;
    if (reference) {
      let match = await firestoreDb.collection("topups").where("reference", "==", reference).limit(1).get();
      if (match.empty) match = await firestoreDb.collection("topups").where("providerReference", "==", reference).limit(1).get();
      if (!match.empty) topupDoc = match.docs[0];
    }
    if (!topupDoc && transactionId) {
      const match = await firestoreDb.collection("topups").where("ashtechTransactionId", "==", transactionId).limit(1).get();
      if (!match.empty) topupDoc = match.docs[0];
    }
    if (!topupDoc) {
      res.status(200).json({ received: true, ignored: true });
      return;
    }
    const topup = { id: topupDoc.id, ...topupDoc.data() } as any;
    if (topup.provider !== "ashtechpay") {
      res.status(200).json({ received: true, ignored: true });
      return;
    }
    const topupRef = firestoreDb.collection("topups").doc(topup.id);
    if (eventId && topup.lastWebhookEventId === eventId) {
      res.status(200).json({ received: true, duplicate: true });
      return;
    }
    if (event === "payment.failed") {
      const finalStatus = await applyAshtechProviderStatus(topup, {
        status: "failed",
        message: sanitizeAshtechPublicMessage(req.body?.message, "Paiement refusé ou annulé."),
      });
      await topupRef.set({
        lastWebhookEventId: eventId || null, lastWebhookEvent: event, lastWebhookAt: new Date().toISOString(),
      }, { merge: true });
      res.status(200).json({ received: true, status: finalStatus });
      return;
    }
    if (event && event !== "payment.completed" && event !== "payment.success") {
      res.status(200).json({ received: true, ignored: true });
      return;
    }
    const remoteId = transactionId || String(topup.ashtechTransactionId || "").trim();
    if (!remoteId) {
      res.status(503).json({ received: false, deferred: true });
      return;
    }
    const response = await callAshtechPay(
      "/v1/transaction/" + encodeURIComponent(remoteId) + "?user_id=" + encodeURIComponent(ASHTECH_MERCHANT_USER_ID),
      "GET"
    );
    if (!response.ok) {
      res.status(503).json({ received: false, deferred: true });
      return;
    }
    const providerData = unwrapAshtechData(response.data);
    if (normalizeAshtechStatus(providerData.status) !== "completed") {
      res.status(503).json({ received: false, deferred: true });
      return;
    }
    const finalStatus = await applyAshtechProviderStatus(topup, providerData, req.body?.amount);
    await topupRef.set({
      lastWebhookEventId: eventId || null, lastWebhookEvent: event || "payment.completed",
      lastWebhookAt: new Date().toISOString(),
    }, { merge: true });
    res.status(200).json({ received: true, status: finalStatus });
  } catch (error) {
    console.error("[AshTech Pay] Webhook:", error);
    res.status(503).json({ received: false, deferred: true });
  }
});

router.post("/scheduled/status-poll", async (req, res) => {
  if (!isAuthorizedTopupSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }

  const stateRef = firestoreDb.collection("notification_jobs").doc("topup-status");
  const stateSnap = await stateRef.get();
  const cursorId = String(stateSnap.data()?.lastTopupId ?? "");
  const baseQuery = () => firestoreDb.collection("topups")
    .where("status", "in", ["pending", "failed"]).orderBy("createdAt", "asc").limit(50);
  let query = baseQuery();
  if (cursorId) {
    const cursorDoc = await firestoreDb.collection("topups").doc(cursorId).get();
    if (cursorDoc.exists) query = query.startAfter(cursorDoc);
  }
  let pending = await query.get();
  if (pending.empty && cursorId) pending = await baseQuery().get();

  let checked = 0;
  let completedCount = 0;
  let failedCount = 0;
  let errors = 0;

  const checkOne = async (doc: any) => {
    const topup = { id: doc.id, ...doc.data() } as any;
    if (!topup.userId) return;
    if (topup.status === "failed") {
      if (topup.provider !== "ashtechpay") return;
      const savedUntil = Date.parse(String(topup.ashtechRetryUntil || ""));
      const failedAt = Date.parse(String(topup.failedAt || topup.updatedAt || topup.createdAt || ""));
      const retryUntil = Number.isFinite(savedUntil) && savedUntil > 0
        ? savedUntil : (Number.isFinite(failedAt) && failedAt > 0 ? failedAt + ASHTECH_FAILED_RETRY_WINDOW_MS : 0);
      if (retryUntil <= Date.now()) return;
    }
    let finalStatus: "completed" | "failed" | null = null;

    if (topup.provider === "nelsiuspay") {
      const reference = String(topup.reference ?? topup.externalId ?? "");
      if (!reference) return;
      const details = await getPaymentStatus(reference);
      checked++;
      if (details.currency !== "XAF") {
        console.warn("[topups] Unexpected NelsiusPay currency; status left pending:", topup.id, details.currency);
        return;
      }
      if (details.status === "completed") {
        if (await atomicCredit(topup.id, topup.userId, topup.amountEur)) finalStatus = "completed";
      } else if (details.status === "failed") {
        if (await atomicFail(topup.id)) finalStatus = "failed";
      }
    } else if (topup.provider === "ashtechpay") {
      const transactionId = String(topup.ashtechTransactionId || "");
      if (!transactionId) return;
      const response = await callAshtechPay("/v1/transaction/" + encodeURIComponent(transactionId) + "?user_id=" + encodeURIComponent(ASHTECH_MERCHANT_USER_ID), "GET");
      checked++;
      if (!response.ok) throw new Error("La vérification du paiement est momentanément indisponible.");
      const ashtechStatus = await applyAshtechProviderStatus(topup, unwrapAshtechData(response.data));
      if (ashtechStatus === "completed" || ashtechStatus === "failed") finalStatus = ashtechStatus;
    } else if (topup.provider === "accountpe") {
      const transactionId = String(topup.externalId ?? "");
      if (!transactionId) return;
      const result = await verifyPayment(transactionId);
      checked++;
      if (result.isPaid) {
        if (await atomicCredit(topup.id, topup.userId, topup.amountEur)) finalStatus = "completed";
      } else if (result.status === "failed" || result.status === "refunded") {
        if (await atomicFail(topup.id)) finalStatus = "failed";
      }
    }

    if (!finalStatus) return;
    if (topup.provider === "ashtechpay") {
      if (finalStatus === "completed") completedCount++; else failedCount++;
      return;
    }
    const latest = await firestoreDb.collection("topups").doc(topup.id).get();
    const currentTopup = { id: latest.id, ...latest.data(), name: topup.name, email: topup.email };
    await notifyTopupStatus(currentTopup, finalStatus);
    if (finalStatus === "completed") completedCount++; else failedCount++;
    const userDoc = await firestoreDb.collection("users").doc(topup.userId).get();
    const user = userDoc.data();
    if (user?.email) {
      await sendTopupEmailWithHistory(currentTopup, user, finalStatus === "completed" ? "credited" : "failed");
    }
  };

  for (let index = 0; index < pending.docs.length; index += 5) {
    const results = await Promise.allSettled(pending.docs.slice(index, index + 5).map(checkOne));
    for (const result of results) {
      if (result.status === "rejected") {
        errors++;
        console.error("[topups] Scheduled status check failed:", result.reason);
      }
    }
  }

  if (pending.docs.length && errors === 0) {
    await stateRef.set({ lastTopupId: pending.docs[pending.docs.length - 1].id, lastRunAt: new Date().toISOString() }, { merge: true });
  } else if (pending.empty) {
    await stateRef.set({ lastRunAt: new Date().toISOString() }, { merge: true });
  }
  res.json({ ok: true, candidates: pending.size, checked, completed: completedCount, failed: failedCount, errors });
});
/* ────────────────────────────────────────────────────────────────── */
/* Crédit atomique (inchangé)                                        */
/* ────────────────────────────────────────────────────────────────── */

async function atomicCredit(
  topupId: string,
  userId: string,
  amountEur: string | number
): Promise<boolean> {
  const topupRef = firestoreDb.collection("topups").doc(topupId);
  const userRef = firestoreDb.collection("users").doc(userId);
  const eurVal =
    typeof amountEur === "string" ? parseFloat(amountEur) : amountEur;

  try {
    return await firestoreDb.runTransaction(async (transaction) => {
      const topupDoc = await transaction.get(topupRef);
      const userDoc = await transaction.get(userRef);

      if (!topupDoc.exists) return false;
      const topupData = topupDoc.data();

      if (!topupData || String(topupData.userId ?? "") !== userId) return false;
      if (topupData.status === "completed" || topupData.creditedAt) return false;
      if (!["pending", "failed", "otp_required"].includes(String(topupData.status))) return false;
      if (!Number.isFinite(eurVal) || eurVal <= 0) return false;

      let currentBalance = 0;
      if (userDoc.exists) {
        currentBalance = Number.parseFloat(String(userDoc.data()?.balance ?? "0"));
        if (!Number.isFinite(currentBalance)) currentBalance = 0;
      }
      const newBalance = (currentBalance + eurVal).toFixed(4);
      const now = new Date().toISOString();

      transaction.update(topupRef, {
        status: "completed",
        amountEur: Number(eurVal).toFixed(4),
        amountEurNum: Number(Number(eurVal).toFixed(4)),
        creditedAt: now,
        completedAt: now,
        updatedAt: now,
        creditSource: "provider_verified",
        newBalanceAfterCredit: Number(newBalance),
      });

      if (userDoc.exists) {
        transaction.update(userRef, {
          balance: newBalance,
          updatedAt: new Date().toISOString(),
        });
      } else {
        transaction.set(userRef, {
          balance: newBalance,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }

      return true;
    });
  } catch (err) {
    console.error("Firestore transaction error in atomicCredit:", err);
    return false;
  }
}

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/topups                                                   */
/* ────────────────────────────────────────────────────────────────── */

router.get("/", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;

    const snapshot = await firestoreDb
      .collection("topups")
      .where("userId", "==", userId)
      .get();

    const topups = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    topups.sort(
      (a: any, b: any) =>
        new Date(b.createdAt || 0).getTime() -
        new Date(a.createdAt || 0).getTime()
    );

    res.json(topups.map(formatTopup));
  } catch (err) {
    console.error("Erreur lors de la récupération des recharges :", err);
    res
      .status(500)
      .json({ error: "Impossible de récupérer l'historique des recharges" });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/topups — création du paiement                           */
/* ────────────────────────────────────────────────────────────────── */

router.post("/", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const {
    amountEur,
    name,
    email,
    mobile,
    countryIso,
    paymentMethod = "mobile_money",
    brand,
  } = req.body as {
    amountEur?: number;
    name?: string;
    email?: string;
    mobile?: string;
    countryIso?: string;
    paymentMethod?: "mobile_money" | "card";
    brand?: string;
  };

  if (paymentMethod !== "card" && paymentMethod !== "mobile_money") {
    res.status(400).json({ error: "Moyen de paiement invalide." });
    return;
  }

  if (!amountEur || amountEur < 0.5 || amountEur > 500) {
    res
      .status(400)
      .json({ error: "Montant invalide (min 0.50€, max 500€)" });
    return;
  }

  if (!name || !email || !mobile) {
    res.status(400).json({ error: "Champs requis: name, email, mobile" });
    return;
  }

  const isoRaw =
    typeof countryIso === "string" ? countryIso.trim().toUpperCase() : "";

  if (!isoRaw && paymentMethod === "mobile_money") {
    res.status(400).json({
      error:
        "Le pays de paiement est requis. Veuillez sélectionner un pays.",
    });
    return;
  }

  const safeBrand = sanitizeBrand(brand);

  /* ═══════════════════════════════════════════════════════════════
   * CARTE / PAYPAL → NelsiusPay
   * ═══════════════════════════════════════════════════════════════ */
  if (paymentMethod === "card") {
    try {
      await assertPaymentMethodEnabled("payment_card");
      if (!safeBrand) throw new Error("Sélectionnez une marque de paiement valide.");
      const profile = await firestoreDb.collection("users").doc(userId).get();
      const profileCountryIso = String(profile.data()?.countryIso || "").trim().toUpperCase();
      await assertPaymentCountryMethodEnabled("payment_card", profileCountryIso, safeBrand);
    } catch (error: any) {
      res.status(503).json({ error: error?.message || "Le paiement par carte est momentanément indisponible." });
      return;
    }
    const topupId = crypto.randomUUID();
    const reference = `TEX-NELSIUS-${Date.now()}-${crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase()}`;

    try {
      const providerAmount = convertToXaf(amountEur, "EUR");
      const appUrl = getAppBaseUrl();

      const checkout = await createCheckout({
        amount: providerAmount,
        currency: "XAF",
        reference,
        return_url: `${appUrl}/api/topups/return?topupId=${topupId}&provider=nelsiuspay`,
        cancel_url: `${appUrl}/wallet?topup=${topupId}&result=failed`,
        customer_email: email,
        customer_phone: mobile.replace(/\D/g, ""),
        customer_name: name,
        description: `Texerra — recharge solde ${amountEur.toFixed(2)}€`,
      });

      const topupData: Record<string, unknown> = {
        id: topupId,
        userId,
        amountEur: amountEur.toFixed(4),
        amountEurNum: amountEur,
        providerAmount,
        providerCurrency: "XAF",
        provider: "nelsiuspay",
        method: "card",
        reference,
        conversionRate: NELSIUS_FX_RATES.EUR_TO_XAF,
        sourceCurrency: "EUR",
        status: "pending",
        paymentUrl: checkout.checkout_url,
        externalId: reference,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      /* Métadonnée UX : marque choisie côté client (visa/mc/paypal) */
      if (safeBrand) topupData.brand = safeBrand;

      await firestoreDb.collection("topups").doc(topupId).set(topupData);

      res.json({
        topupId,
        checkoutUrl: checkout.checkout_url,
        amountEur,
        provider: "nelsiuspay",
      });
    } catch (err) {
      const logger = (req as any).log || console;
      logger.error({ err }, "Failed to create NelsiusPay checkout link");
      res.status(502).json({
        error:
          "Impossible d'initier le paiement par carte. Veuillez réessayer.",
      });
    }
    return;
  }

  /* ═══════════════════════════════════════════════════════════════
   * MOBILE MONEY → AccountPe (inchangé)
   * ═══════════════════════════════════════════════════════════════ */

  try { await assertPaymentMethodEnabled("payment_mobile_money"); }
  catch (error: any) { res.status(503).json({ error: error?.message || "Le paiement Mobile Money est momentanément indisponible." }); return; }

  const currencyInfo = BUYER_CURRENCY[isoRaw];
  if (!currencyInfo) {
    res.status(400).json({ error: "Pays de paiement non supporté." });
    return;
  }
  try {
    await assertPaymentCountryMethodEnabled("payment_mobile_money", isoRaw, "mobile_money");
  } catch (error: any) {
    res.status(503).json({ error: error?.message || "Le paiement Mobile Money est indisponible dans ce pays." });
    return;
  }

  const isoUpper = isoRaw;
  const amountLocal = Math.ceil(
    amountEur * currencyInfo.eurRate * PAYMENT_FEE_RATE
  );

  const topupId = crypto.randomUUID();
  const transactionId = `TEX-TOP-${Date.now()}-${crypto
    .randomBytes(3)
    .toString("hex")}`;
  const serverUrl = getServerUrl();

  try {
    const { checkoutUrl } = await createPaymentLink({
      countryCode: isoUpper,
      name,
      email,
      mobile: mobile.replace(/\D/g, ""),
      amount: amountLocal,
      currency: currencyInfo.currency,
      transactionId,
      description: `Texerra — recharge solde ${amountEur.toFixed(2)}€`,
      callbackUrl: `${serverUrl}/api/topups/webhook`,
      redirectUrl: `${serverUrl}/api/topups/return?topupId=${topupId}`,
    });

    const topupData = {
      id: topupId,
      userId,
      amountEur: amountEur.toFixed(4),
      amountEurNum: amountEur,
      amountLocal,
      localCurrency: currencyInfo.currency,
      countryIso: isoUpper,
      feeRate: PAYMENT_FEE_RATE - 1,
      provider: "accountpe",
      method: "mobile_money",
      status: "pending",
      paymentUrl: checkoutUrl,
      externalId: transactionId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await firestoreDb.collection("topups").doc(topupId).set(topupData);

    res.json({ topupId, checkoutUrl, amountEur, provider: "accountpe" });
  } catch (err) {
    const logger = (req as any).log || console;
    logger.error({ err }, "Failed to create AccountPe topup link");
    res
      .status(502)
      .json({ error: "Impossible d'initier le paiement. Veuillez réessayer." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/topups/webhook — AccountPe                              */
/* ────────────────────────────────────────────────────────────────── */

router.post("/webhook", async (req, res) => {
  res.status(200).json({ received: true });

  const { transaction_id } = req.body as { transaction_id?: string };
  if (!transaction_id) return;

  try {
    const { isPaid } = await verifyPayment(transaction_id);
    if (!isPaid) return;

    const snapshot = await firestoreDb
      .collection("topups")
      .where("externalId", "==", transaction_id)
      .limit(1)
      .get();

    if (snapshot.empty) return;
    const topupDoc = snapshot.docs[0];
    const topup = { id: topupDoc.id, ...topupDoc.data() } as any;

    const credited = await atomicCredit(
      topup.id,
      topup.userId,
      topup.amountEur
    );

    if (credited) {
      await notifyTopupStatus(topup, "completed");
      const userDoc = await firestoreDb
        .collection("users")
        .doc(topup.userId)
        .get();
      if (userDoc.exists) {
        const u = userDoc.data() as any;
        if (u?.email) {
          await sendTopupEmailWithHistory(topup, u, "credited");
        }
      }
    }
  } catch (err) {
    console.error("Topup webhook error:", err);
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/topups/webhook/nelsiuspay                               */
/* ────────────────────────────────────────────────────────────────── */

router.post("/webhook/nelsiuspay", async (req, res) => {
  res.status(200).json({ received: true });

  const body = req.body as {
    event?: string;
    reference?: string;
    status?: string;
  };

  const reference = body.reference;
  if (!reference) return;

  try {
    const snapshot = await firestoreDb
      .collection("topups")
      .where("reference", "==", reference)
      .limit(1)
      .get();

    if (snapshot.empty) return;

    const topupDoc = snapshot.docs[0];
    const topup = { id: topupDoc.id, ...topupDoc.data() } as any;

    if (topup.provider !== "nelsiuspay") return;

    const details = await getPaymentStatus(reference);

    if (details.currency !== "XAF") {
      console.warn(
        `NelsiusPay webhook: devise inattendue ${details.currency} pour ${reference}`
      );
      return;
    }

    if (details.status === "completed") {
      const credited = await atomicCredit(
        topup.id,
        topup.userId,
        topup.amountEur
      );

      if (credited) {
        await notifyTopupStatus(topup, "completed");
        const userDoc = await firestoreDb
          .collection("users")
          .doc(topup.userId)
          .get();
        if (userDoc.exists) {
          const u = userDoc.data() as any;
          if (u?.email) {
            await sendTopupEmailWithHistory(topup, u, "credited");
          }
        }
      }
    } else if (details.status === "failed") {
      if (topup.status === "pending") {
        const failed = await atomicFail(topup.id);
        if (failed) {
          await notifyTopupStatus(topup, "failed");
          const userDoc = await firestoreDb
            .collection("users")
            .doc(topup.userId)
            .get();
          if (userDoc.exists) {
            const u = userDoc.data() as any;
            if (u?.email) {
              await sendTopupEmailWithHistory(topup, u, "failed");
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("NelsiusPay webhook error:", err);
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/topups/return                                            */
/* ────────────────────────────────────────────────────────────────── */

router.get("/return", async (req, res) => {
  const {
    topupId,
    transaction_id,
    provider,
  } = req.query as {
    topupId?: string;
    transaction_id?: string;
    provider?: string;
  };

  const serverUrl = getServerUrl();
  const frontendBase = serverUrl;

  if (!topupId && !transaction_id) {
    res.redirect(`${frontendBase}/wallet`);
    return;
  }

  try {
    let topup: any = null;

    if (topupId) {
      const doc = await firestoreDb
        .collection("topups")
        .doc(String(topupId))
        .get();
      if (doc.exists) {
        topup = { id: doc.id, ...doc.data() };
      }
    }

    if (!topup && transaction_id) {
      const snapshot = await firestoreDb
        .collection("topups")
        .where("externalId", "==", String(transaction_id))
        .limit(1)
        .get();
      if (!snapshot.empty) {
        topup = {
          id: snapshot.docs[0].id,
          ...snapshot.docs[0].data(),
        };
      }
    }

    if (!topup) {
      res.redirect(`${frontendBase}/wallet`);
      return;
    }

    if (topup.status === "completed") {
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=credited`
      );
      return;
    }

    if (topup.status === "failed") {
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=failed`
      );
      return;
    }

    if (topup.provider === "nelsiuspay") {
      const ref = topup.reference ?? (transaction_id as string | undefined);
      if (!ref) {
        res.redirect(`${frontendBase}/wallet?topup=${topup.id}`);
        return;
      }

      const details = await getPaymentStatus(ref);

      if (details.status === "completed") {
        const credited = await atomicCredit(
          topup.id,
          topup.userId,
          topup.amountEur
        );
        res.redirect(
          `${frontendBase}/wallet?topup=${topup.id}&result=credited`
        );

        if (credited) {
          await notifyTopupStatus(topup, "completed");
          const userDoc = await firestoreDb
            .collection("users")
            .doc(topup.userId)
            .get();
          if (userDoc.exists) {
            const u = userDoc.data() as any;
            if (u?.email) {
              await sendTopupEmailWithHistory(topup, u, "credited");
            }
          }
        }
        return;
      }

      if (details.status === "failed") {
        const failed = await atomicFail(topup.id);
        if (failed) {
          await notifyTopupStatus(topup, "failed");
        }
        res.redirect(
          `${frontendBase}/wallet?topup=${topup.id}&result=failed`
        );
        if (failed) {
          const userDoc = await firestoreDb
            .collection("users")
            .doc(topup.userId)
            .get();
          if (userDoc.exists) {
            const u = userDoc.data() as any;
            if (u?.email) {
              await sendTopupEmailWithHistory(topup, u, "failed");
            }
          }
        }
        return;
      }

      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=pending`
      );
      return;
    }

    const txId = topup.externalId ?? (transaction_id as string | undefined);
    if (!txId) {
      res.redirect(`${frontendBase}/wallet?topup=${topup.id}`);
      return;
    }

    const { isPaid, status: providerStatus } = await verifyPayment(txId);

    if (isPaid) {
      const credited = await atomicCredit(
        topup.id,
        topup.userId,
        topup.amountEur
      );
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=credited`
      );

      if (credited) {
      await notifyTopupStatus(topup, "completed");
        const userDoc = await firestoreDb
          .collection("users")
          .doc(topup.userId)
          .get();
        if (userDoc.exists) {
          const u = userDoc.data() as any;
          if (u?.email) {
            await sendTopupEmailWithHistory(topup, u, "credited");
          }
        }
      }
      return;
    }

    if (providerStatus === "failed") {
      const failed = await atomicFail(topup.id);
      if (failed) await notifyTopupStatus(topup, "failed");
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=failed`
      );
      if (failed) {
        const userDoc = await firestoreDb
          .collection("users")
          .doc(topup.userId)
          .get();
        if (userDoc.exists) {
          const u = userDoc.data() as any;
          if (u?.email) {
            await sendTopupEmailWithHistory(topup, u, "failed");
          }
        }
      }
      return;
    }

    res.redirect(`${frontendBase}/wallet?topup=${topup.id}&result=pending`);
  } catch (err) {
    console.error("Return handler error:", err);
    res.redirect(
      `${frontendBase}/wallet?topup=${topupId ?? ""}&result=pending`
    );
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/topups/:id/status                                        */
/* ────────────────────────────────────────────────────────────────── */

router.get("/:id/status", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;

  const doc = await firestoreDb
    .collection("topups")
    .doc(String(req.params.id))
    .get();
  if (!doc.exists) {
    res.status(404).json({ error: "Recharge introuvable" });
    return;
  }

  const topup = { id: doc.id, ...doc.data() } as any;

  if (topup.userId !== userId) {
    res.status(404).json({ error: "Recharge introuvable" });
    return;
  }

  const force = req.query.force === "true";
  const savedRetryUntil = Date.parse(String(topup.ashtechRetryUntil || ""));
  const failedAt = Date.parse(String(topup.failedAt || topup.updatedAt || topup.createdAt || ""));
  const ashtechRetryUntil = Number.isFinite(savedRetryUntil) && savedRetryUntil > 0
    ? savedRetryUntil : (Number.isFinite(failedAt) && failedAt > 0 ? failedAt + ASHTECH_FAILED_RETRY_WINDOW_MS : 0);
  const retryableAshtechFailure = topup.provider === "ashtechpay"
    && topup.status === "failed" && ashtechRetryUntil > Date.now();
  const shouldCheck =
    (topup.status === "pending" || force || retryableAshtechFailure) && !!topup.externalId;

  if (shouldCheck) {
    if (topup.provider === "ashtechpay") {
      try {
        if (!topup.ashtechTransactionId) {
          res.json(formatTopup(topup));
          return;
        }
        const response = await callAshtechPay(
          "/v1/transaction/" + encodeURIComponent(String(topup.ashtechTransactionId))
            + "?user_id=" + encodeURIComponent(ASHTECH_MERCHANT_USER_ID),
          "GET"
        );
        if (!response.ok) throw new Error("Impossible de vérifier le paiement pour le moment.");
        await applyAshtechProviderStatus(topup, unwrapAshtechData(response.data));
        const freshDoc = await firestoreDb.collection("topups").doc(topup.id).get();
        const freshTopup = { id: freshDoc.id, ...freshDoc.data() } as any;
        const freshSavedUntil = Date.parse(String(freshTopup.ashtechRetryUntil || ""));
        const freshFailedAt = Date.parse(String(freshTopup.failedAt || freshTopup.updatedAt || freshTopup.createdAt || ""));
        const freshRetryUntil = Number.isFinite(freshSavedUntil) && freshSavedUntil > 0
          ? freshSavedUntil : (Number.isFinite(freshFailedAt) && freshFailedAt > 0 ? freshFailedAt + ASHTECH_FAILED_RETRY_WINDOW_MS : 0);
        if (freshTopup.status === "failed" && freshRetryUntil > Date.now()) {
          res.json({
            ...formatTopup(freshTopup),
            status: "pending",
            providerStatus: "failed",
            ashtechRecoveryPending: true,
            ashtechRetryUntil: new Date(freshRetryUntil).toISOString(),
            providerMessage: "Le paiement est en cours de réconciliation auprès du fournisseur. Le portefeuille sera actualisé dès confirmation.",
          });
          return;
        }
        res.json(formatTopup(freshTopup));
        return;
      } catch (err) {
        const logger = (req as any).log || console;
        logger.warn?.({ err }, "AshTech status check failed (non-fatal)");
      }
    }
    try {
      if (topup.provider === "nelsiuspay") {
        const details = await getPaymentStatus(topup.reference);

        if (details.status === "completed") {
          const credited = await atomicCredit(topup.id, topup.userId, topup.amountEur);
          if (credited) await notifyTopupStatus(topup, "completed");
          const freshDoc = await firestoreDb
            .collection("topups")
            .doc(topup.id)
            .get();
          const fresh = { id: freshDoc.id, ...freshDoc.data() };
          res.json({ ...formatTopup(fresh), _justCredited: true });
          return;
        }

        if (details.status === "failed" && topup.status === "pending") {
          const failed = await atomicFail(topup.id);
          if (failed) await notifyTopupStatus(topup, "failed");

          const freshDoc = await firestoreDb
            .collection("topups")
            .doc(topup.id)
            .get();
          const fresh = { id: freshDoc.id, ...freshDoc.data() };
          res.json(formatTopup(fresh));
          return;
        }

        res.json(formatTopup(topup));
        return;
      }

      const { isPaid, status: providerStatus } = await verifyPayment(
        topup.externalId!
      );

      if (isPaid) {
        const credited = await atomicCredit(topup.id, topup.userId, topup.amountEur);
        if (credited) await notifyTopupStatus(topup, "completed");
        const freshDoc = await firestoreDb
          .collection("topups")
          .doc(topup.id)
          .get();
        const fresh = { id: freshDoc.id, ...freshDoc.data() };
        res.json({ ...formatTopup(fresh), _justCredited: true });
        return;
      }

      if (providerStatus === "failed" && topup.status === "pending") {
        const failed = await atomicFail(topup.id);
        if (failed) await notifyTopupStatus(topup, "failed");

        const freshDoc = await firestoreDb
          .collection("topups")
          .doc(topup.id)
          .get();
        const fresh = { id: freshDoc.id, ...freshDoc.data() };
        res.json(formatTopup(fresh));
        return;
      }
    } catch (err) {
      const logger = (req as any).log || console;
      logger.warn?.(
        { err },
        "Verify error during status check (non-fatal)"
      );
    }
  }

  res.json(formatTopup(topup));
});


/* ────────────────────────────────────────────────────────────────── */
/* Actions administrateur sur une recharge : vérification fournisseur
 * ou crédit manuel sur la transaction originale (idempotent).        */
/* ────────────────────────────────────────────────────────────────── */

router.patch("/admin/:id/status", requireAdmin, async (req, res) => {
  const topupId = String(req.params.id || "").trim();
  const status = String(req.body?.status || "").trim().toLowerCase();
  const reason = String(req.body?.reason || "").trim().slice(0, 1000);
  const allowedStatuses = new Set(["pending", "failed", "expired", "cancelled", "canceled", "rejected", "declined"]);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(topupId)) { res.status(400).json({ error: "Identifiant de recharge invalide." }); return; }
  if (!allowedStatuses.has(status)) { res.status(400).json({ error: "Ce statut ne peut pas être appliqué manuellement." }); return; }
  if (reason.length < 5) { res.status(400).json({ error: "Ajoutez un motif d’au moins 5 caractères pour tracer ce changement." }); return; }
  try {
    const topupRef = firestoreDb.collection("topups").doc(topupId);
    const historyRef = firestoreDb.collection("admin_topup_adjustments").doc();
    const admin = (req as any).firebaseUser || {};
    const now = new Date().toISOString();
    let previousStatus = "";
    await firestoreDb.runTransaction(async (transaction) => {
      const topupSnap = await transaction.get(topupRef);
      if (!topupSnap.exists) throw new Error("Recharge introuvable.");
      const current = topupSnap.data() || {};
      if (current.status === "completed" || current.creditedAt || current.manualCreditAt) {
        throw new Error("Cette recharge est déjà réussie ou créditée ; son statut est verrouillé.");
      }
      previousStatus = String(current.status || "unknown");
      transaction.update(topupRef, {
        status,
        adminStatusChangedAt: now,
        adminStatusChangedBy: String(admin.uid || ""),
        adminStatusChangedByEmail: String(admin.email || ""),
        adminStatusChangeReason: reason,
        updatedAt: now,
      });
      transaction.set(historyRef, {
        id: historyRef.id, topupId, userId: String(current.userId || ""),
        action: "status_change", previousStatus, newStatus: status, reason,
        adminUid: String(admin.uid || ""), adminEmail: String(admin.email || ""), createdAt: now,
      });
    });
    res.json({ ok: true, id: topupId, previousStatus, status });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Impossible de modifier le statut.";
    const statusCode = /introuvable|réussie|créditée|verrouillé/i.test(message) ? 409 : 500;
    console.error("[topups/admin:status]", topupId, error);
    res.status(statusCode).json({ error: message });
  }
});

router.post("/admin/:id/verify", requireAdmin, async (req, res) => {
  const topupId = String(req.params.id || "").trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(topupId)) { res.status(400).json({ error: "Identifiant de recharge invalide." }); return; }
  try {
    const topupRef = firestoreDb.collection("topups").doc(topupId);
    const snap = await topupRef.get();
    if (!snap.exists) { res.status(404).json({ error: "Recharge introuvable." }); return; }
    const topup = { id: snap.id, ...snap.data() } as any;
    let providerStatus = String(topup.status || "pending");
    let providerMessage = "";
    let credited = false;

    if (topup.status === "completed" || topup.creditedAt) {
      res.json({ ok: true, status: "completed", providerStatus: "completed", alreadyCredited: true, topup: formatTopup(topup) });
      return;
    }

    if (topup.provider === "ashtechpay") {
      const remoteId = String(topup.ashtechTransactionId || "").trim();
      if (!remoteId) { res.status(422).json({ error: "Le fournisseur n’a pas fourni d’identifiant de transaction vérifiable. Vérifiez la référence et le parcours OTP." }); return; }
      const response = await callAshtechPay("/v1/transaction/" + encodeURIComponent(remoteId) + "?user_id=" + encodeURIComponent(ASHTECH_MERCHANT_USER_ID), "GET");
      if (!response.ok) throw new Error(response.data?.message || response.data?.error || "La vérification auprès du fournisseur a échoué.");
      const providerData = unwrapAshtechData(response.data);
      providerStatus = normalizeAshtechStatus(providerData.status);
      const finalStatus = await applyAshtechProviderStatus(topup, providerData);
      credited = finalStatus === "completed";
      providerMessage = sanitizeAshtechPublicMessage(providerData.message || providerData.reason || "", "Statut reçu du fournisseur.");
    } else if (topup.provider === "nelsiuspay") {
      if (!topup.reference) throw new Error("La référence NelsiusPay de cette recharge est absente.");
      const details = await getPaymentStatus(String(topup.reference));
      providerStatus = String(details?.status || "pending").trim().toLowerCase();
      if (["completed", "success", "successful", "paid", "confirmed"].includes(providerStatus)) {
        credited = await atomicCredit(topupId, String(topup.userId), topup.amountEur);
        if (!credited) { const fresh = await topupRef.get(); credited = fresh.data()?.status === "completed" || !!fresh.data()?.creditedAt; }
        if (credited) {
          const fresh = await topupRef.get(); const data = { id: fresh.id, ...fresh.data() };
          await notifyTopupStatus(data, "completed");
          const userDoc = await firestoreDb.collection("users").doc(String(topup.userId)).get();
          if (userDoc.exists && userDoc.data()?.email) await sendTopupEmailWithHistory(data, userDoc.data(), "credited");
        }
      } else if (["failed", "expired", "cancelled", "canceled", "rejected", "declined"].includes(providerStatus)) {
        await atomicFail(topupId);
      }
    } else {
      const externalId = String(topup.externalId || "").trim();
      if (!externalId) throw new Error("La référence de paiement du fournisseur est absente.");
      const result = await verifyPayment(externalId);
      providerStatus = String(result?.status || (result?.isPaid ? "completed" : "pending")).trim().toLowerCase();
      if (result?.isPaid) {
        credited = await atomicCredit(topupId, String(topup.userId), topup.amountEur);
        if (!credited) { const fresh = await topupRef.get(); credited = fresh.data()?.status === "completed" || !!fresh.data()?.creditedAt; }
        if (credited) {
          const fresh = await topupRef.get(); const data = { id: fresh.id, ...fresh.data() };
          await notifyTopupStatus(data, "completed");
          const userDoc = await firestoreDb.collection("users").doc(String(topup.userId)).get();
          if (userDoc.exists && userDoc.data()?.email) await sendTopupEmailWithHistory(data, userDoc.data(), "credited");
        }
      } else if (["failed", "expired", "cancelled", "canceled", "rejected", "declined"].includes(providerStatus)) {
        await atomicFail(topupId);
      }
    }

    const now = new Date().toISOString();
    const claimRef = firestoreDb.collection("topup_claims").doc(topupId);
    const claimSnap = await claimRef.get();
    if (claimSnap.exists) await claimRef.set({
      lastProviderCheckAt: now, lastProviderStatus: providerStatus,
      ...(credited ? { status: "resolved", resolution: "provider_confirmed", resolvedAt: now } : {}),
      updatedAt: now,
    }, { merge: true });
    const fresh = await topupRef.get();
    const freshTopup = { id: fresh.id, ...fresh.data() } as any;
    res.json({ ok: true, status: freshTopup.status, providerStatus, providerMessage, credited: freshTopup.status === "completed" || !!freshTopup.creditedAt, topup: formatTopup(freshTopup) });
  } catch (error) {
    console.error("[topups/admin:verify]", topupId, error);
    res.status(502).json({ error: error instanceof Error ? error.message : "Impossible de vérifier cette recharge auprès du fournisseur." });
  }
});

router.post("/admin/:id/credit", requireAdmin, async (req, res) => {
  const topupId = String(req.params.id || "").trim();
  const reason = String(req.body?.reason || "").trim().slice(0, 1000);
  const customerNote = String(req.body?.note || "").trim().slice(0, 1200);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(topupId)) { res.status(400).json({ error: "Identifiant de recharge invalide." }); return; }
  if (reason.length < 5) { res.status(400).json({ error: "Ajoutez un motif comptable d’au moins 5 caractères." }); return; }
  try {
    const topupRef = firestoreDb.collection("topups").doc(topupId);
    const claimRef = firestoreDb.collection("topup_claims").doc(topupId);
    const adjustmentRef = firestoreDb.collection("admin_topup_adjustments").doc(topupId);
    const messageRef = claimRef.collection("messages").doc();
    const admin = (req as any).firebaseUser || {};
    const now = new Date().toISOString();
    let creditedAmount = 0;
    let creditedUserId = "";
    let previousStatus = "";
    await firestoreDb.runTransaction(async (transaction) => {
      const [topupSnap, adjustmentSnap, claimSnap] = await Promise.all([transaction.get(topupRef), transaction.get(adjustmentRef), transaction.get(claimRef)]);
      if (!topupSnap.exists) throw new Error("Recharge introuvable.");
      const current = topupSnap.data() || {};
      if (String(current.userId || "").trim() === "") throw new Error("Le propriétaire de cette recharge est absent.");
      if (current.status === "completed" || current.creditedAt || current.manualCreditAt || adjustmentSnap.exists) throw new Error("Cette recharge est déjà créditée. Aucun second crédit n’a été effectué.");
      const rawAmount = current.requestedAmountEur ?? current.amountEurNum ?? current.amountEur;
      const amount = Number(rawAmount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 5000) throw new Error("Le montant initial demandé est invalide. Crédit manuel annulé.");
      creditedUserId = String(current.userId); creditedAmount = Number(amount.toFixed(4)); previousStatus = String(current.status || "unknown");
      const userRef = firestoreDb.collection("users").doc(creditedUserId);
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists) throw new Error("Compte utilisateur introuvable. Aucun crédit effectué.");
      let balance = Number.parseFloat(String(userSnap.data()?.balance ?? "0"));
      if (!Number.isFinite(balance)) balance = 0;
      const nextBalance = Number((balance + creditedAmount).toFixed(4));
      const adminUid = String(admin.uid || "");
      const adminEmail = String(admin.email || "");
      transaction.update(userRef, { balance: nextBalance.toFixed(4), updatedAt: now });
      transaction.update(topupRef, {
        status: "completed", amountEur: creditedAmount.toFixed(4), amountEurNum: creditedAmount,
        creditedAt: now, completedAt: now, updatedAt: now, creditSource: "manual_admin",
        manualCreditAt: now, manualCreditedBy: adminUid, manualCreditedByEmail: adminEmail,
        manualCreditReason: reason, manualCreditOriginalStatus: previousStatus,
        manualCreditAmountEur: creditedAmount, newBalanceAfterCredit: nextBalance,
      });
      transaction.set(adjustmentRef, {
        id: adjustmentRef.id, topupId, userId: creditedUserId, action: "manual_credit",
        amountEur: creditedAmount, currency: "EUR", reason, previousStatus,
        adminUid, adminEmail, createdAt: now,
      });
      if (claimSnap.exists) {
        transaction.set(claimRef, { status: "resolved", resolution: "manual_credit", decision: "approved",
          adminDecisionNote: customerNote || null, decisionAt: now, resolvedAt: now,
          lastMessage: "Recharge créditée manuellement par l’administration.", lastMessageAt: now, updatedAt: now }, { merge: true });
        transaction.set(messageRef, { id: messageRef.id, authorId: adminUid, authorRole: "support",
          authorName: "Équipe Texerra", message: "Après vérification, nous avons crédité manuellement " + creditedAmount.toFixed(2) + " € sur votre portefeuille. Votre recharge est maintenant marquée comme créditée." + (customerNote ? "\n\nNote de l’équipe :\n" + customerNote : ""),
          createdAt: now, resolution: "manual_credit" });
      }
    });
    const [freshTopup, userDoc, claimDoc] = await Promise.all([
      topupRef.get(),
      firestoreDb.collection("users").doc(creditedUserId).get(),
      claimRef.get(),
    ]);
    const data = { id: freshTopup.id, ...freshTopup.data() };
    await notifyTopupStatus(data, "completed").catch((error) => console.error("[topups/admin:credit] notification error:", error));
    const userData = userDoc.data() || {};
    const customerEmail = String(userData.email || claimDoc.data()?.customerEmail || "").trim();
    if (userDoc.exists && customerEmail) {
      await sendTopupEmailWithHistory(data, { ...userData, email: customerEmail }, "credited").catch((error) => console.error("[topups/admin:credit] email error:", error));
      if (customerNote) {
        await sendAdminContactEmail({
          to: customerEmail,
          name: String(userData.name || "Client"),
          subject: "Votre réclamation de dépôt a été acceptée",
          message: "Après vérification, votre dépôt a été crédité manuellement à hauteur de " + creditedAmount.toFixed(2) + " €.\n\nNote de l’équipe :\n" + customerNote,
          dashboardUrl: "https://www.texerra.site/wallet",
        }).catch((error) => console.error("[topups/admin:credit] customer note email error:", error));
      }
    }
    res.json({ ok: true, status: "completed", amountEur: creditedAmount, topup: formatTopup(data) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Le crédit manuel a échoué.";
    const status = /déjà créditée|introuvable|invalide|absent/i.test(message) ? 409 : 500;
    console.error("[topups/admin:credit]", topupId, error);
    res.status(status).json({ error: message });
  }
});

export default router;