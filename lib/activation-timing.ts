import type { GrizzlyOrder } from "./grizzlysms.js";

function parseProviderTimestamp(value: string | undefined): number {
  if (!value) return Number.NaN;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return Number.NaN;
  const [, y, m, d, h, min, s] = match;
  return Date.UTC(Number(y), Number(m) - 1, Number(d), Number(h), Number(min), Number(s));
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
