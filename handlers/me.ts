import { Router } from "express";
import { FieldValue } from "firebase-admin/firestore";
import { pushTokenDocumentId } from "../lib/push-notifications.js";
import { firestoreDb, getAdminAuth } from "../lib/firebase-admin.js";
import { requireAuth } from "../lib/requireAuth.js";
import { sendWelcomeEmail, sendPartnerApplicationEmails } from "../lib/mailer.js";
import { recordUserCommunication, recordGlobalEmailCommunication } from "../lib/user-communication-history.js";
import { getServiceList } from "../lib/grizzlysms.js";
import { getEnabledServices, resolveServiceMeta } from "../lib/serviceRegistry.js";

const router = Router();

function detectCountryFromRequest(req: any): { countryIso: string; countryName: string; countryFlag: string; countrySource: string; countryDetectedAt: string } | null {
  const raw = String(req.headers?.["x-vercel-ip-country"] ?? req.headers?.["cf-ipcountry"] ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(raw) || raw === "XX" || raw === "T1") return null;
  let countryName = raw;
  try {
    const displayNames = new Intl.DisplayNames(["fr"], { type: "region" });
    countryName = displayNames.of(raw) || raw;
  } catch { /* Le code ISO reste une information exploitable. */ }
  const first = 0x1f1e6 + raw.charCodeAt(0) - 65;
  const second = 0x1f1e6 + raw.charCodeAt(1) - 65;
  return {
    countryIso: raw,
    countryName,
    countryFlag: String.fromCodePoint(first, second),
    countrySource: "edge-ip",
    countryDetectedAt: new Date().toISOString(),
  };
}

const SUPPORTED_CURRENCIES = [
  "EUR", "USD",
  "XAF", "XOF", "CDF", "GNF", "NGN", "GHS", "KES", "TZS", "RWF", "UGX",
  "ZMW", "MWK", "MZN", "ETB", "MAD", "DZD",
];

/**
 * Formate les données utilisateur pour l'API
 */
function formatUser(user: any) {
  return {
    id: user.id,
    email: user.email || "",
    name: user.name || "Utilisateur",
    avatarUrl: user.avatarUrl || null,
    phone: user.phone ?? null,
    currency: user.currency ?? "EUR",
    balance: parseFloat(user.balance ?? "0"),
    countryIso: user.countryIso ?? null,
    countryName: user.countryName ?? null,
    countryFlag: user.countryFlag ?? null,
    notificationPreferences: {
      pushEnabled: user.notificationPreferences?.pushEnabled === true,
      retentionEnabled: user.notificationPreferences?.retentionEnabled !== false,
    },
  };
}

// GET /api/me — Récupérer ou initialiser le profil de l'utilisateur authentifié
router.get("/", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const firebaseUser = (req as any).firebaseUser as {
    uid: string;
    email?: string;
    name?: string;
    picture?: string;
  };

  const userRef = firestoreDb.collection("users").doc(userId);
  const userDoc = await userRef.get();

  let userData: any;

  if (!userDoc.exists) {
    const email = firebaseUser?.email ?? "";
    const name = firebaseUser?.name || email.split("@")[0] || "Utilisateur";
    const avatarUrl = firebaseUser?.picture ?? null;

    let accountCreatedAt = new Date().toISOString();
    try {
      const authRecord = await getAdminAuth().getUser(userId);
      if (authRecord.metadata.creationTime) {
        accountCreatedAt = new Date(authRecord.metadata.creationTime).toISOString();
      }
    } catch {
      // Si Firebase Auth ne renvoie pas les métadonnées, on conserve la date de provisionnement.
    }

    userData = {
      id: userId,
      email,
      name,
      avatarUrl,
      phone: null,
      currency: "EUR",
      balance: "0.0000",
      ...(detectCountryFromRequest(req) ?? {}),
      createdAt: accountCreatedAt,
      updatedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      notificationPreferences: { pushEnabled: false, retentionEnabled: true },
    };

    try {
      // Création du profil dans Firestore
      await userRef.set(userData);

      // Nouvel utilisateur — envoyer l'e-mail de bienvenue (non-bloquant)
      if (email) {
        try {
          const sent = await sendWelcomeEmail(email, name);
          await recordUserCommunication(userId, {
            channel: "email",
            status: sent ? "sent" : "failed",
            eventKey: "welcome-email",
            templateId: "welcome",
            subject: "Bienvenue sur Texerra SMS",
            message: "Votre compte Texerra est prêt. Les instructions pour approvisionner votre solde et commander un numéro sont incluses dans cet e-mail.",
            recipient: email,
            recipientName: name,
          }).catch((historyError) => console.error("[me] Welcome email history error:", historyError));
        } catch (emailError) {
          console.error("[me] Welcome email failed:", emailError);
        }
      }
    } catch (err) {
      const logger = (req as any).log || console;
      logger.error({ err }, "Failed to provision user from Firebase");
      res.status(500).json({ error: "Failed to load user profile" });
      return;
    }
  } else {
    userData = userDoc.data();
    const lastActiveAt = userData.lastActiveAt ? new Date(userData.lastActiveAt).getTime() : 0;
    if (!Number.isFinite(lastActiveAt) || Date.now() - lastActiveAt > 5 * 60 * 1000) {
      const now = new Date().toISOString();
      await userRef.set({ lastActiveAt: now }, { merge: true });
      userData = { ...userData, lastActiveAt: now };
    }
    // Renseigne les anciens profils sans pays uniquement lorsqu'ils reviennent
    // sur la plateforme. Aucune demande de permission GPS côté navigateur.
    const detectedCountry = detectCountryFromRequest(req);
    if (detectedCountry && !userData.countryIso) {
      await userRef.set(detectedCountry, { merge: true });
      userData = { ...userData, ...detectedCountry };
    }
  }

  res.json(formatUser(userData));
});

// PATCH /api/me — Mettre à jour le profil utilisateur
router.patch("/", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const { name, phone, currency, avatarUrl } = (req.body ?? {}) as {
    name?: string;
    phone?: string;
    currency?: string;
    avatarUrl?: unknown;
  };

  const updates: Record<string, any> = {
    updatedAt: new Date().toISOString(),
  };

  if (name !== undefined) {
    if (!name.trim()) {
      res.status(400).json({ error: "Le nom ne peut pas être vide" });
      return;
    }
    updates.name = name.trim();
  }

  if (phone !== undefined) {
    updates.phone = phone.trim() || null;
  }

  if (currency !== undefined) {
    if (!SUPPORTED_CURRENCIES.includes(currency)) {
      res.status(400).json({ error: "Devise non supportée" });
      return;
    }
    updates.currency = currency;
  }

  if (avatarUrl !== undefined) {
    if (avatarUrl === null || avatarUrl === "") {
      updates.avatarUrl = null;
    } else {
      const rawAvatarUrl = String(avatarUrl).trim();
      let parsedAvatarUrl: URL;
      try {
        parsedAvatarUrl = new URL(rawAvatarUrl);
      } catch {
        res.status(400).json({ error: "Adresse de photo de profil invalide." });
        return;
      }
      if (
        rawAvatarUrl.length > 2048 ||
        parsedAvatarUrl.protocol !== "https:" ||
        parsedAvatarUrl.hostname !== "res.cloudinary.com" ||
        !parsedAvatarUrl.pathname.startsWith("/do83voiqy/image/upload/")
      ) {
        res.status(400).json({ error: "La photo doit être hébergée sur le service d’images Texerra." });
        return;
      }
      updates.avatarUrl = parsedAvatarUrl.toString();
    }
  }

  // S'il n'y a que 'updatedAt', c'est qu'aucune modification valide n'a été passée
  if (Object.keys(updates).length <= 1) {
    res.status(400).json({ error: "Aucune modification fournie" });
    return;
  }

  try {
    const userRef = firestoreDb.collection("users").doc(userId);
    const userDoc = await userRef.get();

    if (!userDoc.exists) {
      res.status(404).json({ error: "Utilisateur non trouvé" });
      return;
    }

    // Mise à jour dans Firestore
    await userRef.update(updates);

    const updatedDoc = await userRef.get();
    res.json(formatUser(updatedDoc.data()));
  } catch (err) {
    const logger = (req as any).log || console;
    logger.error({ err }, "Failed to update user profile");
    res.status(500).json({ error: "Erreur lors de la mise à jour du profil" });
  }
});

// Candidature commerciale : l'identité et l'adresse e-mail viennent du compte Firebase authentifié.
router.post("/partner-application", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const firstName = String(req.body?.firstName ?? "").trim();
    const lastName = String(req.body?.lastName ?? "").trim();
    const city = String(req.body?.city ?? "").trim();
    const rawPhone = String(req.body?.whatsappPhone ?? "").trim();
    const whatsappPhone = rawPhone.replace(/[\s().-]/g, "");

    if (!firstName || firstName.length > 80 || !lastName || lastName.length > 80 || !city || city.length > 120) {
      res.status(400).json({ error: "Veuillez renseigner un prénom, un nom et une ville valides." });
      return;
    }
    if (!/^\+[1-9]\d{7,14}$/.test(whatsappPhone)) {
      res.status(400).json({ error: "Le numéro WhatsApp doit être au format international, avec + et l'indicatif du pays." });
      return;
    }
    if (req.body?.acceptedContract !== true) {
      res.status(400).json({ error: "Vous devez confirmer avoir lu et accepté le contrat d'agent commercial." });
      return;
    }

    // L'adresse de confirmation est toujours celle du compte Firebase authentifié.
    // Aucun e-mail fourni par le navigateur n'est utilisé comme destinataire.
    const account = await getAdminAuth().getUser(userId);
    const accountEmail = String(account.email ?? "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(accountEmail)) {
      res.status(400).json({ error: "Aucune adresse e-mail valide n'est associée à votre compte Texerra. Mettez d'abord votre compte à jour." });
      return;
    }

    const submittedAt = new Date().toISOString();
    const userProfile = await firestoreDb.collection("users").doc(userId).get();
    const profileData = userProfile.data() ?? {};
    const applicationRef = firestoreDb.collection("partner_applications").doc(userId);
    const previousApplication = await applicationRef.get();
    if (previousApplication.exists && ["pending", "approved"].includes(String(previousApplication.data()?.status ?? ""))) {
      res.status(409).json({ error: "Une candidature est déjà enregistrée pour ce compte." });
      return;
    }
    await applicationRef.set({
      applicantUid: userId, firstName, lastName, name: firstName + " " + lastName,
      city, country: String(profileData.countryName ?? profileData.countryIso ?? city),
      whatsappPhone, email: accountEmail, acceptedContract: true, status: "pending",
      submittedAt, updatedAt: submittedAt,
    }, { merge: true });
    let emailResult: { applicantEmailSent: boolean; applicantMessageId?: string; adminMessageId?: string } = { applicantEmailSent: false };
    try {
      emailResult = await sendPartnerApplicationEmails({
      firstName,
      lastName,
      city,
      whatsappPhone,
      email: accountEmail,
      submittedAt,
      });
    } catch (emailError) {
      console.error("[me/partner-application] notification email failed:", emailError);
    }
    await recordGlobalEmailCommunication({
      status: emailResult.adminMessageId ? "sent" : "failed",
      source: "automatic",
      templateId: "partner_application_team",
      subject: "Nouvelle candidature d'agent commercial — " + firstName + " " + lastName,
      message: emailResult.adminMessageId
        ? "Une nouvelle candidature d'agent commercial a été transmise à l'équipe Texerra pour examen."
        : "L'e-mail signalant une nouvelle candidature à l'équipe Texerra n'a pas pu être transmis.",
      recipient: "texerra.sms@gmail.com",
      recipientName: "Équipe Texerra SMS",
      recipientType: "team",
      providerMessageId: emailResult.adminMessageId ?? null,
      createdAt: submittedAt,
    }).catch((historyError) => console.error("[me/partner-application] team email history error:", historyError));
    await recordUserCommunication(userId, {
      channel: "email",
      status: emailResult.applicantEmailSent ? "sent" : "failed",
      eventKey: "partner-application-" + submittedAt,
      templateId: "partner_application_received",
      subject: "Nous avons bien reçu votre candidature — Texerra SMS",
      message: "Votre candidature pour rejoindre l'équipe commerciale de Texerra a bien été reçue et transmise à notre équipe.",
      recipient: accountEmail,
      recipientName: firstName + " " + lastName,
      providerMessageId: emailResult.applicantMessageId,
    }).catch((historyError) => console.error("[me/partner-application] history error:", historyError));
    res.status(201).json({ ok: true, confirmationEmailSent: emailResult.applicantEmailSent });
  } catch (err) {
    console.error("[me/partner-application] error:", err);
    res.status(500).json({ error: "Votre demande n'a pas pu être transmise pour le moment. Veuillez réessayer." });
  }
});

// Gestion des appareils autorisés à recevoir les notifications push.
router.post("/push-token", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const token = String(req.body?.token ?? "").trim();
    if (token.length < 40 || token.length > 4096) {
      res.status(400).json({ error: "Jeton de notification invalide." });
      return;
    }
    const userRef = firestoreDb.collection("users").doc(userId);
    const tokenRef = userRef.collection("pushTokens").doc(pushTokenDocumentId(token));
    const existing = await tokenRef.get();
    if (!existing.exists) {
      const devices = await userRef.collection("pushTokens").limit(8).get();
      if (devices.size >= 8) {
        res.status(409).json({ error: "Trop d’appareils sont associés à ce compte. Désactivez un ancien appareil." });
        return;
      }
    }
    const now = new Date().toISOString();
    await tokenRef.set({
      token,
      platform: String(req.body?.platform ?? "web").slice(0, 30),
      userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300),
      createdAt: existing.exists ? existing.data()?.createdAt ?? now : now,
      updatedAt: now,
    }, { merge: true });
    await userRef.set({
      notificationPreferences: { pushEnabled: true },
      lastPushTokenAt: now,
      updatedAt: now,
    }, { merge: true });
    res.json({ ok: true, registered: true });
  } catch (error) {
    console.error("[me/push-token] error:", error);
    res.status(500).json({ error: "Impossible d’enregistrer cet appareil pour les notifications." });
  }
});

router.delete("/push-token", requireAuth, async (req, res) => {
  try {
    const userRef = firestoreDb.collection("users").doc((req as any).userId as string);
    const tokens = await userRef.collection("pushTokens").get();
    const batch = firestoreDb.batch();
    tokens.docs.forEach((doc) => batch.delete(doc.ref));
    batch.set(userRef, {
      notificationPreferences: { pushEnabled: false },
      updatedAt: new Date().toISOString(),
    }, { merge: true });
    await batch.commit();
    res.json({ ok: true, pushEnabled: false });
  } catch (error) {
    console.error("[me/push-token/delete] error:", error);
    res.status(500).json({ error: "Impossible de désactiver les notifications." });
  }
});

router.patch("/notification-preferences", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const pushEnabled = req.body?.pushEnabled;
    const retentionEnabled = req.body?.retentionEnabled;
    if (pushEnabled !== undefined && typeof pushEnabled !== "boolean") {
      res.status(400).json({ error: "Préférence push invalide." });
      return;
    }
    if (retentionEnabled !== undefined && typeof retentionEnabled !== "boolean") {
      res.status(400).json({ error: "Préférence de rappel invalide." });
      return;
    }
    if (pushEnabled === undefined && retentionEnabled === undefined) {
      res.status(400).json({ error: "Aucune préférence à modifier." });
      return;
    }
    const userRef = firestoreDb.collection("users").doc(userId);
    if (pushEnabled === true) {
      const tokenCheck = await userRef.collection("pushTokens").limit(1).get();
      if (tokenCheck.empty) {
        res.status(409).json({ error: "Activez d’abord les notifications sur cet appareil." });
        return;
      }
    }
    const updates: Record<string, any> = { updatedAt: new Date().toISOString() };
    if (pushEnabled !== undefined) updates["notificationPreferences.pushEnabled"] = pushEnabled;
    if (retentionEnabled !== undefined) updates["notificationPreferences.retentionEnabled"] = retentionEnabled;
    await userRef.update(updates);
    if (pushEnabled === false) {
      const tokens = await userRef.collection("pushTokens").get();
      const batch = firestoreDb.batch();
      tokens.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
    res.json({ ok: true });
  } catch (error) {
    console.error("[me/notification-preferences] error:", error);
    res.status(500).json({ error: "Impossible d’enregistrer vos préférences." });
  }
});

// Notifications in-app : seules les notifications non lues sont renvoyées.
// Le tri en mémoire évite de créer un nouvel index Firestore.
router.get("/notifications", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const rawLimit = Number(req.query.limit ?? 20);
    const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 20, 1), 30);
    const notificationsRef = firestoreDb.collection("users").doc(userId).collection("notifications");
    const unreadSnap = await notificationsRef.where("read", "==", false).get();
    const unreadNotifications = unreadSnap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a: any, b: any) => {
        const getTime = (value: any) => {
          if (value && typeof value.toDate === "function") return value.toDate().getTime();
          const time = value ? new Date(value).getTime() : 0;
          return Number.isFinite(time) ? time : 0;
        };
        return getTime(b.createdAt) - getTime(a.createdAt);
      });

    res.json({
      notifications: unreadNotifications.slice(0, limit),
      unreadCount: unreadSnap.size,
    });
  } catch (err) {
    console.error("[me/notifications] error:", err);
    res.status(500).json({ error: "Impossible de récupérer les notifications" });
  }
});

router.patch("/notifications/:id/read", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const id = String(req.params.id || "").slice(0, 160);
    if (!id) {
      res.status(400).json({ error: "Notification invalide" });
      return;
    }
    const ref = firestoreDb.collection("users").doc(userId).collection("notifications").doc(id);
    const snap = await ref.get();
    if (!snap.exists) {
      res.status(404).json({ error: "Notification introuvable" });
      return;
    }
    if(snap.data()?.read!==true){
      const now=new Date().toISOString(),data=snap.data()!;
      const ids=Array.isArray(data.communicationLogIds)?[...new Set(data.communicationLogIds.map((v:unknown)=>String(v)).filter(Boolean))].slice(0,20):[];
      const batch=firestoreDb.batch();batch.update(ref,{read:true,readAt:now});
      if(ids.length){
        const dateKey=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Douala",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(now));
        batch.set(firestoreDb.collection("admin_notification_daily_stats").doc(dateKey),{inAppRead:FieldValue.increment(1),updatedAt:now},{merge:true});
        ids.forEach((id:string)=>batch.set(firestoreDb.collection("admin_contact_logs").doc(id),{inAppReadAt:now,inAppRead:true},{merge:true}));
      }
      await batch.commit();
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("[me/notifications/read] error:", err);
    res.status(500).json({ error: "Impossible de mettre à jour la notification" });
  }
});

/* Services favoris : conservés dans le profil Firestore, partagés entre appareils. */
router.get("/favorites", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const snap = await firestoreDb.collection("users").doc(userId).get();
    const ids = Array.isArray(snap.data()?.favoriteServiceIds)
      ? snap.data()!.favoriteServiceIds.map((value: unknown) => String(value)).filter(Boolean).slice(0, 40)
      : [];
    res.json({ serviceIds: ids });
  } catch (error) {
    console.error("[me/favorites:get]", error);
    res.status(500).json({ error: "Impossible de récupérer vos favoris." });
  }
});

router.put("/favorites", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const incoming = req.body?.serviceIds;
    if (!Array.isArray(incoming) || incoming.length > 40 || incoming.some((value) => typeof value !== "string" || value.length > 140)) {
      res.status(400).json({ error: "La liste de favoris est invalide ou dépasse 40 services." });
      return;
    }
    const requested = [...new Set(incoming.map((value: string) => value.trim().toLowerCase()).filter(Boolean))];
    let catalog;
    try {
      const remote = await getServiceList();
      catalog = remote.map((item) => resolveServiceMeta(item.code, item.name)).filter((item): item is NonNullable<typeof item> => Boolean(item));
    } catch (error) {
      console.warn("[me/favorites] catalogue distant indisponible; registre local utilisé:", error);
      catalog = getEnabledServices();
    }
    const allowed = new Set(catalog.map((service) => service.serviceId));
    const unknown = requested.filter((id) => !allowed.has(id));
    if (unknown.length) {
      res.status(400).json({ error: "Un ou plusieurs services ne figurent plus dans le catalogue actuel.", unknown });
      return;
    }
    await firestoreDb.collection("users").doc(userId).set({
      favoriteServiceIds: requested,
      updatedAt: new Date().toISOString(),
    }, { merge: true });
    res.json({ ok: true, serviceIds: requested });
  } catch (error) {
    console.error("[me/favorites:put]", error);
    res.status(500).json({ error: "Impossible d’enregistrer vos favoris." });
  }
});

export default router;
