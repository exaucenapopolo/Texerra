import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Copy, Loader2, RefreshCw, ShieldCheck, Trash2, Webhook } from "lucide-react";
import { useAuth } from "../lib/auth-context.js";

type EventName = "order.created" | "sms.received" | "order.refunded" | "order.expired";
type Delivery = { id: string; event: string; status: string; httpStatus?: number | null; createdAt?: string | null };
type ApiResult<T> = { ok?: boolean; data?: T; error?: { message?: string } };
const EVENT_OPTIONS: Array<{ id: EventName; title: string; text: string }> = [
  { id: "order.created", title: "Commande créée", text: "Un numéro vient d’être attribué." },
  { id: "sms.received", title: "SMS reçu", text: "Le code et le message sont disponibles." },
  { id: "order.refunded", title: "Remboursement confirmé", text: "Le montant est recrédité sur le portefeuille." },
  { id: "order.expired", title: "Commande expirée", text: "La commande a expiré et le remboursement a été traité." },
];
async function readJson<T>(response: Response): Promise<ApiResult<T>> { return response.json().catch(() => ({} as ApiResult<T>)); }

export default function DeveloperWebhookManager() {
  const { user } = useAuth();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<EventName[]>(["order.created", "sms.received", "order.refunded", "order.expired"]);
  const [enabled, setEnabled] = useState(false);
  const [secret, setSecret] = useState("");
  const [deliveries, setDeliveries] = useState<Delivery[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!user) { setLoading(false); return; }
    setLoading(true); setError("");
    try {
      const token = await user.getIdToken();
      const [configResponse, historyResponse] = await Promise.all([
        fetch("/api/developer/webhook", { headers: { Authorization: "Bearer " + token } }),
        fetch("/api/developer/webhook/deliveries", { headers: { Authorization: "Bearer " + token } }),
      ]);
      const config = await readJson<{ url?: string; events?: EventName[]; enabled?: boolean }>(configResponse);
      const history = await readJson<Delivery[]>(historyResponse);
      if (!configResponse.ok) throw new Error(config.error?.message || "Impossible de charger la configuration.");
      setUrl(config.data?.url || "");
      setEvents(config.data?.events?.length ? config.data.events : ["order.created", "sms.received", "order.refunded", "order.expired"]);
      setEnabled(config.data?.enabled === true);
      setDeliveries(Array.isArray(history.data) ? history.data : []);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Chargement impossible."); }
    finally { setLoading(false); }
  }, [user]);
  useEffect(() => { void load(); }, [load]);

  const save = async (rotateSecret = false) => {
    if (!user) return;
    setSaving(true); setError(""); setNotice(""); setSecret("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/webhook", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ url, events, rotateSecret }),
      });
      const result = await readJson<{ secret?: string }>(response);
      if (!response.ok) throw new Error(result.error?.message || "Enregistrement impossible.");
      setEnabled(true); setSecret(result.data?.secret || "");
      setNotice(result.data?.secret ? "Secret généré. Copiez-le maintenant : il ne sera plus affiché." : "Configuration enregistrée.");
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Enregistrement impossible."); }
    finally { setSaving(false); }
  };

  const disable = async () => {
    if (!user || !window.confirm("Désactiver ce webhook ?")) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/webhook", { method: "DELETE", headers: { Authorization: "Bearer " + token } });
      const result = await readJson<{ enabled: boolean }>(response);
      if (!response.ok) throw new Error(result.error?.message || "Désactivation impossible.");
      setEnabled(false); setNotice("Webhook désactivé."); await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Désactivation impossible."); }
    finally { setSaving(false); }
  };

  const copySecret = async () => {
    try { await navigator.clipboard.writeText(secret); setNotice("Secret copié. Conservez-le dans les secrets de votre serveur."); }
    catch { setError("Copie automatique indisponible. Sélectionnez le secret et copiez-le manuellement."); }
  };

  return (
    <section className="rounded-2xl p-5 sm:p-6 space-y-4" style={{ background: "#FFFFFF", border: "1px solid #D9D2C6" }}>
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "#E6EDF0", color: "#416477" }}><Webhook className="w-5 h-5" /></div>
        <div className="min-w-0 flex-1"><h3 className="text-sm font-extrabold text-gray-900">Webhooks développeur</h3><p className="text-xs text-gray-500 mt-1">Recevez les événements de vos commandes sur votre serveur sans interroger l’API en boucle.</p></div>
        {enabled && <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 rounded-full px-2.5 py-1">Actif</span>}
      </div>
      {!user ? <p className="text-sm text-gray-600">Connectez-vous pour configurer les webhooks.</p> : loading ? <div className="flex items-center gap-2 py-3 text-sm text-gray-500"><Loader2 className="w-4 h-4 animate-spin"/> Chargement…</div> : <>
        <label className="block space-y-1.5"><span className="text-xs font-bold text-gray-700">URL HTTPS de réception</span><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.monsite.com/webhooks/texerra" className="w-full rounded-xl border border-gray-200 px-3 py-3 text-sm outline-none focus:border-orange-400"/></label>
        <div className="space-y-2"><p className="text-xs font-bold text-gray-700">Événements à recevoir</p>{EVENT_OPTIONS.map((event) => <label key={event.id} className="flex items-start gap-3 rounded-xl p-3" style={{ background: "#F7F4ED" }}><input type="checkbox" checked={events.includes(event.id)} onChange={() => setEvents((current) => current.includes(event.id) ? current.filter((item) => item !== event.id) : [...current, event.id])} className="mt-0.5 accent-orange-700"/><span><span className="block text-xs font-bold text-gray-800">{event.title}</span><span className="block text-[11px] text-gray-500 mt-0.5">{event.text}</span></span></label>)}</div>
        <div className="flex flex-wrap gap-2"><button type="button" disabled={saving || !url.trim() || events.length === 0} onClick={() => void save(false)} className="inline-flex items-center gap-2 rounded-xl px-4 py-3 text-xs font-bold text-white disabled:opacity-50" style={{ background: "#B95634" }}>{saving ? <Loader2 className="w-4 h-4 animate-spin"/> : <ShieldCheck className="w-4 h-4"/>}{enabled ? "Enregistrer" : "Activer le webhook"}</button>{enabled && <button type="button" disabled={saving} onClick={() => void save(true)} className="inline-flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-3 text-xs font-bold text-gray-700 disabled:opacity-50"><RefreshCw className="w-4 h-4"/> Régénérer le secret</button>}{enabled && <button type="button" disabled={saving} onClick={() => void disable()} className="inline-flex items-center gap-2 rounded-xl border border-red-200 px-4 py-3 text-xs font-bold text-red-700 disabled:opacity-50"><Trash2 className="w-4 h-4"/> Désactiver</button>}</div>
      </>}
      {secret && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2"><p className="text-xs font-bold text-amber-900">Secret de signature — affiché une seule fois</p><code className="block text-xs break-all text-amber-950 select-all">{secret}</code><button type="button" onClick={() => void copySecret()} className="inline-flex items-center gap-2 rounded-lg bg-white border border-amber-200 px-3 py-2 text-xs font-bold text-amber-900"><Copy className="w-3.5 h-3.5"/> Copier le secret</button></div>}
      <div className="rounded-xl p-3 text-[11px] leading-relaxed text-gray-600" style={{ background: "#F7F4ED" }}>Chaque livraison est signée en HMAC-SHA256 via <code>X-Texerra-Signature</code>. Vérifiez la signature sur votre serveur et dédupliquez avec <code>X-Texerra-Delivery</code>. Les redirections HTTP ne sont pas suivies.</div>
      <div className="space-y-2"><div className="flex items-center justify-between"><p className="text-xs font-bold text-gray-800">Livraisons récentes</p><button type="button" onClick={() => void load()} className="text-[11px] font-bold text-orange-800">Actualiser</button></div>{deliveries.length === 0 ? <p className="text-xs text-gray-500">Aucune livraison enregistrée.</p> : deliveries.slice(0, 8).map((item) => <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-gray-100 px-3 py-2"><span><span className="block text-xs font-semibold text-gray-800">{item.event}</span><span className="block text-[10px] text-gray-500">{item.createdAt ? new Date(item.createdAt).toLocaleString("fr-FR") : item.id}</span></span><span className={`text-[10px] font-bold ${item.status === "delivered" ? "text-emerald-700" : "text-red-700"}`}>{item.status === "delivered" ? "Livré" : `Échec${item.httpStatus ? ` · ${item.httpStatus}` : ""}`}</span></div>)}</div>
      {notice && <p className="text-xs text-emerald-700">{notice}</p>}{error && <p className="flex items-start gap-2 text-xs text-red-700"><AlertCircle className="w-4 h-4 shrink-0"/>{error}</p>}
    </section>
  );
}
