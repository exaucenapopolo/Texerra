// lib/serviceRegistry.ts
import { resolveServiceIconKey } from "./service-branding.js";
// Registre central des services Texerra — source de vérité unique.
// NE JAMAIS confondre serviceId (interne) et providerCode (code officiel Grizzly).

export interface ServiceMeta {
  serviceId: string;          // identifiant interne stable, indépendant du code fournisseur
  provider: "grizzlysms";
  providerCode: string;       // code exact utilisé par l'API Grizzly
  officialName: string;       // libellé vérifié côté fournisseur
  displayName: string;        // nom affiché sur Texerra
  iconType: "simpleicons" | "local" | "official" | "none";
  iconKey: string | null;     // slug Simple Icons ou clé locale
  category: string;           // "social", "messaging", "email", "marketplace", "finance", "services"
  popularRank: number | null; // plus petit = plus haut dans la liste
  enabled: boolean;
  lastVerifiedAt: string;     // ISO date
}

export const SERVICE_REGISTRY: Record<string, ServiceMeta> = {
  // ─── Très populaires (popularRank 1-15) ───
  wa: { serviceId: "whatsapp",          provider: "grizzlysms", providerCode: "wa", officialName: "WhatsApp",         displayName: "WhatsApp",          iconType: "simpleicons", iconKey: "whatsapp",  category: "messaging",   popularRank: 1,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ig: { serviceId: "instagram",         provider: "grizzlysms", providerCode: "ig", officialName: "Instagram",        displayName: "Instagram",         iconType: "simpleicons", iconKey: "instagram", category: "social",      popularRank: 2,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  fb: { serviceId: "facebook",          provider: "grizzlysms", providerCode: "fb", officialName: "Facebook",         displayName: "Facebook",          iconType: "simpleicons", iconKey: "facebook",  category: "social",      popularRank: 3,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  tg: { serviceId: "telegram",          provider: "grizzlysms", providerCode: "tg", officialName: "Telegram",         displayName: "Telegram",          iconType: "simpleicons", iconKey: "telegram",  category: "messaging",   popularRank: 4,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  lf: { serviceId: "tiktok",            provider: "grizzlysms", providerCode: "lf", officialName: "TikTok / Douyin",  displayName: "TikTok",            iconType: "simpleicons", iconKey: "tiktok",    category: "social",      popularRank: 5,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  go: { serviceId: "google",            provider: "grizzlysms", providerCode: "go", officialName: "Google",           displayName: "Google",            iconType: "simpleicons", iconKey: "google",    category: "services",    popularRank: 6,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  yt: { serviceId: "youtube",           provider: "grizzlysms", providerCode: "yt", officialName: "YouTube",          displayName: "YouTube",           iconType: "simpleicons", iconKey: "youtube",   category: "social",      popularRank: 7,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  sc: { serviceId: "snapchat",          provider: "grizzlysms", providerCode: "sc", officialName: "Snapchat",         displayName: "Snapchat",          iconType: "simpleicons", iconKey: "snapchat",  category: "social",      popularRank: 8,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  tw: { serviceId: "twitter-x",         provider: "grizzlysms", providerCode: "tw", officialName: "Twitter / X",      displayName: "X (Twitter)",       iconType: "simpleicons", iconKey: "x",         category: "social",      popularRank: 9,  enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  wb: { serviceId: "wechat",            provider: "grizzlysms", providerCode: "wb", officialName: "WeChat",           displayName: "WeChat",            iconType: "simpleicons", iconKey: "wechat",    category: "messaging",   popularRank: 10, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  wx: { serviceId: "apple",             provider: "grizzlysms", providerCode: "wx", officialName: "Apple",            displayName: "Apple",             iconType: "simpleicons", iconKey: "apple",         category: "services",    popularRank: 11, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  am: { serviceId: "amazon",            provider: "grizzlysms", providerCode: "am", officialName: "Amazon",           displayName: "Amazon",            iconType: "simpleicons", iconKey: "amazon",        category: "marketplace", popularRank: 12, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  pp: { serviceId: "paypal",            provider: "grizzlysms", providerCode: "pp", officialName: "PayPal",           displayName: "PayPal",            iconType: "simpleicons", iconKey: "paypal",        category: "finance",     popularRank: 13, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  dc: { serviceId: "discord",           provider: "grizzlysms", providerCode: "dc", officialName: "Discord",          displayName: "Discord",           iconType: "simpleicons", iconKey: "discord",       category: "messaging",   popularRank: 14, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  nf: { serviceId: "netflix",           provider: "grizzlysms", providerCode: "nf", officialName: "Netflix",          displayName: "Netflix",           iconType: "simpleicons", iconKey: "netflix",       category: "services",    popularRank: 15, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },

  // ─── Populaires (popularRank 16-35) ───
  sp: { serviceId: "spotify",           provider: "grizzlysms", providerCode: "sp", officialName: "Spotify",          displayName: "Spotify",           iconType: "simpleicons", iconKey: "spotify",       category: "services",    popularRank: 16, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ub: { serviceId: "uber",              provider: "grizzlysms", providerCode: "ub", officialName: "Uber",             displayName: "Uber",              iconType: "simpleicons", iconKey: "uber",          category: "services",    popularRank: 17, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ri: { serviceId: "reddit",            provider: "grizzlysms", providerCode: "ri", officialName: "Reddit",           displayName: "Reddit",            iconType: "simpleicons", iconKey: "reddit",        category: "social",      popularRank: 18, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  si: { serviceId: "signal",            provider: "grizzlysms", providerCode: "si", officialName: "Signal",           displayName: "Signal",            iconType: "simpleicons", iconKey: "signal",        category: "messaging",   popularRank: 19, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ma: { serviceId: "mailru",            provider: "grizzlysms", providerCode: "ma", officialName: "Mail.ru",          displayName: "Mail.ru",           iconType: "simpleicons", iconKey: "mailru",        category: "email",       popularRank: 20, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  yx: { serviceId: "yandex",            provider: "grizzlysms", providerCode: "yx", officialName: "Yandex",           displayName: "Yandex",            iconType: "simpleicons", iconKey: "yandex",        category: "services",    popularRank: 21, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ok: { serviceId: "odnoklassniki",     provider: "grizzlysms", providerCode: "ok", officialName: "Odnoklassniki",    displayName: "Odnoklassniki",     iconType: "simpleicons", iconKey: "odnoklassniki", category: "social",      popularRank: 22, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ln: { serviceId: "linkedin",          provider: "grizzlysms", providerCode: "ln", officialName: "LinkedIn",         displayName: "LinkedIn",          iconType: "local",      iconKey: "linkedin",      category: "social",      popularRank: 23, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ms: { serviceId: "microsoft",         provider: "grizzlysms", providerCode: "ms", officialName: "Microsoft",        displayName: "Microsoft",         iconType: "local",      iconKey: "microsoft",     category: "services",    popularRank: 24, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  bn: { serviceId: "binance",           provider: "grizzlysms", providerCode: "bn", officialName: "Binance",          displayName: "Binance",           iconType: "simpleicons", iconKey: "binance",       category: "finance",     popularRank: 25, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  vk: { serviceId: "vkontakte",         provider: "grizzlysms", providerCode: "vk", officialName: "VKontakte",        displayName: "VKontakte",         iconType: "simpleicons", iconKey: "vk",            category: "social",      popularRank: 26, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  vi: { serviceId: "viber",             provider: "grizzlysms", providerCode: "vi", officialName: "Viber",            displayName: "Viber",             iconType: "simpleicons", iconKey: "viber",         category: "messaging",   popularRank: 27, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  td: { serviceId: "tinder",            provider: "grizzlysms", providerCode: "td", officialName: "Tinder",           displayName: "Tinder",            iconType: "simpleicons", iconKey: "tinder",        category: "social",      popularRank: 28, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },

  // ─── Autres services (popularRank null = tri alphabétique) ───
  tt: { serviceId: "twitch",            provider: "grizzlysms", providerCode: "tt", officialName: "Twitch",           displayName: "Twitch",            iconType: "simpleicons", iconKey: "twitch",        category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  sl: { serviceId: "slack",             provider: "grizzlysms", providerCode: "sl", officialName: "Slack",            displayName: "Slack",             iconType: "simpleicons", iconKey: "slack",         category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  gh: { serviceId: "github",            provider: "grizzlysms", providerCode: "gh", officialName: "GitHub",           displayName: "GitHub",            iconType: "simpleicons", iconKey: "github",        category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  pi: { serviceId: "pinterest",         provider: "grizzlysms", providerCode: "pi", officialName: "Pinterest",        displayName: "Pinterest",         iconType: "simpleicons", iconKey: "pinterest",     category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  oi: { serviceId: "airbnb",            provider: "grizzlysms", providerCode: "oi", officialName: "Airbnb",           displayName: "Airbnb",            iconType: "simpleicons", iconKey: "airbnb",        category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  dl: { serviceId: "deliveroo",         provider: "grizzlysms", providerCode: "dl", officialName: "Deliveroo",        displayName: "Deliveroo",         iconType: "simpleicons", iconKey: "deliveroo",     category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ka: { serviceId: "kakaotalk",         provider: "grizzlysms", providerCode: "ka", officialName: "KakaoTalk",        displayName: "KakaoTalk",         iconType: "simpleicons", iconKey: "kakaotalk",     category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  li: { serviceId: "line",              provider: "grizzlysms", providerCode: "li", officialName: "LINE",             displayName: "LINE",              iconType: "simpleicons", iconKey: "line",          category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ne: { serviceId: "naver",             provider: "grizzlysms", providerCode: "ne", officialName: "Naver",            displayName: "Naver",             iconType: "simpleicons", iconKey: "naver",         category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  al: { serviceId: "aliexpress",        provider: "grizzlysms", providerCode: "al", officialName: "AliExpress",       displayName: "AliExpress",        iconType: "simpleicons", iconKey: "aliexpress",    category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  eb: { serviceId: "ebay",              provider: "grizzlysms", providerCode: "eb", officialName: "eBay",             displayName: "eBay",              iconType: "simpleicons", iconKey: "ebay",          category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  et: { serviceId: "etsy",              provider: "grizzlysms", providerCode: "et", officialName: "Etsy",             displayName: "Etsy",              iconType: "simpleicons", iconKey: "etsy",          category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  sf: { serviceId: "shein",             provider: "grizzlysms", providerCode: "sf", officialName: "Shein",            displayName: "Shein",             iconType: "simpleicons", iconKey: "shein",         category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  cy: { serviceId: "cryptocom",         provider: "grizzlysms", providerCode: "cy", officialName: "Crypto.com",       displayName: "Crypto.com",        iconType: "simpleicons", iconKey: "cryptodotcom",  category: "finance",     popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  yh: { serviceId: "yahoo",             provider: "grizzlysms", providerCode: "yh", officialName: "Yahoo",            displayName: "Yahoo",             iconType: "simpleicons", iconKey: "yahoo",         category: "email",       popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  pm: { serviceId: "protonmail",        provider: "grizzlysms", providerCode: "pm", officialName: "ProtonMail",       displayName: "ProtonMail",        iconType: "simpleicons", iconKey: "protonmail",    category: "email",       popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  gl: { serviceId: "gmail",             provider: "grizzlysms", providerCode: "gl", officialName: "Gmail",            displayName: "Gmail",             iconType: "simpleicons", iconKey: "gmail",         category: "email",       popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ou: { serviceId: "outlook",           provider: "grizzlysms", providerCode: "ou", officialName: "Outlook",          displayName: "Outlook",           iconType: "local",      iconKey: "outlook",       category: "email",       popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  dr: { serviceId: "dropbox",           provider: "grizzlysms", providerCode: "dr", officialName: "Dropbox",          displayName: "Dropbox",           iconType: "simpleicons", iconKey: "dropbox",       category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ct: { serviceId: "chatgpt",           provider: "grizzlysms", providerCode: "ct", officialName: "ChatGPT",          displayName: "ChatGPT",           iconType: "simpleicons", iconKey: "openai",        category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  co: { serviceId: "coinbase",          provider: "grizzlysms", providerCode: "co", officialName: "Coinbase",         displayName: "Coinbase",          iconType: "simpleicons", iconKey: "coinbase",      category: "finance",     popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ke: { serviceId: "kucoin",            provider: "grizzlysms", providerCode: "ke", officialName: "KuCoin",           displayName: "KuCoin",            iconType: "simpleicons", iconKey: "kucoin",        category: "finance",     popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  qa: { serviceId: "qq",                provider: "grizzlysms", providerCode: "qa", officialName: "QQ",               displayName: "QQ",                iconType: "simpleicons", iconKey: "tencentqq",     category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ld: { serviceId: "line-2",            provider: "grizzlysms", providerCode: "ld", officialName: "LINE",             displayName: "LINE",              iconType: "simpleicons", iconKey: "line",          category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  zo: { serviceId: "zomato",            provider: "grizzlysms", providerCode: "zo", officialName: "Zomato",           displayName: "Zomato",            iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  sw: { serviceId: "swiggy",            provider: "grizzlysms", providerCode: "sw", officialName: "Swiggy",           displayName: "Swiggy",            iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  gr: { serviceId: "grab",              provider: "grizzlysms", providerCode: "gr", officialName: "Grab",             displayName: "Grab",              iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  be: { serviceId: "badoo",             provider: "grizzlysms", providerCode: "be", officialName: "Badoo",            displayName: "Badoo",             iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  av: { serviceId: "avito",             provider: "grizzlysms", providerCode: "av", officialName: "Avito",            displayName: "Avito",             iconType: "none",       iconKey: null,            category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  bz: { serviceId: "olx",               provider: "grizzlysms", providerCode: "bz", officialName: "OLX",              displayName: "OLX",               iconType: "none",       iconKey: null,            category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  wu: { serviceId: "wildberries",       provider: "grizzlysms", providerCode: "wu", officialName: "Wildberries",      displayName: "Wildberries",       iconType: "none",       iconKey: null,            category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  im: { serviceId: "imo",               provider: "grizzlysms", providerCode: "im", officialName: "IMO",              displayName: "IMO",               iconType: "none",       iconKey: null,            category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  em: { serviceId: "imo-2",             provider: "grizzlysms", providerCode: "em", officialName: "imo",              displayName: "imo",               iconType: "none",       iconKey: null,            category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  zl: { serviceId: "zalo",              provider: "grizzlysms", providerCode: "zl", officialName: "Zalo",             displayName: "Zalo",              iconType: "none",       iconKey: null,            category: "messaging",   popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ku: { serviceId: "kuaishou",          provider: "grizzlysms", providerCode: "ku", officialName: "Kuaishou",         displayName: "Kuaishou",          iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  mo: { serviceId: "momo",              provider: "grizzlysms", providerCode: "mo", officialName: "MoMo",             displayName: "MoMo",              iconType: "none",       iconKey: null,            category: "finance",     popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  cr: { serviceId: "careem",            provider: "grizzlysms", providerCode: "cr", officialName: "Careem",           displayName: "Careem",            iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ft: { serviceId: "okcupid",           provider: "grizzlysms", providerCode: "ft", officialName: "OkCupid",          displayName: "OkCupid",           iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  lv: { serviceId: "lovoo",             provider: "grizzlysms", providerCode: "lv", officialName: "Lovoo",            displayName: "Lovoo",             iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  ge: { serviceId: "getcontact",        provider: "grizzlysms", providerCode: "ge", officialName: "GetContact",       displayName: "GetContact",        iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  me: { serviceId: "meesho",            provider: "grizzlysms", providerCode: "me", officialName: "Meesho",           displayName: "Meesho",            iconType: "none",       iconKey: null,            category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  fl: { serviceId: "flipkart",          provider: "grizzlysms", providerCode: "fl", officialName: "Flipkart",         displayName: "Flipkart",          iconType: "none",       iconKey: null,            category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  oz: { serviceId: "ozon",              provider: "grizzlysms", providerCode: "oz", officialName: "Ozon",             displayName: "Ozon",              iconType: "none",       iconKey: null,            category: "marketplace", popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  he: { serviceId: "headhunter",        provider: "grizzlysms", providerCode: "he", officialName: "HeadHunter",       displayName: "HeadHunter",        iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  bl: { serviceId: "booking",           provider: "grizzlysms", providerCode: "bl", officialName: "Booking.com",      displayName: "Booking.com",       iconType: "none",       iconKey: null,            category: "services",    popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  hs: { serviceId: "hinge",             provider: "grizzlysms", providerCode: "hs", officialName: "Hinge",            displayName: "Hinge",             iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  um: { serviceId: "bumble",            provider: "grizzlysms", providerCode: "um", officialName: "Bumble",           displayName: "Bumble",            iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
  gp: { serviceId: "grindr",            provider: "grizzlysms", providerCode: "gp", officialName: "Grindr",           displayName: "Grindr",            iconType: "none",       iconKey: null,            category: "social",      popularRank: null, enabled: true, lastVerifiedAt: "2026-09-20T00:00:00Z" },
};

/** Récupère les métadonnées d'un code fournisseur, ou null si non mappé. */
export function getServiceMeta(providerCode: string): ServiceMeta | null {
  return SERVICE_REGISTRY[providerCode] ?? null;
}

function categoryFromOfficialName(value: string): string {
  const name = value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/(whatsapp|telegram|wechat|viber|signal|messenger|kakao|line|imo|zalo|discord|qq|skype)/.test(name)) return "messaging";
  if (/(instagram|facebook|tiktok|snapchat|twitter|linkedin|reddit|pinterest|youtube|twitch|vk)/.test(name)) return "social";
  if (/(gmail|outlook|hotmail|yahoo mail|protonmail|mail)/.test(name)) return "email";
  if (/(paypal|binance|coinbase|kucoin|crypto|wallet|bank|momo)/.test(name)) return "finance";
  if (/(amazon|aliexpress|ebay|etsy|shein|shop|market|flipkart|booking)/.test(name)) return "marketplace";
  if (/(tinder|bumble|badoo|hinge|grindr|okcupid|lovoo|dating)/.test(name)) return "dating";
  if (/(spotify|deezer|soundcloud|music)/.test(name)) return "music";
  if (/(netflix|disney|prime video|hulu|steam|playstation|xbox|gaming)/.test(name)) return "entertainment";
  return "services";
}

/** Résout un service fournisseur, y compris les codes absents du registre statique. */
export function resolveServiceMeta(providerCode: string, officialName: string): ServiceMeta | null {
  const code = String(providerCode ?? "").trim().toLowerCase();
  const name = String(officialName ?? "").trim();
  if (!code || !name) return null;
  const known = SERVICE_REGISTRY[code];
  if (known) {
    const iconKey = resolveServiceIconKey(known.iconKey, name, code);
    return {
      ...known,
      iconType: iconKey ? (known.iconType === "local" ? "official" : "simpleicons") : "none",
      iconKey,
      officialName: name,
      lastVerifiedAt: new Date().toISOString(),
    };
  }
  const slug = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "service";
  const iconKey = resolveServiceIconKey(null, name, code);
  return {
    serviceId: `${slug}-${code}`,
    provider: "grizzlysms",
    providerCode: code,
    officialName: name,
    displayName: name,
    iconType: iconKey ? "simpleicons" : "none",
    iconKey,
    category: categoryFromOfficialName(name),
    popularRank: null,
    enabled: true,
    lastVerifiedAt: new Date().toISOString(),
  };
}

/** Retourne tous les services actifs du registre éditorial historique. */
export function getEnabledServices(): ServiceMeta[] {
  return Object.values(SERVICE_REGISTRY).filter((s) => s.enabled);
}