/**
 * Règle commune d'annulation manuelle des commandes.
 * Le contrôle serveur est obligatoire ; le client ne fait qu'afficher le délai.
 */
export const ORDER_CANCELLATION_DELAY_MS = 5 * 60 * 1000;

export function getOrderCancellationRemainingMs(
  createdAt: unknown,
  now: number = Date.now()
): number | null {
  let createdAtMs = Number.NaN;
  if (createdAt instanceof Date) createdAtMs = createdAt.getTime();
  else if (typeof createdAt === "number") createdAtMs = createdAt;
  else if (typeof createdAt === "string" && createdAt.trim()) createdAtMs = new Date(createdAt).getTime();
  else if (createdAt && typeof createdAt === "object") {
    const value = createdAt as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof value.toDate === "function") createdAtMs = value.toDate().getTime();
    else if (Number.isFinite(value.seconds)) createdAtMs = Number(value.seconds) * 1000;
    else if (Number.isFinite(value._seconds)) createdAtMs = Number(value._seconds) * 1000;
  }
  if (!Number.isFinite(createdAtMs) || createdAtMs <= 0 || !Number.isFinite(now)) return null;
  return Math.max(0, createdAtMs + ORDER_CANCELLATION_DELAY_MS - now);
}
