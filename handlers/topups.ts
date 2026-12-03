import { Router } from "express";
import { FieldPath } from "firebase-admin/firestore";
import { firestoreDb } from "../lib/firebase-admin.js";
import crypto from "crypto";
import { createPaymentLink, verifyPayment } from "../lib/accountpe.js";
import {
  createCheckout,
  getPaymentStatus,
  convertToXaf,
  NELSIUS_FX_RATES,
} from "../lib/nelsiuspay.js";
import * as requireAuthModule from "../lib/requireAuth.js";
import { sendTopupEmail } from "../lib/mailer.js";
import { recordUserCommunication } from "../lib/user-communication-history.js";
import { sendUserPush } from "../lib/push-notifications.js";

const router = Router();

async function sendTopupEmailWithHistory(
  topup: any,
  user: any,
  status: "credited" | "failed"
): Promise<void> {
  if (!user?.email) return;
  const amountEur = Number.parseFloat(String(topup.amountEur ?? 0));
  const sent = await sendTopupEmail({
    to: String(user.email),
    name: String(user.name || "Utilisateur"),
    amountEur: Number.isFinite(amountEur) ? amountEur : 0,
    status,
  });
  const amountLabel = (Number.isFinite(amountEur) ? amountEur : 0).toFixed(2).replace(".", ",") + " €";
  await recordUserCommunication(String(topup.userId), {
    channel: "email",
    status: sent ? "sent" : "failed",
    eventKey: "topup-" + status + "-" + String(topup.id),
    templateId: "topup_" + status,
    subject: status === "credited"
      ? "Recharge confirmée — " + amountLabel + " crédités"
      : "Paiement non abouti — " + amountLabel,
    message: status === "credited"
      ? "Votre recharge de " + amountLabel + " a été créditée sur votre solde Texerra."
      : "Votre paiement de " + amountLabel + " n'a pas pu être confirmé. Votre solde n'a pas été modifié.",
    recipient: String(user.email),
    recipientName: String(user.name ?? ""),
    topupId: String(topup.id),
  }).catch((historyError) => console.error("[topups] Email history error:", historyError));
}

const requireAuth =
  (requireAuthModule as any).default ??
  (requireAuthModule as any).requireAuth;

if (typeof requireAuth !== "function") {
  throw new Error(
    'Le middleware "../lib/requireAuth.js" doit exporter une fonction valide (default ou requireAuth).'
  );
}

/* ────────────────────────────────────────────────────────────────── */
/* Helpers                                                            */
/* ────────────────────────────────────────────────────────────────── */

function getAppBaseUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (process.env.REPLIT_DOMAINS)
    return `https://${process.env.REPLIT_DOMAINS.split(",")[0]}`;
  if (process.env.REPLIT_DEV_DOMAIN)
    return `https://${process.env.REPLIT_DEV_DOMAIN}`;
  return "http://localhost:8080";
}

function getServerUrl(): string {
  return getAppBaseUrl();
}

const PAYMENT_FEE_RATE = 1.015;

/** Marques de paiement carte acceptées (métadonnée UX uniquement) */
const ALLOWED_BRANDS = ["visa", "mastercard", "paypal"] as const;
type AllowedBrand = (typeof ALLOWED_BRANDS)[number];

function sanitizeBrand(input: unknown): AllowedBrand | undefined {
  if (typeof input !== "string") return undefined;
  const v = input.trim().toLowerCase();
  return (ALLOWED_BRANDS as readonly string[]).includes(v)
    ? (v as AllowedBrand)
    : undefined;
}

/* ────────────────────────────────────────────────────────────────── */
/* Devises / pays (AccountPe)                                        */
/* ────────────────────────────────────────────────────────────────── */

const BUYER_CURRENCY: Record<string, { currency: string; eurRate: number }> = {
  CM: { currency: "XAF", eurRate: 655.96 },
  CG: { currency: "XAF", eurRate: 655.96 },
  CD: { currency: "CDF", eurRate: 2800 },
  SN: { currency: "XOF", eurRate: 655.96 },
  CI: { currency: "XOF", eurRate: 655.96 },
  GA: { currency: "XAF", eurRate: 655.96 },
  NG: { currency: "NGN", eurRate: 1750 },
  TG: { currency: "XOF", eurRate: 655.96 },
  BJ: { currency: "XOF", eurRate: 655.96 },
  ML: { currency: "XOF", eurRate: 655.96 },
  NE: { currency: "XOF", eurRate: 655.96 },
  GH: { currency: "GHS", eurRate: 16 },
  KE: { currency: "KES", eurRate: 140 },
  UG: { currency: "UGX", eurRate: 3900 },
  TZ: { currency: "TZS", eurRate: 2700 },
  ZM: { currency: "ZMW", eurRate: 27 },
  RW: { currency: "RWF", eurRate: 1350 },
  BF: { currency: "XOF", eurRate: 655.96 },
};

function formatTopup(t: any) {
  return {
    ...t,
    amountEur:
      typeof t.amountEur === "string"
        ? parseFloat(t.amountEur)
        : t.amountEur ?? 0,
  };
}

async function atomicFail(topupId: string): Promise<boolean> {
  const ref = firestoreDb.collection("topups").doc(topupId);
  try {
    return await firestoreDb.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data()?.status !== "pending") return false;
      transaction.update(ref, { status: "failed", failedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      return true;
    });
  } catch (error) {
    console.error("[topups] Atomic failure transition error:", topupId, error);
    return false;
  }
}

async function notifyTopupStatus(topup: any, status: "completed" | "failed"): Promise<void> {
  const userId = String(topup.userId ?? "");
  const topupId = String(topup.id ?? "");
  if (!userId || !topupId) return;
  const amount = Number.parseFloat(String(topup.amountEur ?? 0));
  const amountLabel = (Number.isFinite(amount) ? amount : 0).toFixed(2).replace(".", ",") + " €";
  const completed = status === "completed";
  const title = completed ? "Recharge confirmée" : "Paiement non abouti";
  const message = completed
    ? "Votre recharge de " + amountLabel + " a été confirmée et créditée sur votre solde Texerra."
    : "Votre paiement de " + amountLabel + " n’a pas abouti. Votre solde n’a pas été modifié.";
  const url = "/wallet?topup=" + encodeURIComponent(topupId) + "&result=" + (completed ? "credited" : "failed");
  const userRef = firestoreDb.collection("users").doc(userId);
  const notificationRef = userRef.collection("notifications").doc("topup-" + topupId + "-" + status);
  const now = new Date().toISOString();

  const created = await firestoreDb.runTransaction(async (transaction) => {
    const existing = await transaction.get(notificationRef);
    if (existing.exists) return false;
    transaction.set(notificationRef, {
      id: notificationRef.id, type: "topup_status", title, message, url,
      topupId, status, source: "automatic", read: false, createdAt: now,
    });
    return true;
  });
  if (!created) return;

  await recordUserCommunication(userId, {
    channel: "in_app", status: "sent", source: "automatic",
    eventKey: "topup-in-app-" + topupId + "-" + status,
    templateId: "topup_" + status, subject: title, message,
    recipient: String(topup.email ?? ""), recipientName: String(topup.name ?? ""),
    notificationId: notificationRef.id, topupId,
  }).catch((error) => console.error("[topups] In-app status history error:", error));

  try {
    const result=await sendUserPush(userId,{title,body:message,url,type:"topup_status",
      tag:"topup-"+topupId+"-"+status,notificationId:notificationRef.id});
    if(result.successCount>0)await notificationRef.set({pushSentAt:new Date().toISOString()},{merge:true});
    if(result.successCount>0||result.failureCount>0){
      await recordUserCommunication(userId,{channel:"push",status:result.successCount>0?"sent":"failed",source:"automatic",
        eventKey:"topup-push-"+topupId+"-"+status,templateId:"topup_"+status,subject:title,message,
        notificationId:notificationRef.id,topupId,pushSuccessCount:result.successCount,pushFailureCount:result.failureCount,
        ...(result.receiptKey?{pushReceiptKey:result.receiptKey}:{})})
        .catch(error=>console.error("[topups] Push status history error:",error));
    }
  } catch (error) {
    console.error("[topups] Status push failed:", topupId, error);
  }
}

function isAuthorizedTopupSchedule(req: any): boolean {
  const secret = process.env.CRON_SECRET;
  return Boolean(secret && req.headers.authorization === "Bearer " + secret);
}

router.post("/scheduled/status-poll", async (req, res) => {
  if (!isAuthorizedTopupSchedule(req)) { res.status(401).json({ error: "Unauthorized" }); return; }

  const stateRef = firestoreDb.collection("notification_jobs").doc("topup-status");
  const stateSnap = await stateRef.get();
  const cursorId = String(stateSnap.data()?.lastTopupId ?? "");
  const baseQuery = () => firestoreDb.collection("topups")
    .where("status", "==", "pending").orderBy("createdAt", "asc").limit(50);
  let query = baseQuery();
  if (cursorId) {
    const cursorDoc = await firestoreDb.collection("topups").doc(cursorId).get();
    if (cursorDoc.exists) query = query.startAfter(cursorDoc);
  }
  let pending = await query.get();
  if (pending.empty && cursorId) pending = await baseQuery().get();

  let checked = 0;
  let completedCount = 0;
  let failedCount = 0;
  let errors = 0;

  const checkOne = async (doc: any) => {
    const topup = { id: doc.id, ...doc.data() };
    if (!topup.userId) return;
    let finalStatus: "completed" | "failed" | null = null;

    if (topup.provider === "nelsiuspay") {
      const reference = String(topup.reference ?? topup.externalId ?? "");
      if (!reference) return;
      const details = await getPaymentStatus(reference);
      checked++;
      if (details.currency !== "XAF") {
        console.warn("[topups] Unexpected NelsiusPay currency; status left pending:", topup.id, details.currency);
        return;
      }
      if (details.status === "completed") {
        if (await atomicCredit(topup.id, topup.userId, topup.amountEur)) finalStatus = "completed";
      } else if (details.status === "failed") {
        if (await atomicFail(topup.id)) finalStatus = "failed";
      }
    } else if (topup.provider === "accountpe") {
      const transactionId = String(topup.externalId ?? "");
      if (!transactionId) return;
      const result = await verifyPayment(transactionId);
      checked++;
      if (result.isPaid) {
        if (await atomicCredit(topup.id, topup.userId, topup.amountEur)) finalStatus = "completed";
      } else if (result.status === "failed" || result.status === "refunded") {
        if (await atomicFail(topup.id)) finalStatus = "failed";
      }
    }

    if (!finalStatus) return;
    const latest = await firestoreDb.collection("topups").doc(topup.id).get();
    const currentTopup = { id: latest.id, ...latest.data(), name: topup.name, email: topup.email };
    await notifyTopupStatus(currentTopup, finalStatus);
    if (finalStatus === "completed") completedCount++; else failedCount++;
    const userDoc = await firestoreDb.collection("users").doc(topup.userId).get();
    const user = userDoc.data();
    if (user?.email) {
      await sendTopupEmailWithHistory(currentTopup, user, finalStatus === "completed" ? "credited" : "failed");
    }
  };

  for (let index = 0; index < pending.docs.length; index += 5) {
    const results = await Promise.allSettled(pending.docs.slice(index, index + 5).map(checkOne));
    for (const result of results) {
      if (result.status === "rejected") {
        errors++;
        console.error("[topups] Scheduled status check failed:", result.reason);
      }
    }
  }

  if (pending.docs.length && errors === 0) {
    await stateRef.set({ lastTopupId: pending.docs[pending.docs.length - 1].id, lastRunAt: new Date().toISOString() }, { merge: true });
  } else if (pending.empty) {
    await stateRef.set({ lastRunAt: new Date().toISOString() }, { merge: true });
  }
  res.json({ ok: true, candidates: pending.size, checked, completed: completedCount, failed: failedCount, errors });
});
/* ────────────────────────────────────────────────────────────────── */
/* Crédit atomique (inchangé)                                        */
/* ────────────────────────────────────────────────────────────────── */

async function atomicCredit(
  topupId: string,
  userId: string,
  amountEur: string | number
): Promise<boolean> {
  const topupRef = firestoreDb.collection("topups").doc(topupId);
  const userRef = firestoreDb.collection("users").doc(userId);
  const eurVal =
    typeof amountEur === "string" ? parseFloat(amountEur) : amountEur;

  try {
    return await firestoreDb.runTransaction(async (transaction) => {
      const topupDoc = await transaction.get(topupRef);
      const userDoc = await transaction.get(userRef);

      if (!topupDoc.exists) return false;
      const topupData = topupDoc.data();

      if (topupData?.status !== "pending") return false;

      let currentBalance = 0;
      if (userDoc.exists) {
        currentBalance = parseFloat(userDoc.data()?.balance ?? "0");
      }
      const newBalance = (currentBalance + eurVal).toFixed(4);

      transaction.update(topupRef, {
        status: "completed",
        completedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      if (userDoc.exists) {
        transaction.update(userRef, {
          balance: newBalance,
          updatedAt: new Date().toISOString(),
        });
      } else {
        transaction.set(userRef, {
          balance: newBalance,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }

      return true;
    });
  } catch (err) {
    console.error("Firestore transaction error in atomicCredit:", err);
    return false;
  }
}

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/topups                                                   */
/* ────────────────────────────────────────────────────────────────── */

router.get("/", requireAuth, async (req, res) => {
  try {
    const userId = (req as any).userId as string;

    const snapshot = await firestoreDb
      .collection("topups")
      .where("userId", "==", userId)
      .get();

    const topups = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    topups.sort(
      (a: any, b: any) =>
        new Date(b.createdAt || 0).getTime() -
        new Date(a.createdAt || 0).getTime()
    );

    res.json(topups.map(formatTopup));
  } catch (err) {
    console.error("Erreur lors de la récupération des recharges :", err);
    res
      .status(500)
      .json({ error: "Impossible de récupérer l'historique des recharges" });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/topups — création du paiement                           */
/* ────────────────────────────────────────────────────────────────── */

router.post("/", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;
  const {
    amountEur,
    name,
    email,
    mobile,
    countryIso,
    paymentMethod = "mobile_money",
    brand,
  } = req.body as {
    amountEur?: number;
    name?: string;
    email?: string;
    mobile?: string;
    countryIso?: string;
    paymentMethod?: "mobile_money" | "card";
    brand?: string;
  };

  if (!amountEur || amountEur < 0.5 || amountEur > 500) {
    res
      .status(400)
      .json({ error: "Montant invalide (min 0.50€, max 500€)" });
    return;
  }

  if (!name || !email || !mobile) {
    res.status(400).json({ error: "Champs requis: name, email, mobile" });
    return;
  }

  const isoRaw =
    typeof countryIso === "string" ? countryIso.trim().toUpperCase() : "";

  if (!isoRaw && paymentMethod === "mobile_money") {
    res.status(400).json({
      error:
        "Le pays de paiement est requis. Veuillez sélectionner un pays.",
    });
    return;
  }

  const safeBrand = sanitizeBrand(brand);

  /* ═══════════════════════════════════════════════════════════════
   * CARTE / PAYPAL → NelsiusPay
   * ═══════════════════════════════════════════════════════════════ */
  if (paymentMethod === "card") {
    const topupId = crypto.randomUUID();
    const reference = `TEX-NELSIUS-${Date.now()}-${crypto
      .randomBytes(4)
      .toString("hex")
      .toUpperCase()}`;

    try {
      const providerAmount = convertToXaf(amountEur, "EUR");
      const appUrl = getAppBaseUrl();

      const checkout = await createCheckout({
        amount: providerAmount,
        currency: "XAF",
        reference,
        return_url: `${appUrl}/api/topups/return?topupId=${topupId}&provider=nelsiuspay`,
        cancel_url: `${appUrl}/wallet?topup=${topupId}&result=failed`,
        customer_email: email,
        customer_phone: mobile.replace(/\D/g, ""),
        customer_name: name,
        description: `Texerra — recharge solde ${amountEur.toFixed(2)}€`,
      });

      const topupData: Record<string, unknown> = {
        id: topupId,
        userId,
        amountEur: amountEur.toFixed(4),
        amountEurNum: amountEur,
        providerAmount,
        providerCurrency: "XAF",
        provider: "nelsiuspay",
        method: "card",
        reference,
        conversionRate: NELSIUS_FX_RATES.EUR_TO_XAF,
        sourceCurrency: "EUR",
        status: "pending",
        paymentUrl: checkout.checkout_url,
        externalId: reference,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      /* Métadonnée UX : marque choisie côté client (visa/mc/paypal) */
      if (safeBrand) topupData.brand = safeBrand;

      await firestoreDb.collection("topups").doc(topupId).set(topupData);

      res.json({
        topupId,
        checkoutUrl: checkout.checkout_url,
        amountEur,
        provider: "nelsiuspay",
      });
    } catch (err) {
      const logger = (req as any).log || console;
      logger.error({ err }, "Failed to create NelsiusPay checkout link");
      res.status(502).json({
        error:
          "Impossible d'initier le paiement par carte. Veuillez réessayer.",
      });
    }
    return;
  }

  /* ═══════════════════════════════════════════════════════════════
   * MOBILE MONEY → AccountPe (inchangé)
   * ═══════════════════════════════════════════════════════════════ */

  const currencyInfo = BUYER_CURRENCY[isoRaw];
  if (!currencyInfo) {
    res.status(400).json({ error: "Pays de paiement non supporté." });
    return;
  }

  const isoUpper = isoRaw;
  const amountLocal = Math.ceil(
    amountEur * currencyInfo.eurRate * PAYMENT_FEE_RATE
  );

  const topupId = crypto.randomUUID();
  const transactionId = `TEX-TOP-${Date.now()}-${crypto
    .randomBytes(3)
    .toString("hex")}`;
  const serverUrl = getServerUrl();

  try {
    const { checkoutUrl } = await createPaymentLink({
      countryCode: isoUpper,
      name,
      email,
      mobile: mobile.replace(/\D/g, ""),
      amount: amountLocal,
      currency: currencyInfo.currency,
      transactionId,
      description: `Texerra — recharge solde ${amountEur.toFixed(2)}€`,
      callbackUrl: `${serverUrl}/api/topups/webhook`,
      redirectUrl: `${serverUrl}/api/topups/return?topupId=${topupId}`,
    });

    const topupData = {
      id: topupId,
      userId,
      amountEur: amountEur.toFixed(4),
      amountEurNum: amountEur,
      amountLocal,
      localCurrency: currencyInfo.currency,
      countryIso: isoUpper,
      feeRate: PAYMENT_FEE_RATE - 1,
      provider: "accountpe",
      method: "mobile_money",
      status: "pending",
      paymentUrl: checkoutUrl,
      externalId: transactionId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await firestoreDb.collection("topups").doc(topupId).set(topupData);

    res.json({ topupId, checkoutUrl, amountEur, provider: "accountpe" });
  } catch (err) {
    const logger = (req as any).log || console;
    logger.error({ err }, "Failed to create AccountPe topup link");
    res
      .status(502)
      .json({ error: "Impossible d'initier le paiement. Veuillez réessayer." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/topups/webhook — AccountPe                              */
/* ────────────────────────────────────────────────────────────────── */

router.post("/webhook", async (req, res) => {
  res.status(200).json({ received: true });

  const { transaction_id } = req.body as { transaction_id?: string };
  if (!transaction_id) return;

  try {
    const { isPaid } = await verifyPayment(transaction_id);
    if (!isPaid) return;

    const snapshot = await firestoreDb
      .collection("topups")
      .where("externalId", "==", transaction_id)
      .limit(1)
      .get();

    if (snapshot.empty) return;
    const topupDoc = snapshot.docs[0];
    const topup = { id: topupDoc.id, ...topupDoc.data() } as any;

    const credited = await atomicCredit(
      topup.id,
      topup.userId,
      topup.amountEur
    );

    if (credited) {
      await notifyTopupStatus(topup, "completed");
      const userDoc = await firestoreDb
        .collection("users")
        .doc(topup.userId)
        .get();
      if (userDoc.exists) {
        const u = userDoc.data() as any;
        if (u?.email) {
          await sendTopupEmailWithHistory(topup, u, "credited");
        }
      }
    }
  } catch (err) {
    console.error("Topup webhook error:", err);
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/topups/webhook/nelsiuspay                               */
/* ────────────────────────────────────────────────────────────────── */

router.post("/webhook/nelsiuspay", async (req, res) => {
  res.status(200).json({ received: true });

  const body = req.body as {
    event?: string;
    reference?: string;
    status?: string;
  };

  const reference = body.reference;
  if (!reference) return;

  try {
    const snapshot = await firestoreDb
      .collection("topups")
      .where("reference", "==", reference)
      .limit(1)
      .get();

    if (snapshot.empty) return;

    const topupDoc = snapshot.docs[0];
    const topup = { id: topupDoc.id, ...topupDoc.data() } as any;

    if (topup.provider !== "nelsiuspay") return;

    const details = await getPaymentStatus(reference);

    if (details.currency !== "XAF") {
      console.warn(
        `NelsiusPay webhook: devise inattendue ${details.currency} pour ${reference}`
      );
      return;
    }

    if (details.status === "completed") {
      const credited = await atomicCredit(
        topup.id,
        topup.userId,
        topup.amountEur
      );

      if (credited) {
        await notifyTopupStatus(topup, "completed");
        const userDoc = await firestoreDb
          .collection("users")
          .doc(topup.userId)
          .get();
        if (userDoc.exists) {
          const u = userDoc.data() as any;
          if (u?.email) {
            await sendTopupEmailWithHistory(topup, u, "credited");
          }
        }
      }
    } else if (details.status === "failed") {
      if (topup.status === "pending") {
        const failed = await atomicFail(topup.id);
        if (failed) {
          await notifyTopupStatus(topup, "failed");
          const userDoc = await firestoreDb
            .collection("users")
            .doc(topup.userId)
            .get();
          if (userDoc.exists) {
            const u = userDoc.data() as any;
            if (u?.email) {
              await sendTopupEmailWithHistory(topup, u, "failed");
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("NelsiusPay webhook error:", err);
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/topups/return                                            */
/* ────────────────────────────────────────────────────────────────── */

router.get("/return", async (req, res) => {
  const {
    topupId,
    transaction_id,
    provider,
  } = req.query as {
    topupId?: string;
    transaction_id?: string;
    provider?: string;
  };

  const serverUrl = getServerUrl();
  const frontendBase = serverUrl;

  if (!topupId && !transaction_id) {
    res.redirect(`${frontendBase}/wallet`);
    return;
  }

  try {
    let topup: any = null;

    if (topupId) {
      const doc = await firestoreDb
        .collection("topups")
        .doc(String(topupId))
        .get();
      if (doc.exists) {
        topup = { id: doc.id, ...doc.data() };
      }
    }

    if (!topup && transaction_id) {
      const snapshot = await firestoreDb
        .collection("topups")
        .where("externalId", "==", String(transaction_id))
        .limit(1)
        .get();
      if (!snapshot.empty) {
        topup = {
          id: snapshot.docs[0].id,
          ...snapshot.docs[0].data(),
        };
      }
    }

    if (!topup) {
      res.redirect(`${frontendBase}/wallet`);
      return;
    }

    if (topup.status === "completed") {
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=credited`
      );
      return;
    }

    if (topup.status === "failed") {
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=failed`
      );
      return;
    }

    if (topup.provider === "nelsiuspay") {
      const ref = topup.reference ?? (transaction_id as string | undefined);
      if (!ref) {
        res.redirect(`${frontendBase}/wallet?topup=${topup.id}`);
        return;
      }

      const details = await getPaymentStatus(ref);

      if (details.status === "completed") {
        const credited = await atomicCredit(
          topup.id,
          topup.userId,
          topup.amountEur
        );
        res.redirect(
          `${frontendBase}/wallet?topup=${topup.id}&result=credited`
        );

        if (credited) {
          await notifyTopupStatus(topup, "completed");
          const userDoc = await firestoreDb
            .collection("users")
            .doc(topup.userId)
            .get();
          if (userDoc.exists) {
            const u = userDoc.data() as any;
            if (u?.email) {
              await sendTopupEmailWithHistory(topup, u, "credited");
            }
          }
        }
        return;
      }

      if (details.status === "failed") {
        const failed = await atomicFail(topup.id);
        if (failed) {
          await notifyTopupStatus(topup, "failed");
        }
        res.redirect(
          `${frontendBase}/wallet?topup=${topup.id}&result=failed`
        );
        if (failed) {
          const userDoc = await firestoreDb
            .collection("users")
            .doc(topup.userId)
            .get();
          if (userDoc.exists) {
            const u = userDoc.data() as any;
            if (u?.email) {
              await sendTopupEmailWithHistory(topup, u, "failed");
            }
          }
        }
        return;
      }

      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=pending`
      );
      return;
    }

    const txId = topup.externalId ?? (transaction_id as string | undefined);
    if (!txId) {
      res.redirect(`${frontendBase}/wallet?topup=${topup.id}`);
      return;
    }

    const { isPaid, status: providerStatus } = await verifyPayment(txId);

    if (isPaid) {
      const credited = await atomicCredit(
        topup.id,
        topup.userId,
        topup.amountEur
      );
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=credited`
      );

      if (credited) {
      await notifyTopupStatus(topup, "completed");
        const userDoc = await firestoreDb
          .collection("users")
          .doc(topup.userId)
          .get();
        if (userDoc.exists) {
          const u = userDoc.data() as any;
          if (u?.email) {
            await sendTopupEmailWithHistory(topup, u, "credited");
          }
        }
      }
      return;
    }

    if (providerStatus === "failed") {
      const failed = await atomicFail(topup.id);
      if (failed) await notifyTopupStatus(topup, "failed");
      res.redirect(
        `${frontendBase}/wallet?topup=${topup.id}&result=failed`
      );
      if (failed) {
        const userDoc = await firestoreDb
          .collection("users")
          .doc(topup.userId)
          .get();
        if (userDoc.exists) {
          const u = userDoc.data() as any;
          if (u?.email) {
            await sendTopupEmailWithHistory(topup, u, "failed");
          }
        }
      }
      return;
    }

    res.redirect(`${frontendBase}/wallet?topup=${topup.id}&result=pending`);
  } catch (err) {
    console.error("Return handler error:", err);
    res.redirect(
      `${frontendBase}/wallet?topup=${topupId ?? ""}&result=pending`
    );
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/topups/:id/status                                        */
/* ────────────────────────────────────────────────────────────────── */

router.get("/:id/status", requireAuth, async (req, res) => {
  const userId = (req as any).userId as string;

  const doc = await firestoreDb
    .collection("topups")
    .doc(String(req.params.id))
    .get();
  if (!doc.exists) {
    res.status(404).json({ error: "Recharge introuvable" });
    return;
  }

  const topup = { id: doc.id, ...doc.data() } as any;

  if (topup.userId !== userId) {
    res.status(404).json({ error: "Recharge introuvable" });
    return;
  }

  const force = req.query.force === "true";
  const shouldCheck =
    (topup.status === "pending" || force) && !!topup.externalId;

  if (shouldCheck) {
    try {
      if (topup.provider === "nelsiuspay") {
        const details = await getPaymentStatus(topup.reference);

        if (details.status === "completed") {
          const credited = await atomicCredit(topup.id, topup.userId, topup.amountEur);
          if (credited) await notifyTopupStatus(topup, "completed");
          const freshDoc = await firestoreDb
            .collection("topups")
            .doc(topup.id)
            .get();
          const fresh = { id: freshDoc.id, ...freshDoc.data() };
          res.json({ ...formatTopup(fresh), _justCredited: true });
          return;
        }

        if (details.status === "failed" && topup.status === "pending") {
          const failed = await atomicFail(topup.id);
          if (failed) await notifyTopupStatus(topup, "failed");

          const freshDoc = await firestoreDb
            .collection("topups")
            .doc(topup.id)
            .get();
          const fresh = { id: freshDoc.id, ...freshDoc.data() };
          res.json(formatTopup(fresh));
          return;
        }

        res.json(formatTopup(topup));
        return;
      }

      const { isPaid, status: providerStatus } = await verifyPayment(
        topup.externalId!
      );

      if (isPaid) {
        const credited = await atomicCredit(topup.id, topup.userId, topup.amountEur);
        if (credited) await notifyTopupStatus(topup, "completed");
        const freshDoc = await firestoreDb
          .collection("topups")
          .doc(topup.id)
          .get();
        const fresh = { id: freshDoc.id, ...freshDoc.data() };
        res.json({ ...formatTopup(fresh), _justCredited: true });
        return;
      }

      if (providerStatus === "failed" && topup.status === "pending") {
        const failed = await atomicFail(topup.id);
        if (failed) await notifyTopupStatus(topup, "failed");

        const freshDoc = await firestoreDb
          .collection("topups")
          .doc(topup.id)
          .get();
        const fresh = { id: freshDoc.id, ...freshDoc.data() };
        res.json(formatTopup(fresh));
        return;
      }
    } catch (err) {
      const logger = (req as any).log || console;
      logger.warn?.(
        { err },
        "Verify error during status check (non-fatal)"
      );
    }
  }

  res.json(formatTopup(topup));
});

export default router;