import { FieldPath, type DocumentReference } from "firebase-admin/firestore";
import { firestoreDb } from "./firebase-admin.js";
import { DAILY_PAYMENT_AVAILABILITY_EMAIL_LIMIT, reserveNotificationMailSlot } from "./notification-mail-quota.js";
import { sendPaymentAvailabilityEmail } from "./mailer.js";
import { sendUserPush } from "./push-notifications.js";
import { notificationDateKey, recordUserCommunication } from "./user-communication-history.js";

const VALID_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PUSH_PAGE_SIZE = 40;
const EMAIL_CAMPAIGN_LIMIT = DAILY_PAYMENT_AVAILABILITY_EMAIL_LIMIT;

async function preparePaymentCandidates(jobRef: DocumentReference, job: Record<string, any>) {
  if (Array.isArray(job.targetUserIds)) return job.targetUserIds.map(String);

  const providerByKey: Record<string, string> = {
    payment_mobile_money: "accountpe",
    payment_card: "nelsiuspay",
    payment_ashtech: "ashtechpay",
  };
  const provider = providerByKey[String(job.providerKey)] || "";
  const countryCodes = new Set(
    (Array.isArray(job.countryCodes) ? job.countryCodes : [])
      .map((value: unknown) => String(value).trim().toUpperCase())
      .filter(Boolean)
  );
  const methodKeys = new Set(
    (Array.isArray(job.methodKeys) ? job.methodKeys : [])
      .map((value: unknown) => String(value).trim().toLowerCase())
      .filter(Boolean)
  );

  const topups = await firestoreDb.collection("topups")
    .orderBy("createdAt", "desc")
    .limit(1500)
    .get();

  const activity = new Map<string, { count: number; latest: string }>();
  const profileCountries = new Map<string, string>();
  for (const doc of topups.docs) {
    const data = doc.data();
    const userId = String(data.userId ?? "").trim();
    if (!userId) continue;
    if (provider && String(data.provider ?? "").toLowerCase() !== provider) continue;

    let countryCode = String(data.countryIso ?? data.country_code ?? "").trim().toUpperCase();
    if (countryCodes.size && !countryCode) {
      if (!profileCountries.has(userId)) {
        const userSnap = await firestoreDb.collection("users").doc(userId).get();
        profileCountries.set(userId, String(userSnap.data()?.countryIso ?? "").trim().toUpperCase());
      }
      countryCode = profileCountries.get(userId) || "";
    }
    if (countryCodes.size && !countryCodes.has(countryCode)) continue;

    if (methodKeys.size) {
      const methodValues = [
        data.operator,
        data.method,
        data.brand,
      ].map((value) => String(value ?? "").trim().toLowerCase());
      if (![...methodKeys].some((key) => methodValues.includes(key))) continue;
    }

    const latest = String(data.createdAt ?? "");
    const current = activity.get(userId) ?? { count: 0, latest };
    current.count += 1;
    if (latest > current.latest) current.latest = latest;
    activity.set(userId, current);
  }

  const candidates = [...activity.entries()]
    .sort((a, b) => b[1].count - a[1].count || b[1].latest.localeCompare(a[1].latest))
    .map(([userId]) => userId);

  await jobRef.set({
    targetUserIds: candidates,
    emailCandidates: candidates.slice(0, 100),
    emailCursor: 0,
    emailReservedCount: 0,
    pushCursor: 0,
    emailPreparedAt: new Date().toISOString(),
    candidatesCount: candidates.length,
  }, { merge: true });

  return candidates;
}
async function processCampaignEmails(jobRef: DocumentReference, job: Record<string, any>) {
  if (job.emailCompleted === true) return { completed: true, reserved: 0, quotaBlocked: false };

  const candidates = Array.isArray(job.emailCandidates) ? job.emailCandidates.map(String) : [];
  const approvedRecipients = new Map<string, { email: string; name: string }>();
  for (const entry of (Array.isArray(job.emailRecipientDetails) ? job.emailRecipientDetails : [])) {
    const userId = String(entry?.userId ?? "").trim();
    const email = String(entry?.email ?? "").trim();
    if (userId && VALID_EMAIL.test(email)) {
      approvedRecipients.set(userId, { email, name: String(entry?.name ?? "").trim() });
    }
  }
  let cursor = Math.max(0, Number(job.emailCursor ?? 0));
  let reservedCount = Math.max(0, Number(job.emailReservedCount ?? 0));
  let quotaBlocked = false;
  let prepared = 0;
  const dateKey = notificationDateKey();
  const affectedItems = Array.isArray(job.affectedItems)
    ? job.affectedItems.map((entry: any) => {
        if (typeof entry === "string") return entry;
        const label = String(entry?.label ?? "").trim();
        if (!label) return "";
        return label + (entry?.enabled === true ? " — désormais disponible" : " — temporairement indisponible");
      }).filter(Boolean)
    : [];
  const message = String(job.message ?? "");
  const subject = String(job.title ?? "Information importante sur vos moyens de paiement");

  const outgoing: Array<{ userId: string; email: string; name: string }> = [];
  while (cursor < candidates.length && reservedCount < EMAIL_CAMPAIGN_LIMIT) {
    const userId = String(candidates[cursor] ?? "");
    const userSnap = await firestoreDb.collection("users").doc(userId).get();
    cursor += 1;
    if (!userSnap.exists) continue;

    const user = userSnap.data() || {};
    const approved = approvedRecipients.get(userId);
    // Les nouvelles campagnes imposent les coordonnées validées pendant l'aperçu.
    // Les campagnes historiques, déjà confirmées sous l'ancien format, conservent
    // leur ancien comportement basé sur l'adresse du profil utilisateur.
    if (job.emailOnly === true && !approved) continue;
    const email = String(approved?.email ?? user.email ?? "").trim();
    if (!VALID_EMAIL.test(email)) continue;

    const reservation = await reserveNotificationMailSlot(userId, dateKey, "payment_availability");
    if (reservation.reason === "quota_exhausted") {
      quotaBlocked = true;
      cursor -= 1;
      break;
    }
    if (!reservation.reserved) continue;

    reservedCount += 1;
    outgoing.push({ userId, email, name: approved?.name || String(user.name ?? "") });
    // Checkpoint avant l'appel au fournisseur : une relance ne renverra pas
    // un deuxième mail au même compte si le processus est interrompu.
    await jobRef.set({ emailCursor: cursor, emailReservedCount: reservedCount }, { merge: true });
    prepared += 1;
  }

  for (let index = 0; index < outgoing.length; index += 5) {
    const batch = outgoing.slice(index, index + 5);
    await Promise.allSettled(batch.map(async (recipient) => {
      const sent = await sendPaymentAvailabilityEmail({
        to: recipient.email,
        name: recipient.name,
        affectedItems,
        message,
        subject,
      });
      await recordUserCommunication(recipient.userId, {
        channel: "email",
        status: sent ? "sent" : "failed",
        source: "automatic",
        eventKey: "payment-availability-" + String(job.id ?? jobRef.id),
        templateId: "payment_availability",
        subject,
        message: sent ? message : "L'e-mail d'information sur la disponibilité des paiements n'a pas abouti.",
        recipient: recipient.email,
        recipientName: recipient.name,
      }).catch((error) => console.error("[payment availability] Email history error:", recipient.userId, error));
    }));
  }

  const completed = (!quotaBlocked && cursor >= candidates.length) || reservedCount >= EMAIL_CAMPAIGN_LIMIT;
  await jobRef.set({
    emailCursor: cursor,
    emailReservedCount: reservedCount,
    emailCompleted: completed,
    emailUpdatedAt: new Date().toISOString(),
  }, { merge: true });

  return { completed, reserved: prepared, quotaBlocked };
}

async function processCampaignPushPage(jobRef: DocumentReference, job: Record<string, any>) {
  if (job.pushCompleted === true) return { completed: true, scanned: 0, pushed: 0 };

  const candidates = Array.isArray(job.targetUserIds) ? job.targetUserIds.map(String) : [];
  const cursor = Math.max(0, Number(job.pushCursor ?? 0));
  const page = candidates.slice(cursor, cursor + PUSH_PAGE_SIZE);
  const nextCursor = cursor + page.length;
  let pushed = 0;
  const now = new Date().toISOString();
  const campaignId = jobRef.id;
  const title = String(job.title ?? "Information sur les paiements");
  const message = String(job.message ?? "");
  const notificationId = "payment-availability-" + campaignId;

  for (let index = 0; index < page.length; index += 10) {
    const batch = page.slice(index, index + 10);
    const results = await Promise.allSettled(batch.map(async (userId) => {
      const userRef = firestoreDb.collection("users").doc(userId);
      const userDoc = await userRef.get();
      if (!userDoc.exists) return;
      const user = userDoc.data() || {};
      const notificationRef = userRef.collection("notifications").doc(notificationId);
      const created = await firestoreDb.runTransaction(async (transaction) => {
        const existing = await transaction.get(notificationRef);
        if (existing.exists) return false;
        transaction.create(notificationRef, {
          id: notificationId,
          type: "payment_availability",
          title,
          message,
          url: "/wallet",
          source: "automatic",
          read: false,
          createdAt: now,
          campaignId,
          providerKey: String(job.providerKey ?? ""),
          countryCodes: Array.isArray(job.countryCodes) ? job.countryCodes : [],
          deliveryStatus: "in_app",
        });
        return true;
      });
      if (!created) return;

      await recordUserCommunication(userId, {
        channel: "in_app",
        status: "sent",
        source: "automatic",
        eventKey: notificationId,
        templateId: "payment_availability",
        subject: title,
        message,
        notificationId,
        recipient: String(user.email ?? ""),
        recipientName: String(user.name ?? ""),
      }).catch((error) => console.error("[payment availability] In-app history error:", userId, error));

      if (user.notificationPreferences?.pushEnabled !== true) return;

      const result = await sendUserPush(userId, {
        title,
        body: message,
        url: "/wallet",
        type: "payment_availability",
        tag: notificationId,
        notificationId,
      });
      if (result.successCount > 0) pushed += result.successCount;

      await notificationRef.set({
        pushAccepted: result.successCount > 0,
        pushSuccessCount: result.successCount,
        pushFailureCount: result.failureCount,
        deliveryChannel: result.successCount > 0 ? "push" : "in_app",
        deliveryStatus: result.successCount > 0 ? "push_accepted" : "push_not_accepted",
        deliveryUpdatedAt: new Date().toISOString(),
      }, { merge: true });

      await recordUserCommunication(userId, {
        channel: "push",
        status: result.successCount > 0 ? "sent" : "failed",
        source: "automatic",
        eventKey: notificationId + "-push",
        templateId: "payment_availability",
        subject: title,
        message,
        notificationId,
        recipient: String(user.email ?? ""),
        recipientName: String(user.name ?? ""),
        pushSuccessCount: result.successCount,
        pushFailureCount: result.failureCount,
        deliveryReason: result.reason,
      }).catch((error) => console.error("[payment availability] Push history error:", userId, error));
    }));

    for (const result of results) {
      if (result.status === "rejected") {
        console.error("[payment availability] User notification failed:", result.reason);
      }
    }
  }

  const completed = nextCursor >= candidates.length;
  await jobRef.set({
    pushCursor: nextCursor,
    pushCompleted: completed,
    pushUpdatedAt: new Date().toISOString(),
  }, { merge: true });

  return { completed, scanned: page.length, pushed };
}

/** Traite une campagne de maintenance en attente, sans dépasser le quota e-mail global. */
export async function processNextPaymentAvailabilityCampaign() {
  const pending = await firestoreDb.collection("notification_jobs")
    .where("type", "==", "payment_availability")
    .limit(100)
    .get();
  const campaignDoc = pending.docs.find((doc) => doc.data().status === "pending");
  if (!campaignDoc) return { found: false };

  const jobRef = campaignDoc.ref;
  const campaignId = campaignDoc.id;
  const nowMs = Date.now();
  const lockAcquired = await firestoreDb.runTransaction(async (transaction) => {
    const currentSnap = await transaction.get(jobRef);
    if (!currentSnap.exists) return false;
    const current = currentSnap.data() || {};
    if (current.status !== "pending") return false;
    const currentLock = new Date(String(current.processingLockUntil || "")).getTime();
    if (Number.isFinite(currentLock) && currentLock > nowMs) return false;

    transaction.update(jobRef, {
      processingLockUntil: new Date(nowMs + 14 * 60 * 1000).toISOString(),
      processingStartedAt: new Date(nowMs).toISOString(),
    });
    return true;
  });

  if (!lockAcquired) return { found: true, campaignId, locked: true };

  try {
    const freshJobSnap = await jobRef.get();
    let job = { id: campaignId, ...(freshJobSnap.data() || {}) } as Record<string, any>;
    const targetUserIds = await preparePaymentCandidates(jobRef, job);
    job = { ...job, targetUserIds, emailCandidates: job.emailCandidates ?? targetUserIds.slice(0, 100) };
    const [emailResult, pushResult] = await Promise.all([
      processCampaignEmails(jobRef, job),
      processCampaignPushPage(jobRef, job),
    ]);

    const latest = await jobRef.get();
    const latestData = latest.data() || {};
    const completed = latestData.emailCompleted === true && latestData.pushCompleted === true;
    if (completed) {
      await jobRef.set({
        status: "completed",
        completedAt: new Date().toISOString(),
      }, { merge: true });
    }

    return {
      found: true,
      campaignId,
      emailsReserved: emailResult.reserved,
      emailCompleted: emailResult.completed,
      emailQuotaBlocked: emailResult.quotaBlocked,
      usersScanned: pushResult.scanned,
      pushAcceptedDevices: pushResult.pushed,
      pushCompleted: pushResult.completed,
      completed,
    };
  } finally {
    await jobRef.set({
      processingLockUntil: null,
      processingFinishedAt: new Date().toISOString(),
    }, { merge: true }).catch((error) => {
      console.error("[payment availability] Could not release campaign lock:", campaignId, error);
    });
  }
}
