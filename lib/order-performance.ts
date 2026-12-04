import { firestoreDb } from "./firebase-admin.js";

export const MIN_RELIABLE_ORDER_SAMPLE = 10;
const LOOKBACK_DAYS = 90;
const CACHE_TTL_MS = 10 * 60_000;
const SHARED_CACHE_TTL_MS = 15 * 60_000;
const SHARED_CACHE_REF = firestoreDb.collection("system_cache").doc("service-country-performance-v1");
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

async function readSharedCache(): Promise<Map<string, CountrySample> | null> {
  try {
    const snapshot = await SHARED_CACHE_REF.get();
    const data = snapshot.data() ?? {};
    const cachedAt = valueMillis(data.cachedAt);
    if (!snapshot.exists || !cachedAt || Date.now() - cachedAt > SHARED_CACHE_TTL_MS || typeof data.payload !== "string") return null;
    const entries = JSON.parse(data.payload) as Array<[string, CountrySample]>;
    if (!Array.isArray(entries)) return null;
    return new Map(entries.filter((entry) => Array.isArray(entry) && typeof entry[0] === "string" && entry[1] && typeof entry[1].attempts === "number"));
  } catch (error) {
    console.warn("[order-performance] shared aggregate cache unavailable:", error);
    return null;
  }
}

async function getCache(): Promise<Map<string, CountrySample>> {
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const shared = await readSharedCache();
    if (shared) {
      cached = { data: shared, expiresAt: Date.now() + CACHE_TTL_MS };
      return shared;
    }
    const data = await loadPerformance();
    cached = { data, expiresAt: Date.now() + CACHE_TTL_MS };
    try {
      const payload = JSON.stringify([...data.entries()]);
      if (payload.length < 850_000) await SHARED_CACHE_REF.set({ cachedAt: new Date().toISOString(), payload });
    } catch (error) {
      console.warn("[order-performance] shared aggregate cache write failed:", error);
    }
    return data;
  })().finally(() => { inFlight = null; });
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

/** Public projection: exact sample and success/failure counts stay internal. */
export function publicPerformance(sample: CountrySample | undefined) {
  if (!sample) return { successRate: null, reliable: false };
  const reliable = sample.attempts >= MIN_RELIABLE_ORDER_SAMPLE;
  return {
    successRate: reliable ? Math.round((sample.successes / sample.attempts) * 1000) / 10 : null,
    reliable,
  };
}
