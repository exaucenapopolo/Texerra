import { FieldValue } from "firebase-admin/firestore";
import { firestoreDb } from "./firebase-admin.js";

export const DAILY_NOTIFICATION_EMAIL_LIMIT = 100;
export const DAILY_CAMPAIGN_EMAIL_LIMIT = 60;
export const DAILY_RETENTION_EMAIL_LIMIT = 30;
export const DAILY_PAYMENT_AVAILABILITY_EMAIL_LIMIT = 30;

export type NotificationMailReservation =
  | { reserved: true; reason: "reserved" }
  | { reserved: false; reason: "duplicate" | "quota_exhausted" | "user_not_found" };

/**
 * Réserve atomiquement un seul créneau de communication non transactionnelle.
 * Les emails de commande, de code SMS, de bienvenue et de support ne passent
 * volontairement pas par cette réservation : ils gardent leur priorité.
 */
export async function reserveNotificationMailSlot(
  userId: string,
  dateKey: string,
  campaignKey: string,
  cycleId?: string
): Promise<NotificationMailReservation> {
  const normalizedUserId = String(userId || "").trim();
  if (!normalizedUserId || !dateKey || !campaignKey) {
    return { reserved: false, reason: "user_not_found" };
  }

  const userRef = firestoreDb.collection("users").doc(normalizedUserId);
  const quotaRef = firestoreDb.collection("notification_mail_quotas").doc(dateKey);

  return firestoreDb.runTransaction(async (transaction) => {
    const [userSnap, quotaSnap] = await Promise.all([
      transaction.get(userRef),
      transaction.get(quotaRef),
    ]);

    if (!userSnap.exists) return { reserved: false, reason: "user_not_found" } as const;

    const user = userSnap.data() || {};
    const quota = quotaSnap.data() || {};
    const recipients = Array.isArray(quota.recipientIds) ? quota.recipientIds.map(String) : [];

    if (
      String(user.notificationEmailLastSentDate || "") === dateKey ||
      recipients.includes(normalizedUserId) ||
      (cycleId && String(user.notificationEmailCycleId || "") === cycleId)
    ) {
      return { reserved: false, reason: "duplicate" } as const;
    }

    const used = Math.max(0, Number(quota.usedCount || 0));
    const campaignUsed = Math.max(0, Number(quota.campaignUsedCount || 0));
    if (used >= DAILY_NOTIFICATION_EMAIL_LIMIT || campaignUsed >= DAILY_CAMPAIGN_EMAIL_LIMIT) {
      return { reserved: false, reason: "quota_exhausted" } as const;
    }

    const now = new Date().toISOString();
    transaction.set(quotaRef, {
      dateKey,
      usedCount: FieldValue.increment(1),
      campaignUsedCount: FieldValue.increment(1),
      recipientIds: FieldValue.arrayUnion(normalizedUserId),
      updatedAt: now,
    }, { merge: true });

    transaction.set(userRef, {
      notificationEmailLastSentDate: dateKey,
      notificationEmailLastSentAt: now,
      notificationEmailLastCampaign: campaignKey,
      ...(cycleId ? { notificationEmailCycleId: cycleId } : {}),
    }, { merge: true });

    return { reserved: true, reason: "reserved" } as const;
  });
}
