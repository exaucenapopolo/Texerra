import { useEffect, useState, type Dispatch, type SetStateAction } from "react";

const STORAGE_PREFIX = "texerra:persist:v1:";
const DEFAULT_TTL = 30 * 24 * 60 * 60 * 1000;

export function readLocalValue<T>(key: string, fallback: T, ttl = DEFAULT_TTL): T {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { savedAt?: number; value?: T };
    if (!parsed || typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > ttl) {
      localStorage.removeItem(STORAGE_PREFIX + key);
      return fallback;
    }
    return parsed.value === undefined ? fallback : parsed.value;
  } catch {
    return fallback;
  }
}

export function writeLocalValue<T>(key: string, value: T): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify({ savedAt: Date.now(), value }));
  } catch {
    // Storage can be unavailable or full; never interrupt the user's action.
  }
}

export function removeLocalValue(key: string): void {
  try { localStorage.removeItem(STORAGE_PREFIX + key); } catch {}
}

export function usePersistentState<T>(
  key: string,
  initialValue: T,
  ttl = DEFAULT_TTL,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => readLocalValue(key, initialValue, ttl));
  useEffect(() => { writeLocalValue(key, value); }, [key, value]);
  return [value, setValue];
}

export const PUBLIC_QUERY_CACHE_KEY = "texerra:public-query-cache:v1";
export const PUBLIC_QUERY_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

export function isPublicCacheableQuery(queryKey: readonly unknown[]): boolean {
  const endpoint = typeof queryKey[0] === "string" ? queryKey[0] : "";
  return endpoint === "/api/services" ||
    endpoint === "/api/countries" ||
    endpoint === "/api/stats" ||
    endpoint === "/api/public/services" ||
    endpoint === "/api/public/countries";
}
