import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { firestoreDb } from "./firebase-admin.js";

export const DEVELOPER_WEBHOOK_EVENTS = ["order.created", "sms.received", "order.refunded", "order.expired"] as const;
export type DeveloperWebhookEvent = typeof DEVELOPER_WEBHOOK_EVENTS[number];
type EncryptedSecret = { secretCiphertext: string; secretIv: string; secretTag: string };

function encryptionKey(): Buffer {
  const configured = String(process.env.TEXERRA_WEBHOOK_ENCRYPTION_KEY ?? "").trim();
  if (/^[a-fA-F0-9]{64}$/.test(configured)) return Buffer.from(configured, "hex");
  // Utilise la clé privée déjà présente dans la configuration Firebase serveur :
  // aucune nouvelle variable Vercel n'est nécessaire.
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("webhook_encryption_not_configured");
  let privateKey = "";
  try { privateKey = String(JSON.parse(raw).private_key ?? ""); } catch { /* Config Firebase invalide. */ }
  if (privateKey.length < 64) throw new Error("webhook_encryption_not_configured");
  return createHash("sha256").update("texerra-webhook-encryption-v1\0").update(privateKey).digest();
}

export function encryptWebhookSecret(secret: string): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return { secretCiphertext: ciphertext.toString("base64"), secretIv: iv.toString("base64"), secretTag: cipher.getAuthTag().toString("base64") };
}
function decryptWebhookSecret(value: EncryptedSecret): string {
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(value.secretIv, "base64"));
  decipher.setAuthTag(Buffer.from(value.secretTag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(value.secretCiphertext, "base64")), decipher.final()]).toString("utf8");
}

function isPrivateAddress(address: string): boolean {
  const value = address.toLowerCase();
  if (isIP(value) === 6) {
    if (value === "::" || value === "::1" || value.startsWith("fc") || value.startsWith("fd") ||
        value.startsWith("fe8") || value.startsWith("fe9") || value.startsWith("fea") ||
        value.startsWith("feb") || value.startsWith("ff")) return true;
    if (value.startsWith("::ffff:")) return isPrivateAddress(value.slice(7));
    return false;
  }
  if (isIP(value) !== 4) return true;
  const p = value.split(".").map(Number);
  return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 || p[0] === 240 ||
    (p[0] === 100 && p[1] >= 64 && p[1] <= 127) ||
    (p[0] === 169 && p[1] === 254) ||
    (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && (p[1] === 168 || p[1] === 0 || (p[1] === 88 && p[2] === 99))) ||
    (p[0] === 198 && (p[1] === 18 || p[1] === 19 || p[1] === 51 && p[2] === 100)) ||
    (p[0] === 203 && p[1] === 0 && p[2] === 113);
}

async function resolvePublicWebhookUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("URL de webhook invalide.");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("Saisissez une URL complète et valide."); }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || !hostname || isIP(hostname)) {
    throw new Error("Le webhook doit être une URL HTTPS publique, sans identifiant intégré.");
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") ||
      hostname.endsWith(".internal") || hostname.endsWith(".test") || hostname.endsWith(".invalid")) {
    throw new Error("Cette adresse de webhook n’est pas autorisée.");
  }
  let addresses: Array<{ address: string; family: number }>;
  try { addresses = await lookup(hostname, { all: true, verbatim: true }); }
  catch { throw new Error("Le domaine du webhook n’a pas pu être vérifié."); }
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error("L’adresse du webhook doit pointer uniquement vers des serveurs publics.");
  }
  return { url, hostname, address: addresses[0].address, family: addresses[0].family };
}

export async function validateDeveloperWebhookUrl(value: unknown): Promise<string> {
  const resolved = await resolvePublicWebhookUrl(value);
  return resolved.url.toString();
}

function sendWebhookRequest(url: URL, hostname: string, address: string, family: number, body: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    // La requête utilise exactement l'adresse IP vérifiée, ce qui évite une seconde résolution DNS.
    const pinnedLookup = ((...args: any[]) => {
      const callback = args[args.length - 1] as (error: NodeJS.ErrnoException | null, address: string, family: number) => void;
      callback(null, address, family);
    }) as any;
    const request = httpsRequest(url, {
      method: "POST",
      headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
      servername: hostname,
      lookup: pinnedLookup,
      timeout: 3000,
    }, (response) => {
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 4096) request.destroy(new Error("webhook_response_too_large"));
      });
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    request.on("timeout", () => request.destroy(new Error("webhook_timeout")));
    request.on("error", reject);
    request.end(body);
  });
}

export async function dispatchDeveloperWebhook(userId: string, event: DeveloperWebhookEvent, data: Record<string, unknown>): Promise<void> {
  try {
    const userSnapshot = await firestoreDb.collection("users").doc(userId).get();
    const config = userSnapshot.data()?.developerWebhook as ({ enabled?: boolean; url?: string; events?: string[] } & Partial<EncryptedSecret>) | undefined;
    if (!config?.enabled || !config.url || !config.events?.includes(event) ||
        !config.secretCiphertext || !config.secretIv || !config.secretTag) return;

    const resolved = await resolvePublicWebhookUrl(config.url);
    const secret = decryptWebhookSecret(config as EncryptedSecret);
    const id = randomUUID();
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id, event, createdAt: new Date().toISOString(), data });
    const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
    const baseRecord = { id, userId, event, url: resolved.url.toString(), createdAt: new Date().toISOString() };

    try {
      const status = await sendWebhookRequest(resolved.url, resolved.hostname, resolved.address, resolved.family, body, {
        "Content-Type": "application/json",
        "X-Texerra-Event": event,
        "X-Texerra-Delivery": id,
        "X-Texerra-Signature": `t=${timestamp},v1=${signature}`,
      });
      await firestoreDb.collection("webhook_deliveries").doc(id).set({
        ...baseRecord, status: status >= 200 && status < 300 ? "delivered" : "failed",
        httpStatus: status, completedAt: new Date().toISOString(),
      });
    } catch (error) {
      await firestoreDb.collection("webhook_deliveries").doc(id).set({
        ...baseRecord, status: "failed",
        error: error instanceof Error ? error.message.slice(0, 250) : "Erreur réseau",
        completedAt: new Date().toISOString(),
      });
    }
  } catch (error) {
    // Un webhook en échec ne doit jamais annuler une opération Texerra.
    console.error("[developer-webhooks] delivery failed:", error);
  }
}
