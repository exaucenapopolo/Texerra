import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getProviderBackedServiceCatalog } from "../lib/provider-service-catalog.js";
import { countryIdFromCode } from "../lib/priceCache.js";
import { GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Méthode non autorisée." });

  let countryId: number | undefined;
  const rawCountry = req.query.countryCode;
  if (typeof rawCountry === "string" && rawCountry.trim()) {
    countryId = countryIdFromCode(rawCountry.trim());
    if (countryId === null || !GRIZZLY_COUNTRIES[countryId]) {
      return res.status(400).json({ error: "Code pays invalide." });
    }
  }

  try {
    const services = await getProviderBackedServiceCatalog(countryId);
    return res.status(200).json(services);
  } catch (error) {
    console.error("[services] catalogue indisponible:", error);
    return res.status(503).json({ error: "Le catalogue est temporairement indisponible. Réessayez dans quelques instants." });
  }
}
