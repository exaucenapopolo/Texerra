/* Shared visual identities for the Texerra service catalogue.
 * Use Simple Icons first and a domain favicon as a fallback. An unknown
 * provider label still gets a best-effort logo candidate.
 */
type BrandAsset = { domain: string; color: string; simpleIcon?: string | false };

const ASSETS: Record<string, BrandAsset> = {
  instagram:{domain:"instagram.com",color:"E1306C"}, whatsapp:{domain:"whatsapp.com",color:"25D366"},
  telegram:{domain:"telegram.org",color:"26A5E4"}, facebook:{domain:"facebook.com",color:"1877F2"},
  google:{domain:"google.com",color:"4285F4"}, tiktok:{domain:"tiktok.com",color:"000000"},
  x:{domain:"x.com",color:"000000"}, apple:{domain:"apple.com",color:"000000"},
  amazon:{domain:"amazon.com",color:"FF9900"}, discord:{domain:"discord.com",color:"5865F2"},
  snapchat:{domain:"snapchat.com",color:"FFFC00"}, netflix:{domain:"netflix.com",color:"E50914"},
  uber:{domain:"uber.com",color:"000000"}, paypal:{domain:"paypal.com",color:"003087"},
  binance:{domain:"binance.com",color:"F0B90B"}, tinder:{domain:"tinder.com",color:"FF4458"},
  viber:{domain:"viber.com",color:"665CAC"}, youtube:{domain:"youtube.com",color:"FF0000"},
  signal:{domain:"signal.org",color:"3A76F0"}, spotify:{domain:"spotify.com",color:"1DB954"},
  reddit:{domain:"reddit.com",color:"FF4500"}, airbnb:{domain:"airbnb.com",color:"FF5A5F"},
  slack:{domain:"slack.com",color:"4A154B"}, github:{domain:"github.com",color:"181717"},
  twitch:{domain:"twitch.tv",color:"9146FF"}, pinterest:{domain:"pinterest.com",color:"E60023"},
  wechat:{domain:"wechat.com",color:"07C160"}, vk:{domain:"vk.com",color:"0077FF"},
  yandex:{domain:"yandex.com",color:"FC3F1D"}, aliexpress:{domain:"aliexpress.com",color:"FF4747"},
  ebay:{domain:"ebay.com",color:"E43137"}, etsy:{domain:"etsy.com",color:"F16521"},
  kakaotalk:{domain:"kakaocorp.com",color:"FAE100"}, line:{domain:"line.me",color:"00B900"},
  naver:{domain:"naver.com",color:"03C75A"}, mailru:{domain:"mail.ru",color:"005FF9"},
  deliveroo:{domain:"deliveroo.com",color:"00CCBC"}, shein:{domain:"shein.com",color:"000000",simpleIcon:false},
  cryptodotcom:{domain:"crypto.com",color:"1199FA"}, yahoo:{domain:"yahoo.com",color:"6001D2"},
  protonmail:{domain:"proton.me",color:"6D4AFF"}, gmail:{domain:"gmail.com",color:"EA4335"},
  dropbox:{domain:"dropbox.com",color:"0061FF"}, openai:{domain:"chatgpt.com",color:"000000"},
  coinbase:{domain:"coinbase.com",color:"0052FF"}, kucoin:{domain:"kucoin.com",color:"24AE8F"},
  tencentqq:{domain:"qq.com",color:"EB192D"}, microsoft:{domain:"microsoft.com",color:"5E5E5E",simpleIcon:false},
  outlook:{domain:"outlook.com",color:"0078D4",simpleIcon:false}, linkedin:{domain:"linkedin.com",color:"0A66C2"},
  odnoklassniki:{domain:"ok.ru",color:"EE8208",simpleIcon:false}, badoo:{domain:"badoo.com",color:"783BF9",simpleIcon:false},
  zomato:{domain:"zomato.com",color:"E23744"}, swiggy:{domain:"swiggy.com",color:"FC8019"},
  grab:{domain:"grab.com",color:"00B14F"}, avito:{domain:"avito.ru",color:"00AAFF",simpleIcon:false},
  olx:{domain:"olx.com",color:"002F34",simpleIcon:false}, wildberries:{domain:"wildberries.ru",color:"CB11AB",simpleIcon:false},
  imo:{domain:"imo.im",color:"2E9FFF",simpleIcon:false}, zalo:{domain:"zalo.me",color:"0068FF",simpleIcon:false},
  kuaishou:{domain:"kuaishou.com",color:"FF4906",simpleIcon:false}, momo:{domain:"momo.vn",color:"A50064",simpleIcon:false},
  careem:{domain:"careem.com",color:"00A86B",simpleIcon:false}, okcupid:{domain:"okcupid.com",color:"050505",simpleIcon:false},
  lovoo:{domain:"lovoo.com",color:"FF7E00",simpleIcon:false}, getcontact:{domain:"getcontact.com",color:"16A6A1",simpleIcon:false},
  meesho:{domain:"meesho.com",color:"570D7D",simpleIcon:false}, flipkart:{domain:"flipkart.com",color:"2874F0",simpleIcon:false},
  ozon:{domain:"ozon.ru",color:"005BFF",simpleIcon:false}, headhunter:{domain:"hh.ru",color:"D6001C",simpleIcon:false},
  booking:{domain:"booking.com",color:"003B95",simpleIcon:false}, hinge:{domain:"hinge.co",color:"1B1B1B",simpleIcon:false},
  bumble:{domain:"bumble.com",color:"FFC629",simpleIcon:false}, grindr:{domain:"grindr.com",color:"F5C400",simpleIcon:false},
  deezer:{domain:"deezer.com",color:"FEAA2D"}, steam:{domain:"steampowered.com",color:"171A21"},
  skype:{domain:"skype.com",color:"00AFF0"}, messenger:{domain:"messenger.com",color:"0866FF"},
  disneyplus:{domain:"disneyplus.com",color:"113CCF"}, soundcloud:{domain:"soundcloud.com",color:"FF5500"},
  yahoo:{domain:"yahoo.com",color:"6001D2"}, hotmail:{domain:"outlook.live.com",color:"0078D4",simpleIcon:false},
};

const CODE_TO_BRAND: Record<string,string> = {
  wa:"whatsapp",ig:"instagram",fb:"facebook",tg:"telegram",lf:"tiktok",tk:"tiktok",
  go:"google",yt:"youtube",sc:"snapchat",tw:"x",ap:"apple",wx:"apple",am:"amazon",
  ms:"microsoft",dc:"discord",nf:"netflix",ub:"uber",ln:"linkedin",pp:"paypal",bn:"binance",
  td:"tinder",vi:"viber",sp:"spotify",ri:"reddit",si:"signal",wc:"wechat",wb:"wechat",
  vk:"vk",ok:"odnoklassniki",ma:"mailru",yx:"yandex",pi:"pinterest",tt:"twitch",
  sl:"slack",gh:"github",hs:"hinge",um:"bumble",gp:"grindr",oi:"airbnb",dl:"deliveroo",
  ka:"kakaotalk",li:"line",ld:"line",ne:"naver",al:"aliexpress",eb:"ebay",et:"etsy",
  sf:"shein",cy:"cryptodotcom",yh:"yahoo",pm:"protonmail",gl:"gmail",ou:"outlook",
  dr:"dropbox",ct:"openai",co:"coinbase",ke:"kucoin",qa:"tencentqq",zo:"zomato",
  sw:"swiggy",gr:"grab",be:"badoo",av:"avito",bz:"olx",wu:"wildberries",im:"imo",
  em:"imo",zl:"zalo",ku:"kuaishou",mo:"momo",cr:"careem",ft:"okcupid",lv:"lovoo",
  ge:"getcontact",me:"meesho",fl:"flipkart",oz:"ozon",he:"headhunter",bl:"booking",
};

const ALIASES: Record<string,string> = {
  twitter:"x",twitterx:"x",googleyoutube:"google",tiktokdouyin:"tiktok",
  whatsappbusiness:"whatsapp",cryptocom:"cryptodotcom",chatgpt:"openai",
  microsoftoutlook:"outlook",bookingcom:"booking",odnoklassniki:"odnoklassniki",
  yahooemail:"yahoo",hotmail:"outlook",deezer:"deezer",steamcommunity:"steam",
  disney:"disneyplus",primevideo:"amazon",
};

function compact(value: string): string {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
}

export function resolveServiceIconKey(preferredIcon?: string | null, serviceName?: string | null, providerCode?: string | null): string | null {
  const candidates = [
    preferredIcon ? compact(preferredIcon) : "",
    providerCode ? CODE_TO_BRAND[String(providerCode).trim().toLowerCase()] ?? "" : "",
    serviceName ? compact(serviceName) : "",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = ALIASES[candidate] ?? candidate;
    if (ASSETS[key]) return key;
    if (candidate.length >= 4) return key;
  }
  return null;
}

export function serviceIconSources(preferredIcon?: string | null, serviceName?: string | null, providerCode?: string | null): string[] {
  const key = resolveServiceIconKey(preferredIcon, serviceName, providerCode);
  if (!key) return [];
  const asset = ASSETS[key];
  const color = asset?.color ?? "555555";
  const domain = asset?.domain ?? (key.includes(".") ? key : key + ".com");
  const sources: string[] = [];
  if (asset?.simpleIcon !== false) sources.push("https://cdn.simpleicons.org/" + encodeURIComponent(asset?.simpleIcon || key) + "/" + color);
  sources.push("https://www.google.com/s2/favicons?domain=" + encodeURIComponent(domain) + "&sz=128");
  return [...new Set(sources)];
}

export function serviceIconUrl(preferredIcon?: string | null, serviceName?: string | null, providerCode?: string | null): string | null {
  return serviceIconSources(preferredIcon, serviceName, providerCode)[0] ?? null;
}
