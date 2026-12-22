import { Router, type Request, type Response } from "express";
import { createHash } from "node:crypto";
import { FieldPath, FieldValue, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { firestoreDb } from "../lib/firebase-admin.js";
import { checkOrder, cancelOrder, finishOrder, GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";
import { dispatchDeveloperWebhook } from "../lib/developer-webhooks.js";
import { getCachedPrices, computeSellingPrice } from "../lib/priceCache.js";
import { SERVICE_REGISTRY } from "../lib/serviceRegistry.js";
import { sendSmsCodeEmail } from "../lib/mailer.js";
import { runDailyRetentionEmailCampaign } from "../lib/daily-retention-email.js";
import { processNextPaymentAvailabilityCampaign } from "../lib/payment-availability-campaign.js";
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

  // Parcours circulaire par lots : une limite fixe sans curseur laissait toujours
  // les commandes situées après les 100 premières sans vérification automatique.
  const ordersCollection = firestoreDb.collection("orders");
  const orderPollStateRef = firestoreDb.collection("notification_jobs").doc("order-poll");
  const orderPollState = await orderPollStateRef.get();
  const cursorId = String(orderPollState.data()?.lastOrderId ?? "").trim();
  const createActiveOrdersQuery = () => ordersCollection
    .where("status", "==", "active")
    .orderBy(FieldPath.documentId())
    .limit(100);

  let ordersQuery = createActiveOrdersQuery();
  if (cursorId) ordersQuery = ordersQuery.startAfter(cursorId);
  let snapshot = await ordersQuery.get();

  // Si le curseur a atteint la fin des commandes actives, on repart du début.
  if (snapshot.empty && cursorId) snapshot = await createActiveOrdersQuery().get();
  if (snapshot.empty) {
    await orderPollStateRef.set({ lastOrderId: null, updatedAt: new Date().toISOString() }, { merge: true });
    res.json({ ok: true, checked: 0, completed: 0, expired: 0, errors: 0, scanned: 0 });
    return;
  }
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

  const nextCursorId = snapshot.size === 100 ? snapshot.docs[snapshot.docs.length - 1].id : null;
  await orderPollStateRef.set({
    lastOrderId: nextCursorId,
    updatedAt: new Date().toISOString(),
  }, { merge: true });

  res.json({ ok: true, checked, completed, expired, errors, scanned: snapshot.size });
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
  category: string;
  price: number;
  offerKey: string;
};

const RETENTION_CATEGORY_LABELS: Record<string, string> = {
  social: "réseaux sociaux",
  messaging: "messageries",
  entertainment: "divertissement",
  music: "musique",
  finance: "services financiers",
  marketplace: "commerce en ligne",
  email: "services e-mail",
  dating: "rencontres",
  services: "services en ligne",
};

function getRetentionCategoryLabel(category: string): string {
  return RETENTION_CATEGORY_LABELS[category] ?? "services numériques";
}

function pickOffer(
  prices: any,
  orders: any[],
  excludedOfferKeys: Set<string>,
  excludedCategories: Set<string>,
  seed: string
): RetentionOffer | null {
  const available: RetentionOffer[] = [];
  const purchasedPairs = new Set<string>();
  const purchasedServices = new Set<string>();
  const purchasedCountries = new Set<string>();

  for (const order of orders) {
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
      const category = String(meta.category ?? "services").trim().toLowerCase() || "services";
      available.push({
        countryId,
        iso,
        country: country.fr,
        serviceCode,
        service: meta.displayName,
        category,
        price: computeSellingPrice(Number(entry.cost)),
        offerKey,
      });
    }
  }

  if (!available.length) return null;

  // Tant qu'une autre catégorie est disponible, ne réutilise pas une catégorie
  // déjà proposée à cet utilisateur au cours de la semaine.
  const freshCategories = available.filter((item) => !excludedCategories.has(item.category));
  const candidates = freshCategories.length ? freshCategories : available;

  const ranked = candidates.map((item) => {
    let score = 0;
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

function getDoualaWeekdayIndex(date = new Date()): number {
  const parts = getDoualaDateKey(date).split("-").map(Number);
  const localDate = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  return (localDate.getUTCDay() + 6) % 7; // lundi = 0, dimanche = 6
}

function getDoualaHour(date = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Douala", hour: "2-digit", hourCycle: "h23",
  }).format(date));
}

function wasRetentionSentToday(user: Record<string, any>, today: string): boolean {
  return String(user.retentionLastSentDate ?? "") === today;
}

function getRecentRetentionOfferKeys(user: Record<string, any>, weekKey: string): Set<string> {
  const history = Array.isArray(user.retentionOfferHistory) ? user.retentionOfferHistory : [];
  const keys = new Set<string>();
  for (const value of history) {
    const parts = String(value).split("|");
    if (parts.length < 3) continue;
    const localDate = new Date(parts[2] + "T12:00:00+01:00");
    if (!Number.isNaN(localDate.getTime()) && getDoualaWeekKey(localDate) === weekKey) {
      keys.add(parts[0] + "|" + parts[1]);
    }
  }
  return keys;
}

function getRecentRetentionOfferCategories(user: Record<string, any>, weekKey: string): Set<string> {
  const history = Array.isArray(user.retentionOfferHistory) ? user.retentionOfferHistory : [];
  const categories = new Set<string>();
  for (const value of history) {
    const parts = String(value).split("|");
    if (parts.length < 4 || !parts[3]) continue;
    const localDate = new Date(parts[2] + "T12:00:00+01:00");
    if (!Number.isNaN(localDate.getTime()) && getDoualaWeekKey(localDate) === weekKey) {
      categories.add(parts[3]);
    }
  }
  return categories;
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
  const jobData = jobSnap.data() ?? {};
  const jobAlreadyStartedToday = String(jobData.lastRunDate ?? "") === today;

  // Le premier lot démarre à 09 h, heure de Douala. Les appels planifiés
  // suivants poursuivent le parcours toutes les 15 minutes jusqu'au dernier utilisateur.
  if (!jobAlreadyStartedToday && getDoualaHour(now) < 9) {
    res.json({ ok: true, date: today, started: false, reason: "waiting_for_09h00_douala" });
    return;
  }

  const emailCampaign = await runDailyRetentionEmailCampaign(today).catch((error) => {
    console.error("[notifications] Daily retention email campaign failed:", error);
    return { sent: 0, failed: 0, scanned: 0, quotaExhausted: false, completed: false };
  });

  if (jobAlreadyStartedToday && jobData.completed === true) {
    res.json({
      ok: true,
      date: today,
      completed: true,
      candidates: 0,
      inAppCreated: 0,
      skipped: 0,
      retentionEmailsSent: emailCampaign.sent,
      retentionEmailsFailed: emailCampaign.failed,
      retentionEmailUsersScanned: emailCampaign.scanned,
      retentionEmailQuotaExhausted: emailCampaign.quotaExhausted,
    });
    return;
  }

  const cursorId = jobAlreadyStartedToday ? String(jobData.lastUserId ?? "") : "";
  const baseQuery = () => usersRef.orderBy(FieldPath.documentId()).limit(151);
  let query = baseQuery();
  if (cursorId) {
    const cursorDoc = await usersRef.doc(cursorId).get();
    if (cursorDoc.exists) query = query.startAfter(cursorDoc);
  }
  const pageSnapshot = await query.get();
  const userDocs = pageSnapshot.docs.slice(0, 150);
  const hasMoreUsers = pageSnapshot.docs.length > 150;
  const prices = await pricesPromise;
  if (!prices) {
    res.status(503).json({ ok: false, date: today, error: "Le catalogue de prix est indisponible. Le lot sera retenté au prochain passage." });
    return;
  }

  let inAppCreated = 0;
  let pushAcceptedDevices = 0;
  let pushNotAccepted = 0;
  let skippedCount = 0;
  let errorCount = 0;

  const processUser = async (userDoc: QueryDocumentSnapshot) => {
    const user = userDoc.data();
    if (user.notificationPreferences?.retentionEnabled === false) { skippedCount++; return; }
    if (wasRetentionSentToday(user, today)) { skippedCount++; return; }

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

    const excludedOfferKeys = getRecentRetentionOfferKeys(user, weekKey);
    const excludedCategories = getRecentRetentionOfferCategories(user, weekKey);
    const offer = pickOffer(
      prices,
      orderHistory,
      excludedOfferKeys,
      excludedCategories,
      userDoc.id + "|" + weekKey + "|" + today
    );
    if (!offer) { skippedCount++; return; }

    const firstName = String(user.name ?? "").trim().split(/\s+/)[0] || "Bonjour";
    const priceText = offer.price.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
    const categoryLabel = getRetentionCategoryLabel(offer.category);
    const weekday = getDoualaWeekdayIndex(now);
    const campaignCopies = [
      {
        category: "Découverte d'un nouveau service",
        title: "Un service à découvrir cette semaine",
        message: firstName + ", connaissez-vous aussi " + offer.service + " ? Cette option de la catégorie " + categoryLabel + " est actuellement disponible au " + offer.country + " à partir de " + priceText + ". Jetez un œil au catalogue pour vérifier si elle correspond à votre prochain besoin."
      },
      {
        category: "Ouverture à l'international",
        title: "Et si vous choisissiez un autre pays ?",
        message: "Pour vos prochains comptes, vous pouvez comparer plusieurs pays au lieu de reprendre automatiquement le même. " + offer.service + " est actuellement proposé au " + offer.country + " à partir de " + priceText + ". Les disponibilités sont à vérifier dans le catalogue."
      },
      {
        category: "Usage personnel ou professionnel",
        title: "Un numéro pour votre prochain projet",
        message: firstName + ", que votre besoin soit personnel ou lié à votre activité, vous pouvez comparer les options. Regardez notamment " + offer.service + " au " + offer.country + ", affiché à partir de " + priceText + "."
      },
      {
        category: "Comparaison des possibilités",
        title: "Prenez le temps de comparer",
        message: "Un même service peut proposer des possibilités différentes selon le pays. Aujourd'hui, voici une option à comparer : " + offer.service + " au " + offer.country + " à partir de " + priceText + ". Consultez le stock et le prix actualisés avant de commander."
      },
      {
        category: "Autres usages numériques",
        title: "Une nouvelle possibilité sur Texerra",
        message: "Vous n'avez pas besoin de reprendre toujours le même type de numéro. Explorez aussi la catégorie " + categoryLabel + " avec " + offer.service + " au " + offer.country + ", actuellement affiché à partir de " + priceText + "."
      },
      {
        category: "Choix et budget",
        title: "Comparez les tarifs disponibles",
        message: "Le pays choisi peut aussi faire évoluer le tarif. Pour " + offer.service + ", l'option du " + offer.country + " est actuellement affichée à partir de " + priceText + ". Comparez avec les autres pays disponibles avant de faire votre choix."
      },
      {
        category: "Panorama hebdomadaire",
        title: "Votre sélection Texerra du jour",
        message: firstName + ", voici une autre piste pour terminer la semaine : " + offer.service + " au " + offer.country + " à partir de " + priceText + ". Le catalogue regroupe aussi de nombreux autres services et pays à explorer."
      }
    ];
    const copy = campaignCopies[weekday];
    const title = (copy.title + " · " + categoryLabel).slice(0, 120);
    const message = copy.message.slice(0, 480);
    const notificationRef = userDoc.ref.collection("notifications").doc("retention-" + today);

    const created = await firestoreDb.runTransaction(async (transaction) => {
      const freshUserSnap = await transaction.get(userDoc.ref);
      const existingNotification = await transaction.get(notificationRef);
      if (!freshUserSnap.exists || existingNotification.exists) return false;
      const freshUser = freshUserSnap.data() ?? {};
      if (freshUser.notificationPreferences?.retentionEnabled === false || wasRetentionSentToday(freshUser, today)) return false;

      const freshHistory = getRecentRetentionOfferKeys(freshUser, weekKey);
      if (freshHistory.has(offer.offerKey)) return false;

      const history = Array.isArray(freshUser.retentionOfferHistory) ? freshUser.retentionOfferHistory : [];
      const cutoff = now.getTime() - 30 * 24 * 60 * 60 * 1000;
      const keptHistory = history.filter((value: unknown) => {
        const parts = String(value).split("|");
        if (parts.length < 3) return false;
        const sentAt = new Date(parts[2] + "T12:00:00+01:00").getTime();
        return Number.isFinite(sentAt) && sentAt >= cutoff;
      });
      keptHistory.push(offer.offerKey + "|" + today + "|" + offer.category);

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
        campaignCategory: copy.category,
        serviceCategory: offer.category,
        serviceCode: offer.serviceCode,
        countryCode: offer.iso,
        offerKey: offer.offerKey,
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
      eventKey: "daily-retention-in-app-" + today,
      templateId: "daily_retention_" + (weekday + 1),
      subject: title,
      message,
      recipient: String(user.email ?? ""),
      recipientName: String(user.name ?? ""),
      notificationId: notificationRef.id,
    }).catch((error) => console.error("[notifications] Daily in-app history error:", error));

    let pushSuccessCount = 0;
    let pushFailureCount = 0;
    let pushAccepted = false;
    let pushReceiptKey: string | undefined;
    let pushFailureReason = "push_not_accepted";
    try {
      const result = await sendUserPush(userDoc.id, {
        title,
        body: message,
        url: "/order",
        type: "retention",
        tag: "retention-" + today,
        notificationId: notificationRef.id,
      });
      pushSuccessCount = result.successCount;
      pushFailureCount = result.failureCount;
      pushReceiptKey = result.receiptKey;
      pushAccepted = result.successCount > 0;
      pushFailureReason = result.reason ?? (result.failureCount > 0 ? "all_devices_rejected" : "no_registered_device");
    } catch (error) {
      pushFailureReason = "push_exception";
      console.error("[notifications] Daily retention push failed:", userDoc.id, error);
    }

    if (pushAccepted) {
      pushAcceptedDevices += pushSuccessCount;
      await recordUserCommunication(userDoc.id, {
        channel: "push",
        status: "sent",
        source: "automatic",
        eventKey: "daily-retention-push-" + today,
        templateId: "daily_retention_" + (weekday + 1),
        subject: title,
        message,
        recipient: String(user.email ?? ""),
        recipientName: String(user.name ?? ""),
        notificationId: notificationRef.id,
        pushSuccessCount,
        pushFailureCount,
        ...(pushReceiptKey ? { pushReceiptKey } : {}),
      }).catch((error) => console.error("[notifications] Daily push history error:", error));
    } else {
      pushNotAccepted++;
      await recordUserCommunication(userDoc.id, {
        channel: "push",
        status: "failed",
        source: "automatic",
        eventKey: "daily-retention-push-" + today,
        templateId: "daily_retention_" + (weekday + 1),
        subject: title,
        message,
        recipient: String(user.email ?? ""),
        recipientName: String(user.name ?? ""),
        notificationId: notificationRef.id,
        pushSuccessCount,
        pushFailureCount,
        deliveryReason: pushFailureReason,
      }).catch((error) => console.error("[notifications] Daily push failure history error:", error));

      // Les e-mails de rétention sont gérés par une rotation indépendante
      // avec réservation atomique du quota global de 30 messages par jour.
    }

    await notificationRef.set({
      pushAccepted,
      pushSuccessCount,
      pushFailureCount,
      pushFailureReason: pushAccepted ? null : pushFailureReason,
      deliveryChannel: pushAccepted ? "push" : "in_app",
      deliveryStatus: pushAccepted ? "push_accepted" : "in_app_only",
      deliveryUpdatedAt: new Date().toISOString(),
    }, { merge: true });
  };

  for (let index = 0; index < userDocs.length; index += 10) {
    const results = await Promise.allSettled(userDocs.slice(index, index + 10).map(processUser));
    for (const result of results) {
      if (result.status === "rejected") {
        errorCount++;
        console.error("[notifications] Daily retention processing failed:", result.reason);
      }
    }
  }

  if (errorCount === 0) {
    await jobRef.set({
      lastUserId: userDocs.length && hasMoreUsers ? userDocs[userDocs.length - 1].id : null,
      lastRunAt: nowIso,
      lastRunDate: today,
      lastRunWeek: weekKey,
      completed: !hasMoreUsers,
      completedAt: hasMoreUsers ? null : nowIso,
    }, { merge: true });
  }

  res.json({
    ok: true,
    date: today,
    week: weekKey,
    candidates: userDocs.length,
    hasMoreUsers,
    completed: errorCount === 0 && !hasMoreUsers,
    inAppCreated,
    pushAcceptedDevices,
    pushNotAccepted,
    retentionEmailsSent: emailCampaign.sent,
    retentionEmailsFailed: emailCampaign.failed,
    retentionEmailUsersScanned: emailCampaign.scanned,
    retentionEmailQuotaExhausted: emailCampaign.quotaExhausted,
    skipped: skippedCount,
    errors: errorCount,
    pricesAvailable: Boolean(prices),
    retentionLimit: "one distinct campaign per user per day; up to seven varied campaigns per week",
  });
});
router.post("/scheduled/payment-availability", async (req: Request, res: Response) => {
  if (!isAuthorizedSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }
  try {
    const result = await processNextPaymentAvailabilityCampaign();
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error("[notifications] Payment availability campaign failed:", error);
    res.status(500).json({ ok: false, error: "Impossible de traiter la campagne de disponibilité." });
  }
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
