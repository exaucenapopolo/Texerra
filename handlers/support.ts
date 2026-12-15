import { Router, type Request, type Response } from "express";
import { FieldValue } from "firebase-admin/firestore";
import crypto from "crypto";
import { getStorage } from "firebase-admin/storage";
import { firestoreDb } from "../lib/firebase-admin.js";
import { requireAdmin, requireAuth } from "../lib/requireAuth.js";
import { sendUserPush } from "../lib/push-notifications.js";
import { recordUserCommunication } from "../lib/user-communication-history.js";
import { GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";

const router = Router();
const ALLOWED_TICKET_STATUSES = new Set(["open", "in_progress", "resolved", "closed"]);
function timestampMillis(value: unknown): number {
  if (value && typeof value === "object" && "toDate" in value && typeof (value as any).toDate === "function") {
    try { return (value as any).toDate().getTime(); } catch { return 0; }
  }
  const time = new Date(String(value ?? "")).getTime();
  return Number.isFinite(time) ? time : 0;
}
function safeOrderId(value: unknown): string {
  const id = String(value ?? "").trim();
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : "";
}
async function loadMessages(ticketRef: FirebaseFirestore.DocumentReference, limit = 100) {
  const snap = await ticketRef.collection("messages").orderBy("createdAt", "asc").limit(limit).get();
  return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}
async function ownedOrder(orderId: string, userId: string) {
  const ref = firestoreDb.collection("orders").doc(orderId);
  const snap = await ref.get();
  if (!snap.exists || String(snap.data()?.userId ?? "") !== userId) return null;
  return { ref, data: snap.data() ?? {} };
}

router.get("/orders/:orderId", requireAuth, async (req: Request, res: Response) => {
  try {
    const orderId = safeOrderId(req.params.orderId);
    if (!orderId) { res.status(400).json({ error: "Identifiant de commande invalide." }); return; }
    const userId = (req as any).userId as string;
    const order = await ownedOrder(orderId, userId);
    if (!order) { res.status(404).json({ error: "Commande introuvable." }); return; }
    const ticketRef = firestoreDb.collection("support_tickets").doc(orderId);
    const ticketSnap = await ticketRef.get();
    res.json({
      order: {
        id: orderId,
        serviceName: String(order.data.serviceName ?? order.data.serviceCode ?? "Commande Texerra"),
        phoneNumber: String(order.data.phoneNumber ?? ""),
        countryCode: String(order.data.countryCode ?? ""),
        status: String(order.data.status ?? ""),
        createdAt: order.data.createdAt ?? null,
      },
      ticket: ticketSnap.exists ? { id: ticketSnap.id, ...ticketSnap.data() } : null,
      messages: ticketSnap.exists ? await loadMessages(ticketRef) : [],
    });
  } catch (error) {
    console.error("[support/order:get]", error);
    res.status(500).json({ error: "Impossible de charger cette demande d’assistance." });
  }
});

router.post("/orders/:orderId", requireAuth, async (req: Request, res: Response) => {
  try {
    const orderId = safeOrderId(req.params.orderId);
    const message = String(req.body?.message ?? "").trim();
    if (!orderId) { res.status(400).json({ error: "Identifiant de commande invalide." }); return; }
    if (message.length < 8 || message.length > 2000) {
      res.status(400).json({ error: "Votre message doit contenir entre 8 et 2 000 caractères." }); return;
    }
    const userId = (req as any).userId as string;
    const order = await ownedOrder(orderId, userId);
    if (!order) { res.status(404).json({ error: "Commande introuvable." }); return; }

    const ticketRef = firestoreDb.collection("support_tickets").doc(orderId);
    const previous = await ticketRef.get();
    if (previous.exists && String(previous.data()?.userId ?? "") !== userId) {
      res.status(409).json({ error: "Cette demande ne peut pas être associée à ce compte." }); return;
    }
    const now = new Date().toISOString();
    const messageRef = ticketRef.collection("messages").doc();
    const countryId = Number(order.data.countryCode);
    const country = GRIZZLY_COUNTRIES[countryId];
    const userSnap = await firestoreDb.collection("users").doc(userId).get();
    const batch = firestoreDb.batch();
    batch.set(messageRef, {
      id: messageRef.id, authorId: userId, authorRole: "customer",
      authorName: String(userSnap.data()?.name ?? "Client"), message, createdAt: now,
    });
    batch.set(ticketRef, {
      id: orderId,
      orderId,
      userId,
      customerName: String(userSnap.data()?.name ?? "Client"),
      customerEmail: String(userSnap.data()?.email ?? ""),
      serviceName: String(order.data.serviceName ?? order.data.serviceCode ?? "Service"),
      serviceCode: String(order.data.serviceCode ?? ""),
      phoneNumber: String(order.data.phoneNumber ?? ""),
      countryCode: String(order.data.countryCode ?? ""),
      countryName: country?.fr ?? String(order.data.countryCode ?? ""),
      orderStatus: String(order.data.status ?? ""),
      status: "open",
      lastMessage: message.slice(0, 240),
      lastMessageAt: now,
      updatedAt: now,
      ...(previous.exists ? {} : { createdAt: now }),
    }, { merge: true });
    await batch.commit();
    res.status(previous.exists ? 200 : 201).json({
      ok: true, ticketId: orderId, status: "open",
      messages: await loadMessages(ticketRef),
    });
  } catch (error) {
    console.error("[support/order:post]", error);
    res.status(500).json({ error: "Votre message n’a pas pu être transmis. Réessayez." });
  }
});

router.get("/admin/tickets", requireAdmin, async (req: Request, res: Response) => {
  try {
    const status = String(req.query.status ?? "open");
    let query: FirebaseFirestore.Query = firestoreDb.collection("support_tickets");
    if (status !== "all") {
      if (!ALLOWED_TICKET_STATUSES.has(status)) { res.status(400).json({ error: "Filtre invalide." }); return; }
      query = query.where("status", "==", status);
    }
    const snap = await query.limit(150).get();
    const tickets = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a: any, b: any) => timestampMillis(b.lastMessageAt) - timestampMillis(a.lastMessageAt));
    res.json({ tickets, scanned: snap.size, truncated: snap.size >= 150 });
  } catch (error) {
    console.error("[support/admin:list]", error);
    res.status(500).json({ error: "Impossible de charger les demandes d’assistance." });
  }
});

router.get("/admin/tickets/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = safeOrderId(req.params.id);
    if (!id) { res.status(400).json({ error: "Identifiant invalide." }); return; }
    const ticketRef = firestoreDb.collection("support_tickets").doc(id);
    const snap = await ticketRef.get();
    if (!snap.exists) { res.status(404).json({ error: "Demande introuvable." }); return; }
    res.json({ ticket: { id: snap.id, ...snap.data() }, messages: await loadMessages(ticketRef) });
  } catch (error) {
    console.error("[support/admin:get]", error);
    res.status(500).json({ error: "Impossible de lire cette demande." });
  }
});

router.post("/admin/tickets/:id/reply", requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = safeOrderId(req.params.id);
    const message = String(req.body?.message ?? "").trim();
    if (!id || message.length < 2 || message.length > 2000) {
      res.status(400).json({ error: "Réponse invalide." }); return;
    }
    const ticketRef = firestoreDb.collection("support_tickets").doc(id);
    const snap = await ticketRef.get();
    if (!snap.exists) { res.status(404).json({ error: "Demande introuvable." }); return; }
    const adminUser = (req as any).firebaseUser ?? {};
    const now = new Date().toISOString();
    const messageRef = ticketRef.collection("messages").doc();
    const batch = firestoreDb.batch();
    batch.set(messageRef, {
      id: messageRef.id,
      authorId: String(adminUser.uid ?? ""),
      authorRole: "support",
      authorName: "Équipe Texerra",
      message,
      createdAt: now,
    });
    batch.set(ticketRef, {
      status: "in_progress",
      lastMessage: message.slice(0, 240),
      lastMessageAt: now,
      updatedAt: now,
    }, { merge: true });
    await batch.commit();

    const ticket = snap.data() ?? {};
    const userId = String(ticket.userId ?? "");
    if (userId) {
      const customerRef = firestoreDb.collection("users").doc(userId);
      const notificationRef = customerRef.collection("notifications").doc("support-" + id + "-" + messageRef.id);
      const notification = {
        id: notificationRef.id,
        type: "support_reply",
        title: "L’équipe Texerra a répondu à votre demande",
        message: message.slice(0, 220),
        orderId: id,
        url: "/support?order=" + encodeURIComponent(id),
        read: false,
        createdAt: now,
      };
      await notificationRef.set(notification).catch((notificationError) => console.warn("[support] customer notification failed:", notificationError));
      const push = await sendUserPush(userId, {
        title: notification.title,
        body: notification.message,
        url: notification.url,
        type: "support_reply",
        tag: "support-" + id,
        orderId: id,
        notificationId: notificationRef.id,
      }).catch((pushError) => { console.warn("[support] customer push failed:", pushError); return null; });
      await recordUserCommunication(userId, {
        channel: "in_app", status: "sent", source: "manual",
        eventKey: "support-reply-" + messageRef.id, templateId: "support_reply",
        subject: notification.title, message: notification.message,
        notificationId: notificationRef.id, orderId: id,
      }).catch((historyError) => console.warn("[support] response history failed:", historyError));
      if (push) {
        await recordUserCommunication(userId, {
          channel: "push", status: push.successCount > 0 ? "sent" : "failed", source: "manual",
          eventKey: "support-reply-push-" + messageRef.id, templateId: "support_reply",
          subject: notification.title, message: notification.message,
          notificationId: notificationRef.id, orderId: id,
          pushSuccessCount: push.successCount, pushFailureCount: push.failureCount,
        }).catch((historyError) => console.warn("[support] push history failed:", historyError));
      }
    }
    res.json({ ok: true, messages: await loadMessages(ticketRef) });
  } catch (error) {
    console.error("[support/admin:reply]", error);
    res.status(500).json({ error: "Impossible d’envoyer cette réponse." });
  }
});

router.patch("/admin/tickets/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = safeOrderId(req.params.id);
    const status = String(req.body?.status ?? "");
    if (!id || !ALLOWED_TICKET_STATUSES.has(status)) { res.status(400).json({ error: "Statut invalide." }); return; }
    const ref = firestoreDb.collection("support_tickets").doc(id);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: "Demande introuvable." }); return; }
    await ref.set({ status, updatedAt: new Date().toISOString() }, { merge: true });
    res.json({ ok: true, status });
  } catch (error) {
    console.error("[support/admin:status]", error);
    res.status(500).json({ error: "Impossible de modifier le statut." });
  }
});


/* ────────────────────────────────────────────────────────────────── */
/* Réclamations de dépôt portefeuille (séparées des tickets commandes) */
/* ────────────────────────────────────────────────────────────────── */

function safeTopupId(value: unknown): string {
  const id = String(value ?? "").trim();
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : "";
}

router.get("/topups/:topupId", requireAuth, async (req: Request, res: Response) => {
  try {
    const topupId = safeTopupId(req.params.topupId);
    if (!topupId) { res.status(400).json({ error: "Identifiant de recharge invalide." }); return; }
    const userId = (req as any).userId as string;
    const topupSnap = await firestoreDb.collection("topups").doc(topupId).get();
    if (!topupSnap.exists || String(topupSnap.data()?.userId || "") !== userId) { res.status(404).json({ error: "Recharge introuvable." }); return; }
    const topup = topupSnap.data() || {};
    const claimRef = firestoreDb.collection("topup_claims").doc(topupId);
    const claimSnap = await claimRef.get();
    res.json({
      topup: { id: topupId, amountEur: Number(topup.amountEurNum ?? topup.amountEur ?? 0), status: String(topup.status || "pending"),
        method: String(topup.method || ""), provider: String(topup.provider || ""), reference: String(topup.reference || topup.externalId || ""),
        createdAt: topup.createdAt ?? null, creditedAt: topup.creditedAt ?? null },
      claim: claimSnap.exists ? { id: claimSnap.id, ...claimSnap.data() } : null,
      messages: claimSnap.exists ? await loadMessages(claimRef) : [],
    });
  } catch (error) { console.error("[support/topup:get]", error); res.status(500).json({ error: "Impossible de charger la réclamation de dépôt." }); }
});

router.post("/topups/:topupId", requireAuth, async (req: Request, res: Response) => {
  const uploadedPaths: string[] = [];
  try {
    const topupId = safeTopupId(req.params.topupId);
    const userId = (req as any).userId as string;
    const email = String(req.body?.email || "").trim().toLowerCase().slice(0, 180);
    const message = String(req.body?.message || "").trim();
    const screenshots = Array.isArray(req.body?.screenshots) ? req.body.screenshots : [];
    if (!topupId) { res.status(400).json({ error: "Identifiant de recharge invalide." }); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: "Saisissez une adresse e-mail valide." }); return; }
    if (message.length < 8 || message.length > 2000) { res.status(400).json({ error: "Votre explication doit contenir entre 8 et 2 000 caractères." }); return; }
    if (!screenshots.length || screenshots.length > 3) { res.status(400).json({ error: "Joignez au moins une capture d’écran (3 au maximum)." }); return; }
    const topupRef = firestoreDb.collection("topups").doc(topupId);
    const topupSnap = await topupRef.get();
    if (!topupSnap.exists || String(topupSnap.data()?.userId || "") !== userId) { res.status(404).json({ error: "Recharge introuvable." }); return; }
    const topup = topupSnap.data() || {};
    if (topup.status === "completed" || topup.creditedAt) { res.status(409).json({ error: "Cette recharge est déjà créditée. Aucune réclamation de non-crédit n’est nécessaire." }); return; }
    const claimRef = firestoreDb.collection("topup_claims").doc(topupId);
    const previous = await claimRef.get();
    if (previous.exists && String(previous.data()?.userId || "") !== userId) { res.status(409).json({ error: "Cette réclamation est déjà associée à un autre compte." }); return; }
    const userSnap = await firestoreDb.collection("users").doc(userId).get();
    const customerName = String(userSnap.data()?.name || "Client").slice(0, 120);
    const bucketName = String(process.env.FIREBASE_STORAGE_BUCKET || "texerra-d2506.firebasestorage.app").trim();
    const bucket = getStorage().bucket(bucketName);
    const storedScreenshots: Array<{ name: string; url: string; contentType: string; path: string }> = [];
    for (const item of screenshots) {
      const mimeType = String(item?.mimeType || "").toLowerCase();
      const ext = mimeType === "image/jpeg" ? "jpg" : mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "";
      if (!ext) { res.status(400).json({ error: "Format de capture non accepté. Utilisez JPG, PNG ou WEBP." }); return; }
      const encoded = String(item?.dataBase64 || "").replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "").trim();
      if (!encoded || encoded.length > 1_300_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) { res.status(400).json({ error: "Une capture est vide ou trop volumineuse (900 Ko maximum par image)." }); return; }
      const buffer = Buffer.from(encoded, "base64");
      if (!buffer.length || buffer.length > 900 * 1024) { res.status(400).json({ error: "Chaque capture doit faire 900 Ko maximum." }); return; }
      const fileName = String(item?.name || ("capture." + ext)).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const path = "topup-claims/" + userId + "/" + topupId + "/" + crypto.randomUUID() + "." + ext;
      const token = crypto.randomUUID();
      await bucket.file(path).save(buffer, { resumable: false, metadata: { contentType: mimeType, cacheControl: "private, max-age=3600", metadata: { firebaseStorageDownloadTokens: token } } });
      uploadedPaths.push(path);
      const url = "https://firebasestorage.googleapis.com/v0/b/" + encodeURIComponent(bucketName) + "/o/" + encodeURIComponent(path) + "?alt=media&token=" + token;
      storedScreenshots.push({ name: fileName, url, contentType: mimeType, path });
    }
    const now = new Date().toISOString();
    const messageRef = claimRef.collection("messages").doc();
    const batch = firestoreDb.batch();
    batch.set(messageRef, { id: messageRef.id, authorId: userId, authorRole: "customer", authorName: customerName, message, attachments: storedScreenshots.map(({ name, url, contentType }) => ({ name, url, contentType })), createdAt: now });
    batch.set(claimRef, {
      id: topupId, topupId, userId, customerName, customerEmail: email, amountEur: Number(topup.requestedAmountEur ?? topup.amountEurNum ?? topup.amountEur ?? 0),
      provider: String(topup.provider || ""), method: String(topup.method || ""), reference: String(topup.reference || topup.externalId || ""),
      topupStatus: String(topup.status || "pending"), status: "open", lastMessage: message.slice(0, 240), lastMessageAt: now, updatedAt: now,
      ...(previous.exists ? {} : { createdAt: now }),
    }, { merge: true });
    await batch.commit();
    res.status(previous.exists ? 200 : 201).json({ ok: true, claimId: topupId, status: "open", claim: { id: topupId, userId, customerName, customerEmail: email, amountEur: Number(topup.requestedAmountEur ?? topup.amountEurNum ?? topup.amountEur ?? 0), screenshots: storedScreenshots, status: "open" }, messages: await loadMessages(claimRef) });
  } catch (error) {
    console.error("[support/topup:post]", error);
    res.status(500).json({ error: "Votre réclamation n’a pas pu être transmise. Réessayez." });
  }
});

router.get("/admin/topup-claims", requireAdmin, async (req: Request, res: Response) => {
  try {
    const status = String(req.query.status ?? "open");
    let query: FirebaseFirestore.Query = firestoreDb.collection("topup_claims");
    if (status !== "all") { if (!ALLOWED_TICKET_STATUSES.has(status)) { res.status(400).json({ error: "Filtre invalide." }); return; } query = query.where("status", "==", status); }
    const snap = await query.limit(150).get();
    const claims = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() })).sort((a: any, b: any) => timestampMillis(b.lastMessageAt) - timestampMillis(a.lastMessageAt));
    res.json({ claims, scanned: snap.size, truncated: snap.size >= 150 });
  } catch (error) { console.error("[support/admin:topup-claims:list]", error); res.status(500).json({ error: "Impossible de charger les réclamations de dépôt." }); }
});

router.get("/admin/topup-claims/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = safeTopupId(req.params.id);
    if (!id) { res.status(400).json({ error: "Identifiant invalide." }); return; }
    const claimRef = firestoreDb.collection("topup_claims").doc(id);
    const claimSnap = await claimRef.get();
    if (!claimSnap.exists) { res.status(404).json({ error: "Réclamation introuvable." }); return; }
    const topupSnap = await firestoreDb.collection("topups").doc(id).get();
    if (!topupSnap.exists) { res.status(404).json({ error: "Recharge associée introuvable." }); return; }
    const topup = topupSnap.data() || {};
    res.json({ claim: { id: claimSnap.id, ...claimSnap.data() }, topup: { id, amountEur: Number(topup.amountEurNum ?? topup.amountEur ?? 0), requestedAmountEur: Number(topup.requestedAmountEur ?? topup.amountEurNum ?? topup.amountEur ?? 0), status: String(topup.status || ""), provider: String(topup.provider || ""), method: String(topup.method || ""), reference: String(topup.reference || topup.externalId || ""), createdAt: topup.createdAt ?? null, creditedAt: topup.creditedAt ?? null, creditSource: topup.creditSource ?? null, manualCreditReason: topup.manualCreditReason ?? null }, messages: await loadMessages(claimRef) });
  } catch (error) { console.error("[support/admin:topup-claims:get]", error); res.status(500).json({ error: "Impossible de lire cette réclamation." }); }
});

router.post("/admin/topup-claims/:id/reply", requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = safeTopupId(req.params.id); const message = String(req.body?.message || "").trim();
    if (!id || message.length < 2 || message.length > 2000) { res.status(400).json({ error: "Réponse invalide." }); return; }
    const claimRef = firestoreDb.collection("topup_claims").doc(id); const claimSnap = await claimRef.get();
    if (!claimSnap.exists) { res.status(404).json({ error: "Réclamation introuvable." }); return; }
    const admin = (req as any).firebaseUser || {}; const now = new Date().toISOString(); const messageRef = claimRef.collection("messages").doc();
    await firestoreDb.batch().set(messageRef, { id: messageRef.id, authorId: String(admin.uid || ""), authorRole: "support", authorName: "Équipe Texerra", message, createdAt: now }).set(claimRef, { status: "in_progress", lastMessage: message.slice(0, 240), lastMessageAt: now, updatedAt: now }, { merge: true }).commit();
    const claim = claimSnap.data() || {}; const userId = String(claim.userId || "");
    if (userId) {
      const notificationRef = firestoreDb.collection("users").doc(userId).collection("notifications").doc("topup-claim-" + id + "-" + messageRef.id);
      const notification = { id: notificationRef.id, type: "support_reply", title: "L’équipe Texerra a répondu à votre réclamation", message: message.slice(0, 220), topupId: id, url: "/wallet", read: false, createdAt: now };
      await notificationRef.set(notification).catch((error) => console.warn("[support/topup-claim] notification:", error));
      const push = await sendUserPush(userId, { title: notification.title, body: notification.message, url: notification.url, type: "support_reply", tag: "topup-claim-" + id, notificationId: notificationRef.id }).catch(() => null);
      await recordUserCommunication(userId, { channel: "in_app", status: "sent", source: "manual", eventKey: "topup-claim-reply-" + messageRef.id, templateId: "support_reply", subject: notification.title, message: notification.message, notificationId: notificationRef.id, topupId: id }).catch(() => {});
      if (push) await recordUserCommunication(userId, { channel: "push", status: push.successCount > 0 ? "sent" : "failed", source: "manual", eventKey: "topup-claim-reply-push-" + messageRef.id, templateId: "support_reply", subject: notification.title, message: notification.message, notificationId: notificationRef.id, topupId: id, pushSuccessCount: push.successCount, pushFailureCount: push.failureCount }).catch(() => {});
    }
    res.json({ ok: true, messages: await loadMessages(claimRef) });
  } catch (error) { console.error("[support/admin:topup-claim:reply]", error); res.status(500).json({ error: "Impossible d’envoyer cette réponse." }); }
});

router.patch("/admin/topup-claims/:id", requireAdmin, async (req: Request, res: Response) => {
  try { const id = safeTopupId(req.params.id); const status = String(req.body?.status || ""); if (!id || !ALLOWED_TICKET_STATUSES.has(status)) { res.status(400).json({ error: "Statut invalide." }); return; }
    const ref = firestoreDb.collection("topup_claims").doc(id); const snap = await ref.get(); if (!snap.exists) { res.status(404).json({ error: "Réclamation introuvable." }); return; }
    const now = new Date().toISOString(); await ref.set({ status, updatedAt: now, ...(status === "resolved" || status === "closed" ? { resolvedAt: now } : {}) }, { merge: true }); res.json({ ok: true, status });
  } catch (error) { console.error("[support/admin:topup-claim:status]", error); res.status(500).json({ error: "Impossible de modifier le statut." }); }
});

export default router;
