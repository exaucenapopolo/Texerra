import type { GrizzlyOrder } from "./grizzlysms.js";

function parseProviderTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value !== "string") return Number.NaN;

  const raw = value.trim();
  if (!raw) return Number.NaN;

  // Certains retours API utilisent un timestamp Unix (secondes ou millisecondes).
  if (/^[0-9]{10,13}$/.test(raw)) {
    const numeric = Number(raw);
    return raw.length <= 10 ? numeric * 1000 : numeric;
  }

  // Les dates GrizzlySMS "YYYY-MM-DD HH:mm:ss" sont interprétées comme UTC.
  const match = raw.match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})[ T]([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?$/);
  if (match) {
    const [, y, m, d, h, min, s] = match;
    return Date.UTC(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(s));
  }

  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function getActivationTiming(activation: GrizzlyOrder, now = Date.now()) {
  const start = parseProviderTimestamp(activation.activationTime);
  const cancel = parseProviderTimestamp(activation.activationCancel);
  const end = parseProviderTimestamp(activation.activationEnd);
  const cancelDelay = Number.isFinite(start) && Number.isFinite(cancel) && cancel >= start
    ? cancel - start : 5 * 60_000;
  const lifetime = Number.isFinite(start) && Number.isFinite(end) && end > start
    ? end - start : 20 * 60_000;
  return {
    cancelAvailableAt: new Date(now + cancelDelay).toISOString(),
    expiresAt: new Date(now + lifetime).toISOString(),
  };
}
