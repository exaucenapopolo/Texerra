import { Router, type Request, type Response } from "express";
import { FieldPath, FieldValue, type QueryDocumentSnapshot } from "firebase-admin/firestore";
import { firestoreDb } from "../lib/firebase-admin.js";
import { checkOrder, cancelOrder, finishOrder, GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";
import { dispatchDeveloperWebhook } from "../lib/developer-webhooks.js";
import { getCachedPrices, computeSellingPrice, grizzlyIdFromIso } from "../lib/priceCache.js";
import { SERVICE_REGISTRY } from "../lib/serviceRegistry.js";
import { sendSmsCodeEmail } from "../lib/mailer.js";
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
    const preferred = available
      .filter((item) => item.serviceCode === previousService && item.countryId === preferredCountryId)
      .sort((a, b) => a.price - b.price)[0];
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

function getDoualaDateKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Douala", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

router.post("/scheduled/retention", async (req: Request, res: Response) => {
  if (!isAuthorizedSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }

  const now = new Date();
  const nowIso = now.toISOString();
  const today = getDoualaDateKey(now);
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
  let pushSent = 0;
  let skippedCount = 0;
  let errorCount = 0;

  const processUser = async (userDoc: QueryDocumentSnapshot) => {
    const user = userDoc.data();
    if (user.notificationPreferences?.retentionEnabled === false) { skippedCount++; return; }

    const notificationRef = userDoc.ref.collection("notifications").doc("daily-" + today);
    const existingNotification = await notificationRef.get();
    if (existingNotification.exists || user.retentionLastSentDate === today) { skippedCount++; return; }

    let latestOrder: any = null;
    try {
      const orderSnap = await firestoreDb.collection("orders")
        .where("userId", "==", userDoc.id).orderBy("createdAt", "desc").limit(1).get();
      latestOrder = orderSnap.empty ? null : orderSnap.docs[0].data();
    } catch (error) {
      console.error("[notifications] Could not read latest user order:", userDoc.id, error);
    }

    const offer = prices ? pickOffer(prices, latestOrder ? [latestOrder] : []) : null;
    const previousPrice = Number(latestOrder?.priceNum ?? latestOrder?.price ?? NaN);
    const cheaper = Boolean(offer && Number.isFinite(previousPrice) && offer.price < previousPrice);
    const firstName = String(user.name ?? "").trim().split(/\s+/)[0] || "Bonjour";
    const priceText = offer
      ? (cheaper ? "Bonne nouvelle : " : "") + offer.service + " est disponible en " + offer.country + " à " + offer.price.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €" + (cheaper ? ", à un tarif inférieur à celui de votre dernière commande." : " actuellement.")
      : "Découvrez les services, les pays et les disponibilités actuelles dans le catalogue Texerra.";
    const sequence = Number(user.retentionSequence ?? 0);
    const messages = [
      firstName + ", voici votre suggestion Texerra du jour. " + priceText + " Consultez les disponibilités avant votre prochaine commande.",
      firstName + ", un nouveau besoin de vérification ? " + priceText + " Votre espace Texerra est prêt.",
      "Un conseil personnalisé pour " + firstName + " : " + priceText + " Retrouvez les services disponibles en quelques instants.",
      firstName + ", gardez Texerra à portée de main. " + priceText + " Ouvrez le catalogue pour voir les options actuelles.",
    ];
    const title = offer ? offer.service + " · " + offer.country : "Votre conseil Texerra du jour";
    const message = messages[sequence % messages.length].slice(0, 480);
    const created = await firestoreDb.runTransaction(async (transaction) => {
      const freshUser = await transaction.get(userDoc.ref);
      const existing = await transaction.get(notificationRef);
      if (!freshUser.exists || existing.exists) return false;
      const freshData = freshUser.data() ?? {};
      if (freshData.notificationPreferences?.retentionEnabled === false || freshData.retentionLastSentDate === today) return false;
      transaction.set(notificationRef, {
        id: notificationRef.id, type: "retention", title, message, url: "/order",
        source: "automatic", read: false, createdAt: nowIso,
      });
      transaction.set(userDoc.ref, {
        retentionLastSentAt: nowIso, retentionLastSentDate: today,
        retentionSequence: FieldValue.increment(1),
      }, { merge: true });
      return true;
    });
    if (!created) { skippedCount++; return; }
    inAppCreated++;

    await recordUserCommunication(userDoc.id, {
      channel: "in_app", status: "sent", source: "automatic",
      eventKey: "daily-retention-in-app-" + today, templateId: "daily_retention",
      subject: title, message, recipient: String(user.email ?? ""),
      recipientName: String(user.name ?? ""), notificationId: notificationRef.id,
    }).catch((error) => console.error("[notifications] Daily in-app history error:", error));

    try{
      const result=await sendUserPush(userDoc.id,{title,body:message,url:"/order",type:"retention",tag:"retention-"+today,notificationId:notificationRef.id});
      if(result.successCount>0){pushSent+=result.successCount;await notificationRef.set({pushSentAt:new Date().toISOString()},{merge:true});}
      if(result.successCount>0||result.failureCount>0){
        await recordUserCommunication(userDoc.id,{channel:"push",status:result.successCount>0?"sent":"failed",source:"automatic",
          eventKey:"daily-retention-push-"+today,templateId:"daily_retention",subject:title,message,
          recipient:String(user.email??""),recipientName:String(user.name??""),notificationId:notificationRef.id,
          pushSuccessCount:result.successCount,pushFailureCount:result.failureCount,
          ...(result.receiptKey?{pushReceiptKey:result.receiptKey}:{})})
          .catch(error=>console.error("[notifications] Daily push history error:",error));
      }
    } catch (error) {
      console.error("[notifications] Daily push failed:", userDoc.id, error);
    }
  };

  for (let index = 0; index < users.docs.length; index += 10) {
    const results = await Promise.allSettled(users.docs.slice(index, index + 10).map(processUser));
    for (const result of results) {
      if (result.status === "rejected") {
        errorCount++;
        console.error("[notifications] Daily notification processing failed:", result.reason);
      }
    }
  }

  if (users.docs.length && errorCount === 0) {
    await jobRef.set({ lastUserId: users.docs[users.docs.length - 1].id, lastRunAt: nowIso, lastRunDate: today }, { merge: true });
  } else if (users.empty) {
    await jobRef.set({ lastRunAt: nowIso, lastRunDate: today }, { merge: true });
  }

  res.json({ ok: true, date: today, candidates: users.size, inAppCreated, pushSent, skipped: skippedCount, errors: errorCount, pricesAvailable: Boolean(prices) });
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
