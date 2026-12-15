import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { firestoreDb, getAdminAuth } from "../lib/firebase-admin.js";
import { requireAuth } from "../lib/requireAuth.js";
import { sendUserPush } from "../lib/push-notifications.js";
import { sendAdminContactEmail, sendAdminNotificationEmail } from "../lib/mailer.js";

const router = Router();
const SUPPORT_OWNER_EMAIL = "exaucenapopolo2@gmail.com";
const MAX_TEXT = 3000;
const MAX_FILES = 5;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const WALLPAPERS = new Set(["savings", "wallet", "growth"]);
const AGENTS = [
  { id: "amina", name: "Ella", role: "Conseillère Texerra", avatar: "https://images.pexels.com/photos/7689684/pexels-photo-7689684.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop" },
  { id: "david", name: "Exaucé", role: "Conseiller Texerra", avatar: "https://images.pexels.com/photos/30004312/pexels-photo-30004312.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop" },
  { id: "esther", name: "Diane", role: "Conseillère Texerra", avatar: "https://images.pexels.com/photos/30712828/pexels-photo-30712828.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop" },
] as const;

type Agent = (typeof AGENTS)[number];
type SupportActor = { role: "owner" | "agent"; email: string; uid: string };
type Attachment = { name: string; url: string; contentType: string; bytes: number };

function normalizedEmail(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().slice(0, 180);
}
function staffDocId(email: string): string {
  return createHash("sha256").update(normalizedEmail(email)).digest("hex");
}
function validAgent(value: unknown): Agent | null {
  return AGENTS.find((agent) => agent.id === String(value ?? "")) ?? null;
}
function millis(value: any): number {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  if (typeof value === "number") return value;
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}
function iso(value: any): string | null {
  if (!value) return null;
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
function supportError(res: Response, message: string, status = 400) {
  return res.status(status).json({ error: message });
}
function cleanText(value: unknown): string {
  return String(value ?? "").replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim().slice(0, MAX_TEXT);
}
function normalizeAttachments(value: unknown): Attachment[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_FILES) throw new Error("Joignez 5 images maximum par message.");
  const allowed = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
  return value.map((entry: any) => {
    const name = String(entry?.name ?? "image").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120);
    const contentType = String(entry?.contentType ?? entry?.mimeType ?? "").trim().toLowerCase();
    const bytes = Number(entry?.bytes);
    let url: URL;
    try { url = new URL(String(entry?.url ?? "")); } catch { throw new Error("Une image possède une adresse invalide."); }
    if (!name || !allowed.has(contentType) || !Number.isFinite(bytes) || bytes < 1 || bytes > MAX_FILE_BYTES
      || url.protocol !== "https:" || url.hostname !== "res.cloudinary.com"
      || !url.pathname.startsWith("/do83voiqy/image/upload/") || url.username || url.password) {
      throw new Error("Une image n’est pas valide. Utilisez JPG, PNG, WEBP ou GIF, 8 Mo maximum.");
    }
    return { name, contentType, bytes: Math.round(bytes), url: url.toString().slice(0, 2048) };
  });
}
function preview(text: string, attachments: Attachment[]): string {
  return text.replace(/\s+/g, " ").slice(0, 160)
    || (attachments.length === 1 ? "A envoyé une image" : attachments.length ? "A envoyé " + attachments.length + " images" : "");
}
function serializeConversation(id: string, data: any) {
  const agent = validAgent(data.agentId) ?? AGENTS[0];
  return {
    id,
    userId: String(data.userId ?? ""),
    userName: String(data.userName ?? "Client").slice(0, 100),
    userEmail: String(data.userEmail ?? "").slice(0, 180),
    userPhotoURL: String(data.userPhotoURL ?? "").slice(0, 2048),
    agentId: agent.id,
    agentName: agent.name,
    agentRole: agent.role,
    agentAvatar: agent.avatar,
    wallpaper: WALLPAPERS.has(data.wallpaper) ? data.wallpaper : "savings",
    status: data.status === "closed" ? "closed" : "open",
    lastMessagePreview: String(data.lastMessagePreview ?? "").slice(0, 160),
    lastMessageSender: data.lastMessageSender === "support" ? "support" : "user",
    lastMessageAt: iso(data.lastMessageAt ?? data.updatedAt),
    createdAt: iso(data.createdAt),
    updatedAt: iso(data.updatedAt),
    unreadForSupport: data.unreadForSupport === true,
    unreadForUser: data.unreadForUser === true,
    messageCount: Math.max(0, Number(data.messageCount) || 0),
  };
}
async function getSupportActor(req: Request): Promise<SupportActor | null> {
  const decoded = (req as any).firebaseUser ?? {};
  const email = normalizedEmail(decoded.email);
  const uid = String(decoded.uid ?? (req as any).userId ?? "");
  if (!uid || !email) return null;
  if (email === SUPPORT_OWNER_EMAIL) return { role: "owner", email, uid };
  const snapshot = await firestoreDb.collection("support_staff").doc(staffDocId(email)).get();
  const staff = snapshot.exists ? snapshot.data() ?? {} : {};
  if (staff.status !== "active" || normalizedEmail(staff.email) !== email) return null;
  return { role: "agent", email, uid };
}
async function notifySupportTeam(conversationId: string, messageId: string, title: string, body: string) {
  const staffSnap = await firestoreDb.collection("support_staff").where("status", "==", "active").limit(50).get().catch(() => null);
  const emails = new Set<string>([SUPPORT_OWNER_EMAIL]);
  staffSnap?.docs.forEach((doc) => {
    const email = normalizedEmail(doc.data()?.email);
    if (email) emails.add(email);
  });
  await Promise.all([...emails].map(async (email) => {
    try {
      const authUser = await getAdminAuth().getUserByEmail(email);
      const uid = authUser.uid;
      const notificationId = "support-chat-" + messageId;
      await firestoreDb.collection("users").doc(uid).collection("notifications").doc(notificationId).set({
        id: notificationId, type: "support_message", title, message: body.slice(0, 220),
        conversationId, url: "/admin/support-chat?conversation=" + encodeURIComponent(conversationId),
        read: false, createdAt: new Date().toISOString(),
      }, { merge: true });
      await sendUserPush(uid, {
        title, body: body.slice(0, 220), url: "/admin/support-chat?conversation=" + encodeURIComponent(conversationId),
        type: "support_message", tag: "support-" + conversationId, notificationId,
      }).catch((error) => console.warn("[support-chat] staff push failed:", error));
    } catch (error) {
      console.warn("[support-chat] staff notification skipped:", email, error instanceof Error ? error.message : error);
    }
  }));
}
async function notifyCustomer(userId: string, conversationId: string, messageId: string, title: string, body: string, email: string, name: string) {
  const notificationId = "support-chat-" + conversationId + "-" + messageId;
  const url = "/support?conversation=" + encodeURIComponent(conversationId);
  await firestoreDb.collection("users").doc(userId).collection("notifications").doc(notificationId).set({
    id: notificationId, type: "support_reply", title, message: body.slice(0, 220),
    conversationId, url, read: false, createdAt: new Date().toISOString(),
  }, { merge: true }).catch((error) => console.warn("[support-chat] in-app notification failed:", error));
  const push = await sendUserPush(userId, {
    title, body: body.slice(0, 220), url, type: "support_reply",
    tag: "support-" + conversationId, notificationId,
  }).catch((error) => {
    console.warn("[support-chat] customer push failed:", error);
    return { successCount: 0, failureCount: 0 };
  });
  if (email && Number(push.successCount) === 0) {
    await sendAdminContactEmail({
      to: email, name: name || "Client", subject: "Nouvelle réponse du support Texerra",
      message: body + "\n\nRetrouvez votre conversation dans votre espace Texerra.",
      dashboardUrl: "https://www.texerra.site" + url,
    }).catch((error) => console.warn("[support-chat] customer email fallback failed:", error));
  }
}
function requireOwner(actor: SupportActor | null, res: Response): boolean {
  if (actor?.role === "owner") return true;
  supportError(res, "Cette action est réservée à l’administrateur principal du support.", 403);
  return false;
}

router.get("/conversations", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String((req as any).userId ?? "");
    const actor = await getSupportActor(req);
    const snapshot = actor
      ? await firestoreDb.collection("support_chats").orderBy("updatedAt", "desc").limit(250).get()
      : await firestoreDb.collection("support_chats").where("userId", "==", uid).get();
    const conversations = snapshot.docs.map((doc) => serializeConversation(doc.id, doc.data()))
      .sort((a, b) => millis(b.updatedAt) - millis(a.updatedAt)).slice(0, 100);
    return res.json({ conversations, adminMode: Boolean(actor), staffRole: actor?.role ?? null });
  } catch (error) {
    console.error("[support-chat/conversations]", error);
    return supportError(res, "Impossible de charger les conversations du support.", 500);
  }
});

router.get("/messages", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String((req as any).userId ?? "");
    const actor = await getSupportActor(req);
    const conversationId = String(req.query.conversationId ?? "").trim();
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(conversationId)) return supportError(res, "Conversation invalide.", 400);
    const conversationRef = firestoreDb.collection("support_chats").doc(conversationId);
    const conversationSnap = await conversationRef.get();
    if (!conversationSnap.exists) return supportError(res, "Cette conversation n’existe plus.", 404);
    const conversation = conversationSnap.data() ?? {};
    if (!actor && String(conversation.userId ?? "") !== uid) return supportError(res, "Vous n’avez pas accès à cette conversation.", 403);

    const messageSnap = await conversationRef.collection("messages").orderBy("createdAt", "desc").limit(100).get();
    const docs = [...messageSnap.docs].reverse();
    const now = new Date().toISOString();
    const batch = firestoreDb.batch();
    let changed = 0;
    docs.forEach((doc) => {
      const message = doc.data() ?? {};
      const incoming = actor ? message.senderRole === "user" : message.senderRole === "support";
      if (incoming && !message.readAt) {
        batch.set(doc.ref, { deliveredAt: message.deliveredAt ?? now, readAt: now }, { merge: true });
        changed += 1;
      }
    });
    const ownUnreadField = actor ? "unreadForSupport" : "unreadForUser";
    const lastSeenField = actor ? "lastSeenBySupportAt" : "lastSeenByUserAt";
    if (conversation[ownUnreadField] === true || changed > 0) {
      batch.set(conversationRef, { [ownUnreadField]: false, [lastSeenField]: now }, { merge: true });
      changed += 1;
    }
    if (changed) await batch.commit();
    return res.json({
      conversation: serializeConversation(conversationId, { ...conversation, [ownUnreadField]: false, [lastSeenField]: now }),
      messages: docs.map((doc) => ({ id: doc.id, ...doc.data(), ...(doc.data()?.readAt ? {} : {}) })),
    });
  } catch (error) {
    console.error("[support-chat/messages:get]", error);
    return supportError(res, "Impossible de charger les messages.", 500);
  }
});

router.post("/messages", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String((req as any).userId ?? "");
    const decoded = (req as any).firebaseUser ?? {};
    const actor = await getSupportActor(req);
    const body = req.body ?? {};
    const conversationId = String(body.conversationId ?? "").trim();
    const text = cleanText(body.text);
    let attachments: Attachment[];
    try { attachments = normalizeAttachments(body.attachments); }
    catch (error) { return supportError(res, error instanceof Error ? error.message : "Image invalide.", 400); }
    if (!text && !attachments.length) return supportError(res, "Écrivez un message ou ajoutez une image avant l’envoi.", 400);

    let conversationRef;
    let conversationData: any = null;
    let created = false;
    let agent: Agent;
    if (conversationId) {
      if (!/^[A-Za-z0-9_-]{1,150}$/.test(conversationId)) return supportError(res, "Conversation invalide.", 400);
      conversationRef = firestoreDb.collection("support_chats").doc(conversationId);
      const snapshot = await conversationRef.get();
      if (!snapshot.exists) return supportError(res, "Cette conversation n’existe plus.", 404);
      conversationData = snapshot.data() ?? {};
      if (!actor && String(conversationData.userId ?? "") !== uid) return supportError(res, "Vous n’avez pas accès à cette conversation.", 403);
      agent = validAgent(conversationData.agentId) ?? AGENTS[0];
    } else {
      if (actor) return supportError(res, "Sélectionnez une conversation client.", 400);
      agent = validAgent(body.agentId) ?? AGENTS[0];
      const profileSnap = await firestoreDb.collection("users").doc(uid).get();
      const profile = profileSnap.exists ? profileSnap.data() ?? {} : {};
      const email = normalizedEmail(decoded.email || profile.email);
      const name = String(profile.name || profile.displayName || decoded.name || decoded.email?.split("@")[0] || "Client").trim().slice(0, 100);
      conversationRef = firestoreDb.collection("support_chats").doc();
      conversationData = {
        userId: uid, userName: name, userEmail: email,
        userPhotoURL: String(profile.photoURL || profile.avatarUrl || "").slice(0, 2048),
        agentId: agent.id, agentName: agent.name, agentAvatar: agent.avatar,
        wallpaper: "savings", status: "open", createdAt: new Date().toISOString(),
      };
      created = true;
    }

    const messageRef = conversationRef.collection("messages").doc();
    const now = new Date().toISOString();
    const senderRole = actor ? "support" : "user";
    const profileSnap = await firestoreDb.collection("users").doc(uid).get().catch(() => null);
    const profile = profileSnap?.exists ? profileSnap.data() ?? {} : {};
    const senderName = actor
      ? (agent.name)
      : String(profile.name || profile.displayName || decoded.name || decoded.email?.split("@")[0] || "Client").trim().slice(0, 100);
    const senderPhoto = actor ? agent.avatar : String(profile.photoURL || profile.avatarUrl || "").slice(0, 2048);
    const message = {
      id: messageRef.id, senderUid: uid, senderRole, senderName, senderPhotoURL: senderPhoto,
      text, attachments, createdAt: now, readAt: null, deliveredAt: null,
    };
    const nextStatus = conversationData.status === "closed" && !actor ? "open" : (conversationData.status || "open");
    const update = {
      ...conversationData,
      agentId: agent.id, agentName: agent.name, agentAvatar: agent.avatar,
      lastMessagePreview: preview(text, attachments), lastMessageSender: senderRole,
      lastMessageAt: now, updatedAt: now, status: nextStatus,
      unreadForSupport: !actor, unreadForUser: Boolean(actor),
      messageCount: FieldValue.increment(1),
      ...(created ? { createdAt: now } : {}),
      ...(!actor && conversationData.status === "closed" ? { reopenedAt: now } : {}),
    };
    const batch = firestoreDb.batch();
    batch.set(messageRef, message);
    batch.set(conversationRef, update, { merge: true });
    await batch.commit();

    const savedConversationSnap = await conversationRef.get();
    const savedConversation = serializeConversation(conversationRef.id, savedConversationSnap.data() ?? update);
    if (created) {
      const userEmail = String(conversationData.userEmail || "");
      const userName = String(conversationData.userName || senderName);
      await sendAdminNotificationEmail({
        subject: "Nouvelle conversation avec le support Texerra",
        message: [
          "Un utilisateur vient d’ouvrir une conversation de support.",
          "Client : " + userName,
          "Adresse e-mail : " + (userEmail || "non renseignée"),
          "Conseiller choisi : " + agent.name,
          "Message : " + (text || "Image(s) jointe(s)"),
        ].join("\n"),
        dashboardUrl: "https://www.texerra.site/admin/support-chat?conversation=" + encodeURIComponent(conversationRef.id),
      }).catch((error) => console.warn("[support-chat] first contact admin email failed:", error));
      if (userEmail) {
        await sendAdminContactEmail({
          to: userEmail, name: userName,
          subject: "Votre conversation avec le support Texerra est ouverte",
          message: "Votre message a bien été transmis à notre équipe. Vous pouvez retrouver et poursuivre cette conversation directement depuis votre espace Texerra.",
          dashboardUrl: "https://www.texerra.site/support?conversation=" + encodeURIComponent(conversationRef.id),
        }).catch((error) => console.warn("[support-chat] first contact confirmation email failed:", error));
      }
    }
    if (actor) {
      await notifyCustomer(
        String(conversationData.userId || ""), conversationRef.id, messageRef.id,
        "L’équipe Texerra vous a répondu", text || "L’équipe support vous a envoyé une image.",
        String(conversationData.userEmail || ""), String(conversationData.userName || "Client"),
      );
    } else {
      await notifySupportTeam(
        conversationRef.id, messageRef.id, "Nouveau message dans le support Texerra",
        senderName + " : " + (text || "Image(s) jointe(s)"),
      );
    }
    return res.status(created ? 201 : 200).json({
      conversation: savedConversation,
      message: { ...message, id: messageRef.id },
      created,
    });
  } catch (error) {
    console.error("[support-chat/messages:post]", error);
    return supportError(res, error instanceof Error ? error.message : "Impossible d’envoyer ce message.", 500);
  }
});

router.post("/wallpaper", requireAuth, async (req: Request, res: Response) => {
  try {
    const uid = String((req as any).userId ?? "");
    if (await getSupportActor(req)) return supportError(res, "Le fond de discussion est choisi par le client.", 403);
    const conversationId = String(req.body?.conversationId ?? "").trim();
    const wallpaper = String(req.body?.wallpaper ?? "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(conversationId) || !WALLPAPERS.has(wallpaper)) return supportError(res, "Choix de fond invalide.", 400);
    const ref = firestoreDb.collection("support_chats").doc(conversationId);
    const snap = await ref.get();
    if (!snap.exists || String(snap.data()?.userId ?? "") !== uid) return supportError(res, "Conversation introuvable.", 404);
    await ref.set({ wallpaper, wallpaperUpdatedAt: new Date().toISOString() }, { merge: true });
    const updated = await ref.get();
    return res.json({ conversation: serializeConversation(ref.id, updated.data() ?? {}) });
  } catch (error) {
    console.error("[support-chat/wallpaper]", error);
    return supportError(res, "Impossible d’enregistrer le fond de discussion.", 500);
  }
});

router.post("/assign", requireAuth, async (req: Request, res: Response) => {
  try {
    const actor = await getSupportActor(req);
    if (!actor) return supportError(res, "Accès réservé à l’équipe du support.", 403);
    const conversationId = String(req.body?.conversationId ?? "").trim();
    const agent = validAgent(req.body?.agentId);
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(conversationId) || !agent) return supportError(res, "Conversation ou conseiller invalide.", 400);
    const ref = firestoreDb.collection("support_chats").doc(conversationId);
    const snap = await ref.get();
    if (!snap.exists) return supportError(res, "Cette conversation n’existe plus.", 404);
    await ref.set({ agentId: agent.id, agentName: agent.name, agentAvatar: agent.avatar, assignedByUid: actor.uid, assignedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, { merge: true });
    return res.json({ conversation: serializeConversation(conversationId, (await ref.get()).data() ?? {}) });
  } catch (error) {
    console.error("[support-chat/assign]", error);
    return supportError(res, "Impossible de changer le conseiller.", 500);
  }
});

router.post("/status", requireAuth, async (req: Request, res: Response) => {
  try {
    const actor = await getSupportActor(req);
    if (!actor) return supportError(res, "Accès réservé à l’équipe du support.", 403);
    const conversationId = String(req.body?.conversationId ?? "").trim();
    const status = String(req.body?.status ?? "");
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(conversationId) || !["open", "closed"].includes(status)) return supportError(res, "Statut invalide.", 400);
    const ref = firestoreDb.collection("support_chats").doc(conversationId);
    const snap = await ref.get();
    if (!snap.exists) return supportError(res, "Cette conversation n’existe plus.", 404);
    const data = snap.data() ?? {};
    const now = new Date().toISOString();
    await ref.set({ status, updatedAt: now, ...(status === "closed" ? { closedAt: now, unreadForUser: true } : { reopenedAt: now }) }, { merge: true });
    if (status === "closed") {
      const agent = validAgent(data.agentId) ?? AGENTS[0];
      await notifyCustomer(String(data.userId ?? ""), conversationId, "closed", "Conversation clôturée par le support", "Votre conversation a été clôturée. Vous pouvez écrire à nouveau au support pour poursuivre votre demande.", String(data.userEmail ?? ""), String(data.userName ?? "Client"));
    }
    return res.json({ conversation: serializeConversation(conversationId, (await ref.get()).data() ?? {}) });
  } catch (error) {
    console.error("[support-chat/status]", error);
    return supportError(res, "Impossible de mettre à jour cette conversation.", 500);
  }
});

router.get("/team", requireAuth, async (req: Request, res: Response) => {
  try {
    const actor = await getSupportActor(req);
    if (!requireOwner(actor, res)) return;
    const snapshot = await firestoreDb.collection("support_staff").where("status", "==", "active").limit(50).get();
    const members = snapshot.docs.map((doc) => ({
      id: doc.id, email: normalizedEmail(doc.data()?.email),
      displayName: String(doc.data()?.displayName ?? "").slice(0, 100),
      addedAt: iso(doc.data()?.createdAt),
    }));
    return res.json({ members, ownerEmail: SUPPORT_OWNER_EMAIL });
  } catch (error) {
    console.error("[support-chat/team:get]", error);
    return supportError(res, "Impossible de charger l’équipe du support.", 500);
  }
});

router.post("/team", requireAuth, async (req: Request, res: Response) => {
  try {
    const actor = await getSupportActor(req);
    if (!requireOwner(actor, res)) return;
    const email = normalizedEmail(req.body?.email);
    const action = String(req.body?.action ?? "add");
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return supportError(res, "Adresse e-mail invalide.", 400);
    if (email === SUPPORT_OWNER_EMAIL) return supportError(res, "Cette adresse est déjà l’administrateur principal.", 400);
    if (!["add", "remove"].includes(action)) return supportError(res, "Action invalide.", 400);
    const ref = firestoreDb.collection("support_staff").doc(staffDocId(email));
    if (action === "remove") {
      await ref.set({ email, status: "revoked", updatedAt: new Date().toISOString(), revokedBy: actor?.uid }, { merge: true });
      return res.json({ success: true, action, email });
    }
    let authUser;
    try { authUser = await getAdminAuth().getUserByEmail(email); }
    catch { return supportError(res, "Aucun compte Texerra ne correspond à cette adresse. La personne doit d’abord créer son compte.", 404); }
    await ref.set({
      email, status: "active", uid: authUser.uid,
      displayName: String(authUser.displayName || email.split("@")[0]).slice(0, 100),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      addedByUid: actor?.uid,
    }, { merge: true });
    await sendAdminContactEmail({
      to: email,
      name: String(authUser.displayName || email.split("@")[0]),
      subject: "Votre accès à l’équipe support Texerra est activé",
      message: "L’administrateur principal vient de vous ajouter à l’équipe support Texerra. Connectez-vous avec ce compte puis ouvrez la messagerie du support pour consulter et traiter les conversations des utilisateurs.",
      dashboardUrl: "https://www.texerra.site/admin/support-chat",
    }).catch((error) => console.warn("[support-chat] staff welcome email failed:", error));
    return res.json({ success: true, action, email, displayName: authUser.displayName || email.split("@")[0] });
  } catch (error) {
    console.error("[support-chat/team:post]", error);
    return supportError(res, "Impossible de modifier l’équipe du support.", 500);
  }
});

export default router;
