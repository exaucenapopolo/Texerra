import {
  serviceIconSources as buildServiceIconSources,
  serviceIconUrl as buildServiceIconUrl,
  resolveServiceIconKey,
} from "../../lib/service-branding.js";

export { resolveServiceIconKey };

export const ICON_COLORS: Record<string,string> = {
  instagram:"E1306C",whatsapp:"25D366",telegram:"26A5E4",facebook:"1877F2",google:"4285F4",
  tiktok:"000000",x:"000000",apple:"000000",amazon:"FF9900",discord:"5865F2",snapchat:"FFFC00",
  netflix:"E50914",uber:"000000",paypal:"003087",binance:"F0B90B",tinder:"FF4458",viber:"665CAC",
  youtube:"FF0000",signal:"3A76F0",spotify:"1DB954",reddit:"FF4500",airbnb:"FF5A5F",slack:"4A154B",
  github:"181717",twitch:"9146FF",pinterest:"E60023",wechat:"07C160",vk:"0077FF",yandex:"FC3F1D",
  aliexpress:"FF4747",ebay:"E43137",etsy:"F16521",kakaotalk:"FAE100",line:"00B900",naver:"03C75A",
  mailru:"005FF9",deliveroo:"00CCBC",shein:"000000",cryptodotcom:"1199FA",yahoo:"6001D2",
  protonmail:"6D4AFF",gmail:"EA4335",dropbox:"0061FF",openai:"000000",coinbase:"0052FF",
  kucoin:"24AE8F",tencentqq:"EB192D",microsoft:"5E5E5E",outlook:"0078D4",linkedin:"0A66C2",
};

export function svcIconUrl(icon?:string|null, serviceName?:string|null, providerCode?:string|null):string|null {
  return buildServiceIconUrl(icon,serviceName,providerCode);
}
export function svcIconSources(icon?:string|null, serviceName?:string|null, providerCode?:string|null):string[] {
  return buildServiceIconSources(icon,serviceName,providerCode);
}
export function svcPlaceholderColor(icon?:string|null, serviceName?:string|null, providerCode?:string|null):string {
  const key=resolveServiceIconKey(icon,serviceName,providerCode);
  return key ? "#" + (ICON_COLORS[key] ?? "555555") : "hsl(24 90% 52%)";
}
