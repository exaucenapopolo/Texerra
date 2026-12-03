import { Router, type Request, type Response } from "express";
import { FieldPath, FieldValue } from "firebase-admin/firestore";
import { firestoreDb } from "../lib/firebase-admin.js";
import { checkOrder, cancelOrder, finishOrder, GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";
import { getCachedPrices, computeSellingPrice, grizzlyIdFromIso } from "../lib/priceCache.js";
import { SERVICE_REGISTRY } from "../lib/serviceRegistry.js";
import { sendSmsCodeEmail } from "../lib/mailer.js";
import { sendUserPush } from "../lib/push-notifications.js";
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

        await firestoreDb.runTransaction(async (transaction) => {
          newlyCompleted = false;
          const currentSnap = await transaction.get(orderRef);
          if (!currentSnap.exists) return;
          const current = currentSnap.data() as any;
          if (current.smsCode || current.status === "completed") return;

          const nowIso = new Date().toISOString();
          transaction.update(orderRef, {
            smsCode: String(result.code),
            smsText: String(result.code),
            status: "completed",
            smsEmailStatus: "pending",
            updatedAt: nowIso,
          });
          transaction.set(notificationRef, {
            id: notificationRef.id,
            type: "sms_code",
            title: "Votre code SMS est arrivé",
            message: "Le code " + result.code + " pour " + String(order.serviceCode || "votre service").toUpperCase() + " est disponible.",
            orderId,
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

        // Le push est indépendant du courriel : l'échec d'un canal ne bloque pas l'autre.
        try {
          const pushResult = await sendUserPush(userId, {
            title: "Votre code SMS est arrivé",
            body: "Code : " + result.code + " · " + String(order.serviceCode || "Service").toUpperCase() + " · " + String(order.phoneNumber || ""),
            url: "/dashboard?order=" + encodeURIComponent(orderId),
            type: "sms_code",
            tag: "sms-" + orderId,
            orderId,
          });
          if (pushResult.successCount > 0) {
            await recordUserCommunication(userId, {
              channel: "push",
              status: "sent",
              eventKey: "sms-code-push-" + orderId,
              templateId: "sms_code",
              subject: "Votre code SMS est arrivé",
              message: "Code : " + result.code + " · " + String(order.serviceCode || "Service").toUpperCase() + " · " + String(order.phoneNumber || ""),
              notificationId: notificationRef.id,
              orderId,
              pushSuccessCount: pushResult.successCount,
              pushFailureCount: pushResult.failureCount,
            });
          }
        } catch (pushErr) {
          console.error("[notifications] SMS push/history error:", pushErr);
        }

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
          const refunded = await atomicRefundOrder(orderId, userId, Number(order.priceNum ?? order.price ?? 0), "expired");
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

function pickOffer(prices: any, orders: any[]) {
  const servicePriority = ["wa", "fb", "tg", "nf", "ig", "lf", "wb", "tk"];
  const countryPriority = ["CA", "FR", "US", "CM", "CI", "SN", "NG", "GH", "CD", "CG", "GA", "BJ", "TG", "KE", "RW", "UG", "ML", "BF", "NE", "MA"];
  const available: Array<{ countryId: number; iso: string; country: string; serviceCode: string; service: string; price: number }> = [];

  for (const [rawCountryId, entries] of Object.entries(prices ?? {})) {
    const countryId = Number(rawCountryId);
    const country = GRIZZLY_COUNTRIES[countryId];
    if (!country || !entries || typeof entries !== "object") continue;
    for (const [serviceCode, rawEntry] of Object.entries(entries as Record<string, any>)) {
      const meta = SERVICE_REGISTRY[serviceCode];
      const entry = rawEntry as any;
      if (!meta?.enabled || !entry || Number(entry.count) <= 0 || !Number.isFinite(Number(entry.cost)) || Number(entry.cost) <= 0) continue;
      available.push({
        countryId,
        iso: country.iso,
        country: country.fr,
        serviceCode,
        service: meta.displayName,
        price: computeSellingPrice(Number(entry.cost)),
      });
    }
  }
  if (!available.length) return null;

  const lastOrder = orders[0];
  if (lastOrder) {
    const previousService = String(lastOrder.serviceCode ?? "");
    const previousCountry = String(lastOrder.countryCode ?? "");
    const preferredCountryId = /^\d+$/.test(previousCountry) ? Number(previousCountry) : grizzlyIdFromIso(previousCountry);
    const preferred = available.find((item) => item.serviceCode === previousService && item.countryId === preferredCountryId);
    if (preferred) return preferred;
  }

  available.sort((a, b) => {
    const aCountry = countryPriority.indexOf(a.iso);
    const bCountry = countryPriority.indexOf(b.iso);
    const aService = servicePriority.indexOf(a.serviceCode);
    const bService = servicePriority.indexOf(b.serviceCode);
    return (aCountry < 0 ? 999 : aCountry) - (bCountry < 0 ? 999 : bCountry) ||
      (aService < 0 ? 999 : aService) - (bService < 0 ? 999 : bService) ||
      a.price - b.price;
  });
  return available[0];
}

router.post("/scheduled/retention", async (req: Request, res: Response) => {
  if (!isAuthorizedSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }

  const pricePromise = getCachedPrices().catch((error) => {
    console.error("[notifications] Could not fetch current provider prices:", error);
    return null;
  });
  // Parcours paginé et équitable : un gros compte ne laisse pas toujours
  // les mêmes 150 premiers utilisateurs recevoir les rappels.
  const usersRef = firestoreDb.collection("users");
  const retentionStateRef = firestoreDb.collection("notification_jobs").doc("daily-retention");
  const retentionState = await retentionStateRef.get();
  const cursorId = String(retentionState.data()?.lastUserId ?? "");
  let usersQuery = usersRef
    .where("notificationPreferences.pushEnabled", "==", true)
    .orderBy(FieldPath.documentId())
    .limit(150);

  if (cursorId) {
    const cursorDoc = await usersRef.doc(cursorId).get();
    if (cursorDoc.exists) usersQuery = usersQuery.startAfter(cursorDoc);
  }

  let users = await usersQuery.get();
  if (users.empty && cursorId) {
    usersQuery = usersRef
      .where("notificationPreferences.pushEnabled", "==", true)
      .orderBy(FieldPath.documentId())
      .limit(150);
    users = await usersQuery.get();
  }

  const prices = await pricePromise;
  let sentCount = 0;
  let skippedCount = 0;
  for (const userDoc of users.docs) {
    const user = userDoc.data();
    const preferences = user.notificationPreferences ?? {};
    if (preferences.retentionEnabled === false) { skippedCount++; continue; }

    const lastActive = new Date(user.lastActiveAt ?? user.createdAt ?? 0).getTime();
    if (Number.isFinite(lastActive) && lastActive > Date.now() - 24 * 60 * 60 * 1000) { skippedCount++; continue; }
    const lastSent = new Date(user.retentionLastSentAt ?? 0).getTime();
    if (Number.isFinite(lastSent) && lastSent > Date.now() - 22 * 60 * 60 * 1000) { skippedCount++; continue; }

    const tokenCheck = await userDoc.ref.collection("pushTokens").limit(1).get();
    if (tokenCheck.empty) { skippedCount++; continue; }

    let recentOrders: any[] = [];
    try {
      const orderSnap = await firestoreDb.collection("orders").where("userId", "==", userDoc.id).get();
      recentOrders = orderSnap.docs.map((doc) => doc.data()).sort((a, b) =>
        new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime()
      );
    } catch (error) {
      console.error("[notifications] Could not read user orders:", userDoc.id, error);
    }

    const offer = prices ? pickOffer(prices, recentOrders) : null;
    const firstName = String(user.name ?? "").trim().split(/\s+/)[0] || "Bonjour";
    const openers = [
      firstName + ", Texerra vous attend.",
      "De nouveaux besoins de vérification ? " + firstName + ", pensez à Texerra.",
      firstName + ", votre espace Texerra est toujours prêt.",
      "Un rappel utile de Texerra, " + firstName + ".",
    ];
    const offerText = offer
      ? " " + offer.service + " est disponible en " + offer.country + " à " + offer.price.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " € actuellement."
      : " Retrouvez les services de vérification et les pays actuellement disponibles dans votre espace.";
    const sequence = Number(user.retentionSequence ?? 0);
    const bodies = [
      openers[sequence % 4] + offerText + " Ouvrez l’application pour voir les disponibilités.",
      openers[(sequence + 1) % 4] + offerText + " Votre prochain numéro vous attend peut-être.",
      openers[(sequence + 2) % 4] + offerText + " Consultez les stocks et les tarifs actualisés.",
      openers[(sequence + 3) % 4] + offerText + " Retrouvez WhatsApp, Facebook, Telegram et bien d’autres services.",
    ];
    const title = offer ? offer.service + " · " + offer.country : "Reprenez avec Texerra SMS";
    const body = bodies[sequence % 4].slice(0, 480);

    try {
      const result = await sendUserPush(userDoc.id, {
        title,
        body,
        url: "/order",
        type: "retention",
        tag: "retention-" + new Date().toISOString().slice(0, 10),
      });
      if (!result.successCount) { skippedCount++; continue; }

      const now = new Date().toISOString();
      const notificationRef = userDoc.ref.collection("notifications").doc();
      const batch = firestoreDb.batch();
      batch.set(notificationRef, { id: notificationRef.id, type: "retention", title, message: body, read: false, createdAt: now });
      batch.set(userDoc.ref, { retentionLastSentAt: now, retentionSequence: FieldValue.increment(1) }, { merge: true });
      await batch.commit();
      await recordUserCommunication(userDoc.id, {
        channel: "push",
        status: "sent",
        eventKey: "retention-push-" + now.slice(0, 10),
        templateId: "retention",
        subject: title,
        message: body,
        recipient: String(userDoc.data()?.email ?? ""),
        recipientName: String(userDoc.data()?.name ?? ""),
        notificationId: notificationRef.id,
        pushSuccessCount: result.successCount,
        pushFailureCount: result.failureCount,
      }).catch((historyError) => console.error("[notifications] Retention history error:", historyError));
      sentCount++;
    } catch (error) {
      console.error("[notifications] Retention send failed:", userDoc.id, error);
      skippedCount++;
    }
  }

  if (users.docs.length) {
    // Avance seulement après avoir traité tout le lot : un timeout ne saute pas les utilisateurs non examinés.
    await retentionStateRef.set({
      lastUserId: users.docs[users.docs.length - 1].id,
      lastRunAt: new Date().toISOString(),
    }, { merge: true });
  }
  res.json({ ok: true, candidates: users.size, sent: sentCount, skipped: skippedCount, pricesAvailable: Boolean(prices) });
});

export default router;
