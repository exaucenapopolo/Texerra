/** Les anciennes commandes conservent le délai historique de cinq minutes. */
export const ORDER_CANCELLATION_DELAY_MS = 5 * 60 * 1000;
function toTimestamp(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim()) return new Date(value).getTime();
  if (value && typeof value === "object") {
    const record = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof record.toDate === "function") return record.toDate().getTime();
    if (Number.isFinite(record.seconds)) return Number(record.seconds) * 1000;
    if (Number.isFinite(record._seconds)) return Number(record._seconds) * 1000;
  }
  return Number.NaN;
}
export function getOrderCancellationRemainingMs(
  createdAt: unknown,
  now = Date.now(),
  cancellationAvailableAt?: unknown
): number | null {
  const created = toTimestamp(createdAt);
  const explicit = toTimestamp(cancellationAvailableAt);
  const target = Number.isFinite(explicit) && explicit > 0 ? explicit : created + ORDER_CANCELLATION_DELAY_MS;
  if (!Number.isFinite(created) || created <= 0 || !Number.isFinite(target) || !Number.isFinite(now)) return null;
  return Math.max(0, target - now);
}
