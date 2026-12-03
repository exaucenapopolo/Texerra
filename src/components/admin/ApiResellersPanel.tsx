import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity, AlertCircle, CheckCircle2, KeyRound, Mail, RefreshCw,
  Send, Users, Wallet, ShoppingBag,
} from "lucide-react";

type ApiReseller = {
  userId: string;
  name: string;
  email: string;
  phone: string;
  balance: number;
  keyActive: boolean;
  keyPrefix: string;
  keyCreatedAt: string | null;
  keyRevokedAt: string | null;
  keyCount: number;
  hasEverUsedApi: boolean;
  lastApiRequestAt: string | null;
  apiOrderCount: number;
  successfulApiOrders: number;
  activeApiOrders: number;
  cancelledApiOrders: number;
  failedApiOrders: number;
  apiSpentEur: number;
  apiGrossVolumeEur: number;
  activeApiAmountEur: number;
  lastApiOrderAt: string | null;
  status: "active_reseller" | "integrated_no_orders" | "generated_not_used" | "revoked";
};

type Invitation = {
  id: string;
  email: string;
  name: string;
  createdAt: string | null;
  status: string;
  registered: boolean;
  hasApiKey: boolean;
};

type DashboardData = {
  summary: {
    totalKeyOwners: number;
    activeKeys: number;
    usedKeys: number;
    resellersWithOrders: number;
    apiOrders: number;
    completedApiOrders: number;
    apiSpentEur: number;
    apiGrossVolumeEur: number;
    activeApiAmountEur?: number;
    trackedKeyRecords: number;
  };
  resellers: ApiReseller[];
  invitations: Invitation[];
  truncated?: boolean;
};

function dateLabel(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

function resellerStatus(status: ApiReseller["status"]): { label: string; classes: string } {
  switch (status) {
    case "active_reseller":
      return { label: "Revendeur actif", classes: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "integrated_no_orders":
      return { label: "API utilisée · sans commande", classes: "bg-blue-50 text-blue-700 border-blue-200" };
    case "generated_not_used":
      return { label: "Clé générée · jamais utilisée", classes: "bg-amber-50 text-amber-800 border-amber-200" };
    default:
      return { label: "Clé révoquée", classes: "bg-gray-100 text-gray-600 border-gray-200" };
  }
}

export default function ApiResellersPanel({ token }: { token: string | null }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [personalMessage, setPersonalMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");

  const load = useCallback(async (quiet = false) => {
    if (!token) {
      setData(null);
      return;
    }
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin/api-resellers", {
        headers: { Authorization: "Bearer " + token },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Impossible de charger les revendeurs API.");
      setData(result as DashboardData);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Impossible de charger les revendeurs API.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredResellers = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return data?.resellers ?? [];
    return (data?.resellers ?? []).filter((item) =>
      [item.name, item.email, item.phone, item.keyPrefix].some((value) => String(value ?? "").toLowerCase().includes(term))
    );
  }, [data, search]);

  const sendInvitation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || !email.trim()) return;
    setSending(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/api-resellers/invite", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: email.trim(),
          name: name.trim(),
          message: personalMessage.trim(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "L'invitation n'a pas pu être envoyée.");
      setNotice(result.message || "Invitation envoyée.");
      setEmail("");
      setName("");
      setPersonalMessage("");
      await load(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "L'invitation n'a pas pu être envoyée.");
    } finally {
      setSending(false);
    }
  };

  const summary = data?.summary;

  return (
    <section className="rounded-2xl border bg-white p-4 sm:p-5 shadow-sm space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-700">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold">Revendeurs et intégrations API</h2>
            <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
              Suivez les comptes qui ont généré une clé, ceux qui utilisent réellement l’API et les partenaires qui passent des commandes depuis leur propre plateforme.
            </p>
          </div>
        </div>
        <button type="button" onClick={() => void load(true)} disabled={!token || refreshing || loading} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">
          <RefreshCw className={"h-3.5 w-3.5 " + (refreshing ? "animate-spin" : "")} />
          Actualiser
        </button>
      </div>

      {error && <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700"><AlertCircle className="h-4 w-4 shrink-0" />{error}</div>}
      {notice && <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800"><CheckCircle2 className="h-4 w-4 shrink-0" />{notice}</div>}

      {loading && !data ? (
        <p className="py-4 text-sm text-muted-foreground">Chargement des comptes API…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            <Metric label="Comptes avec clé" value={summary?.totalKeyOwners ?? 0} icon={<Users className="h-4 w-4" />} />
            <Metric label="Clés actives" value={summary?.activeKeys ?? 0} icon={<KeyRound className="h-4 w-4" />} />
            <Metric label="API déjà utilisée" value={summary?.usedKeys ?? 0} icon={<Activity className="h-4 w-4" />} />
            <Metric label="Revendeurs avec commandes" value={summary?.resellersWithOrders ?? 0} icon={<ShoppingBag className="h-4 w-4" />} />
            <Metric label="Commandes API réussies" value={summary?.completedApiOrders ?? 0} icon={<CheckCircle2 className="h-4 w-4" />} />
            <Metric label="Achats réussis (€)" value={Number(summary?.apiSpentEur ?? 0).toFixed(2)} icon={<Wallet className="h-4 w-4" />} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-3">
            <div className="text-xs text-slate-600">
              <span className="font-semibold text-slate-900">{summary?.apiOrders ?? 0}</span> commandes API enregistrées
            </div>
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
              <Wallet className="h-4 w-4 text-emerald-700" />
              Volume brut : {Number(summary?.apiGrossVolumeEur ?? 0).toFixed(2)} € · Montant engagé : {Number(summary?.activeApiAmountEur ?? 0).toFixed(2)} €
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold">Comptes ayant généré une clé API</h3>
                <p className="mt-1 text-xs text-muted-foreground">Une clé générée ne signifie pas nécessairement que l’intégration a été réalisée. La dernière requête permet de le constater.</p>
              </div>
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher un nom, e-mail ou préfixe…" className="w-full sm:w-72 rounded-lg border px-3 py-2 text-xs" />
            </div>
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full min-w-[1220px] text-xs">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="p-3 text-left">Compte</th>
                    <th className="p-3 text-left">État API</th>
                    <th className="p-3 text-left">Clé créée</th>
                    <th className="p-3 text-left">Dernière requête</th>
                    <th className="p-3 text-right">Commandes</th>
                    <th className="p-3 text-right">Réussies</th>
                    <th className="p-3 text-right">En cours</th>
                    <th className="p-3 text-right">Annulées</th>
                    <th className="p-3 text-right">Achats réussis (€)</th>
                    <th className="p-3 text-right">Volume brut (€)</th>
                    <th className="p-3 text-left">Dernière commande</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredResellers.map((item) => {
                    const status = resellerStatus(item.status);
                    return (
                      <tr key={item.userId} className="border-t align-top hover:bg-slate-50/60">
                        <td className="p-3">
                          <div className="font-semibold text-slate-900">{item.name || "Nom non renseigné"}</div>
                          <div className="mt-1 text-slate-500">{item.email || "E-mail non renseigné"}</div>
                          {item.phone && <div className="mt-1 text-[10px] text-slate-400">{item.phone}</div>}
                          {item.keyPrefix && <div className="mt-1 font-mono text-[10px] text-slate-400">{item.keyPrefix}••••</div>}
                        </td>
                        <td className="p-3">
                          <span className={"inline-block rounded-full border px-2 py-1 text-[10px] font-bold " + status.classes}>{status.label}</span>
                          <div className="mt-1 text-[10px] text-slate-400">{item.keyCount} clé(s) générée(s)</div>
                        </td>
                        <td className="p-3 whitespace-nowrap text-slate-600">{dateLabel(item.keyCreatedAt)}</td>
                        <td className="p-3 whitespace-nowrap text-slate-600">{dateLabel(item.lastApiRequestAt)}</td>
                        <td className="p-3 text-right font-semibold">{item.apiOrderCount}</td>
                        <td className="p-3 text-right text-emerald-700 font-semibold">{item.successfulApiOrders}</td>
                        <td className="p-3 text-right">{item.activeApiOrders}</td>
                        <td className="p-3 text-right">{item.cancelledApiOrders}</td>
                        <td className="p-3 text-right font-semibold">{Number(item.apiSpentEur || 0).toFixed(2)}</td>
                        <td className="p-3 text-right">{Number(item.apiGrossVolumeEur || 0).toFixed(2)}</td>
                        <td className="p-3 whitespace-nowrap text-slate-600">{dateLabel(item.lastApiOrderAt)}</td>
                      </tr>
                    );
                  })}
                  {!filteredResellers.length && <tr><td colSpan={11} className="p-6 text-center text-muted-foreground">Aucun compte avec une clé API pour le moment.</td></tr>}
                </tbody>
              </table>
            </div>
            {data?.truncated && <p className="text-[11px] text-amber-700">L’historique est plafonné pour préserver les performances. Certains anciens enregistrements peuvent ne pas apparaître dans cette vue.</p>}
          </div>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.8fr)]">
            <form onSubmit={sendInvitation} className="rounded-xl border p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Mail className="h-4 w-4 text-orange-700" />
                <h3 className="text-sm font-bold">Inviter un futur partenaire API</h3>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                L’invitation explique comment créer son compte, générer sa propre clé privée et connecter sa plateforme. Une notification est aussi envoyée lorsqu’un compte Texerra existe déjà avec cette adresse.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-slate-700">
                  Adresse e-mail *
                  <input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="developpeur@exemple.com" className="mt-1.5 w-full rounded-lg border px-3 py-2.5 text-sm font-normal" />
                </label>
                <label className="block text-xs font-semibold text-slate-700">
                  Nom (facultatif)
                  <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Nom du développeur ou de l'agence" className="mt-1.5 w-full rounded-lg border px-3 py-2.5 text-sm font-normal" maxLength={120} />
                </label>
              </div>
              <label className="block text-xs font-semibold text-slate-700">
                Message personnalisé (facultatif)
                <textarea value={personalMessage} onChange={(event) => setPersonalMessage(event.target.value)} rows={3} maxLength={1200} placeholder="Ajoutez une courte note personnelle…" className="mt-1.5 w-full rounded-lg border px-3 py-2.5 text-sm font-normal leading-relaxed" />
              </label>
              <button type="submit" disabled={!token || sending || !email.trim()} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50">
                {sending ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {sending ? "Envoi de l’invitation…" : "Envoyer l’invitation par e-mail"}
              </button>
            </form>

            <div className="rounded-xl border p-4 space-y-3">
              <h3 className="text-sm font-bold">Invitations récentes</h3>
              <div className="space-y-2">
                {(data?.invitations ?? []).slice(0, 12).map((invitation) => (
                  <div key={invitation.id} className="flex items-start justify-between gap-3 border-b pb-2 last:border-0">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-800">{invitation.name || invitation.email}</div>
                      {invitation.name && <div className="truncate text-[11px] text-slate-500">{invitation.email}</div>}
                      <div className="mt-1 text-[10px] text-slate-400">{dateLabel(invitation.createdAt)}</div>
                    </div>
                    <div className="shrink-0 text-right">
                      <span className={"text-[10px] font-bold " + (invitation.status === "sent" ? "text-emerald-700" : invitation.status === "failed" ? "text-red-700" : "text-amber-700")}>
                        {invitation.status === "sent" ? "Envoyée" : invitation.status === "failed" ? "Échec" : "En traitement"}
                      </span>
                      {invitation.registered && <div className="mt-1 text-[10px] text-blue-700">Compte existant{invitation.hasApiKey ? " · clé créée" : ""}</div>}
                    </div>
                  </div>
                ))}
                {!data?.invitations?.length && <p className="py-3 text-xs text-muted-foreground">Aucune invitation envoyée pour le moment.</p>}
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Metric({ label, value, icon }: { label: string; value: number | string; icon: React.ReactNode }) {
  return (
    <div className="rounded-xl border bg-slate-50 p-3">
      <div className="flex items-center justify-between gap-2 text-slate-500">
        <span className="text-[10px] font-semibold uppercase tracking-wide">{label}</span>
        <span className="text-orange-700">{icon}</span>
      </div>
      <p className="mt-2 text-xl font-extrabold text-slate-900">{typeof value === "number" ? value.toLocaleString("fr-FR") : value}</p>
    </div>
  );
}
