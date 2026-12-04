import { firestoreDb } from "./firebase-admin.js";

export const MIN_RELIABLE_ORDER_SAMPLE = 10;
const LOOKBACK_DAYS = 90;
const CACHE_TTL_MS = 5 * 60_000;
type CountrySample = { attempts: number; successes: number; failures: number };
let cached: { expiresAt: number; data: Map<string, CountrySample> } | null = null;
let inFlight: Promise<Map<string, CountrySample>> | null = null;

function valueMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toDate" in value && typeof (value as any).toDate === "function") {
    try { return (value as any).toDate().getTime(); } catch { return 0; }
  }
  const time = new Date(String(value ?? "")).getTime();
  return Number.isFinite(time) ? time : 0;
}
function isTerminal(status: string): boolean {
  return ["completed", "cancelled", "expired", "failed", "error"].includes(status);
}

/** Agrégation sur les 90 derniers jours, limitée aux 5 000 commandes les plus récentes.
 * Les commandes actives/en attente sont exclues du dénominateur.
 */
async function loadPerformance(): Promise<Map<string, CountrySample>> {
  const snapshot = await firestoreDb.collection("orders").orderBy("createdAt", "desc").limit(5000).get();
  const cutoff = Date.now() - LOOKBACK_DAYS * 24 * 60 * 60_000;
  const result = new Map<string, CountrySample>();
  for (const doc of snapshot.docs) {
    const order = doc.data();
    const createdAt = valueMillis(order.createdAt);
    const status = String(order.status ?? "").toLowerCase();
    if (!createdAt || createdAt < cutoff || !isTerminal(status)) continue;
    const serviceCode = String(order.serviceCode ?? "").trim().toLowerCase();
    const countryId = String(order.countryCode ?? "").trim();
    if (!serviceCode || !countryId) continue;
    const key = serviceCode + "|" + countryId;
    const row = result.get(key) ?? { attempts: 0, successes: 0, failures: 0 };
    row.attempts += 1;
    if (status === "completed") row.successes += 1;
    else row.failures += 1;
    result.set(key, row);
  }
  return result;
}

async function getCache(): Promise<Map<string, CountrySample>> {
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (inFlight) return inFlight;
  inFlight = loadPerformance()
    .then((data) => {
      cached = { data, expiresAt: Date.now() + CACHE_TTL_MS };
      return data;
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}

export async function getServiceCountryPerformance(serviceCode: string): Promise<Map<string, CountrySample>> {
  const normalized = String(serviceCode ?? "").trim().toLowerCase();
  if (!normalized) return new Map();
  const all = await getCache();
  const prefix = normalized + "|";
  const result = new Map<string, CountrySample>();
  for (const [key, value] of all) {
    if (key.startsWith(prefix)) result.set(key.slice(prefix.length), value);
  }
  return result;
}

export function publicPerformance(sample: CountrySample | undefined) {
  if (!sample) return { sampleSize: 0, successfulOrders: 0, successRate: null, reliable: false };
  const reliable = sample.attempts >= MIN_RELIABLE_ORDER_SAMPLE;
  return {
    sampleSize: sample.attempts,
    successfulOrders: sample.successes,
    successRate: reliable ? Math.round((sample.successes / sample.attempts) * 1000) / 10 : null,
    reliable,
  };
}
