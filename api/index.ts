// Fichier : api/index.ts

import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import { apiV1Router, developerRouter } from "../handlers/developer-api.js";

// Importation ESM : On pointe maintenant vers le dossier "../handlers"
import healthRouter from "../handlers/health.js";
import meRouter from "../handlers/me.js";
import countriesRouter from "../handlers/countries.js";
import servicesRouter from "../handlers/services.js";
import ordersRouter from "../handlers/orders.js";
import paymentsRouter from "../handlers/payments.js";
import topupsRouter from "../handlers/topups.js";
import statsRouter from "../handlers/stats.js";
import contactRouter from "../handlers/contact.js";
// ➕ NOUVEAU : routeur administrateur
import adminRouter from "../handlers/admin.js";
// ➕ NOUVEAU : routeur affiliation (commerciaux / commissions / retraits)
//    ⚠️ Ce fichier est un ROUTEUR EXPRESS, pas une Function Vercel.
//    Il est importé par ce point d'entrée unique, donc aucune Function
//    supplémentaire n'est créée sur Vercel.
import affiliateRouter from "../handlers/affiliate.js";
import notificationsRouter from "../handlers/notifications.js";
import supportRouter from "../handlers/support.js";
import supportChatRouter from "../handlers/support-chat.js";
import reviewsRouter from "../handlers/reviews.js";
import statusRouter from "../handlers/status.js";

const app = express();

// API publique destinée aux intégrations externes : aucun cookie n'est requis.
// La clé Texerra est transmise explicitement dans Authorization ou X-Texerra-Key.
app.use("/api/v1", cors({
  origin: "*",
  credentials: false,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-Texerra-Key"],
  maxAge: 600,
}));

/* ═══════════════════════════════════════════════════════════════
 * CORS — Configuration avec credentials pour permettre les cookies
 * ═══════════════════════════════════════════════════════════════
 *  Pourquoi `credentials: true` est indispensable :
 *  - Le système d'affiliation pose un cookie HttpOnly `tx_ref` lors
 *    de la visite avec ?ref=CODE.
 *  - Sans cette option, le navigateur REFUSE d'envoyer le cookie
 *    sur les requêtes suivantes (/claim, /me, etc.).
 *  - Résultat : le commercial ne voit jamais ses clients attribués.
 * ═══════════════════════════════════════════════════════════════ */

const ALLOWED_ORIGINS = [
  "https://www.texerra.site",
  "https://texerra.site",
];

app.use(
  cors({
    origin: (origin, callback) => {
      // Requêtes same-origin (pas d'Origin header) → autoriser
      if (!origin) return callback(null, true);
      // Origines autorisées explicites
      if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      // Vercel preview deployments (ex: texerra-xxx.vercel.app)
      if (origin.endsWith(".vercel.app")) return callback(null, true);
      // Rejeter tout le reste
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json({
  limit: "4mb",
  verify: (req, _res, buffer) => {
    const requestPath = String((req as any).originalUrl || (req as any).url || "").split("?")[0];
    if (requestPath.includes("/api/topups/ashtech/webhook")) {
      (req as any).rawBody = Buffer.from(buffer);
    }
  },
}));

app.get("/", (_req: Request, res: Response) => {
  res.json({ ok: true, message: "API is running" });
});

app.use("/health", healthRouter);
app.use("/api/me", meRouter);
app.use("/api/countries", countriesRouter);
app.use("/api/services", servicesRouter);
app.use("/api/orders", ordersRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/support", supportRouter);
app.use("/api/support-chat", supportChatRouter);
app.use("/api/reviews", reviewsRouter);
app.use("/api/status", statusRouter);
app.use("/api/payments", paymentsRouter);
app.use("/api/topups", topupsRouter);
app.use("/api/stats", statsRouter);
app.use("/api/contact", contactRouter);

// ➕ NOUVEAU : système d'affiliation / commerciaux / commissions / retraits
//    Toutes les routes sont exposées sous /api/affiliate/*
//    Ex : GET  /api/affiliate/visit?ref=TX-DAVID
//         POST /api/affiliate/claim
//         GET  /api/affiliate/me
//         GET  /api/affiliate/clients
//         GET  /api/affiliate/commissions
//         GET  /api/affiliate/withdrawals
//         POST /api/affiliate/withdrawals
//         GET  /api/affiliate/admin/commercials
//         POST /api/affiliate/admin/commercials
//         PATCH /api/affiliate/admin/commercials/:id/rate
//         GET  /api/affiliate/admin/withdrawals
//         PATCH /api/affiliate/admin/withdrawals/:id
//         GET  /api/affiliate/admin/stats
app.use("/api/affiliate", affiliateRouter);
app.use("/api/developer", developerRouter);
app.use("/api/v1", apiV1Router);

// ➕ NOUVEAU : routes admin (protégées par requireAdmin dans le handler)
app.use("/api/admin", adminRouter);

// 404 fallback
app.use((req: Request, res: Response) => {
  res.status(404).json({
    ok: false,
    message: "Route introuvable",
    path: req.originalUrl,
  });
});

// Gestion globale des erreurs
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("🔥 Erreur Express :", err);
  res.status(500).json({ ok: false, message: "Erreur serveur interne" });
});

export default app;
