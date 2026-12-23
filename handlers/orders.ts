import { Router } from "express";
import { FieldValue } from "firebase-admin/firestore";
// Ajout des extensions .js pour la compatibilité ESM sur Vercel
import { firestoreDb } from "../lib/firebase-admin.js";
import { z } from "zod";
import crypto from "crypto";
import {
  buyNumber,
  checkOrder,
  cancelOrder,
  finishOrder,
  GRIZZLY_COUNTRIES,
  getServiceList,
} from "../lib/grizzlysms.js";
import { getServiceMeta, resolveServiceMeta } from "../lib/serviceRegistry.js";
import { getActivationTiming } from "../lib/activation-timing.js";
import { dispatchDeveloperWebhook } from "../lib/developer-webhooks.js";
import { getCachedPrices, countryIdFromCode, sellingPrice } from "../lib/priceCache.js";
import { sendSmsCodeEmail, sendCancellationEmail } from "../lib/mailer.js";
import { requireAuth } from "../lib/requireAuth.js";
// ➕ Service de commission (calcul sur la MARGE nette)
import { createCommissionForOrder } from "../lib/affiliate-commission.js";
import { sendUserPush } from "../lib/push-notifications.js";
import { recordUserCommunication } from "../lib/user-communication-history.js";
import { getOrderCancellationRemainingMs } from "../lib/order-cancellation.js";

const router = Router();

async function sendCancellationEmailWithHistory(
  userId: string,
  user: any,
  order: any,
  orderId: string,
  refundEur: number | null
): Promise<void> {
  if (!user?.email) return;
  const sent = await sendCancellationEmail({
    to: String(user.email),
    name: String(user.name ?? ""),
    phoneNumber: String(order.phoneNumber ?? ""),
    serviceCode: String(order.serviceCode ?? ""),
    countryCode: String(order.countryCode ?? ""),
    refundEur,
    orderId,
  });
  await recordUserCommunication(userId, {
    channel: "email",
    status: sent ? "sent" : "failed",
    eventKey: "cancellation-email-" + orderId,
    templateId: "order_cancelled",
    subject: "Commande " + String(order.serviceCode ?? "numéro").toUpperCase() + " annulée — " + String(order.phoneNumber ?? ""),
    message: "Votre commande a été annulée." + (refundEur !== null ? " Montant remboursé : " + refundEur.toFixed(2) + " €." : ""),
    recipient: String(user.email),
    recipientName: String(user.name ?? ""),
    orderId,
  }).catch((historyError) => console.error("[orders] Cancellation email history error:", historyError));
}

// Définition locale du schéma de validation
const CreateOrderBody = z.object({
  countryCode: z.string().min(1, "Le code pays est requis"),
  serviceCode: z.string().min(1, "Le code service est requis"),
});

/**
 * Constantes du calcul de marge.
 * Doivent rester synchronisées avec lib/priceCache.ts.
 */
const USD_TO_EUR = 0.92;
const MARGIN = 3.0;

/**
 * Extrait le coût fournisseur (USD) depuis le cache de prix.
 */
function extractCostUsd(
  prices: unknown,
  countryId: number,
  serviceCode: string
): number | null {
  try {
    const entry = (prices as any)?.[countryId]?.[serviceCode];
    if (!entry) return null;
    const candidates = [entry.cost, entry.costUsd, entry.priceUsd];
    for (const c of candidates) {
      if (typeof c === "number" && Number.isFinite(c) && c > 0) return c;
      if (typeof c === "string" && c.trim() !== "" && !Number.isNaN(Number(c))) {
        const n = Number(c);
        if (Number.isFinite(n) && n > 0) return n;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export type ProviderCancellationProof = {
  provider: "grizzlysms";
  externalOrderId: number;
  confirmation: "status_cancelled" | "set_status_access_cancel";
};

export function providerRefundDocumentId(externalOrderId: number): string {
  if (!Number.isSafeInteger(externalOrderId) || externalOrderId <= 0) throw new Error("invalid_grizzlysms_activation_id");
  return "grizzlysms-" + String(externalOrderId);
}

function parseRefundMoney(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : Number.NaN;
  if (typeof value !== "string" || !value.trim()) return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Refund once per Texerra order AND once per GrizzlySMS activation.
 * The provider-level ledger prevents a duplicate internal order record from
 * crediting the same provider activation more than once.
 */
export async function atomicRefundOrder(
  orderId: string,
  userId: string,
  newStatus: "cancelled" | "expired",
  providerProof: ProviderCancellationProof
): Promise<boolean> {
  if (
    !providerProof ||
    providerProof.provider !== "grizzlysms" ||
    !Number.isSafeInteger(providerProof.externalOrderId) ||
    providerProof.externalOrderId <= 0 ||
    !["status_cancelled", "set_status_access_cancel"].includes(providerProof.confirmation)
  ) return false;

  const orderRef = firestoreDb.collection("orders").doc(orderId);
  const userRef = firestoreDb.collection("users").doc(userId);
  const refundRef = firestoreDb.collection("order_refunds").doc(orderId);
  const providerRefundRef = firestoreDb.collection("provider_refunds").doc(providerRefundDocumentId(providerProof.externalOrderId));

  let refundEventData: Record<string, any> | null = null;
  let duplicateProviderRefundBlocked = false;
  let inconsistentPriceBlocked = false;

  const refunded = await firestoreDb.runTransaction(async (transaction) => {
    refundEventData = null;
    duplicateProviderRefundBlocked = false;
    inconsistentPriceBlocked = false;

    const orderDoc = await transaction.get(orderRef);
    if (!orderDoc.exists) return false;
    const orderData = orderDoc.data();
    if (
      !orderData ||
      orderData.userId !== userId ||
      (orderData.status !== "active" && orderData.status !== "pending_payment") ||
      orderData.smsCode ||
      orderData.smsReceivedAt ||
      orderData.refundedAt ||
      orderData.refundedAmount !== undefined
    ) return false;

    const externalOrderId = Number(orderData.externalOrderId);
    if (!Number.isSafeInteger(externalOrderId) || externalOrderId <= 0 || externalOrderId !== providerProof.externalOrderId) return false;

    const rawAmounts = [orderData.chargedAmount, orderData.price, orderData.priceNum]
      .filter((value) => value !== undefined && value !== null && String(value).trim() !== "");
    const amounts = rawAmounts.map(parseRefundMoney);
    if (
      amounts.length === 0 ||
      amounts.some((amount) => !Number.isFinite(amount) || amount <= 0) ||
      Math.max(...amounts) - Math.min(...amounts) > 0.00005
    ) {
      inconsistentPriceBlocked = true;
      return false;
    }

    const currency = String(orderData.chargedCurrency ?? orderData.currency ?? "EUR").toUpperCase();
    if (currency !== "EUR") {
      inconsistentPriceBlocked = true;
      return false;
    }

    // Backward-compatible guard: before provider_refunds existed, successful
    // refunds were recorded only in order_refunds. Search that legacy ledger too,
    // so a second internal order for the same provider activation cannot be paid.
    const legacyProviderRefundQuery = firestoreDb.collection("order_refunds")
      .where("externalOrderId", "==", String(externalOrderId))
      .limit(1);

    const [refundDoc, providerRefundDoc, legacyProviderRefunds, userDoc] = await Promise.all([
      transaction.get(refundRef),
      transaction.get(providerRefundRef),
      transaction.get(legacyProviderRefundQuery),
      transaction.get(userRef),
    ]);
    if (refundDoc.exists) return false;
    if (providerRefundDoc.exists) {
      duplicateProviderRefundBlocked = true;
      return false;
    }
    if (!legacyProviderRefunds.empty) {
      duplicateProviderRefundBlocked = true;
      const legacy = legacyProviderRefunds.docs[0].data();
      transaction.create(providerRefundRef, {
        provider: "grizzlysms",
        externalOrderId: String(externalOrderId),
        orderId: String(legacy.orderId ?? legacyProviderRefunds.docs[0].id),
        userId: String(legacy.userId ?? ""),
        amount: String(legacy.amount ?? ""),
        currency: String(legacy.currency ?? "EUR"),
        status: "completed",
        reason: String(legacy.reason ?? "legacy_refund"),
        providerCancellationConfirmed: true,
        legacyImported: true,
        createdAt: legacy.createdAt ?? new Date().toISOString(),
      });
      return false;
    }
    if (!userDoc.exists) return false;

    const refundAmount = Number(amounts[0].toFixed(4));
    const currentBalance = parseRefundMoney(userDoc.data()?.balance ?? "0");
    if (!Number.isFinite(currentBalance) || currentBalance < 0) return false;

    const now = new Date().toISOString();
    refundEventData = {
      ...orderData,
      status: newStatus,
      refundedAmount: refundAmount.toFixed(4),
      refundCurrency: currency,
      refundedAt: now,
      updatedAt: now,
    };

    transaction.update(orderRef, {
      status: newStatus,
      refundedAmount: refundAmount.toFixed(4),
      refundCurrency: currency,
      refundReason: newStatus,
      refundedAt: now,
      providerCancellationConfirmedAt: now,
      providerCancellationConfirmation: providerProof.confirmation,
      providerRefundLockId: providerRefundRef.id,
      updatedAt: now,
    });
    transaction.update(userRef, { balance: (currentBalance + refundAmount).toFixed(4), updatedAt: now });
    transaction.set(refundRef, {
      orderId, userId, amount: refundAmount.toFixed(4), currency,
      status: "completed", reason: newStatus, provider: "grizzlysms",
      externalOrderId: String(externalOrderId),
      providerCancellationConfirmed: true,
      providerCancellationConfirmation: providerProof.confirmation,
      createdAt: now,
    });
    transaction.create(providerRefundRef, {
      provider: "grizzlysms", externalOrderId: String(externalOrderId),
      orderId, userId, amount: refundAmount.toFixed(4), currency,
      status: "completed", reason: newStatus,
      providerCancellationConfirmed: true,
      providerCancellationConfirmation: providerProof.confirmation,
      createdAt: now,
    });
    return true;
  });

  if (duplicateProviderRefundBlocked) {
    console.error("[orders] Duplicate GrizzlySMS activation refund blocked:", { orderId, externalOrderId: providerProof.externalOrderId });
  }
  if (inconsistentPriceBlocked) {
    console.error("[orders] Refund blocked because charged amount fields do not match:", { orderId, externalOrderId: providerProof.externalOrderId });
  }

  if (refunded && refundEventData) {
    await dispatchDeveloperWebhook(userId, newStatus === "expired" ? "order.expired" : "order.refunded", {
      orderId,
      service: String(refundEventData.serviceId || refundEventData.serviceCode || ""),
      serviceName: String(refundEventData.serviceName || "Service"),
      countryCode: String(refundEventData.countryCode || ""),
      amount: Number(refundEventData.refundedAmount ?? 0),
      currency: String(refundEventData.refundCurrency ?? "EUR"),
      refundedAt: refundEventData.refundedAt ?? new Date().toISOString(),
    });
  }
  return refunded;
}

// GET /api/orders
router.get("/", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;
    const snapshot = await firestoreDb
      .collection("orders")
      .where("userId", "==", userId)
      .get();

    let providerNames = new Map<string, string>();
    try {
      const providerServices = await getServiceList();
      providerNames = new Map(providerServices.map((item) => [item.code, item.name]));
    } catch { /* Le registre local suffit pour les services connus. */ }

    const orders = snapshot.docs.map((doc) => {
      const data = doc.data();
      const localMeta = getServiceMeta(String(data.serviceCode ?? ""));
      const officialName = providerNames.get(String(data.serviceCode ?? ""));
      const resolvedMeta = officialName ? resolveServiceMeta(String(data.serviceCode ?? ""), officialName) : localMeta;
      return {
        id: doc.id,
        ...data,
        serviceName: String(data.serviceName ?? resolvedMeta?.displayName ?? "Service sélectionné"),
        serviceId: String(data.serviceId ?? resolvedMeta?.serviceId ?? ""),
        price: data.price ? parseFloat(data.price) : null,
      };
    });

    orders.sort(
      (a: any, b: any) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    res.json(orders);
  } catch (err) {
    const logger = (req as any).log || console;
    logger.error({ err }, "Échec de la récupération des commandes");
    res.status(500).json({ error: "Impossible de récupérer les commandes" });
  }
});

// POST /api/orders
router.post("/", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;

  const parsed = CreateOrderBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Données invalides", details: parsed.error.format() });
    return;
  }

  const { countryCode, serviceCode } = parsed.data;
  const countryId = countryIdFromCode(countryCode);

  if (!GRIZZLY_COUNTRIES[countryId]) {
    res.status(400).json({ error: `Pays inconnu: ${countryCode}` });
    return;
  }

  let serviceMeta = getServiceMeta(serviceCode);
  try {
    const providerServices = await getServiceList();
    const official = providerServices.find((item) => item.code === serviceCode);
    if (official) serviceMeta = resolveServiceMeta(official.code, official.name) ?? serviceMeta;
  } catch (error) {
    console.error("[orders] service name lookup unavailable:", error);
  }
  if (!serviceMeta) {
    res.status(503).json({ error: "Les informations de ce service sont temporairement indisponibles. Réessayez." });
    return;
  }

  let priceEur: number;
  let costUsd: number | null = null;
  try {
    const prices = await getCachedPrices();
    const p = sellingPrice(prices, countryId, serviceCode);
    if (p === null) {
      res.status(400).json({ error: "Service non disponible pour ce pays" });
      return;
    }
    priceEur = p;
    costUsd = extractCostUsd(prices, countryId, serviceCode);
  } catch (err: any) {
    const logger = (req as any).log || console;
    logger.error({ err }, "Échec de la récupération des prix");
    res.status(500).json({ error: "Impossible de récupérer les prix" });
    return;
  }

  const userRef = firestoreDb.collection("users").doc(userId);
  let orderId = crypto.randomUUID();

  try {
    await firestoreDb.runTransaction(async (transaction) => {
      const userDoc = await transaction.get(userRef);
      if (!userDoc.exists) throw new Error("user_not_found");

      const userData = userDoc.data();
      const currentBalance = parseFloat(userData?.balance ?? "0");

      if (currentBalance < priceEur) throw new Error("insufficient_balance");

      transaction.update(userRef, {
        balance: (currentBalance - priceEur).toFixed(4),
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (err: any) {
    if (err.message === "user_not_found") {
      res.status(401).json({ error: "Utilisateur introuvable" });
      return;
    }
    if (err.message === "insufficient_balance") {
      res.status(402).json({ error: "Solde insuffisant", required: priceEur });
      return;
    }
    res.status(500).json({ error: "Erreur lors de la vérification du solde" });
    return;
  }

  let grizzlyOrder: { id: number; phone: string };
  try {
    grizzlyOrder = await buyNumber(countryId, serviceCode);
  } catch (err: any) {
    await firestoreDb.runTransaction(async (transaction) => {
      const userDoc = await transaction.get(userRef);
      if (userDoc.exists) {
        const currentBalance = parseFloat(userDoc.data()?.balance ?? "0");
        transaction.update(userRef, {
          balance: (currentBalance + priceEur).toFixed(4),
          updatedAt: new Date().toISOString(),
        });
      }
    });

    console.error("❌ ERREUR FOURNISSEUR GRIZZLY :", err.message || err);

    if (err.message === "no_numbers") {
      res.status(503).json({ error: "no_numbers" });
    } else if (err.message === "no_balance") {
      res.status(503).json({ error: "no_balance" });
    } else {
      // Les détails techniques restent dans les journaux serveur, jamais dans la réponse client.
      res.status(502).json({ error: "provider_error", message: "Le service est temporairement indisponible. Votre solde a été restauré." });
    }
    return;
  }

  const createdAt = new Date().toISOString();
  const activationTiming = getActivationTiming(grizzlyOrder);
  const marginEur: number | null =
    costUsd !== null ? priceEur - costUsd * USD_TO_EUR : null;

  const orderData: Record<string, unknown> = {
    id: orderId,
    userId,
    countryCode,
    serviceCode,
    serviceId: serviceMeta.serviceId,
    serviceName: serviceMeta.displayName,
    phoneNumber: `+${grizzlyOrder.phone}`,
    externalOrderId: String(grizzlyOrder.id),
    status: "active",
    price: priceEur.toFixed(4),
    priceNum: priceEur,
    chargedAmount: priceEur.toFixed(4),
    chargedCurrency: "EUR",
    currency: "EUR",
    expiresAt: activationTiming.expiresAt,
    cancelAvailableAt: activationTiming.cancelAvailableAt,
    createdAt,
  };

  if (costUsd !== null && marginEur !== null) {
    orderData.costUsd = costUsd.toFixed(6);
    orderData.costUsdNum = costUsd;
    orderData.margin = marginEur.toFixed(4);
    orderData.marginNum = marginEur;
    orderData.marginRatio = MARGIN;
  }

  // Commande et compteur sont écrits atomiquement : aucune commande ne peut
  // exister sans que son compteur utilisateur soit mis à jour (et inversement).
  const createBatch = firestoreDb.batch();
  createBatch.set(firestoreDb.collection("orders").doc(orderId), orderData);
  createBatch.set(userRef, {
    totalOrdersCount: FieldValue.increment(1),
    updatedAt: new Date().toISOString(),
  }, { merge: true });
  await createBatch.commit();

  await dispatchDeveloperWebhook(userId, "order.created", {
    orderId,
    service: serviceMeta.serviceId,
    serviceName: serviceMeta.displayName,
    country: { code: GRIZZLY_COUNTRIES[countryId].iso, name: GRIZZLY_COUNTRIES[countryId].fr },
    phoneNumber: String(orderData.phoneNumber),
    price: priceEur,
    currency: "EUR",
    expiresAt: activationTiming.expiresAt,
  });

  // Aucun e-mail à cette étape : plusieurs numéros peuvent être essayés
  // avant la réception d'un SMS. L'e-mail partira uniquement avec le code.
  res.status(201).json({
    ...orderData,
    price: priceEur,
    expiresAt: activationTiming.expiresAt,
  });
});

// GET /api/orders/:id
router.get("/:id", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const orderId = String(req.params.id);

  const orderRef = firestoreDb.collection("orders").doc(orderId);
  const orderDoc = await orderRef.get();

  if (!orderDoc.exists) {
    res.status(404).json({ error: "Commande introuvable" });
    return;
  }

  const order = orderDoc.data()!;
  if (order.userId !== userId) {
    res.status(403).json({ error: "Accès refusé" });
    return;
  }

  if (order.status === "active" && order.externalOrderId && !order.smsCode) {
    try {
      const result = await checkOrder(parseInt(order.externalOrderId, 10));

      if (result.status === "received" && result.code) {
        const userRef = firestoreDb.collection("users").doc(userId);
        const notificationRef = userRef.collection("notifications").doc(`sms-${orderId}`);
        let newlyCompleted = false;
        const nowIso = new Date().toISOString();

        // La transaction garantit qu'un code, une notification et les compteurs
        // ne sont enregistrés qu'une seule fois, même si plusieurs appels arrivent ensemble.
        await firestoreDb.runTransaction(async (transaction) => {
          newlyCompleted = false;
          const latestSnap = await transaction.get(orderRef);
          if (!latestSnap.exists) return;
          const latest = latestSnap.data() as any;
          if (latest.smsCode || latest.status === "completed") return;

          const serviceLabel = String(order.serviceName || getServiceMeta(String(order.serviceCode || ""))?.displayName || "votre service");
          transaction.update(orderRef, {
            smsCode: result.code,
            smsText: result.text || result.code,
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
            message: `Le code ${result.code} pour ${serviceLabel} est disponible. Consultez votre commande pour le copier.`,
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

        if (newlyCompleted) {
          finishOrder(parseInt(order.externalOrderId, 10)).catch(() => {});
          await dispatchDeveloperWebhook(userId, "sms.received", {
            orderId,
            service: String(order.serviceId || order.serviceCode || ""),
            serviceName: String(order.serviceName || getServiceMeta(String(order.serviceCode || ""))?.displayName || "Service"),
            countryCode: String(order.countryCode || ""),
            phoneNumber: String(order.phoneNumber || ""),
            smsCode: String(result.code),
            smsText: String(result.text || result.code),
            receivedAt: nowIso,
          });

          await recordUserCommunication(userId,{channel:"in_app",status:"sent",source:"automatic",
            eventKey:"sms-code-in-app-"+orderId,templateId:"sms_code",subject:"Votre code SMS est arrivé",
            message:"Code : "+result.code+" · "+String(order.serviceName || getServiceMeta(String(order.serviceCode || ""))?.displayName || "Service")+" · "+String(order.phoneNumber||""),
            notificationId:notificationRef.id,orderId}).catch(error=>console.error("[orders] SMS in-app history error:",error));
          try{
            const pushResult=await sendUserPush(userId,{title:"Votre code SMS est arrivé",
              body:"Code : "+result.code+" · "+String(order.serviceName || getServiceMeta(String(order.serviceCode || ""))?.displayName || "Service")+" · "+String(order.phoneNumber||""),
              url:"/dashboard?order="+encodeURIComponent(orderId),type:"sms_code",tag:"sms-"+orderId,orderId,notificationId:notificationRef.id});
            if(pushResult.successCount>0||pushResult.failureCount>0){
              await recordUserCommunication(userId,{channel:"push",status:pushResult.successCount>0?"sent":"failed",source:"automatic",
                eventKey:"sms-code-push-"+orderId,templateId:"sms_code",subject:"Votre code SMS est arrivé",
                message:"Code : "+result.code+" · "+String(order.serviceName || getServiceMeta(String(order.serviceCode || ""))?.displayName || "Service")+" · "+String(order.phoneNumber||""),
                notificationId:notificationRef.id,orderId,pushSuccessCount:pushResult.successCount,pushFailureCount:pushResult.failureCount,
                ...(pushResult.receiptKey?{pushReceiptKey:pushResult.receiptKey}:{})});
            }
          }catch(pushErr){console.error("[orders] SMS push/history error:",pushErr);}

          // L'e-mail inclut le vrai code SMS et part après sa réception effective.
          try {
            const userDoc = await userRef.get();
            const userData = userDoc.data();
            if (userData?.email) {
              const sent = await sendSmsCodeEmail({
                to: String(userData.email),
                name: String(userData.name ?? ""),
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
                recipient: String(userData.email),
                recipientName: String(userData.name ?? ""),
                notificationId: notificationRef.id,
                orderId,
              }).catch((historyError) => console.error("[orders] SMS email history error:", historyError));
              await orderRef.update({
                smsEmailStatus: sent ? "sent" : "failed",
                smsEmailSentAt: sent ? new Date().toISOString() : null,
              });
            } else {
              await orderRef.update({ smsEmailStatus: "skipped_no_email" });
            }
          } catch (emailErr) {
            console.error("[orders] SMS code email error:", emailErr);
            await orderRef.update({ smsEmailStatus: "failed" }).catch(() => {});
          }
        }

        // ➕ Création de la commission d'affiliation (idempotente)
        //    Calcul basé sur la MARGE nette Texerra (50% de la marge
        //    = ~33% du chiffre d'affaires).
        //    try/catch non-bloquant : une erreur d'affiliation ne doit
        //    JAMAIS casser la commande client.
        try {
          if (!newlyCompleted) {
            const updatedDoc = await orderRef.get();
            const updatedData = updatedDoc.data()!;
            res.json({ ...updatedData, price: updatedData.price ? parseFloat(updatedData.price) : null });
            return;
          }
          const numericPrice = parseFloat(String(order.price ?? "0"));
          const numericMargin =
            typeof order.marginNum === "number"
              ? order.marginNum
              : order.marginNum !== undefined && order.marginNum !== null
              ? parseFloat(String(order.marginNum))
              : null;

          if (order.userId && Number.isFinite(numericPrice) && numericPrice > 0) {
            await createCommissionForOrder(
              orderId,
              order.userId,
              numericPrice,
              Number.isFinite(numericMargin) ? (numericMargin as number) : null
            );
          }
        } catch (commissionErr) {
          console.error(
            "[orders] Erreur création commission (non bloquant) :",
            commissionErr
          );
        }

        const updatedDoc = await orderRef.get();
        const updatedData = updatedDoc.data()!;
        res.json({ ...updatedData, price: updatedData.price ? parseFloat(updatedData.price) : null });
        return;
      }

      if (result.status === "cancelled") {
        const expiryTime = order.expiresAt ? new Date(String(order.expiresAt)).getTime() : Number.NaN;
        const refundStatus = Number.isFinite(expiryTime) && Date.now() > expiryTime ? "expired" : "cancelled";
        await atomicRefundOrder(orderId, userId, refundStatus, {
          provider: "grizzlysms",
          externalOrderId: Number(order.externalOrderId),
          confirmation: "status_cancelled",
        });
        const freshDoc = await orderRef.get();
        const freshData = freshDoc.data()!;
        res.json({ ...freshData, price: freshData.price ? parseFloat(freshData.price) : null });
        return;
      }
    } catch (err) {
      const logger = (req as any).log || console;
      logger.warn({ err }, "Erreur lors de la vérification GrizzlySMS");
    }
  }

  res.json({ ...order, price: order.price ? parseFloat(order.price) : null });
});

// POST /api/orders/:id/cancel
router.post("/:id/cancel", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const orderId = String(req.params.id);
  const orderRef = firestoreDb.collection("orders").doc(orderId);

  try {
    const orderDoc = await orderRef.get();
    if (!orderDoc.exists) {
      res.status(404).json({ error: "Commande introuvable" });
      return;
    }

    const order = orderDoc.data()!;
    if (order.userId !== userId) {
      res.status(403).json({ error: "Accès refusé" });
      return;
    }

    if (order.status !== "active" && order.status !== "pending_payment") {
      res.json({ ...order, price: order.price ? parseFloat(order.price) : null });
      return;
    }

    // Contrôle sur createdAt en base, jamais sur une valeur envoyée par le navigateur.
    const cancellationRemainingMs = getOrderCancellationRemainingMs(order.createdAt, Date.now(), order.cancelAvailableAt);
    if (cancellationRemainingMs === null) {
      res.status(409).json({ error: "La date de création de cette commande est invalide. Contactez le support ; aucun remboursement n'a été effectué." });
      return;
    }
    if (cancellationRemainingMs > 0) {
      res.status(409).json({
        error: "Le délai d’annulation de cette activation n’est pas encore atteint. Réessayez lorsque le compte à rebours sera terminé.",
        retryAfterSeconds: Math.ceil(cancellationRemainingMs / 1000),
      });
      return;
    }

    const refundAmount = Number.parseFloat(String(order.price ?? order.priceNum ?? ""));
    if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
      res.status(409).json({ error: "Le montant payé n'est pas vérifiable. Aucun remboursement n'a été effectué ; contactez le support." });
      return;
    }
    const externalOrderId = order.externalOrderId ? Number.parseInt(String(order.externalOrderId), 10) : Number.NaN;
    if (!Number.isSafeInteger(externalOrderId) || externalOrderId <= 0) {
      res.status(409).json({ error: "La référence fournisseur est absente ou invalide. Aucun remboursement automatique n'a été effectué ; contactez le support." });
      return;
    }

    let providerProof: ProviderCancellationProof;
    try {
      const providerStatus = await checkOrder(externalOrderId);
      if (providerStatus.status === "received" && providerStatus.code) {
        res.status(409).json({ error: "Le SMS est déjà arrivé. Actualisez la commande pour récupérer le code ; aucun remboursement n'a été effectué." });
        return;
      }
      if (providerStatus.status === "cancelled") {
        providerProof = { provider: "grizzlysms", externalOrderId, confirmation: "status_cancelled" };
      } else {
        await cancelOrder(externalOrderId);
        providerProof = { provider: "grizzlysms", externalOrderId, confirmation: "set_status_access_cancel" };
      }
    } catch (cancelError) {
      console.error("[orders] Provider cancellation not confirmed; refund withheld:", cancelError);
      res.status(503).json({ error: "Le fournisseur n'a pas confirmé l'annulation. Votre solde n'a pas été recrédité ; réessayez ou contactez le support." });
      return;
    }

    const refunded = await atomicRefundOrder(orderId, userId, "cancelled", providerProof);
    if (!refunded) {
      const latestDoc = await orderRef.get();
      const latestData = latestDoc.data() ?? order;
      res.json({ ...latestData, price: latestData.price ? parseFloat(latestData.price) : null });
      return;
    }

    const freshDoc = await orderRef.get();
    const freshData = freshDoc.data()!;
    res.json({ ...freshData, price: freshData.price ? parseFloat(freshData.price) : null });

    const userDoc = await firestoreDb.collection("users").doc(userId).get();
    const user = userDoc.data();
    if (user?.email) {
      await sendCancellationEmailWithHistory(
        userId, user, order, orderId, Number.isFinite(refundAmount) && refundAmount > 0 ? refundAmount : null
      );
    }
  } catch (error) {
    console.error("[orders] Cancellation request failed:", error);
    res.status(500).json({ error: "Impossible de traiter l’annulation de cette commande." });
  }
});

export default router;
