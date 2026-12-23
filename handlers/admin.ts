import { Router, type Request, type Response } from "express";
import { firestoreDb, getAdminAuth } from "../lib/firebase-admin.js";
import { requireAdmin } from "../lib/requireAuth.js";
import { FieldPath, FieldValue, Timestamp } from "firebase-admin/firestore";
import { sendAdminContactEmail } from "../lib/mailer.js";
import { sendUserPush } from "../lib/push-notifications.js";
import { notificationDateKey, recordUserCommunication } from "../lib/user-communication-history.js";
import {
  DAILY_CAMPAIGN_EMAIL_LIMIT,
  DAILY_NOTIFICATION_EMAIL_LIMIT,
  DAILY_PAYMENT_AVAILABILITY_EMAIL_LIMIT,
} from "../lib/notification-mail-quota.js";
import { GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";
import { getPaymentProviderCatalogsForAdmin } from "./topups.js";

const router = Router();

/**
 * Taux de secours utilisé uniquement pour les anciennes commandes qui
 * n'ont réellement aucun champ de marge (marginNum / margin).
 * La marge réelle enregistrée (marginNum) reste prioritaire partout.
 */
const MARGIN_RATE = 0.65;

/** Plafond d'extraction pour les agrégations en mémoire. */
const MAX_FETCH = 50000;

/* ────────────────────────────────────────────────────────────────── */
/* Helpers                                                            */
/* ────────────────────────────────────────────────────────────────── */

/**
 * Parse "YYYY-MM-DD" en date locale (minuit local pour start, 23:59:59.999
 * local pour end). Évite les décalages de fuseau dus à new Date("YYYY-MM-DD").
 */
function parseLocalDate(str: string, endOfDay: boolean): Date {
  const parts = str.split("-").map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return new Date(
      parts[0],
      parts[1] - 1,
      parts[2],
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0
    );
  }
  const d = new Date(str);
  if (endOfDay) d.setHours(23, 59, 59, 999);
  else d.setHours(0, 0, 0, 0);
  return d;
}

function parseRange(req: Request): { startIso: string; endIso: string } {
  const now = new Date();
  const startParam = req.query.start as string | undefined;
  const endParam = req.query.end as string | undefined;

  if (startParam && endParam) {
    const start = parseLocalDate(startParam, false);
    const end = parseLocalDate(endParam, true);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }

  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

function parsePagination(req: Request, defaultSize = 20): { page: number; pageSize: number } {
  const page = Math.max(parseInt(req.query.page as string) || 1, 1);
  const raw = parseInt(req.query.pageSize as string) || defaultSize;
  const pageSize = Math.min(Math.max(raw, 5), 200);
  return { page, pageSize };
}

function getCreatedAtIso(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object" && "toDate" in (value as object)) {
    try {
      return (value as Timestamp).toDate().toISOString();
    } catch {
      return new Date(0).toISOString();
    }
  }
  return new Date(0).toISOString();
}

function num(v: unknown, fallback: number | null = null): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function escapeCsv(val: unknown): string {
  if (val == null) return "";
  const s = String(val);
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes(";")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function csvRow(values: unknown[]): string {
  return values.map(escapeCsv).join(",");
}


/** Excel 2003 XML Workbook : permet de fournir un vrai classeur multi-feuilles
 * sans ajouter de dépendance lourde au projet ou à Vercel. */
function xmlEscape(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  }[char] as string));
}

function spreadsheetXml(sheets: Array<{ name: string; headers: string[]; rows: unknown[][] }>): string {
  const worksheetXml = sheets.map((sheet) => {
    const renderRow = (values: unknown[], header = false) => `<Row>${values.map((value) => {
      if (typeof value === "number" && Number.isFinite(value)) {
        return `<Cell${header ? ' ss:StyleID="Header"' : ""}><Data ss:Type="Number">${value}</Data></Cell>`;
      }
      if (typeof value === "boolean") {
        return `<Cell${header ? ' ss:StyleID="Header"' : ""}><Data ss:Type="String">${value ? "Oui" : "Non"}</Data></Cell>`;
      }
      let normalized = value;
      if (normalized && typeof normalized === "object") {
        if ("toDate" in (normalized as object)) {
          try { normalized = (normalized as Timestamp).toDate().toISOString(); } catch { normalized = ""; }
        } else if (normalized instanceof Date) normalized = normalized.toISOString();
        else normalized = JSON.stringify(normalized);
      }
      return `<Cell${header ? ' ss:StyleID="Header"' : ""}><Data ss:Type="String">${xmlEscape(normalized)}</Data></Cell>`;
    }).join("")}</Row>`;
    return `<Worksheet ss:Name="${xmlEscape(sheet.name.slice(0, 31))}"><Table>${renderRow(sheet.headers, true)}${sheet.rows.map((row) => renderRow(row)).join("")}</Table></Worksheet>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>` +
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:html="http://www.w3.org/TR/REC-html40">` +
    `<Styles><Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#A84B25" ss:Pattern="Solid"/><Alignment ss:Vertical="Center"/></Style></Styles>${worksheetXml}</Workbook>`;
}

function sendExcelWorkbook(
  res: Response,
  filename: string,
  sheets: Array<{ name: string; headers: string[]; rows: unknown[][] }>
): void {
  res.setHeader("Content-Type", "application/vnd.ms-excel; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(`\uFEFF${spreadsheetXml(sheets)}`);
}

/**
 * Renvoie la marge réelle d'une commande.
 * Priorité : marginNum > margin (string/number) > null (fallback externe).
 */
function computeOrderMargin(d: any): number | null {
  const m = num(d?.marginNum) ?? num(d?.margin);
  return m;
}

type PublicUser = {
  id: string;
  name: string;
  email: string;
  phone: string;
  balance: number;
};

/**
 * Récupère un lot d'utilisateurs par leurs IDs (batch getAll).
 * Renvoie une Map id → informations publiques.
 */
async function fetchUsersByIds(ids: string[]): Promise<Map<string, PublicUser>> {
  const map = new Map<string, PublicUser>();
  const unique = Array.from(new Set(ids.filter((x) => typeof x === "string" && x.length > 0)));
  if (unique.length === 0) return map;

  const CHUNK = 200;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    const refs = chunk.map((id) => firestoreDb.collection("users").doc(id));
    try {
      const docs = await firestoreDb.getAll(...refs);
      for (const doc of docs) {
        if (!doc.exists) continue;
        const d = doc.data() as any;
        map.set(doc.id, {
          id: doc.id,
          name: d?.name ?? "",
          email: d?.email ?? "",
          phone: d?.phone ?? "",
          balance: num(d?.balance, 0) ?? 0,
        });
      }
    } catch (err) {
      console.error("fetchUsersByIds chunk error:", err);
    }
  }
  return map;
}

/** Date de tri compatible avec les anciens ISO et les Timestamp Firestore. */
function profileDateMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === "object" && "toDate" in (value as object)) {
    try { return (value as Timestamp).toDate().getTime(); } catch { return 0; }
  }
  const time = new Date(String(value ?? "")).getTime();
  return Number.isFinite(time) ? time : 0;
}

/** Lecture optimisée, avec solution de repli si l'index de tri manque. */
async function getProfileOrders(userId: string, limit = 25): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> {
  const base = firestoreDb.collection("orders").where("userId", "==", userId);
  try {
    return (await base.orderBy("createdAt", "desc").limit(limit).get()).docs;
  } catch (error) {
    console.warn("Profile orders: indexed query failed; bounded fallback:", error);
    const fallback = await base.limit(1000).get();
    return fallback.docs.slice().sort((a, b) => profileDateMillis(b.data().createdAt) - profileDateMillis(a.data().createdAt)).slice(0, limit);
  }
}

/** Les count() sont préférés pour ne pas télécharger tous les documents. */
async function getProfileOrderCounts(userId: string): Promise<{ total: number; completed: number }> {
  const base = firestoreDb.collection("orders").where("userId", "==", userId);
  const [totalResult, completedResult] = await Promise.allSettled([
    base.count().get(),
    base.where("status", "==", "completed").count().get(),
  ]);
  if (totalResult.status === "fulfilled" && completedResult.status === "fulfilled") {
    return { total: totalResult.value.data().count, completed: completedResult.value.data().count };
  }
  console.warn("Profile order count aggregation failed; bounded fallback.");
  const docs = await base.limit(5000).get();
  return {
    total: totalResult.status === "fulfilled" ? totalResult.value.data().count : docs.size,
    completed: completedResult.status === "fulfilled" ? completedResult.value.data().count : docs.docs.filter((doc) => doc.data().status === "completed").length,
  };
}

async function getProfileContactHistory(userRef: FirebaseFirestore.DocumentReference, limit = 60) {
  const history = userRef.collection("contactHistory");
  const notifications = userRef.collection("notifications");
  const [historySnap, notificationSnap] = await Promise.all([
    history.orderBy("createdAt", "desc").limit(limit).get().catch(async (error) => {
      console.warn("Profile contact history ordered query failed; bounded fallback:", error);
      return history.limit(limit).get();
    }),
    notifications.orderBy("createdAt", "desc").limit(limit).get().catch(async (error) => {
      console.warn("Profile notifications ordered query failed; bounded fallback:", error);
      return notifications.limit(limit).get();
    }),
  ]);

  const entries = historySnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as any);
  const knownNotificationIds = new Set(entries.map((item) => String(item.notificationId ?? "")).filter(Boolean));
  const signature = (item: any) => [
    String(item.subject ?? item.title ?? "").trim().toLowerCase().replace(/\s+/g, " "),
    String(item.message ?? "").trim().toLowerCase().replace(/\s+/g, " "),
    profileDateMillis(item.createdAt),
  ].join("|");
  const knownSignatures = new Set(entries.map(signature));

  for (const doc of notificationSnap.docs) {
    const item = doc.data() as any;
    if (knownNotificationIds.has(doc.id) || knownSignatures.has(signature({
      subject: item.title,
      message: item.message,
      createdAt: item.createdAt,
    }))) continue;

    entries.push({
      id: "notification-" + doc.id,
      notificationId: doc.id,
      channel: "in_app",
      status: item.read === true ? "read" : "unread",
      source: item.type === "admin_message" ? "manual" : "automatic",
      templateId: item.type ?? "notification",
      subject: item.title ?? "Notification Texerra",
      message: item.message ?? "",
      orderId: item.orderId ?? null,
      createdAt: item.createdAt ?? null,
    });
  }

  return entries
    .sort((a: any, b: any) => profileDateMillis(b.createdAt) - profileDateMillis(a.createdAt))
    .slice(0, limit);
}

/* ────────────────────────────────────────────────────────────────── */
/* OBJECTIFS MENSUELS ADMIN                                           */
/* Les objectifs sont conservés par mois dans Firestore.              */
/* Les résultats sont calculés à partir des données réelles.          */
/* Fuseau métier : Africa/Douala.                                     */
/* ────────────────────────────────────────────────────────────────── */

type MonthlyObjectiveTargets = {
  newUsers: number;
  completedTopups: number;
  topupAmount: number;
  completedOrders: number;
  revenue: number;
  margin: number;
};

const MONTHLY_OBJECTIVE_KEYS: Array<keyof MonthlyObjectiveTargets> = [
  "newUsers", "completedTopups", "topupAmount",
  "completedOrders", "revenue", "margin",
];

function getDoualaDateParts(date = new Date()): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Douala", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: value("year"), month: value("month"), day: value("day") };
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Limites d'une journée locale à Douala (UTC+1). */
function getDoualaBoundaryIso(year: number, month: number, day: number, endOfDay: boolean): string {
  const date = endOfDay
    ? new Date(Date.UTC(year, month - 1, day, 22, 59, 59, 999))
    : new Date(Date.UTC(year, month - 1, day, -1, 0, 0, 0));
  return date.toISOString();
}

function normalizeMonthlyObjectiveTargets(value: any): MonthlyObjectiveTargets {
  const result = {} as MonthlyObjectiveTargets;
  for (const key of MONTHLY_OBJECTIVE_KEYS) {
    const parsed = num(value?.[key], 0) ?? 0;
    result[key] = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return result;
}

async function readMonthlyObjectiveMetrics(
  year: number,
  month: number,
  elapsedDays: number
): Promise<{
  newUsers: number;
  completedTopups: number;
  topupAmount: number;
  completedOrders: number;
  revenue: number;
  margin: number;
  truncated: boolean;
  scannedOrders: number;
  scannedTopups: number;
}> {
  const empty = {
    newUsers: 0, completedTopups: 0, topupAmount: 0,
    completedOrders: 0, revenue: 0, margin: 0,
    truncated: false, scannedOrders: 0, scannedTopups: 0,
  };
  if (elapsedDays < 1) return empty;

  const startIso = getDoualaBoundaryIso(year, month, 1, false);
  const endIso = getDoualaBoundaryIso(year, month, elapsedDays, true);
  const usersQuery = firestoreDb.collection("users")
    .where("createdAt", ">=", startIso).where("createdAt", "<=", endIso);
  const topupsQuery = firestoreDb.collection("topups")
    .where("status", "==", "completed")
    .where("createdAt", ">=", startIso).where("createdAt", "<=", endIso);
  const ordersQuery = firestoreDb.collection("orders")
    .where("status", "==", "completed")
    .where("createdAt", ">=", startIso).where("createdAt", "<=", endIso);

  const [usersCountSnap, topupsCountSnap, ordersCountSnap, topupsDataSnap, ordersDataSnap] =
    await Promise.all([
      usersQuery.count().get(),
      topupsQuery.count().get(),
      ordersQuery.count().get(),
      topupsQuery.limit(MAX_FETCH).get(),
      ordersQuery.limit(MAX_FETCH).get(),
    ]);

  let topupAmount = 0;
  for (const doc of topupsDataSnap.docs) {
    const data = doc.data();
    topupAmount += num(data.amountEurNum) ?? num(data.amountEur, 0) ?? 0;
  }

  let revenue = 0;
  let margin = 0;
  for (const doc of ordersDataSnap.docs) {
    const data = doc.data();
    const price = num(data.priceNum) ?? num(data.price, 0) ?? 0;
    const realMargin = computeOrderMargin(data);
    revenue += price;
    margin += realMargin != null ? realMargin : price * MARGIN_RATE;
  }

  const newUsers = usersCountSnap.data().count;
  const completedTopups = topupsCountSnap.data().count;
  const completedOrders = ordersCountSnap.data().count;
  return {
    newUsers, completedTopups, topupAmount, completedOrders, revenue, margin,
    truncated: completedTopups > topupsDataSnap.size || completedOrders > ordersDataSnap.size,
    scannedOrders: ordersDataSnap.size,
    scannedTopups: topupsDataSnap.size,
  };
}

/**
 * GET /api/admin/objectives?month=YYYY-MM
 * Progression du mois et comparaison avec la même durée du mois précédent.
 */
router.get("/objectives", requireAdmin, async (req: Request, res: Response) => {
  try {
    const monthKey = String(req.query.month ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      res.status(400).json({ error: "Mois invalide. Format attendu : YYYY-MM." });
      return;
    }

    const [year, month] = monthKey.split("-").map(Number);
    if (year < 2020 || year > 2100) {
      res.status(400).json({ error: "Année hors limites." });
      return;
    }

    const today = getDoualaDateParts();
    const selectedIndex = year * 12 + month - 1;
    const currentIndex = today.year * 12 + today.month - 1;
    const daysInMonth = getDaysInMonth(year, month);
    const elapsedDays = selectedIndex < currentIndex
      ? daysInMonth
      : selectedIndex === currentIndex ? today.day : 0;
    const remainingDays = selectedIndex === currentIndex
      ? Math.max(0, daysInMonth - elapsedDays + 1)
      : Math.max(0, daysInMonth - elapsedDays);

    const previousDate = new Date(Date.UTC(year, month - 2, 1));
    const previousYear = previousDate.getUTCFullYear();
    const previousMonth = previousDate.getUTCMonth() + 1;
    const previousDaysInMonth = getDaysInMonth(previousYear, previousMonth);
    const previousElapsedDays = elapsedDays > 0
      ? Math.min(elapsedDays, previousDaysInMonth)
      : 0;

    const [objectiveSnap, actual, previous] = await Promise.all([
      firestoreDb.collection("adminMonthlyObjectives").doc(monthKey).get(),
      readMonthlyObjectiveMetrics(year, month, elapsedDays),
      readMonthlyObjectiveMetrics(previousYear, previousMonth, previousElapsedDays),
    ]);

    const saved = objectiveSnap.exists ? objectiveSnap.data() : null;
    res.json({
      month: monthKey,
      hasObjective: Boolean(saved),
      targets: normalizeMonthlyObjectiveTargets(saved?.targets),
      actual,
      previous,
      period: {
        daysInMonth, elapsedDays, remainingDays,
        previousMonth: `${previousYear}-${String(previousMonth).padStart(2, "0")}`,
        previousElapsedDays,
      },
      truncated: actual.truncated || previous.truncated,
    });
  } catch (err) {
    console.error("Admin monthly objectives error:", err);
    res.status(500).json({
      error: "Erreur lors du calcul des objectifs mensuels",
      details: err instanceof Error ? err.message : String(err),
    });
  }
});

/**
 * GET /api/admin/objectives/previous-month?month=YYYY-MM
 * Retourne les résultats réels du mois complet précédent pour préparer une cible.
 * Cette lecture est déclenchée uniquement à la demande, sans alourdir le rafraîchissement du tableau.
 */
router.get("/objectives/previous-month", requireAdmin, async (req: Request, res: Response) => {
  try {
    const monthKey = String(req.query.month ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      res.status(400).json({ error: "Mois invalide. Format attendu : YYYY-MM." });
      return;
    }
    const [year, month] = monthKey.split("-").map(Number);
    if (year < 2020 || year > 2100) {
      res.status(400).json({ error: "Année hors limites." });
      return;
    }
    const previousDate = new Date(Date.UTC(year, month - 2, 1));
    const previousYear = previousDate.getUTCFullYear();
    const previousMonth = previousDate.getUTCMonth() + 1;
    const daysInMonth = getDaysInMonth(previousYear, previousMonth);
    const actual = await readMonthlyObjectiveMetrics(previousYear, previousMonth, daysInMonth);
    res.json({
      month: monthKey,
      previousMonth: `${previousYear}-${String(previousMonth).padStart(2, "0")}`,
      actual,
      daysInMonth,
    });
  } catch (err) {
    console.error("Admin previous-month objective metrics error:", err);
    res.status(500).json({ error: "Impossible de calculer les résultats du mois précédent." });
  }
});

/** Crée ou met à jour les six objectifs du mois sélectionné. */
router.put("/objectives", requireAdmin, async (req: Request, res: Response) => {
  try {
    const monthKey = String(req.body?.month ?? "");
    const rawTargets = req.body?.targets;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      res.status(400).json({ error: "Mois invalide. Format attendu : YYYY-MM." });
      return;
    }
    if (!rawTargets || typeof rawTargets !== "object" || Array.isArray(rawTargets)) {
      res.status(400).json({ error: "Les objectifs du mois sont obligatoires." });
      return;
    }

    const targets = {} as MonthlyObjectiveTargets;
    for (const key of MONTHLY_OBJECTIVE_KEYS) {
      const raw = rawTargets[key];
      const parsed = raw === "" || raw == null ? 0 : Number(raw);
      const isCountMetric = key === "newUsers" || key === "completedTopups" || key === "completedOrders";
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000_000 || (isCountMetric && !Number.isInteger(parsed))) {
        res.status(400).json({ error: `Valeur invalide pour l'objectif : ${key}.` });
        return;
      }
      targets[key] = parsed;
    }

    const ref = firestoreDb.collection("adminMonthlyObjectives").doc(monthKey);
    const existing = await ref.get();
    await ref.set({
      month: monthKey,
      targets,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp() }),
    }, { merge: true });

    res.json({ ok: true, month: monthKey, targets });
  } catch (err) {
    console.error("Admin monthly objectives save error:", err);
    res.status(500).json({
      error: "Impossible d'enregistrer les objectifs mensuels",
      details: err instanceof Error ? err.message : String(err),
    });
  }
});

/** Supprime uniquement la configuration d'objectif du mois demandé. */
router.delete("/objectives", requireAdmin, async (req: Request, res: Response) => {
  try {
    const monthKey = String(req.query.month ?? "");
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey)) {
      res.status(400).json({ error: "Mois invalide. Format attendu : YYYY-MM." });
      return;
    }
    const ref = firestoreDb.collection("adminMonthlyObjectives").doc(monthKey);
    const existing = await ref.get();
    if (existing.exists) await ref.delete();
    res.json({ ok: true, month: monthKey, deleted: existing.exists });
  } catch (err) {
    console.error("Admin monthly objective reset error:", err);
    res.status(500).json({ error: "Impossible de réinitialiser les objectifs du mois." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/stats                                               */
/* Multi-pays : aucune restriction par pays.                          */
/* Marge : somme des marginNum réels (fallback MARGIN_RATE).          */
/* ────────────────────────────────────────────────────────────────── */

router.get("/stats", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const usersCol = firestoreDb.collection("users");
    const ordersCol = firestoreDb.collection("orders");
    const topupsCol = firestoreDb.collection("topups");

    const [
      totalUsersSnap,
      newUsersSnap,
      totalOrdersSnap,
      activeOrdersSnap,
      pendingOrdersSnap,
      cancelledOrdersSnap,
      expiredOrdersSnap,
      completedOrdersDataSnap,
      completedTopupsDataSnap,
    ] = await Promise.all([
      usersCol.count().get(),
      usersCol
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .count()
        .get(),

      ordersCol
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .count()
        .get(),
      ordersCol
        .where("status", "==", "active")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .count()
        .get(),
      ordersCol
        .where("status", "==", "pending_payment")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .count()
        .get(),
      ordersCol
        .where("status", "==", "cancelled")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .count()
        .get(),
      ordersCol
        .where("status", "==", "expired")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .count()
        .get(),

      // Récupération des commandes réussies pour calcul marge réelle
      ordersCol
        .where("status", "==", "completed")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .limit(MAX_FETCH)
        .get(),

      // Récupération des topups réussis (tous pays confondus)
      topupsCol
        .where("status", "==", "completed")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .limit(MAX_FETCH)
        .get(),
    ]);

    // Revenus + marge réelle
    let revenue = 0;
    let margin = 0;
    for (const doc of completedOrdersDataSnap.docs) {
      const d = doc.data();
      const price = num(d.priceNum) ?? num(d.price, 0) ?? 0;
      const realMargin = computeOrderMargin(d);
      revenue += price;
      margin += realMargin != null ? realMargin : price * MARGIN_RATE;
    }

    // Total déposé (tous pays) avec compatibilité des anciennes données
    let totalTopupAmount = 0;
    for (const doc of completedTopupsDataSnap.docs) {
      const d = doc.data();
      totalTopupAmount += num(d.amountEurNum) ?? num(d.amountEur, 0) ?? 0;
    }

    const supplierCost = Math.max(0, revenue - margin);
    const marginPercent = revenue > 0 ? (margin / revenue) * 100 : MARGIN_RATE * 100;

    res.json({
      totalUsers: totalUsersSnap.data().count,
      newUsers: newUsersSnap.data().count,
      totalOrders: totalOrdersSnap.data().count,
      completedOrders: completedOrdersDataSnap.docs.length,
      activeOrders: activeOrdersSnap.data().count,
      pendingOrders: pendingOrdersSnap.data().count,
      cancelledOrders: cancelledOrdersSnap.data().count,
      expiredOrders: expiredOrdersSnap.data().count,
      totalTopups: completedTopupsDataSnap.docs.length,
      totalTopupAmount,
      revenue,
      margin,
      marginPercent,
      supplierCost,
    });
  } catch (err) {
    console.error("Admin stats error:", err);
    res.status(500).json({
      error: "Erreur lors du calcul des statistiques",
      details: String(err),
    });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/service-performance                                */
/* Classement établi uniquement sur les commandes réussies.          */
/* ────────────────────────────────────────────────────────────────── */
router.get("/service-performance", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const snap = await firestoreDb.collection("orders")
      .where("createdAt", ">=", startIso)
      .where("createdAt", "<=", endIso)
      .orderBy("createdAt", "desc")
      .limit(MAX_FETCH)
      .get();

    const labels: Record<string, string> = {
      wa: "WhatsApp", wb: "WhatsApp Business", ig: "Instagram", tg: "Telegram", fb: "Facebook", go: "Google", tk: "TikTok", tw: "Twitter / X",
      ap: "Apple", am: "Amazon", ms: "Microsoft", dc: "Discord", sc: "Snapchat", nf: "Netflix", ub: "Uber", ln: "LinkedIn",
      pp: "PayPal", bn: "Binance", vi: "Viber", yt: "YouTube", wc: "WeChat", sp: "Spotify", si: "Signal", td: "TikTok",
    };
    const terminal = new Set(["completed", "cancelled", "expired", "failed", "error"]);
    type Group = {
      key: string; name: string; successfulOrders: number; failedOrders: number;
      revenue: number; margin: number; users: Set<string>; attempts: number;
    };
    const services = new Map<string, Group>();
    const countries = new Map<string, Group>();
    const pairs = new Map<string, Group>();
    let totalRevenue = 0;
    let totalMargin = 0;
    let successfulOrders = 0;
    let failedOrders = 0;
    let inProgressOrders = 0;

    const countryInfo = (value: unknown) => {
      const raw = String(value ?? "").trim();
      const numeric = Number(raw);
      if (Number.isFinite(numeric) && GRIZZLY_COUNTRIES[numeric]) {
        const country = GRIZZLY_COUNTRIES[numeric];
        return { code: country.iso, name: country.fr };
      }
      const found = Object.values(GRIZZLY_COUNTRIES).find((country) => country.iso.toLowerCase() === raw.toLowerCase());
      return found ? { code: found.iso, name: found.fr } : { code: raw.toUpperCase() || "—", name: raw || "Pays non renseigné" };
    };
    const ensure = (map: Map<string, Group>, key: string, name: string): Group => {
      let row = map.get(key);
      if (!row) {
        row = { key, name, successfulOrders: 0, failedOrders: 0, revenue: 0, margin: 0, users: new Set<string>(), attempts: 0 };
        map.set(key, row);
      }
      return row;
    };

    for (const doc of snap.docs) {
      const order = doc.data();
      const status = String(order.status ?? "").toLowerCase();
      if (!terminal.has(status)) {
        if (status === "active" || status === "pending_payment" || status === "processing") inProgressOrders++;
        continue;
      }

      const code = String(order.serviceCode ?? order.service ?? "").trim().toLowerCase() || "unknown";
      const serviceName = String(order.serviceName ?? labels[code] ?? "Service non identifié");
      const country = countryInfo(order.countryCode);
      const serviceRow = ensure(services, code, serviceName);
      const countryRow = ensure(countries, country.code, country.name);
      const pairKey = code + "|" + country.code;
      const pairRow = ensure(pairs, pairKey, serviceName + " · " + country.name);
      const isSuccess = status === "completed";
      for (const row of [serviceRow, countryRow, pairRow]) {
        row.attempts++;
        if (isSuccess) row.successfulOrders++;
        else row.failedOrders++;
        if (order.userId) row.users.add(String(order.userId));
      }
      if (isSuccess) {
        successfulOrders++;
        const revenue = num(order.priceNum) ?? num(order.price, 0) ?? 0;
        const actualMargin = computeOrderMargin(order);
        const margin = actualMargin !== null ? actualMargin : revenue * MARGIN_RATE;
        serviceRow.revenue += revenue;
        serviceRow.margin += margin;
        totalRevenue += revenue;
        totalMargin += margin;
      } else {
        failedOrders++;
      }
    }

    const toMetrics = (row: Group) => ({
      attempts: row.attempts,
      successfulOrders: row.successfulOrders,
      failedOrders: row.failedOrders,
      sampleSize: row.attempts,
      successRate: row.attempts >= 10 ? Math.round((row.successfulOrders / row.attempts) * 1000) / 10 : null,
      reliable: row.attempts >= 10,
    });
    const serviceRows = Array.from(services.values()).map((row) => ({
      serviceCode: row.key,
      serviceName: row.name,
      ...toMetrics(row),
      uniqueUsers: row.users.size,
      revenue: row.revenue,
      margin: row.margin,
      averageOrderValue: row.successfulOrders ? row.revenue / row.successfulOrders : 0,
      sharePercent: successfulOrders ? (row.successfulOrders / successfulOrders) * 100 : 0,
    })).sort((a, b) => b.attempts - a.attempts || b.successfulOrders - a.successfulOrders);

    const countryRows = Array.from(countries.values()).map((row) => ({
      countryCode: row.key,
      countryName: row.name,
      ...toMetrics(row),
    })).sort((a, b) => b.attempts - a.attempts || (Number(b.successRate ?? -1) - Number(a.successRate ?? -1)));

    const pairRows = Array.from(pairs.values()).map((row) => {
      const [serviceCode, countryCode] = row.key.split("|");
      const service = services.get(serviceCode);
      const country = countries.get(countryCode);
      return {
        key: row.key, serviceCode, serviceName: service?.name ?? "Service",
        countryCode, countryName: country?.name ?? countryCode,
        ...toMetrics(row),
      };
    }).sort((a, b) => {
      if (a.reliable !== b.reliable) return a.reliable ? -1 : 1;
      return Number(b.successRate ?? -1) - Number(a.successRate ?? -1) || b.attempts - a.attempts;
    });

    res.json({
      services: serviceRows,
      countries: countryRows,
      serviceCountries: pairRows,
      period: { start: startIso, end: endIso },
      totals: {
        successfulOrders, failedOrders, attempts: successfulOrders + failedOrders,
        inProgressOrders, revenue: totalRevenue, margin: totalMargin, services: serviceRows.length,
        countries: countryRows.length,
        overallSuccessRate: successfulOrders + failedOrders >= 10
          ? Math.round((successfulOrders / (successfulOrders + failedOrders)) * 1000) / 10 : null,
        reliable: successfulOrders + failedOrders >= 10,
      },
      scanned: snap.size,
      truncated: snap.size >= MAX_FETCH,
      minimumSampleForRate: 10,
    });
  } catch (err) {
    console.error("Admin service performance error:", err);
    res.status(500).json({ error: "Impossible de calculer les indicateurs de réussite. Réessayez plus tard." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/chart                                               */
/* ────────────────────────────────────────────────────────────────── */

router.get("/chart", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const start = new Date(startIso);
    const end = new Date(endIso);
    const daysDiff = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
    const groupByMonth = daysDiff > 90;

    const [ordersSnap, topupsSnap, usersSnap] = await Promise.all([
      firestoreDb
        .collection("orders")
        .where("status", "==", "completed")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .orderBy("createdAt", "asc")
        .limit(2000)
        .get(),
      firestoreDb
        .collection("topups")
        .where("status", "==", "completed")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .orderBy("createdAt", "asc")
        .limit(2000)
        .get(),
      firestoreDb
        .collection("users")
        .where("createdAt", ">=", startIso)
        .where("createdAt", "<=", endIso)
        .orderBy("createdAt", "asc")
        .limit(2000)
        .get(),
    ]);

    const bucket = new Map<
      string,
      { revenue: number; topups: number; orders: number; margin: number; users: number }
    >();

    function getKey(date: Date): string {
      if (groupByMonth) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      }
      return date.toISOString().slice(0, 10);
    }
    function ensureBucket(key: string) {
      if (!bucket.has(key)) {
        bucket.set(key, { revenue: 0, topups: 0, orders: 0, margin: 0, users: 0 });
      }
      return bucket.get(key)!;
    }

    ordersSnap.forEach((doc) => {
      const d = doc.data();
      const date = new Date(getCreatedAtIso(d.createdAt));
      const b = ensureBucket(getKey(date));
      const price = num(d.priceNum) ?? num(d.price, 0) ?? 0;
      const realMargin = computeOrderMargin(d);
      b.revenue += price;
      b.margin += realMargin != null ? realMargin : price * MARGIN_RATE;
      b.orders += 1;
    });
    topupsSnap.forEach((doc) => {
      const d = doc.data();
      const date = new Date(getCreatedAtIso(d.createdAt));
      const b = ensureBucket(getKey(date));
      b.topups += num(d.amountEurNum) ?? num(d.amountEur, 0) ?? 0;
    });
    usersSnap.forEach((doc) => {
      const d = doc.data();
      const date = new Date(getCreatedAtIso(d.createdAt));
      const b = ensureBucket(getKey(date));
      b.users += 1;
    });

    const series = Array.from(bucket.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, ...v }));
    res.json(series);
  } catch (err) {
    console.error("Admin chart error:", err);
    res.status(500).json({
      error: "Erreur lors du calcul du graphique",
      details: String(err),
    });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/orders                                              */
/* Filtre statut + période + pagination + infos utilisateur.          */
/* ────────────────────────────────────────────────────────────────── */

router.get("/orders", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const status = req.query.status as string | undefined;
    const { page, pageSize } = parsePagination(req);

    let query: FirebaseFirestore.Query = firestoreDb
      .collection("orders")
      .where("createdAt", ">=", startIso)
      .where("createdAt", "<=", endIso)
      .orderBy("createdAt", "desc");

    if (status && status !== "all") {
      query = query.where("status", "==", status);
    }

    const countSnap = await query.count().get();
    const total = countSnap.data().count;
    const offset = (page - 1) * pageSize;
    const snap = await query.limit(pageSize).offset(offset).get();

    // Jointure utilisateurs
    const userIds = snap.docs.map((doc) => String(doc.data().userId ?? "")).filter(Boolean);
    const usersMap = await fetchUsersByIds(userIds);

    const orders = snap.docs.map((doc) => {
      const d = doc.data();
      const uid = String(d.userId ?? "");
      const u = usersMap.get(uid);
      const price = num(d.priceNum) ?? num(d.price, 0) ?? 0;
      return {
        id: doc.id,
        userId: uid,
        user: u
          ? { id: u.id, name: u.name, email: u.email, phone: u.phone }
          : null,
        countryCode: d.countryCode,
        serviceCode: d.serviceCode,
        phoneNumber: d.phoneNumber,
        status: d.status,
        price,
        costUsd: num(d.costUsdNum) ?? num(d.costUsd),
        margin: computeOrderMargin(d),
        createdAt: getCreatedAtIso(d.createdAt),
      };
    });

    res.json({ orders, total, page, pageSize });
  } catch (err) {
    console.error("Admin orders error:", err);
    res.status(500).json({
      error: "Erreur lors de la récupération des commandes",
      details: String(err),
    });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/topups                                              */
/* Multi-pays : tous les dépôts sont inclus, countryIso est informatif.*/
/* ────────────────────────────────────────────────────────────────── */

router.get("/topups", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const status = req.query.status as string | undefined;
    const { page, pageSize } = parsePagination(req);

    let query: FirebaseFirestore.Query = firestoreDb
      .collection("topups")
      .where("createdAt", ">=", startIso)
      .where("createdAt", "<=", endIso)
      .orderBy("createdAt", "desc");

    if (status && status !== "all") {
      query = query.where("status", "==", status);
    }

    const countSnap = await query.count().get();
    const total = countSnap.data().count;
    const offset = (page - 1) * pageSize;
    const snap = await query.limit(pageSize).offset(offset).get();

    const userIds = snap.docs.map((doc) => String(doc.data().userId ?? "")).filter(Boolean);
    const usersMap = await fetchUsersByIds(userIds);

    const topups = snap.docs.map((doc) => {
      const d = doc.data();
      const uid = String(d.userId ?? "");
      const u = usersMap.get(uid);
      return {
        id: doc.id,
        userId: uid,
        user: u
          ? { id: u.id, name: u.name, email: u.email, phone: u.phone }
          : null,
        amountEur: num(d.amountEurNum) ?? num(d.amountEur, 0) ?? 0,
        amountLocal: num(d.amountLocal),
        localCurrency: d.localCurrency ?? null,
        countryIso: d.countryIso ?? null,
        status: d.status,
        externalId: d.externalId ?? null,
        provider: d.provider ?? d.paymentProvider ?? d.method ?? null,
        paymentMethod: d.paymentMethod ?? d.method ?? null,
        creditSource: d.creditSource === "manual_admin" || d.manualCreditAt ? "manual_admin" : "provider",
        manualCreditAt: d.manualCreditAt ?? null,
        manualCreditReason: d.manualCreditReason ?? null,
        creditedAt: d.creditedAt ?? null,
        requestedAmountEur: num(d.requestedAmountEur) ?? num(d.amountEurNum) ?? num(d.amountEur, 0) ?? 0,
        adminStatusChangeReason: d.adminStatusChangeReason ?? null,
        createdAt: getCreatedAtIso(d.createdAt),
      };
    });

    res.json({ topups, total, page, pageSize });
  } catch (err) {
    console.error("Admin topups error:", err);
    res.status(500).json({
      error: "Erreur lors de la récupération des dépôts",
      details: String(err),
    });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/users                                               */
/* Recherche, filtres, tri, pagination, stats de commandes.           */
/* ────────────────────────────────────────────────────────────────── */

type UserStats = {
  totalOrders: number;
  completedOrders: number;
  activeOrders: number;
  pendingOrders: number;
  cancelledOrders: number;
  expiredOrders: number;
  totalSpent: number;
};

router.get("/users", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { page, pageSize } = parsePagination(req);
    const rawSearch = String(req.query.search ?? "").trim();
    const search = rawSearch.toLowerCase();
    const filter = String(req.query.filter ?? "all");
    const sort = String(req.query.sort ?? "recent");
    const usersCol = firestoreDb.collection("users");

    // Classement par commandes réellement réussies. Il n'est calculé que lorsque
    // l'administrateur ouvre ce filtre, sur la période choisie (pas au chargement).
    if (filter === "top") {
      const topPeriod = String(req.query.topPeriod ?? "week");
      const localNow = new Date(Date.now() + 60 * 60 * 1000); // Africa/Douala (UTC+1)
      const localStart = new Date(localNow);
      localStart.setUTCHours(0, 0, 0, 0);
      if (topPeriod === "week") {
        const day = localStart.getUTCDay() || 7;
        localStart.setUTCDate(localStart.getUTCDate() - day + 1);
      } else if (topPeriod === "month") localStart.setUTCDate(1);
      else if (topPeriod === "year") { localStart.setUTCMonth(0, 1); }
      else if (topPeriod === "all") localStart.setTime(new Date("2000-01-01T00:00:00Z").getTime() + 60 * 60 * 1000);
      const queryLimit = topPeriod === "all" ? MAX_FETCH : 10000;
      let ordersQuery: FirebaseFirestore.Query = firestoreDb.collection("orders");
      if (topPeriod !== "all") {
        const startIso = new Date(localStart.getTime() - 60 * 60 * 1000).toISOString();
        ordersQuery = ordersQuery.where("createdAt", ">=", startIso);
      }
      const rankingOrders = await ordersQuery.orderBy("createdAt", "desc").limit(queryLimit).get();
      const rankMap = new Map<string, UserStats>();
      for (const doc of rankingOrders.docs) {
        const d = doc.data(); const uid = String(d.userId ?? "");
        if (!uid) continue;
        const stat = rankMap.get(uid) ?? { totalOrders: 0, completedOrders: 0, activeOrders: 0, pendingOrders: 0, cancelledOrders: 0, expiredOrders: 0, totalSpent: 0 };
        stat.totalOrders += 1;
        if (d.status === "completed") { stat.completedOrders += 1; stat.totalSpent += num(d.priceNum) ?? num(d.price, 0) ?? 0; }
        else if (d.status === "active") stat.activeOrders += 1;
        else if (d.status === "pending_payment" || d.status === "pending") stat.pendingOrders += 1;
        else if (d.status === "cancelled") stat.cancelledOrders += 1;
        else if (d.status === "expired") stat.expiredOrders += 1;
        rankMap.set(uid, stat);
      }
      const ranked = [...rankMap.entries()].filter(([, stat]) => stat.completedOrders > 0).sort((a,b) => b[1].completedOrders - a[1].completedOrders || b[1].totalSpent - a[1].totalSpent);
      const total = ranked.length;
      const selected = ranked.slice((page - 1) * pageSize, page * pageSize);
      const userRefs = selected.map(([id]) => usersCol.doc(id));
      const profileDocs = userRefs.length ? await firestoreDb.getAll(...userRefs) : [];
      const users = profileDocs.filter((doc) => doc.exists).map((doc) => {
        const d = doc.data()!; const stat = rankMap.get(doc.id)!;
        return { id: doc.id, name: d.name ?? "", avatarUrl: d.avatarUrl ?? null, email: d.email ?? "", phone: d.phone ?? "", countryIso: d.countryIso ?? "", countryName: d.countryName ?? "", countryFlag: d.countryFlag ?? "", balance: num(d.balance, 0) ?? 0, createdAt: getCreatedAtIso(d.createdAt), lastExportedAt: d.lastExportedAt ?? null, exportCount: Number(d.exportCount ?? 0), stats: stat, affiliate: null as any };
      });
      if (users.length) {
        const byCustomer = new Map<string, FirebaseFirestore.DocumentData>();
        for (let i = 0; i < users.length; i += 30) {
          const group = users.slice(i, i + 30).map((u) => u.id);
          const attribSnap = await firestoreDb.collection("affiliate_attributions").where("customerId", "in", group).get();
          for (const doc of attribSnap.docs) byCustomer.set(String(doc.data().customerId), doc.data());
        }
        const commercialIds = [...new Set([...byCustomer.values()].map((a) => String(a.commercialId ?? "")).filter(Boolean))];
        const commercialDocs = await Promise.all(commercialIds.map((id) => firestoreDb.collection("commercials").doc(id).get()));
        const commercialMap = new Map(commercialDocs.filter((d) => d.exists).map((d) => [d.id, d.data()]));
        for (const user of users) {
          const a = byCustomer.get(user.id); if (!a) continue;
          const c: any = commercialMap.get(String(a.commercialId));
          user.affiliate = { commercialId: String(a.commercialId), commercialName: String(c?.name ?? "Commercial"), affiliateCode: String(a.affiliateCode ?? c?.affiliateCode ?? "") };
        }
      }
      res.json({ users, total, page, pageSize, rankingPeriod: topPeriod, truncated: rankingOrders.size >= queryLimit });
      return;
    }

    // Recherche ciblée : UID exact, début d'e-mail, de nom ou de téléphone.
    // Une recherche ne déclenche plus une lecture des 50 000 profils.
    let userDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
    let total = 0;
    if (search) {
      const candidates = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
      const exact = await usersCol.doc(rawSearch).get();
      if (exact.exists) candidates.set(exact.id, exact as FirebaseFirestore.QueryDocumentSnapshot);
      const prefixQueries: Promise<FirebaseFirestore.QuerySnapshot>[] = [];
      const emailPrefix = usersCol.orderBy("email").startAt(search).endAt(search + "\uf8ff").limit(100).get();
      prefixQueries.push(emailPrefix);
      const nameVariants = [...new Set([rawSearch, rawSearch.charAt(0).toUpperCase() + rawSearch.slice(1)])];
      for (const variant of nameVariants) {
        prefixQueries.push(usersCol.orderBy("name").startAt(variant).endAt(variant + "\uf8ff").limit(100).get());
      }
      if (/^[+\d\s()-]+$/.test(rawSearch)) {
        const phonePrefix = usersCol.orderBy("phone").startAt(rawSearch).endAt(rawSearch + "\uf8ff").limit(100).get();
        prefixQueries.push(phonePrefix);
      }
      const matches = await Promise.all(prefixQueries);
      for (const snap of matches) for (const doc of snap.docs) candidates.set(doc.id, doc);
      userDocs = [...candidates.values()].filter((doc) => {
        const d = doc.data();
        return String(d.email ?? "").toLowerCase().startsWith(search)
          || String(d.name ?? "").toLowerCase().startsWith(search)
          || String(d.phone ?? "").replace(/\D/g, "").startsWith(search.replace(/\D/g, ""))
          || doc.id.toLowerCase() === search;
      });
      total = userDocs.length;
    } else {
      const order = sort === "oldest" ? "asc" : "desc";
      const [pageSnap, countSnap] = await Promise.all([
        usersCol.orderBy("createdAt", order).offset((page - 1) * pageSize).limit(pageSize).get(),
        usersCol.count().get(),
      ]);
      userDocs = pageSnap.docs;
      total = countSnap.data().count;
    }

    // Une seule requête groupée récupère les commandes des seuls utilisateurs
    // de la page, au lieu de lire toutes les commandes de toute la plateforme.
    let enriched = userDocs.map((doc) => {
      const d = doc.data();
      return {
        id: doc.id,
        email: d.email ?? "",
        name: d.name ?? "",
        avatarUrl: d.avatarUrl ?? null,
        phone: d.phone ?? "",
        countryIso: d.countryIso ?? "",
        countryName: d.countryName ?? "",
        countryFlag: d.countryFlag ?? "",
        balance: num(d.balance, 0) ?? 0,
        createdAt: getCreatedAtIso(d.createdAt),
        lastSignInAt: d.lastSignInAt ?? null,
        successfulOrdersCount: Number(d.successfulOrdersCount ?? 0),
        totalOrdersCount: Number(d.totalOrdersCount ?? 0),
        lastExportedAt: d.lastExportedAt ?? null,
        exportCount: Number(d.exportCount ?? 0),
        affiliate: null as null | { commercialId: string; commercialName: string; affiliateCode: string },
        stats: {
          totalOrders: Number(d.totalOrdersCount ?? 0),
          completedOrders: Number(d.successfulOrdersCount ?? 0),
          activeOrders: 0,
          pendingOrders: 0,
          cancelledOrders: 0,
          expiredOrders: 0,
          totalSpent: Number(d.totalSuccessfulSpend ?? 0),
        } as UserStats,
      };
    });

    // Les compteurs enregistrés sur le profil évitent de relire toutes les
    // commandes à chaque affichage. Les anciens profils sont vérifiés avec
    // des agrégations count() (aucun document commande n'est téléchargé).
    if (userDocs.length) {
      const ids = userDocs.map((doc) => doc.id);
      const legacyUsers = userDocs.filter((doc) => {
        const d = doc.data();
        return d.totalOrdersCount === undefined || d.successfulOrdersCount === undefined;
      });
      if (legacyUsers.length) {
        const legacyStats = await Promise.all(legacyUsers.map(async (doc) => {
          const uid = doc.id;
          const [totalSnap, completedSnap] = await Promise.all([
            firestoreDb.collection("orders").where("userId", "==", uid).count().get(),
            firestoreDb.collection("orders").where("userId", "==", uid).where("status", "==", "completed").count().get(),
          ]);
          const counts = { totalOrders: totalSnap.data().count, successfulOrdersCount: completedSnap.data().count };
          await firestoreDb.collection("users").doc(uid).set(counts, { merge: true });
          return { uid, totalOrders: counts.totalOrders, completedOrders: counts.successfulOrdersCount };
        }));
        const legacyMap = new Map(legacyStats.map((item) => [item.uid, item]));
        enriched = enriched.map((u) => {
          const source = userDocs.find((doc) => doc.id === u.id)?.data() ?? {};
          const legacy = legacyMap.get(u.id);
          if (!legacy) return u;
          return {
            ...u,
            stats: {
              ...u.stats,
              totalOrders: source.totalOrdersCount === undefined ? legacy.totalOrders : u.stats.totalOrders,
              completedOrders: source.successfulOrdersCount === undefined ? legacy.completedOrders : u.stats.completedOrders,
            },
          };
        });
      }

      // Attribution affiliée : une lecture bornée aux clients visibles.
      for (let i = 0; i < ids.length; i += 30) {
        const group = ids.slice(i, i + 30);
        const attribSnap = await firestoreDb.collection("affiliate_attributions").where("customerId", "in", group).get();
        const commercialIds = [...new Set(attribSnap.docs.map((d) => String(d.data().commercialId ?? "")).filter(Boolean))];
        const commercialDocs = await Promise.all(commercialIds.map((id) => firestoreDb.collection("commercials").doc(id).get()));
        const commercialMap = new Map(commercialDocs.filter((d) => d.exists).map((d) => [d.id, d.data()]));
        const byCustomer = new Map(attribSnap.docs.map((d) => [String(d.data().customerId), d.data()]));
        enriched = enriched.map((u) => {
          const a = byCustomer.get(u.id);
          if (!a) return u;
          const c: any = commercialMap.get(String(a.commercialId));
          return { ...u, affiliate: { commercialId: String(a.commercialId), commercialName: String(c?.name ?? "Commercial"), affiliateCode: String(a.affiliateCode ?? c?.affiliateCode ?? "") } };
        });
      }
    }

    if (filter === "hasOrders") enriched = enriched.filter((u) => u.stats.totalOrders > 0);
    else if (filter === "hasBalance") enriched = enriched.filter((u) => u.balance > 0);
    else if (filter === "neverOrdered") enriched = enriched.filter((u) => u.stats.totalOrders === 0);
    else if (filter === "top") enriched = enriched.filter((u) => u.stats.completedOrders > 0);

    if (sort === "balanceDesc") enriched.sort((a, b) => b.balance - a.balance);
    else if (sort === "completedOrdersDesc" || filter === "top") {
      enriched.sort((a, b) => b.stats.completedOrders - a.stats.completedOrders || b.stats.totalOrders - a.stats.totalOrders);
    } else if (sort === "oldest") enriched.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    else enriched.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Recherche = résultat ciblé paginé ; sans recherche, Firestore a déjà paginé.
    const pageUsers = search ? enriched.slice((page - 1) * pageSize, page * pageSize) : enriched;
    res.json({ users: pageUsers, total: filter === "all" ? total : enriched.length, page, pageSize, searchMode: !!search });
  } catch (err) {
    console.error("Admin users error:", err);
    res.status(500).json({ error: "Erreur lors de la récupération des utilisateurs. Réessayez plus tard." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/users/:id — fiche détaillée à la demande             */
/* ────────────────────────────────────────────────────────────────── */
router.patch("/users/:id/balance", requireAdmin, async (req: Request, res: Response) => {
  const userId = String(req.params.id ?? "").trim();
  const rawBalance = req.body?.balance;
  const reason = String(req.body?.reason ?? "").trim().slice(0, 1000);
  const parsedBalance = Number(rawBalance);
  if (!userId) { res.status(400).json({ error: "Identifiant utilisateur manquant." }); return; }
  if (!Number.isFinite(parsedBalance) || parsedBalance < 0 || parsedBalance > 1_000_000_000) {
    res.status(400).json({ error: "Saisissez un solde valide, positif ou nul." }); return;
  }
  if (reason.length < 5) { res.status(400).json({ error: "Ajoutez un motif d’au moins 5 caractères pour tracer cette modification." }); return; }
  try {
    const userRef = firestoreDb.collection("users").doc(userId);
    const auditRef = firestoreDb.collection("admin_balance_adjustments").doc();
    const adminUser = (req as any).firebaseUser || {};
    const now = new Date().toISOString();
    let previousBalance = 0;
    const nextBalance = Number(parsedBalance.toFixed(4));
    await firestoreDb.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef);
      if (!userSnap.exists) throw new Error("Utilisateur introuvable.");
      const current = Number.parseFloat(String(userSnap.data()?.balance ?? "0"));
      previousBalance = Number.isFinite(current) ? current : 0;
      transaction.update(userRef, { balance: nextBalance.toFixed(4), updatedAt: now });
      transaction.set(auditRef, {
        id: auditRef.id, userId, action: "set_balance",
        previousBalance, newBalance: nextBalance,
        delta: Number((nextBalance - previousBalance).toFixed(4)),
        reason, adminUid: String(adminUser.uid || ""), adminEmail: String(adminUser.email || ""),
        createdAt: now,
      });
    });
    res.json({ ok: true, userId, previousBalance, balance: nextBalance, reason });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Impossible de modifier le solde.";
    console.error("[admin:user:balance]", userId, error);
    res.status(/introuvable/i.test(message) ? 404 : 500).json({ error: message });
  }
});

router.get("/users/:id/profile", requireAdmin, async (req: Request, res: Response) => {
  const id = String(req.params.id ?? "").trim();
  if (!id) { res.status(400).json({ error: "Identifiant utilisateur manquant." }); return; }

  try {
    // Le document principal est le seul élément indispensable à la fiche.
    const userRef = firestoreDb.collection("users").doc(id);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      res.status(404).json({ error: "Utilisateur introuvable dans la collection users.", userId: id });
      return;
    }

    const d = userSnap.data()!;
    const dataWarnings: string[] = [];
    const [orderDocs, attributionSnap, orderCounts] = await Promise.all([
      getProfileOrders(id, 25).catch((error) => {
        console.error("Admin profile: orders unavailable:", { userId: id, error });
        dataWarnings.push("L'historique des commandes est temporairement indisponible.");
        return [] as FirebaseFirestore.QueryDocumentSnapshot[];
      }),
      firestoreDb.collection("affiliate_attributions").where("customerId", "==", id).limit(1).get().catch((error) => {
        console.warn("Admin profile: attribution lookup unavailable:", error);
        dataWarnings.push("L'information d'affiliation est temporairement indisponible.");
        return null;
      }),
      getProfileOrderCounts(id).catch((error) => {
        console.error("Admin profile: order counts unavailable:", { userId: id, error });
        dataWarnings.push("Les compteurs de commandes n'ont pas pu être actualisés ; les compteurs enregistrés sont affichés.");
        return {
          total: Math.max(0, Number(d.totalOrdersCount ?? 0) || 0),
          completed: Math.max(0, Number(d.successfulOrdersCount ?? 0) || 0),
        };
      }),
    ]);

    // Les métadonnées Auth sont facultatives : leur indisponibilité ne bloque jamais la fiche.
    let authMeta: any = null;
    try {
      const authUser = await getAdminAuth().getUser(id);
      authMeta = {
        uid: authUser.uid,
        creationTime: authUser.metadata.creationTime ?? null,
        lastSignInTime: authUser.metadata.lastSignInTime ?? null,
        emailVerified: authUser.emailVerified,
        disabled: authUser.disabled,
        providerIds: authUser.providerData.map((provider) => provider.providerId),
      };
    } catch (error) {
      console.warn(`Admin profile: Auth metadata unavailable for ${id}:`, error);
      dataWarnings.push("Les métadonnées de connexion Firebase Auth ne sont pas disponibles pour ce compte.");
    }

    let affiliate: any = null;
    if (attributionSnap && !attributionSnap.empty) {
      const attribution = attributionSnap.docs[0].data();
      try {
        const commercialSnap = await firestoreDb.collection("commercials").doc(String(attribution.commercialId ?? "")).get();
        const commercial = commercialSnap.data();
        affiliate = {
          commercialId: String(attribution.commercialId ?? ""),
          affiliateCode: attribution.affiliateCode ?? commercial?.affiliateCode ?? "",
          name: commercial?.name ?? "Commercial",
          email: commercial?.email ?? "",
          country: commercial?.country ?? "",
        };
      } catch (error) {
        console.warn("Admin profile: commercial details unavailable:", error);
        dataWarnings.push("Le nom du commercial attribué n'a pas pu être chargé.");
        affiliate = { commercialId: String(attribution.commercialId ?? ""), affiliateCode: attribution.affiliateCode ?? "", name: "Commercial", email: "", country: "" };
      }
    }

    const serviceLabels: Record<string, string> = {
      wa: "WhatsApp", wb: "WhatsApp Business", ig: "Instagram", tg: "Telegram", fb: "Facebook", go: "Google", tk: "TikTok", tw: "Twitter / X",
      ap: "Apple", am: "Amazon", ms: "Microsoft", dc: "Discord", sc: "Snapchat", nf: "Netflix", ub: "Uber", ln: "LinkedIn",
      pp: "PayPal", bn: "Binance", vi: "Viber", yt: "YouTube", wc: "WeChat", sp: "Spotify", si: "Signal", td: "TikTok",
    };
    const orders = orderDocs.map((doc) => {
      const order = doc.data();
      const serviceCode = String(order.serviceCode ?? order.service ?? "").toLowerCase();
      return {
        id: doc.id,
        createdAt: getCreatedAtIso(order.createdAt),
        status: order.status ?? "unknown",
        serviceCode,
        serviceName: order.serviceName ?? serviceLabels[serviceCode] ?? serviceCode.toUpperCase(),
        countryCode: order.countryCode ?? "",
        countryName: order.countryName ?? "",
        phoneNumber: order.phoneNumber ?? "",
        smsCode: order.smsCode ?? null,
        price: num(order.priceNum) ?? num(order.price, 0) ?? 0,
        margin: computeOrderMargin(order),
      };
    });

    const contactHistory = await getProfileContactHistory(userRef, 60).catch((error) => {
      console.warn("Admin profile: contact history unavailable:", error);
      dataWarnings.push("L'historique des contacts n'a pas pu être chargé.");
      return [];
    });
    const lastSuccessfulOrder = orders.find((order) => order.status === "completed");

    res.json({
      user: {
        id,
        name: d.name ?? "",
        avatarUrl: d.avatarUrl ?? null,
        email: d.email ?? "",
        phone: d.phone ?? d.phoneNumber ?? "",
        countryIso: d.countryIso ?? "",
        countryName: d.countryName ?? "",
        countryFlag: d.countryFlag ?? "",
        balance: num(d.balance, 0) ?? 0,
        currency: d.currency ?? "EUR",
        createdAt: getCreatedAtIso(d.createdAt ?? authMeta?.creationTime),
        updatedAt: d.updatedAt ? getCreatedAtIso(d.updatedAt) : null,
        emailVerified: authMeta?.emailVerified ?? null,
        disabled: authMeta?.disabled ?? null,
        auth: authMeta,
        lastSignInAt: authMeta?.lastSignInTime ?? d.lastSignInAt ?? null,
        lastOrderAt: orders[0]?.createdAt ?? null,
        lastSuccessfulOrderAt: lastSuccessfulOrder?.createdAt ?? null,
        stats: {
          totalOrders: orderCounts.total,
          completedOrders: orderCounts.completed,
          totalSuccessfulSpend: num(d.totalSuccessfulSpend, 0) ?? 0,
        },
        affiliate,
      },
      orders,
      contactHistory,
      dataWarnings,
    });
  } catch (err) {
    console.error("Admin user detail error:", { userId: id, error: err });
    res.status(500).json({
      error: "Impossible de charger la fiche utilisateur.",
      details: err instanceof Error ? err.message : String(err),
      code: (err as any)?.code ?? null,
      userId: id,
    });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/admin/contact/email — vrai envoi via Resend               */
/* ────────────────────────────────────────────────────────────────── */
router.post("/contact/email", requireAdmin, async (req: Request, res: Response) => {
  try {
    const userId = String(req.body?.userId ?? "");
    const subject = String(req.body?.subject ?? "").trim().slice(0, 180);
    const message = String(req.body?.message ?? "").trim().slice(0, 12000);
    const templateId = String(req.body?.templateId ?? "custom").slice(0, 80);
    if (!userId || !subject || !message) { res.status(400).json({ error: "Destinataire, objet et message sont obligatoires." }); return; }
    const userRef = firestoreDb.collection("users").doc(userId);
    const userSnap = await userRef.get();
    if (!userSnap.exists) { res.status(404).json({ error: "Utilisateur introuvable." }); return; }
    const user = userSnap.data()!;
    const email = String(user.email ?? "").trim();
    if (!email) { res.status(400).json({ error: "Cet utilisateur n'a pas d'adresse e-mail." }); return; }

    const normalizeMessage = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
    const recentHistory = await userRef.collection("contactHistory")
      .where("channel", "==", "email")
      .orderBy("createdAt", "desc")
      .limit(100)
      .get()
      .catch(async (error) => {
        console.warn("Email duplicate check ordered query failed; bounded fallback:", error);
        return userRef.collection("contactHistory").where("channel", "==", "email").limit(100).get();
      });
    const duplicate = recentHistory.docs
      .map((doc) => ({ id: doc.id, ...doc.data() } as any))
      .filter((item) => item.status === "sent")
      .find((item) =>
        normalizeMessage(item.subject) === normalizeMessage(subject) &&
        normalizeMessage(item.message) === normalizeMessage(message)
      );

    if (duplicate && req.body?.allowDuplicate !== true) {
      res.status(409).json({
        code: "DUPLICATE_MESSAGE",
        lastSentAt: duplicate.createdAt ?? null,
        error: "Ce même e-mail a déjà été envoyé à cet utilisateur. Confirmez explicitement si vous souhaitez le renvoyer.",
      });
      return;
    }

    let sent: Awaited<ReturnType<typeof sendAdminContactEmail>>;
    try{
      sent=await sendAdminContactEmail({
        to:email,name:String(user.name??"cher client"),subject,message,
        dashboardUrl:templateId==="api_reseller_invitation"?"https://www.texerra.site/developers":undefined,
      });
    }catch(sendError){
      await recordUserCommunication(userId,{channel:"email",status:"failed",source:"manual",templateId,subject,message,
        recipient:email,recipientName:String(user.name??"")}).catch(error=>console.error("Admin email failure history error:",error));
      throw sendError;
    }
    const now=new Date().toISOString();
    await recordUserCommunication(userId,{channel:"email",status:"sent",source:"manual",templateId,subject,message,
      recipient:email,recipientName:String(user.name??""),providerMessageId:sent.id??null,
      duplicateOverride:Boolean(duplicate&&req.body?.allowDuplicate===true),createdAt:now});

    if (templateId === "api_reseller_invitation") {
      try {
        await firestoreDb.collection("api_reseller_invitations").add({
          recipientUserId: userId,
          email,
          name: String(user.name ?? ""),
          channel: "email",
          templateId,
          subject,
          status: "sent",
          createdAt: now,
          lastSentAt: now,
          resendId: sent.id ?? null,
          invitedBy: String((req as any).userId ?? ""),
          source: "admin_user_contact",
        });
      } catch (invitationLogError) {
        console.error("API reseller email invitation log failed:", invitationLogError);
      }
    }

    res.json({ ok: true, id: sent.id ?? null, message: "E-mail envoyé avec succès." });
  } catch (err) {
    console.error("Admin email send error:", err);
    res.status(502).json({ error: "Échec de l'envoi de l'e-mail. Vérifiez l’adresse et réessayez." });
  }
});

/* Envoi d’une notification push personnalisée depuis la fiche utilisateur. */
router.post("/contact/push",requireAdmin,async(req:Request,res:Response)=>{
 try{
  const userId=String(req.body?.userId??""),title=String(req.body?.title??"").trim().slice(0,120);
  const message=String(req.body?.message??"").trim().slice(0,500),templateId=String(req.body?.templateId??"custom").slice(0,80);
  if(!userId||!title||!message){res.status(400).json({error:"Utilisateur, titre et message obligatoires."});return;}
  const userRef=firestoreDb.collection("users").doc(userId),userSnap=await userRef.get();
  if(!userSnap.exists){res.status(404).json({error:"Utilisateur introuvable."});return;}
  const user=userSnap.data()!,isApiResellerInvitation=templateId==="api_reseller_invitation",now=new Date().toISOString();
  const notificationRef=userRef.collection("notifications").doc();
  await notificationRef.set({id:notificationRef.id,type:isApiResellerInvitation?"api_reseller_invitation":"admin_message",
    title,message,url:isApiResellerInvitation?"/developers":"/dashboard",read:false,source:"manual",createdAt:now});
  let sent:{successCount:number;failureCount:number;receiptKey?:string}={successCount:0,failureCount:0};
  try{sent=await sendUserPush(userId,{title,body:message,url:isApiResellerInvitation?"/developers":"/dashboard",
    type:isApiResellerInvitation?"api_reseller_invitation":"admin_message",tag:"admin-"+Date.now(),notificationId:notificationRef.id});}
  catch(error){sent.failureCount=1;console.error("Admin push send error:",error);}
  await recordUserCommunication(userId,{channel:"in_app",status:"sent",source:"manual",templateId:"admin_in_app",
    subject:title,message,recipient:String(user.email??""),recipientName:String(user.name??""),notificationId:notificationRef.id,createdAt:now});
  await recordUserCommunication(userId,{channel:"push",status:sent.successCount>0?"sent":"failed",source:"manual",templateId,
    subject:title,message,recipient:String(user.email??""),recipientName:String(user.name??""),notificationId:notificationRef.id,
    pushSuccessCount:sent.successCount,pushFailureCount:sent.failureCount,
    ...(sent.receiptKey?{pushReceiptKey:sent.receiptKey}:{}),createdAt:now});
  if(isApiResellerInvitation&&sent.successCount>0){
   try{await firestoreDb.collection("api_reseller_invitations").add({recipientUserId:userId,email:String(user.email??""),
    name:String(user.name??""),channel:"push",templateId,subject:title,status:"sent",createdAt:now,lastSentAt:now,
    pushSuccessCount:sent.successCount,invitedBy:String((req as any).userId??""),source:"admin_user_contact"});}
   catch(error){console.error("API reseller push invitation log failed:",error);}
  }
  res.json({ok:true,successCount:sent.successCount,failureCount:sent.failureCount,inAppCreated:true,
    pushAcceptedByFirebase:sent.successCount>0,
    message:sent.successCount>0?"Notification enregistrée et push accepté.":"Notification enregistrée dans l’application ; aucun appareil n’a accepté le push."});
 }catch(err){console.error("Admin push send error:",err);res.status(500).json({error:"Échec de l’enregistrement de la notification. Réessayez plus tard."});}
});

/* Journalise une prise de contact WhatsApp (ou une tentative manuelle). */
router.post("/contact/log", requireAdmin, async (req: Request, res: Response) => {
  try {
    const userId = String(req.body?.userId ?? "");
    const channel = String(req.body?.channel ?? "");
    const templateId = String(req.body?.templateId ?? "custom").slice(0, 80);
    const subject = String(req.body?.subject ?? "").slice(0, 180);
    if (!userId || !["whatsapp", "email", "push", "call"].includes(channel)) { res.status(400).json({ error: "Paramètres de contact invalides." }); return; }
    const userRef = firestoreDb.collection("users").doc(userId);
    const userSnap = await userRef.get();
    if (!userSnap.exists) { res.status(404).json({ error: "Utilisateur introuvable." }); return; }
    const log = { source: "manual", channel, status: channel === "whatsapp" ? "opened" : "initiated", templateId, subject, recipient: userSnap.data()?.email ?? "", createdAt: new Date().toISOString() };
    const historyRef = userRef.collection("contactHistory").doc();
    const batch = firestoreDb.batch();
    batch.set(historyRef, log);
    batch.set(firestoreDb.collection("admin_contact_logs").doc(historyRef.id), { ...log, userId });
    await batch.commit();
    res.json({ ok: true });
  } catch (err) {
    console.error("Admin contact log error:", err);
    res.status(500).json({ error: "Impossible d'enregistrer le contact." });
  }
});

/* Notification interne de l'application, envoyée par l'administration. */
router.post("/notifications",requireAdmin,async(req:Request,res:Response)=>{
 try{
  const userId=String(req.body?.userId??""),title=String(req.body?.title??"").trim().slice(0,120),message=String(req.body?.message??"").trim().slice(0,1500);
  if(!userId||!title||!message){res.status(400).json({error:"Utilisateur, titre et message obligatoires."});return;}
  const userRef=firestoreDb.collection("users").doc(userId),userSnap=await userRef.get();
  if(!userSnap.exists){res.status(404).json({error:"Utilisateur introuvable."});return;}
  const user=userSnap.data()!,now=new Date().toISOString(),notificationRef=userRef.collection("notifications").doc();
  await notificationRef.set({id:notificationRef.id,type:"admin_message",title,message,read:false,source:"manual",createdAt:now});
  await recordUserCommunication(userId,{channel:"in_app",status:"sent",source:"manual",templateId:"admin_in_app",
    subject:title,message,recipient:String(user.email??""),recipientName:String(user.name??""),notificationId:notificationRef.id,createdAt:now});
  res.json({ok:true,id:notificationRef.id});
 }catch(err){console.error("Admin notification error:",err);res.status(500).json({error:"Impossible d'envoyer la notification."});}
});

/* Marque uniquement les profils réellement exportés. */
router.post("/users/export/mark", requireAdmin, async (req: Request, res: Response) => {
  try {
    const rawIds: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids: string[] = Array.from(new Set(rawIds.map((id) => String(id).trim()).filter((id): id is string => Boolean(id)))).slice(0, 200);
    if (!ids.length) { res.status(400).json({ error: "Aucun utilisateur sélectionné." }); return; }
    const now = new Date().toISOString();
    const batch = firestoreDb.batch();
    for (const id of ids) {
      batch.set(firestoreDb.collection("users").doc(id), { lastExportedAt: now, exportCount: FieldValue.increment(1) }, { merge: true });
    }
    await batch.commit();
    res.json({ ok: true, marked: ids.length, lastExportedAt: now });
  } catch (err) {
    console.error("Mark user export error:", err);
    res.status(500).json({ error: "Impossible d'enregistrer les exports." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/export/full — export explicite, jamais chargé au rendu */
/* ────────────────────────────────────────────────────────────────── */
router.get("/export/full", requireAdmin, async (req: Request, res: Response) => {
  try {
    const format = String(req.query.format ?? "xls").toLowerCase();
    const { startIso, endIso } = parseRange(req);
    const [usersSnap, ordersSnap, topupsSnap, commercialsSnap, commissionsSnap, attributionsSnap, withdrawalsSnap] = await Promise.all([
      firestoreDb.collection("users").orderBy("createdAt", "desc").limit(MAX_FETCH).get(),
      firestoreDb.collection("orders").where("createdAt", ">=", startIso).where("createdAt", "<=", endIso).orderBy("createdAt", "desc").limit(MAX_FETCH).get(),
      firestoreDb.collection("topups").where("createdAt", ">=", startIso).where("createdAt", "<=", endIso).orderBy("createdAt", "desc").limit(MAX_FETCH).get(),
      firestoreDb.collection("commercials").limit(MAX_FETCH).get(),
      firestoreDb.collection("affiliate_commissions").limit(MAX_FETCH).get(),
      firestoreDb.collection("affiliate_attributions").limit(MAX_FETCH).get(),
      firestoreDb.collection("withdrawal_requests").limit(MAX_FETCH).get(),
    ]);
    const encode = (snap: FirebaseFirestore.QuerySnapshot) => snap.docs.map((doc) => {
      const d = doc.data();
      return { id: doc.id, ...d, createdAt: d.createdAt ? getCreatedAtIso(d.createdAt) : null };
    });
    const counts = await Promise.all([
      firestoreDb.collection("users").count().get(), firestoreDb.collection("orders").count().get(),
      firestoreDb.collection("topups").count().get(), firestoreDb.collection("commercials").count().get(),
      firestoreDb.collection("affiliate_commissions").count().get(), firestoreDb.collection("affiliate_attributions").count().get(),
    ]);
    const users = encode(usersSnap);
    const orders = encode(ordersSnap);
    const topups = encode(topupsSnap);
    const completedOrders = orders.filter((order: any) => order.status === "completed");
    const exportedRevenue = completedOrders.reduce((sum: number, order: any) => sum + (num(order.priceNum) ?? num(order.price, 0) ?? 0), 0);
    const exportedMargin = completedOrders.reduce((sum: number, order: any) => {
      const price = num(order.priceNum) ?? num(order.price, 0) ?? 0;
      return sum + (computeOrderMargin(order) ?? price * MARGIN_RATE);
    }, 0);
    const exportedTopups = topups.filter((topup: any) => topup.status === "completed").reduce((sum: number, topup: any) => sum + (num(topup.amountEurNum) ?? num(topup.amountEur, 0) ?? 0), 0);
    const commercials = encode(commercialsSnap);
    const commissions = encode(commissionsSnap);
    const attributions = encode(attributionsSnap);
    const withdrawals = encode(withdrawalsSnap);
    const coverage = {
      limits: { users: MAX_FETCH, orders: MAX_FETCH, topups: MAX_FETCH, affiliateCollections: MAX_FETCH },
      totalAvailable: { users: counts[0].data().count, orders: counts[1].data().count, topups: counts[2].data().count, commercials: counts[3].data().count, commissions: counts[4].data().count, attributions: counts[5].data().count },
      exported: { users: usersSnap.size, orders: ordersSnap.size, topups: topupsSnap.size, commercials: commercialsSnap.size, commissions: commissionsSnap.size, attributions: attributionsSnap.size, withdrawals: withdrawalsSnap.size },
      truncated: usersSnap.size >= MAX_FETCH || ordersSnap.size >= MAX_FETCH || topupsSnap.size >= MAX_FETCH || commercialsSnap.size >= MAX_FETCH || commissionsSnap.size >= MAX_FETCH || attributionsSnap.size >= MAX_FETCH || withdrawalsSnap.size >= MAX_FETCH,
    };
    if (format === "json") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="texerra-admin-${startIso.slice(0,10)}-${endIso.slice(0,10)}.json"`);
      res.json({ generatedAt: new Date().toISOString(), period: { start: startIso, end: endIso }, coverage, users, orders, topups, affiliation: { commercials, commissions, attributions, withdrawals } });
      return;
    }
    if (format !== "xls" && format !== "excel") {
      res.status(400).json({ error: "Format non pris en charge. Utilisez xls ou json." });
      return;
    }
    const fieldsSheet = (items: any[], fields: Array<[string, string]>) => ({
      headers: fields.map(([label]) => label),
      rows: items.map((item) => fields.map(([, key]) => item[key] ?? "")),
    });
    sendExcelWorkbook(res, `texerra-admin-${startIso.slice(0,10)}-${endIso.slice(0,10)}.xls`, [
      { name: "Résumé", headers: ["Indicateur", "Valeur"], rows: [
        ["Généré le", new Date().toLocaleString("fr-FR")], ["Début de période", startIso], ["Fin de période", endIso],
        ["Utilisateurs exportés", users.length], ["Commandes exportées", orders.length], ["Commandes réussies", completedOrders.length],
        ["Ventes nettes des commandes réussies (€)", exportedRevenue], ["Marge brute estimée/enregistrée (€)", exportedMargin],
        ["Coût fournisseur calculé (€)", Math.max(0, exportedRevenue - exportedMargin)], ["Taux de marge (%)", exportedRevenue > 0 ? (exportedMargin / exportedRevenue) * 100 : 0],
        ["Dépôts réussis (€)", exportedTopups], ["Dépôts exportés", topups.length],
        ["Commerciaux exportés", commercials.length], ["Commissions exportées", commissions.length], ["Attributions exportées", attributions.length], ["Retraits exportés", withdrawals.length],
        ["Export partiel (limite atteinte)", coverage.truncated ? "Oui" : "Non"],
      ] },
      { name: "Utilisateurs", ...fieldsSheet(users, [["UID", "id"], ["Nom", "name"], ["E-mail", "email"], ["Téléphone", "phone"], ["Pays", "countryName"], ["ISO pays", "countryIso"], ["Solde", "balance"], ["Devise", "currency"], ["Inscription", "createdAt"], ["Dernière connexion", "lastSignInAt"]]) },
      { name: "Commandes", ...fieldsSheet(orders, [["ID", "id"], ["Utilisateur", "userId"], ["Service", "serviceCode"], ["Pays", "countryCode"], ["Numéro", "phoneNumber"], ["Statut", "status"], ["Prix", "priceNum"], ["Marge", "marginNum"], ["Date", "createdAt"]]) },
      { name: "Dépôts", ...fieldsSheet(topups, [["ID", "id"], ["Utilisateur", "userId"], ["Montant EUR", "amountEurNum"], ["Montant local", "amountLocal"], ["Devise locale", "localCurrency"], ["Pays", "countryIso"], ["Statut", "status"], ["Référence", "externalId"], ["Date", "createdAt"]]) },
      { name: "Commerciaux", ...fieldsSheet(commercials, [["ID", "id"], ["Nom", "name"], ["E-mail", "email"], ["Pays", "country"], ["Code affilié", "affiliateCode"], ["UID Firebase", "firebaseUid"], ["Statut", "status"], ["Taux commission", "commissionRate"]]) },
      { name: "Commissions", ...fieldsSheet(commissions, [["ID", "id"], ["Commercial", "commercialId"], ["Client", "customerId"], ["Commande", "orderId"], ["Vente", "orderAmount"], ["Marge", "orderMargin"], ["Commission", "commissionAmount"], ["Statut", "status"], ["Date", "createdAt"]]) },
      { name: "Attributions", ...fieldsSheet(attributions, [["ID", "id"], ["Commercial", "commercialId"], ["Client", "customerId"], ["Code affilié", "affiliateCode"], ["Source", "source"], ["Date", "createdAt"]]) },
      { name: "Retraits", ...fieldsSheet(withdrawals, [["ID", "id"], ["Commercial", "commercialId"], ["Montant", "amount"], ["Statut", "status"], ["Méthode", "method"], ["Date demande", "requestedAt"], ["Date mise à jour", "updatedAt"]]) },
    ]);
    return;
  } catch (err) {
    console.error("Full admin export error:", err);
    res.status(500).json({ error: "Erreur pendant l'export complet. Réessayez plus tard." });
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/orders/export                                       */
/* ────────────────────────────────────────────────────────────────── */

router.get("/orders/export", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const status = req.query.status as string | undefined;
    const format = ((req.query.format as string) || "csv").toLowerCase();
    const all: any[] = [];

    const snap = await firestoreDb
      .collection("orders")
      .where("createdAt", ">=", startIso)
      .where("createdAt", "<=", endIso)
      .orderBy("createdAt", "desc")
      .limit(MAX_FETCH)
      .get();

    for (const doc of snap.docs) {
      const d = doc.data();
      if (status && status !== "all" && d.status !== status) continue;
      const price = num(d.priceNum) ?? num(d.price, 0) ?? 0;
      const realMargin = computeOrderMargin(d);
      all.push({
        id: doc.id,
        createdAt: getCreatedAtIso(d.createdAt),
        userId: d.userId,
        countryCode: d.countryCode,
        serviceCode: d.serviceCode,
        phoneNumber: d.phoneNumber,
        status: d.status,
        price,
        margin:
          d.status === "completed"
            ? realMargin != null
              ? realMargin
              : price * MARGIN_RATE
            : null,
      });
    }

    // Jointure user pour l'export
    const usersMap = await fetchUsersByIds(all.map((o) => String(o.userId ?? "")));
    for (const o of all) {
      const u = usersMap.get(String(o.userId ?? ""));
      o.userName = u?.name ?? "";
      o.userEmail = u?.email ?? "";
    }

    if (format === "json") {
      res.json({ orders: all, total: all.length });
      return;
    }
    if (format === "xls" || format === "excel") {
      sendExcelWorkbook(res, `commandes-${startIso.slice(0,10)}_${endIso.slice(0,10)}.xls`, [{
        name: "Commandes",
        headers: ["Date", "Utilisateur", "E-mail", "UID", "Pays (code)", "Service", "Numéro", "Statut", "Prix (€)", "Marge (€)"],
        rows: all.map((o) => [new Date(o.createdAt).toLocaleString("fr-FR"), o.userName, o.userEmail, o.userId, o.countryCode, o.serviceCode, o.phoneNumber, o.status, o.price, o.margin]),
      }]);
      return;
    }

    const startDay = startIso.slice(0, 10);
    const endDay = endIso.slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="commandes-${startDay}_${endDay}.csv"`
    );
    res.write("\uFEFF");
    res.write(
      csvRow([
        "Date",
        "Utilisateur",
        "Email",
        "Utilisateur (ID)",
        "Pays",
        "Service",
        "Numéro",
        "Statut",
        "Prix (€)",
        "Marge (€)",
      ]) + "\n"
    );
    for (const o of all) {
      res.write(
        csvRow([
          new Date(o.createdAt).toLocaleString("fr-FR"),
          o.userName,
          o.userEmail,
          o.userId,
          o.countryCode,
          o.serviceCode,
          o.phoneNumber,
          o.status,
          o.price?.toFixed(2) ?? "",
          o.margin != null ? o.margin.toFixed(2) : "",
        ]) + "\n"
      );
    }
    res.end();
  } catch (err) {
    console.error("Export orders error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Erreur lors de l'export. Réessayez plus tard." });
    } else res.end();
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/topups/export                                       */
/* ────────────────────────────────────────────────────────────────── */

router.get("/topups/export", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { startIso, endIso } = parseRange(req);
    const status = req.query.status as string | undefined;
    const format = ((req.query.format as string) || "csv").toLowerCase();
    const all: any[] = [];

    const snap = await firestoreDb
      .collection("topups")
      .where("createdAt", ">=", startIso)
      .where("createdAt", "<=", endIso)
      .orderBy("createdAt", "desc")
      .limit(MAX_FETCH)
      .get();

    for (const doc of snap.docs) {
      const d = doc.data();
      if (status && status !== "all" && d.status !== status) continue;
      all.push({
        id: doc.id,
        createdAt: getCreatedAtIso(d.createdAt),
        userId: d.userId,
        amountEur: num(d.amountEurNum) ?? num(d.amountEur, 0) ?? 0,
        status: d.status,
        externalId: d.externalId,
        countryIso: d.countryIso ?? null,
        localCurrency: d.localCurrency ?? null,
        amountLocal: num(d.amountLocal),
        creditSource: d.creditSource === "manual_admin" || d.manualCreditAt ? "manual_admin" : "provider",
        manualCreditAt: d.manualCreditAt ?? null,
        manualCreditReason: d.manualCreditReason ?? null,
      });
    }

    const usersMap = await fetchUsersByIds(all.map((t) => String(t.userId ?? "")));
    for (const t of all) {
      const u = usersMap.get(String(t.userId ?? ""));
      t.userName = u?.name ?? "";
      t.userEmail = u?.email ?? "";
    }

    if (format === "json") {
      res.json({ topups: all, total: all.length });
      return;
    }
    if (format === "xls" || format === "excel") {
      sendExcelWorkbook(res, `depots-${startIso.slice(0,10)}_${endIso.slice(0,10)}.xls`, [{
        name: "Dépôts",
        headers: ["Date", "Utilisateur", "E-mail", "UID", "Montant (€)", "Pays", "Devise locale", "Montant local", "Statut", "Origine du crédit", "Motif crédit manuel", "Référence"],
        rows: all.map((t) => [new Date(t.createdAt).toLocaleString("fr-FR"), t.userName, t.userEmail, t.userId, t.amountEur, t.countryIso, t.localCurrency, t.amountLocal, t.status, t.creditSource === "manual_admin" ? "Crédit manuel admin" : "Confirmation fournisseur", t.manualCreditReason ?? "", t.externalId]),
      }]);
      return;
    }

    const startDay = startIso.slice(0, 10);
    const endDay = endIso.slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="depots-${startDay}_${endDay}.csv"`
    );
    res.write("\uFEFF");
    res.write(
      csvRow([
        "Date",
        "Utilisateur",
        "Email",
        "Utilisateur (ID)",
        "Montant (€)",
        "Pays",
        "Devise locale",
        "Montant local",
        "Statut",
        "Origine du crédit",
        "Motif crédit manuel",
        "Référence",
      ]) + "\n"
    );
    for (const t of all) {
      res.write(
        csvRow([
          new Date(t.createdAt).toLocaleString("fr-FR"),
          t.userName,
          t.userEmail,
          t.userId,
          t.amountEur?.toFixed(2) ?? "",
          t.countryIso ?? "",
          t.localCurrency ?? "",
          t.amountLocal ?? "",
          t.status,
          t.creditSource === "manual_admin" ? "Crédit manuel admin" : "Confirmation fournisseur",
          t.manualCreditReason ?? "",
          t.externalId ?? "",
        ]) + "\n"
      );
    }
    res.end();
  } catch (err) {
    console.error("Export topups error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Erreur lors de l'export. Réessayez plus tard." });
    } else res.end();
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* GET /api/admin/users/export                                        */
/* ────────────────────────────────────────────────────────────────── */

router.get("/users/export", requireAdmin, async (req: Request, res: Response) => {
  try {
    const format = ((req.query.format as string) || "csv").toLowerCase();
    const requestedIds = String(req.query.ids ?? "").split(",").map((id) => id.trim()).filter(Boolean).slice(0, 200);
    const all: any[] = [];
    let docs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
    if (requestedIds.length) {
      for (let i = 0; i < requestedIds.length; i += 30) {
        const refs = requestedIds.slice(i, i + 30).map((id) => firestoreDb.collection("users").doc(id));
        const found = await firestoreDb.getAll(...refs);
        docs.push(...found.filter((doc) => doc.exists) as FirebaseFirestore.QueryDocumentSnapshot[]);
      }
    } else {
      const snap = await firestoreDb.collection("users").orderBy("createdAt", "desc").limit(MAX_FETCH).get();
      docs = snap.docs;
    }

    for (const doc of docs) {
      const d = doc.data();
      all.push({
        id: doc.id,
        createdAt: getCreatedAtIso(d.createdAt),
        name: d.name ?? "",
        email: d.email ?? "",
        phone: d.phone ?? "",
        countryIso: d.countryIso ?? "",
        countryName: d.countryName ?? "",
        countryFlag: d.countryFlag ?? "",
        balance: num(d.balance, 0) ?? 0,
      });
    }

    if (format === "json") {
      res.json({ users: all, total: all.length });
      return;
    }
    if (format === "xls" || format === "excel") {
      sendExcelWorkbook(res, `utilisateurs-texerra-${all.length}.xls`, [{
        name: "Utilisateurs",
        headers: ["UID", "Inscription", "Nom", "E-mail", "Téléphone", "Pays", "ISO pays", "Solde (€)"],
        rows: all.map((u) => [u.id, new Date(u.createdAt).toLocaleString("fr-FR"), u.name, u.email, u.phone, u.countryName, u.countryIso, u.balance]),
      }]);
      return;
    }

    if (format === "vcf") {
      res.setHeader("Content-Type", "text/vcard; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="contacts-texerra.vcf"`
      );
      for (const u of all) {
        const baseName = u.name && String(u.name).trim() ? u.name : u.email;
        const fullName = `TEXERRA SMS - ${baseName}`;
        const [first, ...rest] = String(baseName).split(" ");
        res.write("BEGIN:VCARD\r\n");
        res.write("VERSION:3.0\r\n");
        res.write(`FN:${fullName}\r\n`);
        res.write(`N:${rest.join(" ")};${first};;;\r\n`);
        res.write(`ORG:TEXERRA SMS;\r\n`);
        if (u.phone) res.write(`TEL;TYPE=CELL:${u.phone}\r\n`);
        if (u.email) res.write(`EMAIL;TYPE=INTERNET:${u.email}\r\n`);
        res.write(`NOTE:Client Texerra SMS\r\n`);
        res.write("END:VCARD\r\n");
      }
      res.end();
      return;
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="utilisateurs-texerra.csv"`
    );
    res.write("\uFEFF");
    res.write(
      csvRow(["Inscription", "Nom", "Email", "Téléphone", "Pays", "ISO pays", "Solde (€)", "ID"]) + "\n"
    );
    for (const u of all) {
      res.write(
        csvRow([
          new Date(u.createdAt).toLocaleString("fr-FR"),
          u.name,
          u.email,
          u.phone,
          u.countryName,
          u.countryIso,
          u.balance?.toFixed(2) ?? "0.00",
          u.id,
        ]) + "\n"
      );
    }
    res.end();
  } catch (err) {
    console.error("Export users error:", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "Erreur lors de l'export. Réessayez plus tard." });
    } else res.end();
  }
});

/* ────────────────────────────────────────────────────────────────── */
/* POST /api/admin/migrate                                            */
/* ────────────────────────────────────────────────────────────────── */

router.post("/migrate", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const FETCH_LIMIT = 20000;
    const BATCH_SIZE = 400;
    let ordersScanned = 0,
      ordersMigrated = 0,
      topupsScanned = 0,
      topupsMigrated = 0;

    const ordersSnap = await firestoreDb.collection("orders").limit(FETCH_LIMIT).get();
    ordersScanned = ordersSnap.docs.length;
    for (let i = 0; i < ordersSnap.docs.length; i += BATCH_SIZE) {
      const chunk = ordersSnap.docs.slice(i, i + BATCH_SIZE);
      const batch = firestoreDb.batch();
      let n = 0;
      for (const doc of chunk) {
        const d = doc.data();
        const upd: Record<string, unknown> = {};
        if (d.priceNum == null) {
          const p = num(d.price);
          if (p != null) upd.priceNum = p;
        }
        if (d.marginNum == null) {
          const m = num(d.margin);
          if (m != null) upd.marginNum = m;
        }
        if (d.costUsdNum == null) {
          const c = num(d.costUsd);
          if (c != null) upd.costUsdNum = c;
        }
        if (Object.keys(upd).length > 0) {
          batch.update(doc.ref, upd);
          n++;
        }
      }
      if (n > 0) await batch.commit();
      ordersMigrated += n;
    }

    const topupsSnap = await firestoreDb.collection("topups").limit(FETCH_LIMIT).get();
    topupsScanned = topupsSnap.docs.length;
    for (let i = 0; i < topupsSnap.docs.length; i += BATCH_SIZE) {
      const chunk = topupsSnap.docs.slice(i, i + BATCH_SIZE);
      const batch = firestoreDb.batch();
      let n = 0;
      for (const doc of chunk) {
        const d = doc.data();
        if (d.amountEurNum == null) {
          const a = num(d.amountEur);
          if (a != null) {
            batch.update(doc.ref, { amountEurNum: a });
            n++;
          }
        }
      }
      if (n > 0) await batch.commit();
      topupsMigrated += n;
    }

    res.json({
      ok: true,
      ordersScanned,
      ordersMigrated,
      topupsScanned,
      topupsMigrated,
      message: `Scan : ${ordersScanned} commandes, ${topupsScanned} dépôts. Migré : ${ordersMigrated} commandes, ${topupsMigrated} dépôts.`,
    });
  } catch (err) {
    console.error("Migration error:", err);
    res.status(500).json({
      error: "Erreur lors de la migration",
      details: String(err),
    });
  }
});


/* ────────────────────────────────────────────────────────────────── */
/* API resellers : clés, activité, commandes et invitations            */
/* ────────────────────────────────────────────────────────────────── */

router.get("/api-resellers", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const [keysSnapshot, apiOrdersSnapshot, invitationsSnapshot] = await Promise.all([
      firestoreDb.collection("api_keys").orderBy("createdAt", "desc").limit(5000).get(),
      firestoreDb.collection("orders").where("orderSource", "==", "api").limit(MAX_FETCH).get(),
      firestoreDb.collection("api_reseller_invitations").orderBy("createdAt", "desc").limit(100).get(),
    ]);

    type KeyGroup = {
      userId: string;
      keyCount: number;
      latestKeyId: string;
      latestKeyPrefix: string;
      latestKeyCreatedAt: string | null;
      latestKeyRevokedAt: string | null;
      latestKeyLastUsedAt: string | null;
      lastApiRequestAt: string | null;
      everUsed: boolean;
    };
    const keyGroups = new Map<string, KeyGroup>();

    for (const doc of keysSnapshot.docs) {
      const data = doc.data();
      const userId = String(data.userId ?? "");
      if (!userId) continue;
      const createdAt = data.createdAt ? String(data.createdAt) : null;
      const lastUsedAt = data.lastUsedAt ? String(data.lastUsedAt) : null;
      const current = keyGroups.get(userId);
      if (!current) {
        keyGroups.set(userId, {
          userId,
          keyCount: 1,
          latestKeyId: doc.id,
          latestKeyPrefix: String(data.keyPrefix ?? ""),
          latestKeyCreatedAt: createdAt,
          latestKeyRevokedAt: data.revokedAt ? String(data.revokedAt) : null,
          latestKeyLastUsedAt: lastUsedAt,
          lastApiRequestAt: lastUsedAt,
          everUsed: Boolean(lastUsedAt),
        });
      } else {
        current.keyCount += 1;
        current.everUsed = current.everUsed || Boolean(lastUsedAt);
        if (lastUsedAt && (!current.lastApiRequestAt || lastUsedAt > current.lastApiRequestAt)) {
          current.lastApiRequestAt = lastUsedAt;
        }
      }
    }

    type ApiOrderStats = {
      total: number;
      completed: number;
      active: number;
      cancelled: number;
      failed: number;
      spentEur: number;
      completedSpendEur: number;
      activeSpendEur: number;
      lastOrderAt: string | null;
    };
    const orderStats = new Map<string, ApiOrderStats>();
    let totalApiSpent = 0;
    let totalCompletedApiSpend = 0;
    let totalActiveApiAmount = 0;
    let totalApiCompleted = 0;

    for (const doc of apiOrdersSnapshot.docs) {
      const order = doc.data();
      const userId = String(order.userId ?? "");
      if (!userId) continue;
      const stats = orderStats.get(userId) ?? {
        total: 0, completed: 0, active: 0, cancelled: 0, failed: 0, spentEur: 0, completedSpendEur: 0, activeSpendEur: 0, lastOrderAt: null,
      };
      stats.total += 1;
      const status = String(order.status ?? "").toLowerCase();
      if (status === "completed") stats.completed += 1;
      else if (status === "active" || status === "processing" || status === "pending_payment") stats.active += 1;
      else if (status === "cancelled" || status === "expired") stats.cancelled += 1;
      else if (status === "failed") stats.failed += 1;

      const price = Number.parseFloat(String(order.priceNum ?? order.price ?? 0));
      if (Number.isFinite(price) && price > 0) {
        stats.spentEur += price;
        if (status === "completed") stats.completedSpendEur += price;
        if (status === "active" || status === "processing" || status === "pending_payment") stats.activeSpendEur += price;
      }
      const createdAt = order.createdAt ? String(order.createdAt) : null;
      if (createdAt && (!stats.lastOrderAt || createdAt > stats.lastOrderAt)) stats.lastOrderAt = createdAt;
      orderStats.set(userId, stats);
    }

    const userIds = Array.from(keyGroups.keys());
    const usersById = new Map<string, Record<string, any>>();
    for (let i = 0; i < userIds.length; i += 100) {
      const chunk = userIds.slice(i, i + 100);
      const snapshots = await Promise.all(chunk.map((id) => firestoreDb.collection("users").doc(id).get()));
      for (let j = 0; j < snapshots.length; j++) {
        if (snapshots[j].exists) usersById.set(chunk[j], snapshots[j].data() ?? {});
      }
    }

    const resellers = userIds.map((userId) => {
      const key = keyGroups.get(userId)!;
      const user = usersById.get(userId) ?? {};
      const apiOrders = orderStats.get(userId) ?? {
        total: 0, completed: 0, active: 0, cancelled: 0, failed: 0, spentEur: 0, completedSpendEur: 0, activeSpendEur: 0, lastOrderAt: null,
      };
      const currentHash = String(user.apiKeyHash ?? "");
      const keyActive = Boolean(currentHash && currentHash === key.latestKeyId && !key.latestKeyRevokedAt);
      const currentKeyUsed = Boolean(keyActive && key.latestKeyLastUsedAt);
      const status = keyActive
        ? currentKeyUsed ? apiOrders.total > 0 ? "active_reseller" : "integrated_no_orders" : "generated_not_used"
        : "revoked";
      totalApiSpent += apiOrders.spentEur;
      totalCompletedApiSpend += apiOrders.completedSpendEur;
      totalActiveApiAmount += apiOrders.activeSpendEur;
      totalApiCompleted += apiOrders.completed;
      return {
        userId,
        name: String(user.name ?? ""),
        email: String(user.email ?? ""),
        phone: String(user.phone ?? ""),
        balance: Number.parseFloat(String(user.balance ?? "0")) || 0,
        keyActive,
        keyPrefix: key.latestKeyPrefix,
        keyCreatedAt: key.latestKeyCreatedAt,
        keyRevokedAt: key.latestKeyRevokedAt,
        keyCount: key.keyCount,
        hasEverUsedApi: key.everUsed,
        currentKeyUsed,
        currentKeyLastUsedAt: key.latestKeyLastUsedAt,
        lastApiRequestAt: key.latestKeyLastUsedAt,
        apiOrderCount: apiOrders.total,
        successfulApiOrders: apiOrders.completed,
        activeApiOrders: apiOrders.active,
        cancelledApiOrders: apiOrders.cancelled,
        failedApiOrders: apiOrders.failed,
        apiSpentEur: Number(apiOrders.completedSpendEur.toFixed(4)),
        apiGrossVolumeEur: Number(apiOrders.spentEur.toFixed(4)),
        activeApiAmountEur: Number(apiOrders.activeSpendEur.toFixed(4)),
        lastApiOrderAt: apiOrders.lastOrderAt,
        status,
      };
    }).sort((a, b) =>
      b.apiOrderCount - a.apiOrderCount ||
      String(b.lastApiRequestAt ?? b.keyCreatedAt ?? "").localeCompare(String(a.lastApiRequestAt ?? a.keyCreatedAt ?? ""))
    );

    const invitations = await Promise.all(invitationsSnapshot.docs.map(async (doc) => {
      const invitation = doc.data();
      const email = String(invitation.email ?? "");
      const recipientUserId = String(invitation.recipientUserId ?? "");
      let registered = false;
      let matchedData: Record<string, any> = {};

      if (recipientUserId) {
        const matchedUser = await firestoreDb.collection("users").doc(recipientUserId).get();
        registered = matchedUser.exists;
        matchedData = matchedUser.data() ?? {};
      } else if (email) {
        const existingUser = await firestoreDb.collection("users").where("email", "==", email).limit(1).get();
        const matchedUser = existingUser.docs[0];
        registered = Boolean(matchedUser);
        matchedData = matchedUser?.data() ?? {};
      }

      return {
        id: doc.id,
        email,
        name: String(invitation.name ?? matchedData.name ?? ""),
        createdAt: invitation.createdAt ?? null,
        status: String(invitation.status ?? "sent"),
        channel: String(invitation.channel ?? "email"),
        recipientUserId,
        registered,
        hasApiKey: Boolean(matchedData.apiKeyHash),
      };
    }));

    const activeKeys = resellers.filter((item) => item.keyActive).length;
    const usedKeys = resellers.filter((item) => item.currentKeyUsed).length;
    const resellersWithOrders = resellers.filter((item) => item.apiOrderCount > 0).length;

    res.json({
      ok: true,
      summary: {
        totalKeyOwners: resellers.length,
        activeKeys,
        usedKeys,
        resellersWithOrders,
        apiOrders: apiOrdersSnapshot.size,
        completedApiOrders: totalApiCompleted,
        apiSpentEur: Number(totalCompletedApiSpend.toFixed(4)),
        apiGrossVolumeEur: Number(totalApiSpent.toFixed(4)),
        activeApiAmountEur: Number(totalActiveApiAmount.toFixed(4)),
        trackedKeyRecords: keysSnapshot.size,
      },
      resellers,
      invitations,
      truncated: keysSnapshot.size >= 5000 || apiOrdersSnapshot.size >= MAX_FETCH,
    });
  } catch (error) {
    console.error("Admin API resellers list error:", error);
    res.status(500).json({ error: "Impossible de récupérer les comptes revendeurs API." });
  }
});



/* Centre des notifications : agrégats pré-calculés et journal paginé. */
router.get("/notifications/summary",requireAdmin,async(req:Request,res:Response)=>{
 try{
  const date=String(req.query.date??"");
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(new Date(date+"T12:00:00+01:00").getTime())){res.status(400).json({error:"Date invalide."});return;}
  const snap=await firestoreDb.collection("admin_notification_daily_stats").doc(date).get(),raw=snap.exists?snap.data()!:{};
  res.json({date,hasData:snap.exists,
   pushSent:Number(raw.pushSent??0),pushFailed:Number(raw.pushFailed??0),pushSentAutomatic:Number(raw.pushSentAutomatic??0),pushSentManual:Number(raw.pushSentManual??0),
   pushFailedAutomatic:Number(raw.pushFailedAutomatic??0),pushFailedManual:Number(raw.pushFailedManual??0),pushAcceptedDevices:Number(raw.pushAcceptedDevices??0),
   pushFailedDevices:Number(raw.pushFailedDevices??0),pushReceived:Number(raw.pushReceived??0),pushOpened:Number(raw.pushOpened??0),
   emailSent:Number(raw.emailSent??0),emailFailed:Number(raw.emailFailed??0),emailSentAutomatic:Number(raw.emailSentAutomatic??0),emailSentManual:Number(raw.emailSentManual??0),
   emailFailedAutomatic:Number(raw.emailFailedAutomatic??0),emailFailedManual:Number(raw.emailFailedManual??0),
   inAppSent:Number(raw.inAppSent??0),inAppFailed:Number(raw.inAppFailed??0),inAppSentAutomatic:Number(raw.inAppSentAutomatic??0),
   inAppSentManual:Number(raw.inAppSentManual??0),inAppRead:Number(raw.inAppRead??0),updatedAt:raw.updatedAt??null});
 }catch(error){console.error("Admin notification summary error:",error);res.status(500).json({error:"Impossible de récupérer les statistiques."});}
});
router.get("/notifications/logs", requireAdmin, async (req: Request, res: Response) => {
  try {
    const date = String(req.query.date ?? "");
    const channel = String(req.query.channel ?? "all");
    const source = String(req.query.source ?? "all");
    const pageSize = Math.min(Math.max(Number(req.query.limit ?? 25) || 25, 1), 50);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(date + "T12:00:00+01:00").getTime())) {
      res.status(400).json({ error: "Date invalide." });
      return;
    }
    if (!["all", "notifications", "push", "in_app", "email"].includes(channel)) {
      res.status(400).json({ error: "Canal invalide." });
      return;
    }
    if (!["all", "automatic", "manual"].includes(source)) {
      res.status(400).json({ error: "Origine invalide." });
      return;
    }

    const start = new Date(date + "T00:00:00+01:00").toISOString();
    const end = new Date(new Date(date + "T00:00:00+01:00").getTime() + 86400000).toISOString();
    const logsCollection = firestoreDb.collection("admin_contact_logs");
    let cursorDoc: FirebaseFirestore.QueryDocumentSnapshot | FirebaseFirestore.DocumentSnapshot | null = null;
    const cursorRaw = String(req.query.cursor ?? "");
    if (cursorRaw) {
      let cursor: { createdAt?: string; id?: string };
      try {
        cursor = JSON.parse(Buffer.from(cursorRaw, "base64url").toString("utf8"));
      } catch {
        res.status(400).json({ error: "Curseur invalide." });
        return;
      }
      if (!cursor.id || cursor.id.length > 180 || !cursor.createdAt) {
        res.status(400).json({ error: "Curseur incomplet." });
        return;
      }
      cursorDoc = await logsCollection.doc(cursor.id).get();
      if (!cursorDoc.exists || cursorDoc.data()?.createdAt !== cursor.createdAt) {
        res.status(400).json({ error: "Cette page d'historique n'est plus disponible. Actualisez le journal." });
        return;
      }
    }

    // On filtre le canal et l'origine après lecture d'une page datée. Cela évite
    // les index composites fragiles (canal + origine + plage de date) qui
    // provoquaient l'erreur « impossible de récupérer le journal ».
    const logs: any[] = [];
    let scanAfter = cursorDoc;
    let scannedCount = 0;
    const SCAN_PAGE_SIZE = 300;
    const MAX_SCAN_PER_REQUEST = 6000;
    let reachedEnd = false;

    while (logs.length < pageSize + 1 && scannedCount < MAX_SCAN_PER_REQUEST) {
      let query: FirebaseFirestore.Query = logsCollection
        .where("createdAt", ">=", start)
        .where("createdAt", "<", end)
        .orderBy("createdAt", "desc");
      if (scanAfter) query = query.startAfter(scanAfter);

      const page = await query.limit(SCAN_PAGE_SIZE).get();
      if (page.empty) {
        reachedEnd = true;
        break;
      }

      for (const doc of page.docs) {
        scannedCount++;
        scanAfter = doc;
        const item = doc.data();
        const itemChannel = String(item.channel ?? "unknown");
        const itemSource = String(item.source ?? "unknown");
        const channelMatches = channel === "all"
          ? ["email", "push", "in_app"].includes(itemChannel)
          : channel === "notifications"
            ? ["push", "in_app"].includes(itemChannel)
            : itemChannel === channel;
        const sourceMatches = source === "all" || itemSource === source;
        if (!channelMatches || !sourceMatches) continue;

        logs.push({
          id: doc.id,
          userId: item.userId ?? null,
          commercialId: item.commercialId ?? null,
          recipientId: item.recipientId ?? null,
          recipientType: item.recipientType ?? null,
          channel: itemChannel,
          status: item.status ?? "unknown",
          source: itemSource,
          templateId: item.templateId ?? null,
          subject: item.subject ?? "",
          message: item.message ?? "",
          recipient: item.recipient ?? "",
          recipientName: item.recipientName ?? "",
          createdAt: item.createdAt ?? null,
          notificationId: item.notificationId ?? null,
          pushSuccessCount: Number(item.pushSuccessCount ?? 0),
          pushFailureCount: Number(item.pushFailureCount ?? 0),
          pushReceivedAt: item.pushReceivedAt ?? null,
          pushOpenedAt: item.pushOpenedAt ?? null,
          inAppReadAt: item.inAppReadAt ?? null,
          resendId: item.resendId ?? null,
          deliveryReason: item.deliveryReason ?? null,
          orderId: item.orderId ?? null,
          topupId: item.topupId ?? null,
        });
        if (logs.length >= pageSize + 1) break;
      }

      if (logs.length >= pageSize + 1) break;
      if (page.docs.length < SCAN_PAGE_SIZE) {
        reachedEnd = true;
        break;
      }
    }

    const hasMore = logs.length > pageSize;
    const visibleLogs = logs.slice(0, pageSize);
    const last = visibleLogs[visibleLogs.length - 1];
    const nextCursor = hasMore && last
      ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString("base64url")
      : null;

    res.json({
      date,
      logs: visibleLogs,
      hasMore,
      nextCursor,
      pageSize,
      scannedCount,
      scanLimitReached: !reachedEnd && scannedCount >= MAX_SCAN_PER_REQUEST,
    });
  } catch (error) {
    console.error("Admin notification logs error:", error);
    res.status(500).json({
      error: "Impossible de récupérer le journal.",
      details: error instanceof Error ? error.message : String(error),
    });
  }
});


/* Comptes ayant explicitement activé les notifications push et appareils enregistrés. */
router.get("/notifications/subscribers", requireAdmin, async (req: Request, res: Response) => {
  try {
    const pageSize = Math.min(Math.max(Number(req.query.limit ?? 25) || 25, 5), 100);
    const usersRef = firestoreDb.collection("users");
    let query: FirebaseFirestore.Query = usersRef
      .where("notificationPreferences.pushEnabled", "==", true)
      .orderBy(FieldPath.documentId())
      .limit(pageSize + 1);

    const cursorRaw = String(req.query.cursor ?? "");
    if (cursorRaw) {
      let cursorId = "";
      try { cursorId = Buffer.from(cursorRaw, "base64url").toString("utf8"); }
      catch { res.status(400).json({ error: "Curseur invalide." }); return; }
      if (!cursorId || cursorId.length > 180) {
        res.status(400).json({ error: "Curseur invalide." });
        return;
      }
      const cursorDoc = await usersRef.doc(cursorId).get();
      if (cursorDoc.exists) query = query.startAfter(cursorDoc);
    }

    const [countSnap, pageSnap] = await Promise.all([
      usersRef.where("notificationPreferences.pushEnabled", "==", true).count().get(),
      query.get(),
    ]);
    const hasMore = pageSnap.docs.length > pageSize;
    const docs = pageSnap.docs.slice(0, pageSize);
    const subscribers = await Promise.all(docs.map(async (doc) => {
      const data = doc.data();
      const tokenSnap = await doc.ref.collection("pushTokens").get();
      const devices = tokenSnap.docs.filter((tokenDoc) => String(tokenDoc.data()?.token ?? "").length > 20);
      const platforms = [...new Set(devices.map((tokenDoc) => String(tokenDoc.data()?.platform ?? "web")))];
      const deviceDates = devices
        .map((tokenDoc) => getCreatedAtIso(tokenDoc.data()?.updatedAt ?? tokenDoc.data()?.createdAt))
        .filter((value) => value !== new Date(0).toISOString())
        .sort();
      return {
        id: doc.id,
        name: String(data.name ?? ""),
        email: String(data.email ?? ""),
        createdAt: data.createdAt ? getCreatedAtIso(data.createdAt) : null,
        lastDeviceAt: deviceDates[deviceDates.length - 1] ?? data.lastPushTokenAt ?? null,
        devicesCount: devices.length,
        platforms,
        canReceive: devices.length > 0,
      };
    }));
    const last = docs[docs.length - 1];
    const nextCursor = hasMore && last
      ? Buffer.from(last.id, "utf8").toString("base64url")
      : null;
    res.json({
      totalEnabled: countSnap.data().count,
      subscribers,
      hasMore,
      nextCursor,
      pageSize,
    });
  } catch (error) {
    console.error("Admin notification subscribers error:", error);
    res.status(500).json({ error: "Impossible de récupérer les abonnés aux notifications push." });
  }
});


/* ────────────────────────────────────────────────────────────────── */
/* Disponibilité et maintenance des moyens de paiement               */
/* ────────────────────────────────────────────────────────────────── */

const ADMIN_PAYMENT_METHODS = {
  payment_mobile_money: {
    label: "Mobile Money — AccountPe",
    description: "Orange Money, MTN, Airtel et autres opérateurs via AccountPe.",
    message: "Le paiement Mobile Money est temporairement indisponible.",
  },
  payment_card: {
    label: "Carte bancaire / PayPal — NelsiusPay",
    description: "Paiements Visa, Mastercard et PayPal.",
    message: "Le paiement par carte bancaire et PayPal est temporairement indisponible.",
  },
  payment_ashtech: {
    label: "AshTech Pay",
    description: "Pays et moyens de paiement chargés depuis le catalogue du fournisseur.",
    message: "Le paiement Afrique et cryptomonnaie est temporairement indisponible.",
  },
} as const;


function normalizeAdminPaymentMethods(raw: any = {}) {
  const source = raw.items && typeof raw.items === "object" ? raw.items : {};
  const items: Record<string, any> = {};
  for (const [key, definition] of Object.entries(ADMIN_PAYMENT_METHODS)) {
    const saved = source[key] && typeof source[key] === "object" ? source[key] : {};
    const customMessage = typeof saved.message === "string" ? saved.message.trim().slice(0, 250) : "";
    items[key] = {
      key,
      label: definition.label,
      description: definition.description,
      enabled: saved.enabled !== false,
      message: customMessage || definition.message,
    };
  }
  return items;
}

router.get("/payment-availability", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const ref = firestoreDb.collection("platformSettings").doc("paymentMethods");
    const snap = await ref.get();
    const providers = await getPaymentProviderCatalogsForAdmin();
    res.json({ items: normalizeAdminPaymentMethods(snap.exists ? snap.data() : {}), providers });
  } catch (error) {
    console.error("Admin payment availability read error:", error);
    res.status(500).json({ error: "Impossible de charger les paramètres des moyens de paiement." });
  }
});

type PaymentAvailabilityNoticeItem = { label: string; enabled: boolean; countryCode?: string; methodKey?: string };

function buildPaymentAvailabilityMessage(items: PaymentAvailabilityNoticeItem[]): string {
  const affected = items.map(item =>
    String(item.label || "").trim() + " : " + (item.enabled ? "désormais disponible" : "temporairement indisponible")
  ).filter(Boolean).join(" ; ");
  return [
    "Nous vous informons qu'une mise à jour vient d'être effectuée sur les moyens de paiement Texerra suivants : " + affected + ".",
    "Seuls les moyens de paiement et les pays indiqués dans cette notification sont concernés. Les autres options présentées comme disponibles sur la page Recharger votre solde restent utilisables.",
    "Les soldes déjà crédités et les recharges déjà confirmées ne sont pas affectés.",
    "Si votre compte bancaire ou votre portefeuille mobile a été débité sans que votre solde Texerra soit crédité, évitez de relancer immédiatement une deuxième opération. Contactez notre assistance en transmettant la référence de paiement et, si possible, le reçu de transaction.",
    "Assistance : support@texerra.site · WhatsApp : +1 (242) 454-2961."
  ].join(" ");
}

const PAYMENT_PROVIDER_KEYS: Record<string, string> = {
  payment_mobile_money: "accountpe",
  payment_card: "nelsiuspay",
  payment_ashtech: "ashtechpay",
};
const PAYMENT_EMAIL_ACTIVE_DAYS = 90;
const PAYMENT_EMAIL_BATCH_SIZE = 30;
const VALID_PAYMENT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function paymentTimestampMillis(value: any): number {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value && typeof value.toDate === "function") return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

async function findActivePaymentAvailabilityRecipients(args: {
  providerKey: string;
  countryCodes: string[];
  methodKeys: string[];
  excludeUserIds: string[];
}) {
  const provider = PAYMENT_PROVIDER_KEYS[args.providerKey];
  if (!provider) throw new Error("Partenaire de paiement inconnu.");
  const countryCodes = new Set(args.countryCodes.map(value => value.toUpperCase()));
  const methodKeys = new Set(args.methodKeys.map(value => value.toLowerCase()));
  const cutoffMs = Date.now() - PAYMENT_EMAIL_ACTIVE_DAYS * 86400000;
  const excluded = new Set(args.excludeUserIds);
  const topupSnapshot = await firestoreDb.collection("topups").orderBy("createdAt", "desc").limit(2500).get();
  const activity = new Map<string, { count: number; latestAt: string; countrylessCount: number }>();

  for (const doc of topupSnapshot.docs) {
    const data = doc.data();
    const createdAtMs = paymentTimestampMillis(data.createdAt);
    if (!createdAtMs || createdAtMs < cutoffMs) continue;
    if (String(data.provider ?? data.paymentProvider ?? "").trim().toLowerCase() !== provider) continue;
    if (methodKeys.size) {
      const values = [data.operator, data.method, data.brand].map(value => String(value ?? "").trim().toLowerCase());
      if (![...methodKeys].some(key => values.includes(key))) continue;
    }
    const userId = String(data.userId ?? "").trim();
    if (!userId || excluded.has(userId)) continue;
    const countryCode = String(data.countryIso ?? data.country_code ?? "").trim().toUpperCase();
    if (countryCodes.size && countryCode && !countryCodes.has(countryCode)) continue;
    const current = activity.get(userId) ?? { count: 0, latestAt: "", countrylessCount: 0 };
    current.count += 1;
    if (!countryCode) current.countrylessCount += 1;
    const createdAt = new Date(createdAtMs).toISOString();
    if (createdAt > current.latestAt) current.latestAt = createdAt;
    activity.set(userId, current);
  }

  const ranked = [...activity.entries()].sort((a, b) =>
    b[1].count - a[1].count || b[1].latestAt.localeCompare(a[1].latestAt)
  );
  const recipients: Array<{
    userId: string; name: string; email: string; lastSignInAt: string;
    activityCount: number; lastPaymentAt: string;
  }> = [];
  let hasMore = false;
  const dateKey = notificationDateKey();

  for (let offset = 0; offset < ranked.length; offset += 100) {
    const chunk = ranked.slice(offset, offset + 100);
    const profiles = await firestoreDb.getAll(...chunk.map(([userId]) => firestoreDb.collection("users").doc(userId)));
    const authResult = await getAdminAuth().getUsers(chunk.map(([userId]) => ({ uid: userId })));
    const authByUid = new Map(authResult.users.map(user => [user.uid, user]));

    for (let index = 0; index < chunk.length; index += 1) {
      const [userId, stats] = chunk[index];
      const profileSnapshot = profiles[index];
      const authUser = authByUid.get(userId);
      if (!profileSnapshot.exists || !authUser || authUser.disabled) continue;
      const profile = profileSnapshot.data() || {};
      const email = String(authUser.email || profile.email || "").trim();
      if (!VALID_PAYMENT_EMAIL.test(email) || String(profile.notificationEmailLastSentDate || "") === dateKey) continue;
      const lastSignInMs = Date.parse(String(authUser.metadata.lastSignInTime || ""));
      if (!Number.isFinite(lastSignInMs) || lastSignInMs < cutoffMs) continue;

      if (countryCodes.size && stats.countrylessCount > 0 && stats.count === stats.countrylessCount) {
        const profileCountry = String(profile.countryIso ?? "").trim().toUpperCase();
        if (!profileCountry || !countryCodes.has(profileCountry)) continue;
      }
      recipients.push({
        userId,
        name: String(profile.name ?? authUser.displayName ?? "").trim().slice(0, 100),
        email,
        lastSignInAt: new Date(lastSignInMs).toISOString(),
        activityCount: stats.count,
        lastPaymentAt: stats.latestAt,
      });
      if (recipients.length >= PAYMENT_EMAIL_BATCH_SIZE + 1) {
        hasMore = true;
        break;
      }
    }
    if (hasMore) break;
  }
  return { recipients: recipients.slice(0, PAYMENT_EMAIL_BATCH_SIZE), hasMore, activeDays: PAYMENT_EMAIL_ACTIVE_DAYS };
}

router.post("/payment-availability/preview", requireAdmin, async (req: Request, res: Response) => {
  try {
    const providerKey = String(req.body?.providerKey ?? "");
    if (!Object.prototype.hasOwnProperty.call(PAYMENT_PROVIDER_KEYS, providerKey)) {
      res.status(400).json({ error: "Partenaire de paiement inconnu." });
      return;
    }
    const rawItems = Array.isArray(req.body?.affectedItems) ? req.body.affectedItems : [];
    const affectedItems: PaymentAvailabilityNoticeItem[] = rawItems.map((entry: any) => ({
      label: String(entry?.label ?? "").trim().slice(0, 180),
      enabled: entry?.enabled === true,
      ...( /^[A-Z]{2}$/.test(String(entry?.countryCode ?? "").toUpperCase()) ? { countryCode: String(entry.countryCode).toUpperCase() } : {}),
      ...( /^[a-z0-9_-]{1,80}$/i.test(String(entry?.methodKey ?? "")) ? { methodKey: String(entry.methodKey).toLowerCase() } : {}),
    })).filter((entry: PaymentAvailabilityNoticeItem) => entry.label);
    if (!affectedItems.length || rawItems.length > 200) {
      res.status(400).json({ error: "Aucun changement de disponibilité valide à notifier." });
      return;
    }
    const rawCountryCodes: unknown[] = Array.isArray(req.body?.countryCodes) ? req.body.countryCodes : [];
    const countryCodes: string[] = [...new Set<string>([
      ...rawCountryCodes,
      ...affectedItems.map(item => item.countryCode || ""),
    ].map(value => String(value ?? "").trim().toUpperCase()).filter(value => /^[A-Z]{2}$/.test(value)))];
    const hasCountryWideChange = affectedItems.some(item => Boolean(item.countryCode) && !item.methodKey);
    const rawMethodKeys: unknown[] = Array.isArray(req.body?.methodKeys) ? req.body.methodKeys : [];
    const methodKeys: string[] = hasCountryWideChange ? [] : [...new Set<string>([
      ...rawMethodKeys,
      ...affectedItems.map(item => item.methodKey || ""),
    ].map(value => String(value ?? "").trim().toLowerCase()).filter(value => Boolean(value)))];
    const rawExcludeUserIds: unknown[] = Array.isArray(req.body?.excludeUserIds) ? req.body.excludeUserIds : [];
    const excludeUserIds: string[] = [...new Set<string>(
      rawExcludeUserIds.map(value => String(value ?? "").trim()).filter(value => Boolean(value))
    )].slice(0, 1000);

    const result = await findActivePaymentAvailabilityRecipients({ providerKey, countryCodes, methodKeys, excludeUserIds });
    const dateKey = notificationDateKey();
    const quotaSnap = await firestoreDb.collection("notification_mail_quotas").doc(dateKey).get();
    const quota = quotaSnap.data() || {};
    const remainingQuota = Math.max(0, Math.min(
      DAILY_NOTIFICATION_EMAIL_LIMIT - Number(quota.usedCount ?? 0),
      DAILY_CAMPAIGN_EMAIL_LIMIT - Number(quota.campaignUsedCount ?? 0),
      DAILY_PAYMENT_AVAILABILITY_EMAIL_LIMIT,
    ));
    const previewRef = firestoreDb.collection("payment_availability_previews").doc();
    const title = "Mise à jour des moyens de paiement — Texerra";
    const message = buildPaymentAvailabilityMessage(affectedItems);
    const createdAt = new Date().toISOString();
    await previewRef.set({
      status: "prepared", providerKey, countryCodes, methodKeys, affectedItems,
      recipients: result.recipients, hasMore: result.hasMore, title, message,
      adminUid: String((req as any).userId ?? ""), createdAt,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    });
    res.json({
      previewId: previewRef.id, recipients: result.recipients, hasMore: result.hasMore,
      activeDays: result.activeDays, batchSize: PAYMENT_EMAIL_BATCH_SIZE,
      remainingDailyQuota: remainingQuota, title, message,
    });
  } catch (error) {
    console.error("Admin payment availability preview error:", error);
    res.status(500).json({ error: "Impossible de préparer la liste des destinataires actifs." });
  }
});

router.post("/payment-availability/campaign", requireAdmin, async (req: Request, res: Response) => {
  try {
    const previewId = String(req.body?.previewId ?? "").trim();
    const selectedUserIds = Array.isArray(req.body?.selectedUserIds)
      ? [...new Set(req.body.selectedUserIds.map((value: unknown) => String(value ?? "").trim()).filter(Boolean))]
      : [];
    if (!/^[A-Za-z0-9_-]{1,150}$/.test(previewId) || !selectedUserIds.length || selectedUserIds.length > PAYMENT_EMAIL_BATCH_SIZE) {
      res.status(400).json({ error: "Sélection invalide. Un lot contient au maximum 30 utilisateurs." });
      return;
    }
    const previewRef = firestoreDb.collection("payment_availability_previews").doc(previewId);
    const campaignRef = firestoreDb.collection("notification_jobs").doc();
    const now = new Date().toISOString();
    let queuedCount = 0;
    await firestoreDb.runTransaction(async transaction => {
      const previewSnapshot = await transaction.get(previewRef);
      if (!previewSnapshot.exists) throw new Error("Cet aperçu n'existe plus. Préparez une nouvelle liste.");
      const preview = previewSnapshot.data() || {};
      if (preview.status !== "prepared") throw new Error("Cet aperçu a déjà été utilisé.");
      if (Date.parse(String(preview.expiresAt ?? "")) <= Date.now()) throw new Error("Cet aperçu a expiré. Préparez une nouvelle liste.");
      if (String(preview.adminUid ?? "") !== String((req as any).userId ?? "")) {
        throw new Error("Cet aperçu appartient à une autre session administrateur.");
      }
      const previewRecipients = Array.isArray(preview.recipients) ? preview.recipients : [];
      const allowedIds = new Set(previewRecipients.map((entry: any) => String(entry?.userId ?? "")));
      if (selectedUserIds.some((id: string) => !allowedIds.has(id))) {
        throw new Error("La sélection contient un utilisateur absent de l'aperçu confirmé.");
      }
      const approvedRecipientDetails = previewRecipients
        .filter((entry: any) => selectedUserIds.includes(String(entry?.userId ?? "")))
        .map((entry: any) => ({
          userId: String(entry.userId),
          email: String(entry.email ?? "").trim(),
          name: String(entry.name ?? "").trim().slice(0, 100),
        }));
      if (approvedRecipientDetails.length !== selectedUserIds.length || approvedRecipientDetails.some((entry: any) => !VALID_PAYMENT_EMAIL.test(entry.email))) {
        throw new Error("La liste des destinataires confirmés est incomplète ou invalide.");
      }
      transaction.create(campaignRef, {
        type: "payment_availability", status: "pending",
        providerKey: String(preview.providerKey ?? ""),
        countryCodes: Array.isArray(preview.countryCodes) ? preview.countryCodes : [],
        methodKeys: Array.isArray(preview.methodKeys) ? preview.methodKeys : [],
        affectedItems: Array.isArray(preview.affectedItems) ? preview.affectedItems : [],
        title: String(preview.title ?? "Mise à jour des moyens de paiement — Texerra"),
        message: String(preview.message ?? ""),
        targetUserIds: selectedUserIds, emailCandidates: selectedUserIds,
        emailRecipientDetails: approvedRecipientDetails,
        emailCursor: 0, emailReservedCount: 0, emailCompleted: false,
        emailOnly: true, pushCompleted: true, pushCursor: selectedUserIds.length,
        adminConfirmed: true, adminConfirmedBy: String((req as any).userId ?? ""),
        adminConfirmedAt: now, batchSize: selectedUserIds.length,
        candidatesCount: selectedUserIds.length, createdAt: now,
      });
      transaction.update(previewRef, { status: "queued", selectedUserIds, campaignId: campaignRef.id, queuedAt: now });
      queuedCount = selectedUserIds.length;
    });
    res.json({ ok: true, campaignId: campaignRef.id, queuedCount, message: "Le lot d'e-mails a été mis en file d'envoi." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Impossible de mettre les e-mails en file d'envoi.";
    console.error("Admin payment availability campaign queue error:", error);
    res.status(400).json({ error: message });
  }
});

router.put("/payment-availability", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (req.body?.providerKey !== undefined) {
      const providerKey = String(req.body.providerKey || "") as keyof typeof ADMIN_PAYMENT_METHODS;
      const enabled = req.body.enabled;
      const onlySelected = req.body?.onlySelected === true;
      const restoreAll = req.body?.countryScopeMode === "all";
      const countryCodesRaw = Array.isArray(req.body.countryCodes) ? req.body.countryCodes : [req.body.countryCode];
      const countryCodes = [...new Set((countryCodesRaw as unknown[])
        .map(value => String(value || "").trim().toUpperCase())
        .filter(code => Boolean(code)))];
      const incomingMethods = req.body.methods;

      if (!Object.prototype.hasOwnProperty.call(ADMIN_PAYMENT_METHODS, providerKey)) {
        res.status(400).json({ error: "Partenaire de paiement inconnu." });
        return;
      }
      if (restoreAll) {
        if (onlySelected || incomingMethods !== undefined || countryCodes.length) {
          res.status(400).json({ error: "La demande de rétablissement de tous les pays est invalide." });
          return;
        }
      } else if (
        typeof enabled !== "boolean" || !countryCodes.length || countryCodes.length > 200 ||
        countryCodes.some(code => !/^[A-Z]{2}$/.test(code))
      ) {
        res.status(400).json({ error: "Sélection de pays ou statut de disponibilité invalide." });
        return;
      }
      if (incomingMethods !== undefined &&
          (onlySelected || countryCodes.length !== 1 || !incomingMethods || typeof incomingMethods !== "object" || Array.isArray(incomingMethods))) {
        res.status(400).json({ error: "Les moyens individuels doivent être enregistrés pour un seul pays." });
        return;
      }

      const catalogs = await getPaymentProviderCatalogsForAdmin();
      const provider = catalogs.find(item => item.key === providerKey);
      const selectedCountries = restoreAll ? [] : countryCodes.map(code => provider?.countries.find(item => item.code === code));
      if (!provider || (!restoreAll && selectedCountries.some(country => !country))) {
        res.status(400).json({ error: "Un ou plusieurs pays ne figurent pas dans le catalogue actuel du partenaire." });
        return;
      }

      const methods: Record<string, boolean> = {};
      if (incomingMethods !== undefined) {
        const country = selectedCountries[0]!;
        const allowedMethods = new Set(country.methods.map(item => item.key));
        for (const [methodKey, methodEnabled] of Object.entries(incomingMethods)) {
          if (!allowedMethods.has(methodKey) || typeof methodEnabled !== "boolean") {
            res.status(400).json({ error: "Un moyen de paiement transmis est invalide." });
            return;
          }
          methods[methodKey] = methodEnabled;
        }
      }

      const settingsRef = firestoreDb.collection("platformSettings").doc("paymentMethods");
      await firestoreDb.runTransaction(async transaction => {
        const snapshot = await transaction.get(settingsRef);
        const current = snapshot.exists ? (snapshot.data() || {}) : {};
        const allCountries = current.countries && typeof current.countries === "object" ? current.countries : {};
        const providerCountries = allCountries[providerKey] && typeof allCountries[providerKey] === "object"
          ? allCountries[providerKey]
          : {};
        const nextProviderCountries: Record<string, any> = { ...providerCountries };
        const allScopes = current.countryScopes && typeof current.countryScopes === "object" ? current.countryScopes : {};
        const previousScope = allScopes[providerKey] && typeof allScopes[providerKey] === "object" ? allScopes[providerKey] : {};
        const previousMode = previousScope.mode === "selected" ? "selected" : "all";
        const previousAllowed = new Set<string>(
          (Array.isArray(previousScope.allowedCountryCodes) ? previousScope.allowedCountryCodes : [])
            .map(value => String(value).trim().toUpperCase())
        );
        let nextScope: Record<string, any> = { ...previousScope };

        if (onlySelected) {
          nextScope = { mode: "selected", allowedCountryCodes: countryCodes };
        } else if (restoreAll) {
          // Seule la limite par liste blanche est retirée ; les blocages manuels restent appliqués.
          nextScope = { mode: "all", allowedCountryCodes: [] };
        } else {
          const nextAllowed = new Set(previousAllowed);
          for (const code of countryCodes) {
            const currentCountry = nextProviderCountries[code] && typeof nextProviderCountries[code] === "object"
              ? nextProviderCountries[code]
              : {};
            if (previousMode === "selected") {
              if (enabled) nextAllowed.add(code);
              else nextAllowed.delete(code);
            } else {
              nextProviderCountries[code] = { ...currentCountry, enabled };
            }
            if (code === countryCodes[0] && incomingMethods !== undefined) {
              nextProviderCountries[code] = {
                ...(nextProviderCountries[code] || currentCountry),
                methods: { ...(currentCountry.methods || {}), ...methods },
              };
            }
          }
          if (previousMode === "selected") nextScope = { mode: "selected", allowedCountryCodes: [...nextAllowed] };
        }

        transaction.set(settingsRef, {
          countries: { ...allCountries, [providerKey]: nextProviderCountries },
          countryScopes: { ...allScopes, [providerKey]: nextScope },
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      });

      const saved = await settingsRef.get();
      const savedData = saved.data() || {};
      res.json({
        ok: true,
        items: normalizeAdminPaymentMethods(savedData),
        providers: await getPaymentProviderCatalogsForAdmin(),
        campaignQueued: false,
      });
      return;
    }

    const key = String(req.body?.key || "");
    if (!Object.prototype.hasOwnProperty.call(ADMIN_PAYMENT_METHODS, key)) {
      res.status(400).json({ error: "Moyen de paiement inconnu." });
      return;
    }
    if (typeof req.body?.enabled !== "boolean") {
      res.status(400).json({ error: "Le statut disponible/maintenance est obligatoire." });
      return;
    }
    const message = typeof req.body?.message === "string" ? req.body.message.trim().slice(0, 250) : "";
    const settingsRef = firestoreDb.collection("platformSettings").doc("paymentMethods");
    await firestoreDb.runTransaction(async transaction => {
      transaction.set(settingsRef, {
        items: { [key]: { enabled: req.body.enabled, message } },
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });

    const snap = await settingsRef.get();
    res.json({
      ok: true,
      items: normalizeAdminPaymentMethods(snap.data()),
      providers: await getPaymentProviderCatalogsForAdmin(),
      campaignQueued: false,
    });
  } catch (error) {
    console.error("Admin payment availability save error:", error);
    res.status(500).json({ error: "Impossible d'enregistrer ce moyen de paiement." });
  }
});
export default router;