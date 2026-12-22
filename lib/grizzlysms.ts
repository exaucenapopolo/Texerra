const BASE = "https://api.grizzlysms.com/stubs/handler_api.php";

function key(): string {
  const k = process.env.GRIZZLYSMS_API_KEY;
  if (!k) throw new Error("GRIZZLYSMS_API_KEY is not set");
  return k;
}

async function call(params: Record<string, string | number>): Promise<string> {
  const qs = new URLSearchParams({ api_key: key(), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const res = await fetch(`${BASE}?${qs}`);
  if (!res.ok) throw new Error(`GrizzlySMS HTTP ${res.status}`);
  return res.text();
}

async function callJson<T>(params: Record<string, string | number>): Promise<T> {
  const qs = new URLSearchParams({ api_key: key(), ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const res = await fetch(`${BASE}?${qs}`);
  if (!res.ok) throw new Error(`GrizzlySMS HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

// ─── Country mapping ──────────────────────────────────────────────────────────

export interface GrizzlyCountry {
  id: number;
  eng: string;
  iso: string;
  visible: number;
}

// grizzlysms numeric ID → ISO code + French name
export const GRIZZLY_COUNTRIES: Record<number, { iso: string; fr: string }> = {
  // Africa
  8:   { iso: "KE", fr: "Kenya" },
  9:   { iso: "TZ", fr: "Tanzanie" },
  18:  { iso: "CD", fr: "RD Congo" },
  19:  { iso: "NG", fr: "Nigeria" },
  21:  { iso: "EG", fr: "Égypte" },
  27:  { iso: "CI", fr: "Côte d'Ivoire" },
  28:  { iso: "GM", fr: "Gambie" },
  31:  { iso: "ZA", fr: "Afrique du Sud" },
  37:  { iso: "MA", fr: "Maroc" },
  38:  { iso: "GH", fr: "Ghana" },
  41:  { iso: "CM", fr: "Cameroun" },
  58:  { iso: "DZ", fr: "Algérie" },
  61:  { iso: "SN", fr: "Sénégal" },
  68:  { iso: "GN", fr: "Guinée" },
  69:  { iso: "ML", fr: "Mali" },
  71:  { iso: "ET", fr: "Éthiopie" },
  75:  { iso: "UG", fr: "Ouganda" },
  76:  { iso: "AO", fr: "Angola" },
  80:  { iso: "MZ", fr: "Mozambique" },
  89:  { iso: "TN", fr: "Tunisie" },
  96:  { iso: "ZW", fr: "Zimbabwe" },
  99:  { iso: "TG", fr: "Togo" },
  114: { iso: "MR", fr: "Mauritanie" },
  115: { iso: "SL", fr: "Sierra Leone" },
  119: { iso: "BI", fr: "Burundi" },
  120: { iso: "BJ", fr: "Bénin" },
  125: { iso: "CF", fr: "Centrafrique" },
  130: { iso: "GW", fr: "Guinée-Bissau" },
  136: { iso: "LS", fr: "Lesotho" },
  137: { iso: "MW", fr: "Malawi" },
  138: { iso: "NA", fr: "Namibie" },
  139: { iso: "NE", fr: "Niger" },
  140: { iso: "RW", fr: "Rwanda" },
  142: { iso: "SR", fr: "Suriname" },
  147: { iso: "ZM", fr: "Zambie" },
  149: { iso: "SO", fr: "Somalie" },
  150: { iso: "CG", fr: "Congo" },
  152: { iso: "BF", fr: "Burkina Faso" },
  154: { iso: "GA", fr: "Gabon" },
  157: { iso: "MU", fr: "Maurice" },
  167: { iso: "GQ", fr: "Guinée Équatoriale" },
  168: { iso: "DJ", fr: "Djibouti" },
  176: { iso: "ER", fr: "Érythrée" },
  177: { iso: "SS", fr: "Soudan du Sud" },
  184: { iso: "SC", fr: "Seychelles" },
  186: { iso: "CV", fr: "Cap-Vert" },
  // Europe
  1:   { iso: "UA", fr: "Ukraine" },
  15:  { iso: "PL", fr: "Pologne" },
  23:  { iso: "IE", fr: "Irlande" },
  29:  { iso: "RS", fr: "Serbie" },
  32:  { iso: "RO", fr: "Roumanie" },
  34:  { iso: "EE", fr: "Estonie" },
  43:  { iso: "DE", fr: "Allemagne" },
  44:  { iso: "LT", fr: "Lituanie" },
  45:  { iso: "HR", fr: "Croatie" },
  46:  { iso: "SE", fr: "Suède" },
  48:  { iso: "NL", fr: "Pays-Bas" },
  49:  { iso: "LV", fr: "Lettonie" },
  50:  { iso: "AT", fr: "Autriche" },
  51:  { iso: "BY", fr: "Biélorussie" },
  56:  { iso: "ES", fr: "Espagne" },
  59:  { iso: "SI", fr: "Slovénie" },
  63:  { iso: "CZ", fr: "Tchéquie" },
  77:  { iso: "CY", fr: "Chypre" },
  78:  { iso: "FR", fr: "France" },
  82:  { iso: "BE", fr: "Belgique" },
  83:  { iso: "BG", fr: "Bulgarie" },
  84:  { iso: "HU", fr: "Hongrie" },
  85:  { iso: "MD", fr: "Moldavie" },
  86:  { iso: "IT", fr: "Italie" },
  117: { iso: "PT", fr: "Portugal" },
  128: { iso: "GE", fr: "Géorgie" },
  141: { iso: "SK", fr: "Slovaquie" },
  165: { iso: "LU", fr: "Luxembourg" },
  173: { iso: "CH", fr: "Suisse" },
  174: { iso: "NO", fr: "Norvège" },
  163: { iso: "FI", fr: "Finlande" },
  172: { iso: "DK", fr: "Danemark" },
  199: { iso: "MT", fr: "Malte" },
  // Americas
  12:  { iso: "US", fr: "États-Unis (2)" },
  33:  { iso: "CO", fr: "Colombie" },
  36:  { iso: "CA", fr: "Canada" },
  39:  { iso: "AR", fr: "Argentine" },
  54:  { iso: "MX", fr: "Mexique" },
  65:  { iso: "PE", fr: "Pérou" },
  70:  { iso: "VE", fr: "Venezuela" },
  73:  { iso: "BR", fr: "Brésil" },
  87:  { iso: "PY", fr: "Paraguay" },
  88:  { iso: "HN", fr: "Honduras" },
  90:  { iso: "NI", fr: "Nicaragua" },
  92:  { iso: "BO", fr: "Bolivie" },
  93:  { iso: "CR", fr: "Costa Rica" },
  94:  { iso: "GT", fr: "Guatemala" },
  97:  { iso: "PR", fr: "Porto Rico" },
  101: { iso: "SV", fr: "Salvador" },
  104: { iso: "TT", fr: "Trinité-et-Tobago" },
  105: { iso: "EC", fr: "Équateur" },
  109: { iso: "DO", fr: "Rép. Dominicaine" },
  112: { iso: "PA", fr: "Panama" },
  151: { iso: "CL", fr: "Chili" },
  156: { iso: "UY", fr: "Uruguay" },
  160: { iso: "GP", fr: "Guadeloupe" },
  162: { iso: "GF", fr: "Guyane française" },
  187: { iso: "US", fr: "États-Unis" },
  // Asia
  2:   { iso: "KZ", fr: "Kazakhstan" },
  3:   { iso: "CN", fr: "Chine" },
  4:   { iso: "PH", fr: "Philippines" },
  5:   { iso: "MM", fr: "Myanmar" },
  6:   { iso: "ID", fr: "Indonésie" },
  7:   { iso: "MY", fr: "Malaisie" },
  10:  { iso: "VN", fr: "Vietnam" },
  11:  { iso: "KG", fr: "Kirghizstan" },
  13:  { iso: "IL", fr: "Israël" },
  14:  { iso: "HK", fr: "Hong Kong" },
  20:  { iso: "MO", fr: "Macao" },
  22:  { iso: "IN", fr: "Inde" },
  24:  { iso: "KH", fr: "Cambodge" },
  25:  { iso: "LA", fr: "Laos" },
  35:  { iso: "AZ", fr: "Azerbaïdjan" },
  40:  { iso: "UZ", fr: "Ouzbékistan" },
  42:  { iso: "TD", fr: "Tchad" },
  47:  { iso: "IQ", fr: "Irak" },
  52:  { iso: "TH", fr: "Thaïlande" },
  53:  { iso: "SA", fr: "Arabie Saoudite" },
  55:  { iso: "TW", fr: "Taïwan" },
  60:  { iso: "BD", fr: "Bangladesh" },
  62:  { iso: "TR", fr: "Turquie" },
  64:  { iso: "LK", fr: "Sri Lanka" },
  66:  { iso: "PK", fr: "Pakistan" },
  67:  { iso: "NZ", fr: "Nouvelle-Zélande" },
  72:  { iso: "MN", fr: "Mongolie" },
  74:  { iso: "AF", fr: "Afghanistan" },
  79:  { iso: "PG", fr: "Papouasie-Nvl-Guinée" },
  81:  { iso: "NP", fr: "Népal" },
  91:  { iso: "TL", fr: "Timor oriental" },
  95:  { iso: "AE", fr: "Émirats arabes unis" },
  100: { iso: "KW", fr: "Koweït" },
  102: { iso: "LY", fr: "Libye" },
  103: { iso: "JM", fr: "Jamaïque" },
  107: { iso: "OM", fr: "Oman" },
  110: { iso: "SY", fr: "Syrie" },
  111: { iso: "QA", fr: "Qatar" },
  116: { iso: "JO", fr: "Jordanie" },
  121: { iso: "BN", fr: "Brunei" },
  143: { iso: "TJ", fr: "Tadjikistan" },
  145: { iso: "BH", fr: "Bahreïn" },
  148: { iso: "AM", fr: "Arménie" },
  153: { iso: "LB", fr: "Liban" },
  158: { iso: "BT", fr: "Bhoutan" },
  159: { iso: "MV", fr: "Maldives" },
  161: { iso: "TM", fr: "Turkménistan" },
  175: { iso: "AU", fr: "Australie" },
  182: { iso: "JP", fr: "Japon" },
  188: { iso: "PS", fr: "Palestine" },
  // UK + islands
  16:  { iso: "GB", fr: "Royaume-Uni" },
  // Middle East & North Africa (additional)
  26:  { iso: "HT", fr: "Haïti" },
  30:  { iso: "YE", fr: "Yémen" },
  // Europe (additional)
  108: { iso: "BA", fr: "Bosnie-Herzégovine" },
  113: { iso: "CU", fr: "Cuba" },
  129: { iso: "GR", fr: "Grèce" },
  132: { iso: "IS", fr: "Islande" },
  144: { iso: "MC", fr: "Monaco" },
  155: { iso: "AL", fr: "Albanie" },
  171: { iso: "ME", fr: "Monténégro" },
  183: { iso: "MK", fr: "Macédoine du Nord" },
  201: { iso: "GI", fr: "Gibraltar" },
  203: { iso: "XK", fr: "Kosovo" },
  1062: { iso: "AD", fr: "Andorre" },
  10348: { iso: "LI", fr: "Liechtenstein" },
  10349: { iso: "SX", fr: "Saint-Martin (NL)" },
  10350: { iso: "KR", fr: "Corée du Sud" },
  10351: { iso: "SG", fr: "Singapour" },
  // Africa (additional)
  17:  { iso: "MG", fr: "Madagascar" },
  106: { iso: "SZ", fr: "Eswatini" },
  118: { iso: "BB", fr: "Barbade" },
  122: { iso: "BS", fr: "Bahamas" },
  123: { iso: "BW", fr: "Botswana" },
  124: { iso: "BZ", fr: "Belize" },
  133: { iso: "KM", fr: "Comores" },
  135: { iso: "LR", fr: "Libéria" },
  146: { iso: "RE", fr: "Réunion" },
  178: { iso: "ST", fr: "São Tomé-et-Príncipe" },
  185: { iso: "NC", fr: "Nouvelle-Calédonie" },
  // Americas & Caribbean (additional)
  126: { iso: "DM", fr: "Dominique" },
  127: { iso: "GD", fr: "Grenade" },
  131: { iso: "GY", fr: "Guyana" },
  134: { iso: "KN", fr: "Saint-Kitts-et-Nevis" },
  164: { iso: "LC", fr: "Sainte-Lucie" },
  166: { iso: "VC", fr: "Saint-Vincent" },
  169: { iso: "AG", fr: "Antigua-et-Barbuda" },
  170: { iso: "KY", fr: "Îles Caïmans" },
  179: { iso: "AW", fr: "Aruba" },
  180: { iso: "MS", fr: "Montserrat" },
  181: { iso: "AI", fr: "Anguilla" },
  189: { iso: "FJ", fr: "Fidji" },
  204: { iso: "NU", fr: "Niue" },
  1003: { iso: "BM", fr: "Bermudes" },
  1011: { iso: "MQ", fr: "Martinique" },
  10161: { iso: "AS", fr: "Samoa américaines" },
  10231: { iso: "WS", fr: "Samoa" },
  // Oceania & Pacific
  1007: { iso: "VU", fr: "Vanuatu" },
  1012: { iso: "PF", fr: "Polynésie française" },
  10227: { iso: "TO", fr: "Tonga" },
  // Other
  1008: { iso: "GL", fr: "Groenland" },
  10016: { iso: "IR", fr: "Iran" },
};

// ISO → grizzlysms numeric ID (first match)
export const ISO_TO_GRIZZLY: Record<string, number> = {};
for (const [id, { iso }] of Object.entries(GRIZZLY_COUNTRIES)) {
  const num = Number(id);
  if (!ISO_TO_GRIZZLY[iso]) ISO_TO_GRIZZLY[iso] = num;
}

// ─── Price types ──────────────────────────────────────────────────────────────

export interface GrizzlyPriceEntry {
  count: number;
  cost: number;   // price in RUB
  retry: number;
}

// countryId (string) → serviceCode → GrizzlyPriceEntry
export type GrizzlyPrices = Record<string, Record<string, GrizzlyPriceEntry>>;

// ─── Order types ─────────────────────────────────────────────────────────────

export interface GrizzlyOrder {
  id: number;
  phone: string;
  activationCost?: number;
  activationTime?: string;
  activationCancel?: string;
  activationEnd?: string;
  canGetAnotherSms?: boolean;
}

// ─── API calls ───────────────────────────────────────────────────────────────

/** Get current balance in RUB */
export async function getBalance(): Promise<number> {
  const text = await call({ action: "getBalance" });
  // Response: "ACCESS_BALANCE:X.XXXX"
  const match = text.match(/ACCESS_BALANCE:([\d.]+)/);
  return match ? parseFloat(match[1]) : 0;
}

/** Get all prices from the provider. */
export async function getAllPrices(): Promise<GrizzlyPrices> {
  return callJson<GrizzlyPrices>({ action: "getPrices" });
}

export interface GrizzlyServiceName { code: string; name: string; }
let serviceListCache: { data: GrizzlyServiceName[]; expiresAt: number } | null = null;
let serviceListInFlight: Promise<GrizzlyServiceName[]> | null = null;

/** Official service catalogue: provider code + human-readable name. */
export async function getServiceList(): Promise<GrizzlyServiceName[]> {
  if (serviceListCache && serviceListCache.expiresAt > Date.now()) return serviceListCache.data;
  if (serviceListInFlight) return serviceListInFlight;
  serviceListInFlight = callJson<{ status?: string; services?: Array<{ code?: unknown; name?: unknown }> }>({ action: "getServicesList" })
    .then((response) => {
      if (response.status !== "success" || !Array.isArray(response.services)) throw new Error("service_catalog_unavailable");
      const unique = new Map<string, GrizzlyServiceName>();
      for (const item of response.services) {
        const code = String(item.code ?? "").trim().toLowerCase();
        const name = String(item.name ?? "").trim();
        if (code && name) unique.set(code, { code, name });
      }
      const data = [...unique.values()];
      serviceListCache = { data, expiresAt: Date.now() + 30 * 60_000 };
      return data;
    }).finally(() => { serviceListInFlight = null; });
  return serviceListInFlight;
}

/** Request a number with real activation timing metadata. */
export async function buyNumber(countryId: number, serviceCode: string): Promise<GrizzlyOrder> {
  const text = (await call({ action: "getNumberV2", service: serviceCode, country: countryId })).trim();
  if (text === "NO_NUMBERS") throw new Error("no_numbers");
  if (text === "NO_BALANCE") throw new Error("no_balance");
  if (text.startsWith("BAD_")) throw new Error(`grizzly_error:${text}`);
  let data: Record<string, unknown>;
  try { data = JSON.parse(text) as Record<string, unknown>; }
  catch { throw new Error("activation_response_invalid"); }
  const id = Number(data.activationId);
  const phone = String(data.phoneNumber ?? "").trim();
  if (!Number.isSafeInteger(id) || id <= 0 || !/^\d{6,20}$/.test(phone)) throw new Error("activation_response_invalid");
  const activationCost = Number(data.activationCost);
  return {
    id, phone,
    ...(Number.isFinite(activationCost) && activationCost > 0 ? { activationCost } : {}),
    ...(typeof data.activationTime === "string" ? { activationTime: data.activationTime } : {}),
    ...(typeof data.activationCancel === "string" ? { activationCancel: data.activationCancel } : {}),
    ...(typeof data.activationEnd === "string" ? { activationEnd: data.activationEnd } : {}),
    canGetAnotherSms: String(data.canGetAnotherSms ?? "0") === "1" || data.canGetAnotherSms === true,
  };
}

type GrizzlyOrderStatus = {
  status: "waiting" | "received" | "cancelled";
  code?: string;
  text?: string;
  dateTime?: string;
};

function parseProviderStatusText(response: string): GrizzlyOrderStatus | null {
  const value = response.trim();
  if (!value) return null;

  const normalized = value.toUpperCase();
  if ([
    "STATUS_CANCEL",
    "STATUS_CANCELLED",
    "STATUS_CANCELED",
    "CANCELLED",
    "CANCELED",
    "STATUS_EXPIRED",
    "EXPIRED",
    "STATUS_REFUNDED",
    "REFUNDED",
    "RETURNED",
    "NO_ACTIVATION",
  ].includes(normalized)) {
    return { status: "cancelled" };
  }

  const receivedPrefix = "STATUS_OK:";
  if (normalized.startsWith(receivedPrefix)) {
    const code = value.slice(receivedPrefix.length).trim();
    if (code) return { status: "received", code, text: code };
  }

  // GrizzlySMS retourne parfois le dernier code dans STATUS_WAIT_RETRY:<code>.
  // Ce code a déjà été livré : il ne faut surtout pas rembourser cette activation.
  const retryPrefix = "STATUS_WAIT_RETRY:";
  if (normalized.startsWith(retryPrefix)) {
    const code = value.slice(retryPrefix.length).trim();
    if (code) return { status: "received", code, text: code };
  }

  if ([
    "STATUS_WAIT_CODE",
    "STATUS_WAIT_RETRY",
    "STATUS_WAIT_RESEND",
  ].includes(normalized)) {
    return { status: "waiting" };
  }

  const knownErrors = ["BAD_KEY", "BAD_ACTION", "ERROR_SQL", "SERVICE_UNAVAILABLE_REGION"];
  if (
    knownErrors.some((code) => normalized === code || normalized.startsWith(code + ":")) ||
    normalized.startsWith("BAD_") ||
    normalized.startsWith("ERROR_")
  ) {
    throw new Error("grizzly_status_error:" + value.slice(0, 160));
  }

  return null;
}

function parseProviderStatusV2(response: string): GrizzlyOrderStatus {
  const value = response.trim();
  const textStatus = parseProviderStatusText(value);
  if (textStatus && textStatus.status !== "waiting") return textStatus;

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid_status_payload");
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    if (textStatus) return textStatus;
    throw new Error("grizzly_status_v2_unrecognized:" + value.slice(0, 160));
  }

  const errorValue = String(payload.error ?? "").trim();
  if (errorValue) {
    const errorStatus = parseProviderStatusText(errorValue);
    if (errorStatus?.status === "cancelled") return errorStatus;
    throw new Error("grizzly_status_v2_error:" + errorValue.slice(0, 160));
  }

  let explicitWaiting = textStatus?.status === "waiting";
  let explicitCancellation: GrizzlyOrderStatus | null = null;
  const activation = payload.activation && typeof payload.activation === "object"
    ? payload.activation as Record<string, unknown>
    : null;
  const statusCandidates = [
    payload.status,
    payload.activationStatus,
    payload.state,
    activation?.status,
  ];

  for (const candidate of statusCandidates) {
    if (candidate === undefined || candidate === null) continue;
    const parsedStatus = parseProviderStatusText(String(candidate));
    if (parsedStatus?.status === "cancelled") explicitCancellation = parsedStatus;
    if (parsedStatus?.status === "waiting") explicitWaiting = true;
  }

  // V2 peut contenir un code SMS OU un code reçu par appel vocal.
  // Un code réellement reçu prime sur un indicateur d'attente et interdit le remboursement.
  const sms = payload.sms && typeof payload.sms === "object"
    ? payload.sms as Record<string, unknown>
    : null;
  const call = payload.call && typeof payload.call === "object"
    ? payload.call as Record<string, unknown>
    : null;

  for (const data of [sms, call]) {
    if (!data) continue;
    const code = String(data.code ?? "").trim();
    if (!code) continue;
    const message = String(data.text ?? code).trim();
    const dateTime = typeof data.dateTime === "string" ? data.dateTime : undefined;
    return {
      status: "received",
      code,
      text: message || code,
      ...(dateTime ? { dateTime } : {}),
    };
  }

  const rootCode = String(payload.smsCode ?? payload.code ?? "").trim();
  if (rootCode) {
    const message = String(payload.smsText ?? payload.text ?? rootCode).trim();
    const dateTime = typeof payload.dateTime === "string" ? payload.dateTime : undefined;
    return {
      status: "received",
      code: rootCode,
      text: message || rootCode,
      ...(dateTime ? { dateTime } : {}),
    };
  }

  if (explicitCancellation) return explicitCancellation;
  return explicitWaiting ? { status: "waiting" } : { status: "waiting" };
}

/**
 * Vérifie d'abord le statut textuel officiel de l'activation, puis lit V2
 * pour récupérer le contenu complet d'un SMS ou d'un appel.
 *
 * Une réponse fournisseur inconnue/erreur n'est jamais convertie en "waiting" :
 * elle remonte comme erreur et aucun remboursement ne peut être déclenché.
 */
export async function checkOrder(orderId: number): Promise<GrizzlyOrderStatus> {
  const legacyResponse = (await call({ action: "getStatus", id: orderId })).trim();
  const legacyStatus = parseProviderStatusText(legacyResponse);

  if (legacyStatus?.status === "cancelled" || legacyStatus?.status === "received") {
    return legacyStatus;
  }

  if (!legacyStatus) {
    // Compatibilité si le fournisseur renvoie exceptionnellement un objet JSON
    // sur l'ancien endpoint de statut.
    if (legacyResponse.startsWith("{")) return parseProviderStatusV2(legacyResponse);
    throw new Error("grizzly_status_unrecognized:" + legacyResponse.slice(0, 160));
  }

  const v2Response = (await call({ action: "getStatusV2", id: orderId })).trim();
  return parseProviderStatusV2(v2Response);
}

/** Annule une activation ; seule la réponse positive ACCESS_CANCEL autorise le remboursement. */
export async function cancelOrder(orderId: number): Promise<void> {
  const response = (await call({ action: "setStatus", id: orderId, status: 8 })).trim();
  if (response !== "ACCESS_CANCEL") {
    throw new Error("grizzly_cancel_not_confirmed:" + response.slice(0, 120));
  }
}

/** Mark order as finished / number used */
export async function finishOrder(orderId: number): Promise<void> {
  await call({ action: "setStatus", id: orderId, status: 6 }); // 6 = finish
}