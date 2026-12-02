import { createHash } from "node:crypto";
import { firestoreDb } from "./firebase-admin.js";

export type UserCommunicationChannel = "email" | "push" | "in_app" | "whatsapp";
export type UserCommunicationStatus = "sent" | "failed" | "read" | "unread" | "opened" | "initiated";

export interface UserCommunicationEntry {
  channel: UserCommunicationChannel;
  status: UserCommunicationStatus;
  source?: "automatic" | "manual";
  subject: string;
  message?: string;
  recipient?: string;
  recipientName?: string;
  templateId?: string;
  eventKey?: string;
  notificationId?: string;
  orderId?: string;
  topupId?: string;
  providerMessageId?: string | null;
  pushSuccessCount?: number;
  pushFailureCount?: number;
  createdAt?: string;
}

function communicationDocumentId(userId: string, eventKey: string): string {
  return createHash("sha256").update(userId + ":" + eventKey).digest("hex");
}

/**
 * Stores a per-user record for an email or notification actually sent.
 * eventKey makes automated retries idempotent; manual sends can omit it.
 */
export async function recordUserCommunication(
  userId: string,
  entry: UserCommunicationEntry
): Promise<string> {
  if (!userId) throw new Error("Identifiant utilisateur manquant pour l’historique de communication.");

  const userRef = firestoreDb.collection("users").doc(userId);
  const history = userRef.collection("contactHistory");
  const ref = entry.eventKey
    ? history.doc(communicationDocumentId(userId, entry.eventKey))
    : history.doc();

  const createdAt = entry.createdAt ?? new Date().toISOString();
  const record = {
    channel: entry.channel,
    status: entry.status,
    source: entry.source ?? "automatic",
    templateId: String(entry.templateId ?? "automatic").slice(0, 80),
    subject: String(entry.subject ?? "").slice(0, 180),
    message: String(entry.message ?? "").slice(0, 12000),
    recipient: String(entry.recipient ?? ""),
    recipientName: String(entry.recipientName ?? ""),
    ...(entry.notificationId ? { notificationId: entry.notificationId } : {}),
    ...(entry.orderId ? { orderId: entry.orderId } : {}),
    ...(entry.topupId ? { topupId: entry.topupId } : {}),
    ...(entry.providerMessageId ? { resendId: entry.providerMessageId } : {}),
    ...(entry.pushSuccessCount !== undefined ? { pushSuccessCount: entry.pushSuccessCount } : {}),
    ...(entry.pushFailureCount !== undefined ? { pushFailureCount: entry.pushFailureCount } : {}),
    createdAt,
  };

  const batch = firestoreDb.batch();
  batch.set(ref, record, { merge: true });
  batch.set(firestoreDb.collection("admin_contact_logs").doc(ref.id), {
    ...record,
    userId,
  }, { merge: true });
  await batch.commit();
  return ref.id;
}
