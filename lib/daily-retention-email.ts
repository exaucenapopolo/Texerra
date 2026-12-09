import { FieldPath, type DocumentSnapshot, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { firestoreDb } from "./firebase-admin.js";
import { DAILY_NOTIFICATION_EMAIL_LIMIT, DAILY_RETENTION_EMAIL_LIMIT, reserveNotificationMailSlot } from "./notification-mail-quota.js";
import { sendRetentionEmail } from "./mailer.js";
import { recordUserCommunication } from "./user-communication-history.js";

type Stage = "orders" | "recent_users" | "payment_activity" | "inactive_users";
type CandidateResult = "skipped" | "sent" | "failed" | "quota_exhausted";

const PAGE_SIZE = 50;
const RECENT_USER_DAYS = 30;
const VALID_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isRecentUser(user: Record<string, any>, cutoffIso: string): boolean {
  const createdAt = String(user.createdAt ?? "");
  return Boolean(createdAt && createdAt >= cutoffIso);
}

async function sendRetentionNotice(
  userId: string,
  user: Record<string, any>,
  dateKey: string,
  cycleId: string
): Promise<CandidateResult> {
  const email = String(user.email ?? "").trim();
  if (!VALID_EMAIL.test(email)) return "skipped";
  if (user.notificationPreferences?.retentionEnabled === false) return "skipped";
  // Les utilisateurs ayant activé les notifications push reçoivent le push,
  // pas un e-mail de secours systématique.
  if (user.notificationPreferences?.pushEnabled === true) return "skipped";
  if (String(user.notificationEmailCycleId ?? "") === cycleId) return "skipped";

  const reservation = await reserveNotificationMailSlot(userId, dateKey, "daily_retention", cycleId);
  if (reservation.reason === "quota_exhausted") return "quota_exhausted";
  if (!reservation.reserved) return "skipped";

  const firstName = String(user.name ?? "").trim().split(/\s+/)[0] || "Bonjour";
  const weekday = new Date(dateKey + "T12:00:00+01:00").getDay();
  const messages = [
    "Prenez un moment pour découvrir les services et les pays actuellement proposés dans le catalogue Texerra. Les disponibilités et les tarifs sont consultables directement avant toute commande.",
    "Vous pouvez comparer plusieurs pays et services pour trouver l'option qui correspond à votre prochain besoin. Le catalogue Texerra présente les disponibilités actualisées.",
    "Votre espace Texerra reste accessible pour consulter vos commandes, votre solde et les possibilités de numéros virtuels proposées.",
    "Besoin d'un numéro pour un nouveau compte ou un autre service ? Consultez le catalogue afin de comparer les options disponibles.",
    "Les possibilités évoluent selon les pays et les services. Vous pouvez consulter le catalogue Texerra pour découvrir les options actuellement accessibles.",
    "Votre prochain besoin peut concerner un service différent de vos précédentes commandes. Prenez le temps de parcourir les catégories disponibles.",
    "Merci de faire confiance à Texerra. Retrouvez les services disponibles et choisissez librement l'option qui correspond à votre besoin.",
  ];
  const message = firstName + ", " + messages[weekday];
  const title = "Les possibilités disponibles sur Texerra";

  const sent = await sendRetentionEmail({
    to: email,
    name: String(user.name ?? ""),
    campaignTitle: title,
    message,
  });

  await recordUserCommunication(userId, {
    channel: "email",
    status: sent ? "sent" : "failed",
    source: "automatic",
    eventKey: "daily-retention-email-" + dateKey,
    templateId: "daily_retention_email",
    subject: title + " — Texerra",
    message: sent ? message : "L'envoi de l'e-mail de notification n'a pas abouti.",
    recipient: email,
    recipientName: String(user.name ?? ""),
  }).catch((error) => console.error("[notifications] Retention email history error:", userId, error));

  return sent ? "sent" : "failed";
}

/**
 * Parcourt les destinataires dans un ordre stable :
 * 1. utilisateurs ayant déjà finalisé au moins une commande ;
 * 2. comptes créés au cours des 30 derniers jours ;
 * 3. comptes avec au moins une tentative de recharge (tous statuts confondus) ;
 * 4. comptes sans activité antérieure.
 *
 * Un curseur par étape et un identifiant de cycle empêchent de recommencer
 * avant d'avoir parcouru tous les utilisateurs éligibles.
 */
export async function runDailyRetentionEmailCampaign(dateKey: string): Promise<{
  sent: number;
  failed: number;
  scanned: number;
  quotaExhausted: boolean;
  completed: boolean;
}> {
  const quotaRef = firestoreDb.collection("notification_mail_quotas").doc(dateKey);
  const quotaSnap = await quotaRef.get();
  if (Number(quotaSnap.data()?.usedCount ?? 0) >= DAILY_NOTIFICATION_EMAIL_LIMIT) {
    return { sent: 0, failed: 0, scanned: 0, quotaExhausted: true, completed: false };
  }

  const stateRef = firestoreDb.collection("notification_jobs").doc("daily-retention-email-rotation");
  const stateSnap = await stateRef.get();
  const state = stateSnap.data() ?? {};
  if (String(state.completedDate ?? "") === dateKey) {
    return { sent: 0, failed: 0, scanned: 0, quotaExhausted: false, completed: true };
  }

  let stage = (String(state.stage ?? "orders") as Stage);
  if (!["orders", "recent_users", "payment_activity", "inactive_users"].includes(stage)) stage = "orders";
  let cursorId = String(state.cursorId ?? "");
  let cycleId = String(state.cycleId ?? "");
  if (!cycleId) cycleId = dateKey + "-" + Date.now().toString(36);

  const now = new Date();
  const cutoffIso = new Date(now.getTime() - RECENT_USER_DAYS * 86400000).toISOString();
  let sent = 0;
  let failed = 0;
  let scanned = 0;
  let quotaExhausted = false;
  let completed = false;

  const usersRef = firestoreDb.collection("users");
  const topupsRef = firestoreDb.collection("topups");
  const stages: Stage[] = ["orders", "recent_users", "payment_activity", "inactive_users"];

  while (true) {
    let pageDocs: QueryDocumentSnapshot[] = [];
    let hasMore = false;

    if (stage === "orders") {
      let query = usersRef.where("successfulOrdersCount", ">", 0)
        .orderBy("successfulOrdersCount", "desc").limit(PAGE_SIZE + 1);
      if (cursorId) {
        const cursor = await usersRef.doc(cursorId).get();
        if (cursor.exists) query = query.startAfter(cursor);
      }
      const snapshot = await query.get();
      pageDocs = snapshot.docs.slice(0, PAGE_SIZE);
      hasMore = snapshot.docs.length > PAGE_SIZE;
    } else if (stage === "recent_users") {
      let query = usersRef.where("createdAt", ">", cutoffIso)
        .orderBy("createdAt", "desc").limit(PAGE_SIZE + 1);
      if (cursorId) {
        const cursor = await usersRef.doc(cursorId).get();
        if (cursor.exists) query = query.startAfter(cursor);
      }
      const snapshot = await query.get();
      pageDocs = snapshot.docs.slice(0, PAGE_SIZE);
      hasMore = snapshot.docs.length > PAGE_SIZE;
    } else if (stage === "payment_activity") {
      let query = topupsRef.orderBy("createdAt", "desc").limit(PAGE_SIZE + 1);
      if (cursorId) {
        const cursor = await topupsRef.doc(cursorId).get();
        if (cursor.exists) query = query.startAfter(cursor);
      }
      const snapshot = await query.get();
      const topupDocs = snapshot.docs.slice(0, PAGE_SIZE);
      hasMore = snapshot.docs.length > PAGE_SIZE;
      pageDocs = topupDocs as unknown as QueryDocumentSnapshot[];
    } else {
      let query = usersRef.orderBy(FieldPath.documentId()).limit(PAGE_SIZE + 1);
      if (cursorId) {
        const cursor = await usersRef.doc(cursorId).get();
        if (cursor.exists) query = query.startAfter(cursor);
      }
      const snapshot = await query.get();
      pageDocs = snapshot.docs.slice(0, PAGE_SIZE);
      hasMore = snapshot.docs.length > PAGE_SIZE;
    }

    if (!pageDocs.length) {
      const currentIndex = stages.indexOf(stage);
      if (currentIndex >= stages.length - 1) {
        completed = true;
        await stateRef.set({
          stage: "orders",
          cursorId: null,
          cycleId: dateKey + "-" + Date.now().toString(36),
          completedDate: dateKey,
          updatedAt: now.toISOString(),
        }, { merge: true });
        break;
      }
      stage = stages[currentIndex + 1];
      cursorId = "";
      await stateRef.set({ stage, cursorId: null, cycleId, updatedAt: now.toISOString() }, { merge: true });
      continue;
    }

    let lastProcessedId = cursorId;
    for (const doc of pageDocs) {
      const docData = doc.data() as Record<string, any>;
      const userId = stage === "payment_activity" ? String(docData.userId ?? "") : doc.id;

      if (stage === "payment_activity" && !userId) {
        lastProcessedId = doc.id;
        scanned++;
        continue;
      }

      let userDoc: DocumentSnapshot;
      if (stage === "payment_activity") {
        userDoc = await usersRef.doc(userId).get();
      } else {
        userDoc = doc;
      }

      lastProcessedId = doc.id;
      scanned++;
      if (!userDoc.exists) continue;

      const user = userDoc.data() as Record<string, any>;
      if (stage === "inactive_users") {
        if (Number(user.successfulOrdersCount ?? 0) > 0) continue;
        if (isRecentUser(user, cutoffIso)) continue;
        if (
          Number(user.paymentAttemptCount ?? 0) > 0 ||
          user.hasPaymentActivity === true ||
          Boolean(user.lastPaymentAttemptAt)
        ) continue;
      }

      const result = await sendRetentionNotice(userId, user, dateKey, cycleId);
      if (result === "quota_exhausted") {
        quotaExhausted = true;
        lastProcessedId = cursorId;
        break;
      }
      if (result === "sent") sent++;
      if (result === "failed") failed++;
      if (sent + failed >= DAILY_RETENTION_EMAIL_LIMIT) {
        quotaExhausted = true;
        break;
      }
    }

    cursorId = lastProcessedId;
    if (quotaExhausted) break;

    if (hasMore) {
      await stateRef.set({ stage, cursorId, cycleId, updatedAt: now.toISOString() }, { merge: true });
      break;
    }

    const currentIndex = stages.indexOf(stage);
    if (currentIndex >= stages.length - 1) {
      completed = true;
      await stateRef.set({
        stage: "orders",
        cursorId: null,
        cycleId: dateKey + "-" + Date.now().toString(36),
        completedDate: dateKey,
        updatedAt: now.toISOString(),
      }, { merge: true });
      break;
    }
    stage = stages[currentIndex + 1];
    cursorId = "";
    await stateRef.set({ stage, cursorId: null, cycleId, updatedAt: now.toISOString() }, { merge: true });
  }

  if (quotaExhausted) {
    await stateRef.set({ stage, cursorId: cursorId || null, cycleId, updatedAt: now.toISOString() }, { merge: true });
  }

  return { sent, failed, scanned, quotaExhausted, completed };
}
