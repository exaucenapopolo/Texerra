import { createHash } from "node:crypto";
import { firestoreDb, getAdminMessaging } from "./firebase-admin.js";

export interface UserPushPayload {
  title: string;
  body: string;
  url?: string;
  type?: string;
  tag?: string;
  orderId?: string;
}

export interface UserPushResult {
  successCount: number;
  failureCount: number;
}

/** Sends only to devices explicitly registered and authorised by the user. */
export async function sendUserPush(userId: string, payload: UserPushPayload): Promise<UserPushResult> {
  const userRef = firestoreDb.collection("users").doc(userId);
  const userSnap = await userRef.get();
  if (!userSnap.exists || userSnap.data()?.notificationPreferences?.pushEnabled !== true) {
    return { successCount: 0, failureCount: 0 };
  }

  const tokenSnap = await userRef.collection("pushTokens").get();
  const tokenDocs = tokenSnap.docs.filter((doc) => String(doc.data()?.token ?? "").length > 20);
  if (!tokenDocs.length) return { successCount: 0, failureCount: 0 };

  const data: Record<string, string> = {
    title: String(payload.title).slice(0, 120),
    body: String(payload.body).slice(0, 500),
    url: payload.url || "/dashboard",
    type: payload.type || "general",
    tag: payload.tag || "texerra-" + Date.now(),
  };
  if (payload.orderId) data.orderId = payload.orderId;

  let successCount = 0;
  let failureCount = 0;
  const messaging = getAdminMessaging();

  for (let start = 0; start < tokenDocs.length; start += 500) {
    const docs = tokenDocs.slice(start, start + 500);
    const response = await messaging.sendEachForMulticast({
      tokens: docs.map((doc) => String(doc.data().token)),
      data,
      webpush: { headers: { Urgency: "high" } },
    });
    successCount += response.successCount;
    failureCount += response.failureCount;

    const stale = docs.filter((_, index) => {
      if (response.responses[index]?.success) return false;
      const code = response.responses[index]?.error?.code || "";
      return code === "messaging/registration-token-not-registered" ||
        code === "messaging/invalid-registration-token";
    });
    if (stale.length) {
      const batch = firestoreDb.batch();
      stale.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  }
  return { successCount, failureCount };
}

export function pushTokenDocumentId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
