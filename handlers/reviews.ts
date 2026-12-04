import { Router, type Request, type Response } from "express";
import { firestoreDb } from "../lib/firebase-admin.js";
import { requireAdmin, requireAuth } from "../lib/requireAuth.js";

const router = Router();
function createdAtMillis(value: unknown): number {
  if (value && typeof value === "object" && "toDate" in value && typeof (value as any).toDate === "function") {
    try { return (value as any).toDate().getTime(); } catch { return 0; }
  }
  const time = new Date(String(value ?? "")).getTime();
  return Number.isFinite(time) ? time : 0;
}
function reviewerFirstName(name: unknown): string {
  const first = String(name ?? "").trim().split(/\s+/)[0];
  return first.slice(0, 40) || "Client Texerra";
}

router.get("/", async (_req: Request, res: Response) => {
  try {
    const snap = await firestoreDb.collection("customer_reviews").where("status", "==", "approved").limit(100).get();
    const reviews = snap.docs.map((doc) => {
      const data = doc.data();
      return {
        id: doc.id,
        displayName: String(data.displayName ?? "Client Texerra"),
        rating: Number(data.rating ?? 0),
        comment: String(data.comment ?? ""),
        verifiedCustomer: data.verifiedCustomer === true,
        createdAt: data.createdAt ?? null,
      };
    }).sort((a, b) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt)).slice(0, 30);
    res.json({ reviews });
  } catch (error) {
    console.error("[reviews:list]", error);
    res.status(500).json({ error: "Impossible de charger les avis pour le moment." });
  }
});

router.get("/mine", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId as string;
    const [orders, review] = await Promise.all([
      firestoreDb.collection("orders").where("userId", "==", userId).limit(500).get(),
      firestoreDb.collection("customer_reviews").doc(userId).get(),
    ]);
    const completedOrders = orders.docs.filter((doc) => doc.data().status === "completed").length;
    const data = review.exists ? review.data() : null;
    res.json({
      eligible: completedOrders > 0,
      completedOrders,
      review: data ? {
        rating: Number(data.rating ?? 0),
        comment: String(data.comment ?? ""),
        status: String(data.status ?? "pending"),
        updatedAt: data.updatedAt ?? null,
      } : null,
    });
  } catch (error) {
    console.error("[reviews:mine]", error);
    res.status(500).json({ error: "Impossible de vérifier votre éligibilité." });
  }
});

router.post("/", requireAuth, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).userId as string;
    const rating = Number(req.body?.rating);
    const comment = String(req.body?.comment ?? "").trim();
    if (!Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length < 12 || comment.length > 700) {
      res.status(400).json({ error: "Choisissez une note de 1 à 5 et rédigez un avis de 12 à 700 caractères." });
      return;
    }
    const [userSnap, orderSnap] = await Promise.all([
      firestoreDb.collection("users").doc(userId).get(),
      firestoreDb.collection("orders").where("userId", "==", userId).limit(500).get(),
    ]);
    const completedOrders = orderSnap.docs.filter((doc) => doc.data().status === "completed").length;
    if (!completedOrders) {
      res.status(403).json({ error: "Un avis vérifié est disponible après au moins une commande réussie." });
      return;
    }
    const user = userSnap.data() ?? {};
    const now = new Date().toISOString();
    const ref = firestoreDb.collection("customer_reviews").doc(userId);
    const old = await ref.get();
    await ref.set({
      userId,
      displayName: reviewerFirstName(user.name),
      rating,
      comment,
      verifiedCustomer: true,
      verifiedOrderCount: completedOrders,
      status: "pending",
      moderatedAt: null,
      updatedAt: now,
      ...(old.exists ? {} : { createdAt: now }),
    }, { merge: true });
    res.status(old.exists ? 200 : 201).json({ ok: true, status: "pending", message: "Votre avis a été transmis à l’équipe pour vérification avant publication." });
  } catch (error) {
    console.error("[reviews:submit]", error);
    res.status(500).json({ error: "Impossible d’enregistrer votre avis pour le moment." });
  }
});

router.get("/admin", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const snap = await firestoreDb.collection("customer_reviews").where("status", "==", "pending").limit(100).get();
    const reviews = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a: any, b: any) => createdAtMillis(b.createdAt) - createdAtMillis(a.createdAt));
    res.json({ reviews, scanned: snap.size });
  } catch (error) {
    console.error("[reviews:admin:list]", error);
    res.status(500).json({ error: "Impossible de charger les avis à modérer." });
  }
});

router.patch("/admin/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id ?? "").trim();
    const status = String(req.body?.status ?? "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !["approved", "rejected"].includes(status)) {
      res.status(400).json({ error: "Action de modération invalide." }); return;
    }
    const ref = firestoreDb.collection("customer_reviews").doc(id);
    const snap = await ref.get();
    if (!snap.exists) { res.status(404).json({ error: "Avis introuvable." }); return; }
    await ref.set({
      status,
      moderatedAt: new Date().toISOString(),
      moderatedBy: String((req as any).userId ?? ""),
    }, { merge: true });
    res.json({ ok: true, status });
  } catch (error) {
    console.error("[reviews:admin:moderate]", error);
    res.status(500).json({ error: "Impossible de modérer cet avis." });
  }
});

export default router;
