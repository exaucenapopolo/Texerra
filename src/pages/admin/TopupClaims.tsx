import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Loader2, MessageSquare, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useAuth } from "../../lib/auth-context.js";

type Claim = {
  id: string;
  topupId: string;
  customerName?: string;
  customerEmail?: string;
  amountEur?: number;
  provider?: string;
  method?: string;
  reference?: string;
  status: string;
  lastMessage?: string;
  lastMessageAt?: string;
  lastProviderCheckAt?: string;
  lastProviderStatus?: string;
  decision?: string | null;
  adminDecisionNote?: string | null;
};
type ClaimMessage = {
  id: string;
  authorRole: string;
  authorName?: string;
  message: string;
  createdAt: string;
  attachments?: Array<{ name: string; url: string; contentType?: string }>;
};
type ClaimDetail = {
  claim: Claim;
  topup: {
    id: string;
    amountEur: number;
    requestedAmountEur: number;
    status: string;
    provider?: string;
    method?: string;
    reference?: string;
    createdAt?: string;
    creditedAt?: string;
    creditSource?: string;
    manualCreditReason?: string;
  };
  messages: ClaimMessage[];
};

export default function AdminTopupClaimsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [status, setStatus] = useState("open");
  const [selectedId, setSelectedId] = useState("");
  const [reply, setReply] = useState("");
  const [reason, setReason] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [error, setError] = useState("");
  const [providerFeedback, setProviderFeedback] = useState("");
  const token = async () => user?.getIdToken();

  const list = useQuery<{ claims: Claim[] }>({
    queryKey: ["/api/support/admin/topup-claims", status],
    queryFn: async () => {
      const t = await token();
      const response = await fetch("/api/support/admin/topup-claims?status=" + status, {
        headers: t ? { Authorization: "Bearer " + t } : {},
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Chargement impossible.");
      return data;
    },
    enabled: !!user,
    refetchInterval: 30_000,
  });

  const claims = list.data?.claims ?? [];
  const activeId = selectedId || claims[0]?.id || "";
  const detail = useQuery<ClaimDetail>({
    queryKey: ["/api/support/admin/topup-claims", activeId],
    queryFn: async () => {
      const t = await token();
      const response = await fetch("/api/support/admin/topup-claims/" + encodeURIComponent(activeId), {
        headers: t ? { Authorization: "Bearer " + t } : {},
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Lecture impossible.");
      return data;
    },
    enabled: !!user && !!activeId,
    refetchInterval: 30_000,
  });

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["/api/support/admin/topup-claims"] });
    await qc.invalidateQueries({ queryKey: ["admin-topups"] });
    await qc.invalidateQueries({ queryKey: ["admin-stats"] });
    await qc.invalidateQueries({ queryKey: ["/api/me"] });
    await qc.invalidateQueries({ queryKey: ["/api/topups"] });
  };

  const replyMutation = useMutation({
    mutationFn: async () => {
      const t = await token();
      const response = await fetch("/api/support/admin/topup-claims/" + encodeURIComponent(activeId) + "/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) },
        body: JSON.stringify({ message: reply }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Réponse impossible.");
      return data;
    },
    onSuccess: async () => {
      setReply("");
      setError("");
      await refresh();
      await qc.invalidateQueries({ queryKey: ["/api/support/admin/topup-claims", activeId] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Réponse impossible."),
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      const t = await token();
      const response = await fetch("/api/topups/admin/" + encodeURIComponent(activeId) + "/verify", {
        method: "POST",
        headers: t ? { Authorization: "Bearer " + t } : {},
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Vérification impossible.");
      return data;
    },
    onSuccess: async (data) => {
      setError("");
      setProviderFeedback(
        "Statut retourné par le fournisseur : " + String(data.providerStatus || data.status) +
        " · Statut Texerra : " + String(data.status) +
        (data.credited ? " · Solde crédité." : " · Aucun crédit effectué.")
      );
      await refresh();
      await qc.invalidateQueries({ queryKey: ["/api/support/admin/topup-claims", activeId] });
    },
    onError: (reason) => {
      setProviderFeedback("");
      setError(reason instanceof Error ? reason.message : "Vérification impossible.");
    },
  });

  const creditMutation = useMutation({
    mutationFn: async () => {
      const t = await token();
      const response = await fetch("/api/topups/admin/" + encodeURIComponent(activeId) + "/credit", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) },
        body: JSON.stringify({ reason, note: decisionNote }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Crédit manuel impossible.");
      return data;
    },
    onSuccess: async (data) => {
      setReason("");
      setDecisionNote("");
      setError("");
      setProviderFeedback("Crédit manuel effectué : " + Number(data.amountEur || 0).toFixed(4) + " € sur la recharge originale.");
      await refresh();
      await qc.invalidateQueries({ queryKey: ["/api/support/admin/topup-claims", activeId] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Crédit manuel impossible."),
  });

  const rejectMutation = useMutation({
    mutationFn: async () => {
      const t = await token();
      const response = await fetch("/api/support/admin/topup-claims/" + encodeURIComponent(activeId) + "/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) },
        body: JSON.stringify({ decision: "rejected", note: decisionNote }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Refus impossible.");
      return data;
    },
    onSuccess: async () => {
      setDecisionNote("");
      setError("");
      setProviderFeedback("Réclamation refusée. Le motif a été envoyé au client par e-mail et ajouté à son dossier.");
      await refresh();
      await qc.invalidateQueries({ queryKey: ["/api/support/admin/topup-claims", activeId] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Refus impossible."),
  });

  const statusMutation = useMutation({
    mutationFn: async (nextStatus: string) => {
      const t = await token();
      const response = await fetch("/api/support/admin/topup-claims/" + encodeURIComponent(activeId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) },
        body: JSON.stringify({ status: nextStatus }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Mise à jour impossible.");
      return data;
    },
    onSuccess: async () => {
      await refresh();
      await qc.invalidateQueries({ queryKey: ["/api/support/admin/topup-claims", activeId] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Mise à jour impossible."),
  });

  const selected = detail.data?.claim;
  const topup = detail.data?.topup;
  const messages = detail.data?.messages ?? [];
  const statusLabel = (value: string) => ({
    open: "Ouverte",
    in_progress: "En cours",
    resolved: "Résolue",
    closed: "Clôturée",
  }[value] || value);

  return (
    <main className="min-h-screen bg-[#f5f3ee] p-4 sm:p-7">
      <div className="mx-auto max-w-7xl">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
          <div>
            <a href="/admin" className="inline-flex items-center gap-2 text-xs font-bold text-[#9a4c2d]">
              <ArrowLeft className="h-3 w-3" /> Administration
            </a>
            <h1 className="mt-2 text-2xl font-black text-[#29231f]">Réclamations de dépôt</h1>
            <p className="mt-1 text-xs text-gray-500">Preuves clients, vérification du fournisseur et régularisation comptable.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href="/admin/support" className="rounded-lg border bg-white px-3 py-2 text-xs font-semibold text-[#725f50]">Tickets des commandes SMS</a>
            </div>
          </div>
          <select value={status} onChange={(event) => {
            setStatus(event.target.value);
            setSelectedId("");
            setError("");
            setProviderFeedback("");
          }} className="rounded-xl border bg-white px-3 py-2 text-sm">
            <option value="open">Ouvertes</option>
            <option value="in_progress">En cours</option>
            <option value="resolved">Résolues</option>
            <option value="closed">Clôturées</option>
            <option value="all">Toutes</option>
          </select>
        </div>

        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          <section className="space-y-2 rounded-2xl border bg-white p-3">
            {list.isLoading ? <p className="p-4 text-sm text-gray-500">Chargement…</p> : claims.map((claim) => (
              <button
                key={claim.id}
                onClick={() => {
                  setSelectedId(claim.id);
                  setError("");
                  setProviderFeedback("");
                  setReason("");
                  setDecisionNote("");
                }}
                className={"w-full rounded-xl border p-3 text-left " + (activeId === claim.id ? "border-[#b95634] bg-[#fff7f1]" : "border-gray-100 hover:bg-gray-50")}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#29231f]">{claim.customerName || "Client"}</span>
                  <span className="text-[10px] text-gray-500">{statusLabel(claim.status)}</span>
                </div>
                <p className="mt-1 text-sm font-black text-[#9a4c2d]">{Number(claim.amountEur || 0).toFixed(2)} €</p>
                <p className="mt-1 truncate text-[11px] text-gray-500">{claim.customerEmail || "E-mail absent"}</p>
                <p className="mt-1 line-clamp-2 text-[11px] text-gray-500">{claim.lastMessage || "Nouvelle réclamation"}</p>
                <p className="mt-2 text-[10px] text-gray-400">{claim.lastMessageAt ? new Date(claim.lastMessageAt).toLocaleString("fr-FR") : claim.id}</p>
              </button>
            ))}
            {!list.isLoading && !claims.length && <p className="p-4 text-xs text-gray-500">Aucune réclamation dans cette vue.</p>}
            {list.isError && <p className="p-3 text-xs text-red-700">{(list.error as Error).message}</p>}
          </section>

          <section className="min-h-[560px] rounded-2xl border bg-white p-4 sm:p-5">
            {!activeId ? (
              <div className="flex h-full items-center justify-center text-sm text-gray-500"><MessageSquare className="mr-2 h-4 w-4" />Sélectionnez une réclamation.</div>
            ) : detail.isLoading ? (
              <p className="text-sm text-gray-500">Chargement du dossier…</p>
            ) : selected && topup ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
                  <div>
                    <h2 className="font-extrabold text-[#29231f]">{selected.customerName || "Client"} · {Number(topup.requestedAmountEur || selected.amountEur || 0).toFixed(2)} €</h2>
                    <p className="mt-1 text-xs text-gray-500">{selected.customerEmail} · {topup.provider || selected.provider || "Prestataire"} · {topup.method || selected.method || "Moyen de paiement"}</p>
                    <p className="mt-1 text-[10px] text-gray-400">Recharge {topup.id} · Référence {topup.reference || selected.reference || "—"} · Statut {topup.status}</p>
                    <p className="mt-1 text-[10px] text-gray-400">Créée : {topup.createdAt ? new Date(topup.createdAt).toLocaleString("fr-FR") : "—"}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => verifyMutation.mutate()} disabled={verifyMutation.isPending || topup.status === "completed"} className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[11px] font-bold text-blue-800 disabled:opacity-50">
                      {verifyMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                      Vérifier chez le fournisseur
                    </button>
                    <button onClick={() => statusMutation.mutate("in_progress")} disabled={statusMutation.isPending} className="rounded-lg border px-3 py-2 text-[11px] font-bold">Prendre en charge</button>
                    <button onClick={() => statusMutation.mutate("resolved")} disabled={statusMutation.isPending} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-bold text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Résoudre
                    </button>
                  </div>
                </div>

                {providerFeedback && <p className="mt-3 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs leading-5 text-blue-800">{providerFeedback}</p>}
                {error && <p className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</p>}

                <section className="mt-4 rounded-xl border border-[#e7dfd4] bg-[#faf8f4] p-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#51483e]"><ShieldCheck className="h-4 w-4" /> Régularisation comptable</div>
                  <p className="mt-2 text-xs leading-5 text-[#625b52]">
                    Montant demandé à l’origine : <strong>{Number(topup.requestedAmountEur || selected.amountEur || 0).toFixed(4)} €</strong>.
                    Le crédit manuel mettra à jour cette recharge existante et non une nouvelle recharge, afin que les statistiques restent cohérentes.
                  </p>
                  {topup.creditSource === "manual_admin" && <p className="mt-2 text-xs font-semibold text-emerald-700">Déjà créditée manuellement · {topup.manualCreditReason || "Motif enregistré."}</p>}
                  <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={1000} placeholder="Motif comptable obligatoire : paiement débité, preuve vérifiée…" className="mt-3 w-full rounded-xl border bg-white p-3 text-xs outline-none focus:border-[#b95634]" />
                  <textarea value={decisionNote} onChange={(event) => setDecisionNote(event.target.value)} rows={2} maxLength={1200} placeholder="Note à transmettre au client (facultative si vous créditez le dépôt, obligatoire en cas de refus)…" className="mt-2 w-full rounded-xl border bg-white p-3 text-xs outline-none focus:border-[#b95634]" />
                  <button
                    onClick={() => {
                      if (window.confirm("Confirmer le crédit manuel de " + Number(topup.requestedAmountEur || selected.amountEur || 0).toFixed(4) + " € sur le portefeuille de ce client ? Cette action est enregistrée et ne peut pas être répétée.")) creditMutation.mutate();
                    }}
                    disabled={creditMutation.isPending || topup.status === "completed" || !!topup.creditedAt || reason.trim().length < 5}
                    className="mt-2 inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-2.5 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {creditMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                    Créditer le montant demandé
                  </button>
                  <button
                    onClick={() => {
                      if (window.confirm("Refuser cette réclamation ? Le motif sera envoyé au client par e-mail et conservé dans son dossier.")) rejectMutation.mutate();
                    }}
                    disabled={rejectMutation.isPending || creditMutation.isPending || topup.status === "completed" || !!topup.creditedAt || decisionNote.trim().length < 8}
                    className="mt-2 ml-2 inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-bold text-red-700 disabled:opacity-40"
                  >
                    {rejectMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    Refuser avec motif obligatoire
                  </button>
                </section>

                <div className="my-4 max-h-[430px] space-y-3 overflow-y-auto">
                  {messages.map((msg) => (
                    <div key={msg.id} className={"max-w-[95%] rounded-xl p-3 " + (msg.authorRole === "support" ? "mr-auto bg-[#f3f0e9]" : "ml-auto bg-[#fff1e7]")}>
                      <div className="mb-1 flex justify-between gap-3 text-[10px] font-bold text-gray-500">
                        <span>{msg.authorRole === "support" ? "Équipe Texerra" : msg.authorName || "Client"}</span>
                        <span>{msg.createdAt ? new Date(msg.createdAt).toLocaleString("fr-FR") : ""}</span>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-[#29231f]">{msg.message}</p>
                      {msg.attachments?.length ? (
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {msg.attachments.map((file) => (
                            <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border bg-white">
                              <img src={file.url} alt={file.name} className="h-32 w-full object-cover" />
                              <span className="block truncate px-2 py-1.5 text-[10px] font-semibold text-gray-600">{file.name}</span>
                            </a>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>

                <div className="border-t pt-4">
                  <textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={3} maxLength={2000} placeholder="Votre réponse au client…" className="w-full rounded-xl border p-3 text-sm outline-none focus:border-[#b95634]" />
                  <div className="mt-2 flex justify-end">
                    <button onClick={() => replyMutation.mutate()} disabled={replyMutation.isPending || reply.trim().length < 2} className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">
                      {replyMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Envoyer la réponse
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-sm text-gray-500">{detail.isError ? (detail.error as Error).message : "Dossier indisponible."}</p>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
