import { Router, type Request, type Response } from "express";
import { getCachedPrices } from "../lib/priceCache.js";
import { getServiceList, GRIZZLY_COUNTRIES } from "../lib/grizzlysms.js";

const router = Router();
let cached: { at: number; payload: any } | null = null;
const TTL = 60_000;

router.get("/", async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
  if (cached && Date.now() - cached.at < TTL) { res.json(cached.payload); return; }
  const checkedAt = new Date().toISOString();
  try {
    const [prices, services] = await Promise.all([getCachedPrices(), getServiceList()]);
    const activeCountries = new Set<string>();
    const activeServices = new Set<string>();
    let availableNumbers = 0;
    for (const [countryId, servicePrices] of Object.entries(prices)) {
      const country = GRIZZLY_COUNTRIES[Number(countryId)];
      if (!country) continue;
      for (const [code, stock] of Object.entries(servicePrices)) {
        const count = Math.max(0, Number(stock?.count ?? 0));
        if (count <= 0) continue;
        activeCountries.add(country.iso);
        activeServices.add(code);
        availableNumbers += count;
      }
    }
    const payload = {
      overall: "operational",
      checkedAt,
      components: [
        { id: "api", label: "API Texerra", status: "operational", detail: "Les routes publiques répondent correctement." },
        { id: "catalogue", label: "Catalogue des services", status: services.length > 0 ? "operational" : "degraded", detail: services.length > 0 ? services.length + " services synchronisés." : "Catalogue accessible avec un ensemble limité de données." },
        { id: "stock", label: "Disponibilité des numéros", status: availableNumbers > 0 ? "operational" : "degraded", detail: availableNumbers > 0 ? availableNumbers.toLocaleString("fr-FR") + " numéros disponibles dans " + activeCountries.size + " pays." : "Aucun stock disponible au moment de cette vérification." },
      ],
      metrics: { services: activeServices.size, countries: activeCountries.size, availableNumbers },
    };
    if (payload.components.some((component) => component.status === "degraded")) payload.overall = "degraded";
    cached = { at: Date.now(), payload };
    res.json(payload);
  } catch (error) {
    console.error("[status] health check failed:", error);
    const payload = {
      overall: "degraded",
      checkedAt,
      components: [
        { id: "api", label: "API Texerra", status: "operational", detail: "Le point de contrôle est accessible." },
        { id: "catalogue", label: "Catalogue et stocks", status: "unavailable", detail: "Les informations de disponibilité n’ont pas pu être récupérées." },
      ],
      metrics: null,
    };
    cached = { at: Date.now(), payload };
    res.status(200).json(payload);
  }
});

export default router;
