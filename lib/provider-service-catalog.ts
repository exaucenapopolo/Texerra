import { getCachedPrices, computeSellingPrice } from "./priceCache.js";
import { getServiceList, GRIZZLY_COUNTRIES } from "./grizzlysms.js";
import { SERVICE_REGISTRY, resolveServiceMeta, type ServiceMeta } from "./serviceRegistry.js";

export interface ProviderBackedService extends Omit<ServiceMeta, "provider"> {
  code: string;
  name: string;
  icon: string | null;
  verified: boolean;
  popular: boolean;
  priceFrom: number | null;
  available: boolean;
  stock: number;
}

/** Construit le catalogue à partir des noms officiels, sans exposer les codes internes. */
export async function getProviderBackedServiceCatalog(countryId?: number): Promise<ProviderBackedService[]> {
  const [prices, providerServices] = await Promise.all([
    getCachedPrices(),
    getServiceList().catch((error) => {
      console.error("[service-catalog] provider service list unavailable:", error);
      return [];
    }),
  ]);

  const providerNames = new Map<string, string>();
  const codes = new Set<string>();
  for (const item of providerServices) {
    providerNames.set(String(item.code), String(item.name));
    codes.add(String(item.code));
  }
  for (const code of Object.keys(SERVICE_REGISTRY)) codes.add(code);
  for (const countryData of Object.values(prices)) {
    for (const code of Object.keys(countryData)) codes.add(code);
  }

  const countryIds = countryId !== undefined
    ? [countryId]
    : Object.keys(prices).map(Number).filter((id) => Boolean(GRIZZLY_COUNTRIES[id]));

  const result: ProviderBackedService[] = [];
  for (const code of codes) {
    const officialName = providerNames.get(code) ?? SERVICE_REGISTRY[code]?.officialName ?? "";
    const meta = resolveServiceMeta(code, officialName);
    if (!meta || !meta.enabled) continue;

    let available = false;
    let stock = 0;
    let priceFrom: number | null = null;
    for (const id of countryIds) {
      const entry = prices[String(id)]?.[code];
      if (!entry || Number(entry.count) <= 0) continue;
      available = true;
      stock += Number(entry.count);
      const price = computeSellingPrice(Number(entry.cost));
      if (Number.isFinite(price) && (priceFrom === null || price < priceFrom)) priceFrom = price;
    }

    const { provider: _provider, ...publicMeta } = meta;
    result.push({
      ...publicMeta,
      code,
      name: meta.displayName,
      icon: meta.iconKey,
      verified: providerNames.has(code),
      popular: meta.popularRank !== null,
      priceFrom,
      available,
      stock,
    });
  }

  return result.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    const rankA = a.popularRank ?? Number.MAX_SAFE_INTEGER;
    const rankB = b.popularRank ?? Number.MAX_SAFE_INTEGER;
    return rankA - rankB || a.name.localeCompare(b.name, "fr");
  });
}

export async function getProviderServiceMetadata(): Promise<ServiceMeta[]> {
  const services = await getServiceList();
  return services
    .map((item) => resolveServiceMeta(item.code, item.name))
    .filter((item): item is ServiceMeta => Boolean(item));
}
