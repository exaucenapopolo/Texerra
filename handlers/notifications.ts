import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { FieldPath, FieldValue, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { firestoreDb } from "../lib/firebase-admin.js";
import { checkOrder, cancelOrder, finishOrder, GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";
import { dispatchDeveloperWebhook } from "../lib/developer-webhooks.js";
import { getCachedPrices, computeSellingPrice } from "../lib/priceCache.js";
import { SERVICE_REGISTRY } from "../lib/serviceRegistry.js";
import { sendSmsCodeEmail, sendRetentionEmail } from "../lib/mailer.js";
import { sendUserPush, pushReceiptDocumentId } from "../lib/push-notifications.js";
import { recordUserCommunication } from "../lib/user-communication-history.js";
import { atomicRefundOrder } from "./orders.js";
import { createCommissionForOrder } from "../lib/affiliate-commission.js";

const router = Router();

function isAuthorizedSchedule(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.authorization === "Bearer " + secret);
}

router.post("/scheduled/order-poll", async (req: Request, res: Response) => {
  if (!isAuthorizedSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }

  const snapshot = await firestoreDb.collection("orders").where("status", "==", "active").limit(100).get();
  let checked = 0;
  let completed = 0;
  let expired = 0;
  let errors = 0;

  for (const orderDoc of snapshot.docs) {
    const order = orderDoc.data();
    const orderId = orderDoc.id;
    const userId = String(order.userId ?? "");
    const externalOrderId = Number(order.externalOrderId);
    if (!userId || !Number.isFinite(externalOrderId) || externalOrderId <= 0 || order.smsCode) continue;

    try {
      // Vérifie d'abord le fournisseur : un SMS reçu à proximité de l'expiration
      // doit être traité avant tout remboursement.
      const result = await checkOrder(externalOrderId);
      checked++;

      if (result.status === "received" && result.code) {
        const orderRef = orderDoc.ref;
        const userRef = firestoreDb.collection("users").doc(userId);
        const notificationRef = userRef.collection("notifications").doc("sms-" + orderId);
        let newlyCompleted = false;
        const nowIso = new Date().toISOString();

        await firestoreDb.runTransaction(async (transaction) => {
          newlyCompleted = false;
          const currentSnap = await transaction.get(orderRef);
          if (!currentSnap.exists) return;
          const current = currentSnap.data() as any;
          if (current.smsCode || current.status === "completed") return;

          transaction.update(orderRef, {
            smsCode: String(result.code),
            smsText: String(result.text || result.code),
            smsReceivedAt: nowIso,
            ...(result.dateTime ? { providerSmsDateTime: result.dateTime } : {}),
            status: "completed",
            smsEmailStatus: "pending",
            updatedAt: nowIso,
          });
          transaction.set(notificationRef, {
            id: notificationRef.id,
            type: "sms_code",
            title: "Votre code SMS est arrivé",
            message: "Le code " + result.code + " pour " + String(order.serviceName || SERVICE_REGISTRY[String(order.serviceCode || "")]?.displayName || "votre service") + " est disponible.",
            orderId,
            url: "/dashboard?order=" + encodeURIComponent(orderId),
            serviceCode: order.serviceCode,
            countryCode: order.countryCode,
            phoneNumber: order.phoneNumber,
            read: false,
            createdAt: nowIso,
          });
          transaction.set(userRef, {
            successfulOrdersCount: FieldValue.increment(1),
            totalSuccessfulSpend: FieldValue.increment(Number(order.priceNum ?? order.price ?? 0)),
            updatedAt: nowIso,
          }, { merge: true });
          newlyCompleted = true;
        });

        if (!newlyCompleted) continue;
        completed++;
        finishOrder(externalOrderId).catch(() => {});
        await dispatchDeveloperWebhook(userId, "sms.received", {
          orderId,
          service: String(order.serviceId || order.serviceCode || ""),
          serviceName: String(order.serviceName || SERVICE_REGISTRY[String(order.serviceCode || "")]?.displayName || "Service"),
          countryCode: String(order.countryCode || ""),
          phoneNumber: String(order.phoneNumber || ""),
          smsCode: String(result.code),
          smsText: String(result.text || result.code),
          receivedAt: nowIso,
        });

        await recordUserCommunication(userId,{channel:"in_app",status:"sent",source:"automatic",
          eventKey:"sms-code-in-app-"+orderId,templateId:"sms_code",subject:"Votre code SMS est arrivé",
          message:"Code : "+result.code+" · "+String(order.serviceName || SERVICE_REGISTRY[String(order.serviceCode || "")]?.displayName || "Service")+" · "+String(order.phoneNumber||""),
          notificationId:notificationRef.id,orderId}).catch(error=>console.error("[notifications] SMS in-app history error:",error));
        try{
          const pushResult=await sendUserPush(userId,{title:"Votre code SMS est arrivé",
            body:"Code : "+result.code+" · "+String(order.serviceName || SERVICE_REGISTRY[String(order.serviceCode || "")]?.displayName || "Service")+" · "+String(order.phoneNumber||""),
            url:"/dashboard?order="+encodeURIComponent(orderId),type:"sms_code",tag:"sms-"+orderId,orderId,notificationId:notificationRef.id});
          if(pushResult.successCount>0||pushResult.failureCount>0){
            await recordUserCommunication(userId,{channel:"push",status:pushResult.successCount>0?"sent":"failed",source:"automatic",
              eventKey:"sms-code-push-"+orderId,templateId:"sms_code",subject:"Votre code SMS est arrivé",
              message:"Code : "+result.code+" · "+String(order.serviceName || SERVICE_REGISTRY[String(order.serviceCode || "")]?.displayName || "Service")+" · "+String(order.phoneNumber||""),
              notificationId:notificationRef.id,orderId,pushSuccessCount:pushResult.successCount,pushFailureCount:pushResult.failureCount,
              ...(pushResult.receiptKey?{pushReceiptKey:pushResult.receiptKey}:{})});
          }
        }catch(pushErr){console.error("[notifications] SMS push/history error:",pushErr);}

        try {
          const userSnap = await userRef.get();
          const user = userSnap.data();
          if (user?.email) {
            const sent = await sendSmsCodeEmail({
              to: String(user.email),
              name: String(user.name ?? ""),
              phoneNumber: String(order.phoneNumber ?? ""),
              serviceCode: String(order.serviceCode ?? ""),
              countryCode: String(order.countryCode ?? ""),
              smsCode: String(result.code),
              orderId,
            });
            await recordUserCommunication(userId, {
              channel: "email",
              status: sent ? "sent" : "failed",
              eventKey: "sms-code-email-" + orderId,
              templateId: "sms_code",
              subject: "Votre code " + String(order.serviceCode || "SMS").toUpperCase() + " est arrivé — Texerra",
              message: "Code : " + result.code + " · Service : " + String(order.serviceCode || "").toUpperCase() + " · Numéro : " + String(order.phoneNumber ?? ""),
              recipient: String(user.email),
              recipientName: String(user.name ?? ""),
              notificationId: notificationRef.id,
              orderId,
            }).catch((historyError) => console.error("[notifications] SMS email history error:", historyError));
            await orderRef.update({
              smsEmailStatus: sent ? "sent" : "failed",
              smsEmailSentAt: sent ? new Date().toISOString() : null,
            });
          } else {
            await orderRef.update({ smsEmailStatus: "skipped_no_email" });
          }
        } catch (emailErr) {
          console.error("[notifications] SMS code email error:", emailErr);
          await orderRef.update({ smsEmailStatus: "failed" }).catch(() => {});
        }

        try {
          const numericPrice = Number(order.priceNum ?? order.price ?? 0);
          const numericMargin = order.marginNum === undefined || order.marginNum === null ? null : Number(order.marginNum);
          if (numericPrice > 0) {
            await createCommissionForOrder(orderId, userId, numericPrice, Number.isFinite(numericMargin) ? numericMargin : null);
          }
        } catch (commissionErr) {
          console.error("[notifications] Affiliate commission error:", commissionErr);
        }
      } else if (
        result.status === "cancelled" ||
        (order.expiresAt && new Date(order.expiresAt).getTime() <= Date.now())
      ) {
        let providerReleaseConfirmed = result.status === "cancelled";
        if (!providerReleaseConfirmed) {
          try {
            await cancelOrder(externalOrderId);
            providerReleaseConfirmed = true;
          } catch (cancelError) {
            console.error("[notifications] Expired activation cancellation not confirmed; refund withheld:", orderId, cancelError);
          }
        }

        if (providerReleaseConfirmed) {
          const refunded = await atomicRefundOrder(orderId, userId, "expired", true);
          if (refunded) expired++;
        } else {
          errors++;
        }
      }
    } catch (error) {
      errors++;
      console.error("[notifications] Order poll failed:", orderId, error);
    }
  }

  res.json({ ok: true, checked, completed, expired, errors });
});

function normalizeRetentionCountryIso(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (/^\d+$/.test(raw)) return String(GRIZZLY_COUNTRIES[Number(raw)]?.iso ?? raw).toUpperCase();
  return raw.toUpperCase();
}

type RetentionOffer = {
  countryId: number;
  iso: string;
  country: string;
  serviceCode: string;
  service: string;
  price: number;
  offerKey: string;
};

function pickOffer(prices: any, orders: any[], excludedOfferKeys: Set<string>, seed: string): RetentionOffer | null {
  const available: RetentionOffer[] = [];
  const cutoff = Date.now() - 45 * 24 * 60 * 60 * 1000;
  const recentOrders = orders.filter((order) => {
    const createdAt = order.createdAt?.toDate ? order.createdAt.toDate().getTime() : new Date(order.createdAt ?? 0).getTime();
    return Number.isFinite(createdAt) && createdAt >= cutoff;
  });
  const purchasedPairs = new Set<string>();
  const purchasedServices = new Set<string>();
  const purchasedCountries = new Set<string>();

  for (const order of recentOrders) {
    const serviceCode = String(order.serviceCode ?? "").trim().toLowerCase();
    const iso = normalizeRetentionCountryIso(order.countryCode);
    if (serviceCode && iso) purchasedPairs.add(serviceCode + "|" + iso);
    if (serviceCode) purchasedServices.add(serviceCode);
    if (iso) purchasedCountries.add(iso);
  }

  for (const [rawCountryId, entries] of Object.entries(prices ?? {})) {
    const countryId = Number(rawCountryId);
    const country = GRIZZLY_COUNTRIES[countryId];
    if (!country || !entries || typeof entries !== "object") continue;
    for (const [rawServiceCode, rawEntry] of Object.entries(entries as Record<string, any>)) {
      const serviceCode = String(rawServiceCode).trim().toLowerCase();
      const meta = SERVICE_REGISTRY[serviceCode];
      const entry = rawEntry as any;
      if (!meta?.enabled || !entry || Number(entry.count) <= 0 || !Number.isFinite(Number(entry.cost)) || Number(entry.cost) <= 0) continue;
      const iso = String(country.iso ?? "").toUpperCase();
      const offerKey = serviceCode + "|" + iso;
      if (!iso || excludedOfferKeys.has(offerKey) || purchasedPairs.has(offerKey)) continue;
      available.push({
        countryId,
        iso,
        country: country.fr,
        serviceCode,
        service: meta.displayName,
        price: computeSellingPrice(Number(entry.cost)),
        offerKey,
      });
    }
  }

  if (!available.length) return null;
  const ranked = available.map((item) => {
    let score = 100;
    if (!purchasedServices.has(item.serviceCode)) score += 35;
    if (!purchasedCountries.has(item.iso)) score += 22;
    const tieBreaker = createHash("sha256").update(seed + "|" + item.offerKey).digest("hex");
    return { item, score, tieBreaker };
  });
  ranked.sort((a, b) =>
    b.score - a.score ||
    a.tieBreaker.localeCompare(b.tieBreaker) ||
    a.item.price - b.item.price
  );
  return ranked[0]?.item ?? null;
}

function getDoualaDateKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Douala", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

function getDoualaWeekKey(date = new Date()): string {
  const parts = getDoualaDateKey(date).split("-").map(Number);
  const localDate = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const weekday = localDate.getUTCDay() || 7;
  localDate.setUTCDate(localDate.getUTCDate() + 4 - weekday);
  const weekYear = localDate.getUTCFullYear();
  const weekNumber = Math.ceil((((localDate.getTime() - Date.UTC(weekYear, 0, 1)) / 86400000) + 1) / 7);
  return String(weekYear) + "-W" + String(weekNumber).padStart(2, "0");
}

function getDateMillis(value: any): number {
  if (value?.toDate && typeof value.toDate === "function") return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") return new Date(value).getTime();
  return Number.NaN;
}

function isRetentionWeekLocked(user: Record<string, any>, now: Date, weekKey: string): boolean {
  const lastSentAt = getDateMillis(user.retentionLastSentAt);
  let lastWeek = String(user.retentionLastSentWeek ?? "");
  if (!lastWeek && user.retentionLastSentDate) {
    const legacyDate = new Date(String(user.retentionLastSentDate) + "T12:00:00+01:00");
    if (!Number.isNaN(legacyDate.getTime())) lastWeek = getDoualaWeekKey(legacyDate);
  } else if (!lastWeek && Number.isFinite(lastSentAt)) {
    lastWeek = getDoualaWeekKey(new Date(lastSentAt));
  }
  if (lastWeek === weekKey) return true;
  return Number.isFinite(lastSentAt) && now.getTime() - lastSentAt < 6 * 24 * 60 * 60 * 1000;
}

function getRecentRetentionOfferKeys(user: Record<string, any>, now: Date): Set<string> {
  const cutoff = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  const history = Array.isArray(user.retentionOfferHistory) ? user.retentionOfferHistory : [];
  const keys = new Set<string>();
  for (const value of history) {
    const parts = String(value).split("|");
    if (parts.length < 3) continue;
    const sentAt = new Date(parts[2] + "T12:00:00+01:00").getTime();
    if (Number.isFinite(sentAt) && sentAt >= cutoff) keys.add(parts[0] + "|" + parts[1]);
  }
  return keys;
}

router.post("/scheduled/retention", async (req: Request, res: Response) => {
  if (!isAuthorizedSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }

  const now = new Date();
  const nowIso = now.toISOString();
  const today = getDoualaDateKey(now);
  const weekKey = getDoualaWeekKey(now);
  const pricesPromise = getCachedPrices().catch((error) => {
    console.error("[notifications] Could not fetch current provider prices:", error);
    return null;
  });
  const usersRef = firestoreDb.collection("users");
  const jobRef = firestoreDb.collection("notification_jobs").doc("daily-retention");
  const jobSnap = await jobRef.get();
  const cursorId = String(jobSnap.data()?.lastUserId ?? "");
  const baseQuery = () => usersRef.orderBy(FieldPath.documentId()).limit(150);
  let query = baseQuery();
  if (cursorId) {
    const cursorDoc = await usersRef.doc(cursorId).get();
    if (cursorDoc.exists) query = query.startAfter(cursorDoc);
  }
  let users = await query.get();
  if (users.empty && cursorId) users = await baseQuery().get();
  const prices = await pricesPromise;

  let inAppCreated = 0;
  let pushAcceptedDevices = 0;
  let pushNotAccepted = 0;
  let emailFallbackSent = 0;
  let emailFallbackFailed = 0;
  let skippedCount = 0;
  let errorCount = 0;

  const processUser = async (userDoc: QueryDocumentSnapshot) => {
    const user = userDoc.data();
    if (user.notificationPreferences?.retentionEnabled === false) { skippedCount++; return; }
    if (!prices) { skippedCount++; return; }
    if (isRetentionWeekLocked(user, now, weekKey)) { skippedCount++; return; }

    let orderHistory: any[] = [];
    try {
      const orderSnap = await firestoreDb.collection("orders")
        .where("userId", "==", userDoc.id)
        .orderBy("createdAt", "desc")
        .limit(20)
        .get();
      orderHistory = orderSnap.docs.map((doc) => doc.data());
    } catch (error) {
      console.error("[notifications] Could not read recent user orders:", userDoc.id, error);
    }

    const excludedOfferKeys = getRecentRetentionOfferKeys(user, now);
    const offer = pickOffer(prices, orderHistory, excludedOfferKeys, userDoc.id + "|" + weekKey);
    if (!offer) { skippedCount++; return; }

    const sequence = Math.max(0, Number(user.retentionSequence ?? 0));
    const firstName = String(user.name ?? "").trim().split(/\s+/)[0] || "Bonjour";
    const priceText = offer.price.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
    const campaignCopies = [
      {
        title: "Explorez " + offer.service + " dans un autre pays",
        message: firstName + ", vous pouvez aussi comparer les options selon le pays. Le catalogue affiche actuellement " + offer.service + " au " + offer.country + " à partir de " + priceText + ". Consultez les disponibilités avant de choisir."
      },
      {
        title: "Une nouvelle piste pour vos vérifications",
        message: "Vous n'êtes pas limité au même pays pour chaque besoin. Pour " + offer.service + ", un numéro du " + offer.country + " est actuellement proposé à partir de " + priceText + ". Comparez les possibilités dans le catalogue Texerra."
      },
      {
        title: "Un numéro adapté à votre prochain besoin",
        message: "Pour une inscription personnelle ou un besoin professionnel, le pays du numéro peut compter. Regardez l'option " + offer.service + " · " + offer.country + ", affichée à partir de " + priceText + ", puis comparez les autres possibilités."
      },
      {
        title: "Élargissez vos possibilités avec Texerra",
        message: "Un autre service ou un autre pays peut mieux correspondre à votre prochain projet. Cette semaine, voici une piste concrète : " + offer.service + " au " + offer.country + ", à partir de " + priceText + ". Vérifiez le tarif et le stock avant de commander."
      },
      {
        title: "Une option à comparer avant votre prochaine commande",
        message: "Découvrez aussi les autres combinaisons proposées. " + offer.service + " en " + offer.country + " est affiché à partir de " + priceText + " selon le catalogue consulté. Commandez uniquement si cette option correspond à votre besoin."
      },
      {
        title: "Et si votre prochain numéro venait d'ailleurs ?",
        message: "Vous pouvez choisir un pays différent selon le service ou l'usage. En ce moment, le catalogue affiche " + offer.service + " pour " + offer.country + " à partir de " + priceText + ". Retrouvez les disponibilités actualisées dans votre espace."
      }
    ];
    const copy = campaignCopies[sequence % campaignCopies.length];
    const title = copy.title.slice(0, 120);
    const message = copy.message.slice(0, 480);
    const notificationRef = userDoc.ref.collection("notifications").doc("retention-" + weekKey);

    const created = await firestoreDb.runTransaction(async (transaction) => {
      const freshUserSnap = await transaction.get(userDoc.ref);
      const existingNotification = await transaction.get(notificationRef);
      if (!freshUserSnap.exists || existingNotification.exists) return false;
      const freshUser = freshUserSnap.data() ?? {};
      if (freshUser.notificationPreferences?.retentionEnabled === false || isRetentionWeekLocked(freshUser, now, weekKey)) return false;
      if (getRecentRetentionOfferKeys(freshUser, now).has(offer.offerKey)) return false;

      const history = Array.isArray(freshUser.retentionOfferHistory) ? freshUser.retentionOfferHistory : [];
      const cutoff = now.getTime() - 30 * 24 * 60 * 60 * 1000;
      const keptHistory = history.filter((value: unknown) => {
        const parts = String(value).split("|");
        if (parts.length < 3) return false;
        const sentAt = new Date(parts[2] + "T12:00:00+01:00").getTime();
        return Number.isFinite(sentAt) && sentAt >= cutoff;
      });
      keptHistory.push(offer.offerKey + "|" + today);

      transaction.set(notificationRef, {
        id: notificationRef.id,
        type: "retention",
        title,
        message,
        url: "/order",
        source: "automatic",
        read: false,
        createdAt: nowIso,
        weekKey,
        offerKey: offer.offerKey,
        serviceCode: offer.serviceCode,
        countryCode: offer.iso,
        price: offer.price,
        deliveryStatus: "pending",
      });
      transaction.set(userDoc.ref, {
        retentionLastSentAt: nowIso,
        retentionLastSentDate: today,
        retentionLastSentWeek: weekKey,
        retentionSequence: FieldValue.increment(1),
        retentionOfferHistory: keptHistory.slice(-50),
      }, { merge: true });
      return true;
    });

    if (!created) { skippedCount++; return; }
    inAppCreated++;

    await recordUserCommunication(userDoc.id, {
      channel: "in_app",
      status: "sent",
      source: "automatic",
      eventKey: "weekly-retention-in-app-" + weekKey,
      templateId: "weekly_retention",
      subject: title,
      message,
      recipient: String(user.email ?? ""),
      recipientName: String(user.name ?? ""),
      notificationId: notificationRef.id,
    }).catch((error) => console.error("[notifications] Weekly in-app history error:", error));

    let pushSuccessCount = 0;
    let pushFailureCount = 0;
    let pushAccepted = false;
    let pushFailureReason = "push_not_accepted";
    try {
      const result = await sendUserPush(userDoc.id, {
        title,
        body: message,
        url: "/order",
        type: "retention",
        tag: "retention-" + weekKey,
        notificationId: notificationRef.id,
      });
      pushSuccessCount = result.successCount;
      pushFailureCount = result.failureCount;
      pushAccepted = result.successCount > 0;
      pushFailureReason = result.reason ?? (result.failureCount > 0 ? "all_devices_rejected" : "no_registered_device");
    } catch (error) {
      pushFailureReason = "push_exception";
      console.error("[notifications] Weekly retention push failed:", userDoc.id, error);
    }

    if (pushAccepted) {
      pushAcceptedDevices += pushSuccessCount;
      await recordUserCommunication(userDoc.id, {
        channel: "push",
        status: "sent",
        source: "automatic",
        eventKey: "weekly-retention-push-" + weekKey,
        templateId: "weekly_retention",
        subject: title,
        message,
        recipient: String(user.email ?? ""),
        recipientName: String(user.name ?? ""),
        notificationId: notificationRef.id,
        pushSuccessCount,
        pushFailureCount,
      }).catch((error) => console.error("[notifications] Weekly push history error:", error));
    } else {
      pushNotAccepted++;
      await recordUserCommunication(userDoc.id, {
        channel: "push",
        status: "failed",
        source: "automatic",
        eventKey: "weekly-retention-push-" + weekKey,
        templateId: "weekly_retention",
        subject: title,
        message,
        recipient: String(user.email ?? ""),
        recipientName: String(user.name ?? ""),
        notificationId: notificationRef.id,
        pushSuccessCount,
        pushFailureCount,
        deliveryReason: pushFailureReason,
      }).catch((error) => console.error("[notifications] Weekly push failure history error:", error));

      const email = String(user.email ?? "").trim();
      const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      let emailSent = false;
      let emailFailureReason = validEmail ? "resend_rejected" : "missing_email_address";
      if (validEmail) {
        try {
          emailSent = await sendRetentionEmail({
            to: email,
            name: String(user.name ?? ""),
            campaignTitle: title,
            message,
            offer: {
              serviceName: offer.service,
              serviceCode: offer.serviceCode,
              countryCode: String(offer.countryId),
              countryName: offer.country,
              price: offer.price,
            },
          });
        } catch (error) {
          console.error("[notifications] Weekly retention email fallback failed:", userDoc.id, error);
          emailFailureReason = "email_exception";
        }
      }
      if (emailSent) emailFallbackSent++;
      else emailFallbackFailed++;

      await recordUserCommunication(userDoc.id, {
        channel: "email",
        status: emailSent ? "sent" : "failed",
        source: "automatic",
        eventKey: "weekly-retention-email-" + weekKey,
        templateId: "weekly_retention_push_fallback",
        subject: "Secours e-mail : " + title,
        message: emailSent ? message : "L'envoi push n'a pas été accepté. Le secours e-mail n'a pas abouti.",
        recipient: email,
        recipientName: String(user.name ?? ""),
        notificationId: notificationRef.id,
        deliveryReason: emailSent ? "push_not_accepted" : emailFailureReason,
      }).catch((error) => console.error("[notifications] Weekly email fallback history error:", error));

      await notificationRef.set({
        emailFallbackStatus: emailSent ? "sent" : "failed",
        emailFallbackSentAt: emailSent ? new Date().toISOString() : null,
        emailFallbackReason: emailSent ? null : emailFailureReason,
      }, { merge: true });
    }

    await notificationRef.set({
      pushAccepted,
      pushSuccessCount,
      pushFailureCount,
      pushFailureReason: pushAccepted ? null : pushFailureReason,
      deliveryChannel: pushAccepted ? "push" : (emailFallbackSent > 0 ? "email" : "in_app"),
      deliveryStatus: pushAccepted ? "push_accepted" : (emailFallbackSent > 0 ? "email_fallback_sent" : "fallback_failed"),
      deliveryUpdatedAt: new Date().toISOString(),
    }, { merge: true });
  };

  for (let index = 0; index < users.docs.length; index += 10) {
    const results = await Promise.allSettled(users.docs.slice(index, index + 10).map(processUser));
    for (const result of results) {
      if (result.status === "rejected") {
        errorCount++;
        console.error("[notifications] Weekly retention processing failed:", result.reason);
      }
    }
  }

  if (users.docs.length && errorCount === 0) {
    await jobRef.set({ lastUserId: users.docs[users.docs.length - 1].id, lastRunAt: nowIso, lastRunDate: today, lastRunWeek: weekKey }, { merge: true });
  } else if (users.empty) {
    await jobRef.set({ lastRunAt: nowIso, lastRunDate: today, lastRunWeek: weekKey }, { merge: true });
  }

  res.json({
    ok: true,
    date: today,
    week: weekKey,
    candidates: users.size,
    inAppCreated,
    pushAcceptedDevices,
    pushNotAccepted,
    emailFallbackSent,
    emailFallbackFailed,
    skipped: skippedCount,
    errors: errorCount,
    pricesAvailable: Boolean(prices),
    retentionLimit: "one campaign per calendar week, at least six days apart",
  });
});
/* Accusés de réception push, liés à une clé aléatoire temporaire. */
router.post("/push-receipt",async(req:Request,res:Response)=>{
 try{
  const receiptKey=String(req.body?.receiptKey??""),event=String(req.body?.event??"");
  if(!/^[a-f0-9]{48}$/.test(receiptKey)||!["received","opened"].includes(event)){res.status(400).json({error:"Accusé de réception invalide."});return;}
  const ref=firestoreDb.collection("admin_push_receipts").doc(pushReceiptDocumentId(receiptKey)),now=new Date().toISOString();
  const result=await firestoreDb.runTransaction(async transaction=>{
   const snap=await transaction.get(ref);if(!snap.exists)return"missing";
   const data=snap.data()!,expiry=data.expiresAt?.toDate?data.expiresAt.toDate().getTime():0;
   if(!expiry||expiry<=Date.now())return"expired";
   const received=data.receivedAt??null,opened=data.openedAt??null,dateKey=String(data.dateKey??"");
   const rp:Record<string,unknown>={updatedAt:now},lp:Record<string,unknown>={},sp:Record<string,unknown>={updatedAt:now};
   if(!received){rp.receivedAt=now;lp.pushReceivedAt=now;sp.pushReceived=FieldValue.increment(1);}
   if(event==="opened"&&!opened){rp.openedAt=now;lp.pushOpenedAt=now;sp.pushOpened=FieldValue.increment(1);}
   if(Object.keys(rp).length>1)transaction.set(ref,rp,{merge:true});
   if(data.logId&&Object.keys(lp).length)transaction.set(firestoreDb.collection("admin_contact_logs").doc(String(data.logId)),lp,{merge:true});
   if(dateKey&&Object.keys(sp).length>1)transaction.set(firestoreDb.collection("admin_notification_daily_stats").doc(dateKey),sp,{merge:true});
   return"ok";
  });
  if(result!=="ok"){res.status(410).json({error:"Accusé expiré ou inconnu."});return;}
  res.json({ok:true});
 }catch(error){console.error("[notifications/push-receipt] error:",error);res.status(500).json({error:"Impossible d’enregistrer l’accusé."});}
});

export default router;
