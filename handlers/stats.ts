import type { VercelRequest, VercelResponse } from "@vercel/node";
import { firestoreDb } from "../lib/firebase-admin.js";
import { getCachedPrices } from "../lib/priceCache.js";
import { GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";

function timestamp(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === "object" && "toDate" in value && typeof (value as any).toDate === "function") {
    return (value as any).toDate().getTime();
  }
  return 0;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Méthode non autorisée." });

  try {
    const [ordersSnapshot, prices] = await Promise.all([
      firestoreDb.collection("orders").get(),
      getCachedPrices(),
    ]);
    const completed = ordersSnapshot.docs.map((doc) => doc.data()).filter((order) => order.status === "completed");
    const durations = completed.map((order) => {
      const start = timestamp(order.createdAt);
      const end = timestamp(order.smsReceivedAt);
      return start > 0 && end >= start && end - start <= 20 * 60_000 ? (end - start) / 1000 : null;
    }).filter((item): item is number => item !== null);

    const countries = new Set<string>();
    const services = new Set<string>();
    for (const [countryId, countryPrices] of Object.entries(prices)) {
      const country = GRIZZLY_COUNTRIES[Number(countryId)];
      if (!country) continue;
      for (const [code, entry] of Object.entries(countryPrices)) {
        if (Number(entry?.count ?? 0) <= 0) continue;
        countries.add(country.iso);
        services.add(code);
      }
    }

    return res.status(200).json({
      totalOrders: completed.length,
      totalCountries: countries.size,
      totalServices: services.size,
      averageDeliverySeconds: durations.length
        ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length)
        : null,
      measuredDeliveries: durations.length,
      measuredAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[stats] lecture des indicateurs réels impossible:", error);
    return res.status(503).json({ error: "Les statistiques sont temporairement indisponibles." });
  }
}
