import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, LifeBuoy, Loader2, MessageCircle, Send } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "../lib/auth-context.js";
import { useMeta } from "../lib/use-meta.js";
import { SupportMessenger } from "../components/support/SupportMessenger.js";

const CLOUDINARY_UPLOAD_ENDPOINT = "https://api.cloudinary.com/v1_1/do83voiqy/image/upload";
const CLOUDINARY_UPLOAD_PRESET = "afrikdigitalo_upload";
type UploadedSupportImage = { name: string; url: string; contentType: string };

async function uploadSupportImage(file: File): Promise<UploadedSupportImage> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Format non accepté. Utilisez JPG, PNG ou WEBP.");
  if (file.size > 8 * 1024 * 1024) throw new Error("Chaque capture doit faire 8 Mo maximum.");
  const form = new FormData();
  form.append("file", file);
  form.append("upload_preset", CLOUDINARY_UPLOAD_PRESET);
  const response = await fetch(CLOUDINARY_UPLOAD_ENDPOINT, { method: "POST", body: form });
  const data = await response.json().catch(() => ({}));
  const secureUrl = String(data?.secure_url || "");
  if (!response.ok || !secureUrl.startsWith("https://res.cloudinary.com/do83voiqy/image/upload/")) {
    throw new Error(data?.error?.message || "Impossible d’envoyer cette capture sur Cloudinary.");
  }
  return { name: file.name, url: secureUrl, contentType: file.type };
}

type OrderInfo = { id: string; serviceName?: string; serviceCode?: string; status: string; createdAt?: string; phoneNumber?: string };
type Message = { id: string; authorRole: "customer" | "support"; authorName?: string; message: string; createdAt: string; attachments?: UploadedSupportImage[] };
type TicketPayload = { order: OrderInfo; ticket: { status: string } | null; messages: Message[] };

function OrderSupportPage() {
  useMeta({ title: "Assistance sur une commande — Texerra SMS", description: "Échangez avec l’équipe Texerra au sujet d’une commande précise.", canonical: "https://texerra.site/support", noindex: true });
  const { user } = useAuth();
  const qc = useQueryClient();
  const [orderId, setOrderId] = useState(() => new URLSearchParams(window.location.search).get("order") || "");
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const ordersQuery = useQuery<OrderInfo[]>({
    queryKey: ["/api/orders"],
    queryFn: async () => {
      const token = await user?.getIdToken();
      const response = await fetch("/api/orders", { headers: token ? { Authorization: "Bearer " + token } : {} });
      if (!response.ok) throw new Error("Impossible de charger vos commandes.");
      return response.json();
    },
    enabled: !!user,
  });
  const orders = ordersQuery.data ?? [];
  useEffect(() => { if (!orderId && orders.length) setOrderId(orders[0].id); }, [orderId, orders]);
  const selectedOrder = useMemo(() => orders.find((order) => order.id === orderId), [orders, orderId]);
  const ticketQuery = useQuery<TicketPayload>({
    queryKey: ["/api/support/orders", orderId],
    queryFn: async () => {
      const token = await user?.getIdToken();
      const response = await fetch("/api/support/orders/" + encodeURIComponent(orderId), { headers: token ? { Authorization: "Bearer " + token } : {} });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Impossible de charger cette demande.");
      return payload;
    },
    enabled: !!user && !!orderId,
    refetchInterval: 20_000,
  });
  const sendMutation = useMutation({
    mutationFn: async () => {
      const token = await user?.getIdToken();
      const attachments = await Promise.all(files.map(uploadSupportImage));
      const response = await fetch("/api/support/orders/" + encodeURIComponent(orderId), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify({ message, attachments }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Envoi impossible.");
      return payload;
    },
    onSuccess: async () => {
      setMessage("");
      setFiles([]);
      setNotice("Votre message a été transmis à l’équipe Texerra.");
      setError("");
      await qc.invalidateQueries({ queryKey: ["/api/support/orders", orderId] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Envoi impossible."),
  });
  const ticket = ticketQuery.data?.ticket;
  const messages = ticketQuery.data?.messages ?? [];
  const currentOrder = ticketQuery.data?.order ?? selectedOrder;
  return (
    <main className="min-h-screen bg-[#f7f5ef] px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <Link href="/dashboard" className="mb-5 inline-flex items-center gap-2 text-xs font-bold text-[#725f50]"><ArrowLeft className="h-4 w-4"/> Retour au tableau de bord</Link>
        <div className="mb-6 flex items-center gap-3"><div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f8e9df] text-[#b95634]"><LifeBuoy className="h-6 w-6"/></div><div><p className="text-xs font-bold uppercase tracking-wider text-[#b95634]">Centre d’assistance</p><h1 className="text-2xl font-black text-[#29231f]">Aide liée à une commande</h1></div></div>
        <section className="rounded-2xl border border-[#e4ded3] bg-white p-4 sm:p-5">
          <label className="mb-2 block text-xs font-bold text-[#51483e]">Commande concernée</label>
          <select value={orderId} onChange={(event) => { setOrderId(event.target.value); setNotice(""); setError(""); }} className="w-full rounded-xl border border-[#ded7cb] bg-white px-3 py-3 text-sm">
            <option value="">Choisir une commande</option>
            {orders.map((order) => <option key={order.id} value={order.id}>{order.serviceName || order.serviceCode || "Commande"} · {order.createdAt ? new Date(order.createdAt).toLocaleDateString("fr-FR") : order.id.slice(0,8)} · {order.status}</option>)}
          </select>
          {ordersQuery.isLoading && <p className="mt-2 text-xs text-gray-500">Chargement de vos commandes…</p>}
          {ordersQuery.isError && <p className="mt-2 text-xs text-red-700">{(ordersQuery.error as Error).message}</p>}
        </section>
        {currentOrder && <section className="mt-4 rounded-2xl border border-[#e4ded3] bg-white p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eee9e0] pb-3"><div><p className="text-sm font-extrabold text-[#29231f]">{currentOrder.serviceName || currentOrder.serviceCode || "Commande Texerra"}</p><p className="mt-1 text-[11px] text-gray-500">{currentOrder.phoneNumber || ""} · Réf. {currentOrder.id}</p></div>{ticket && <span className="rounded-full bg-[#f7f4ed] px-3 py-1 text-[10px] font-bold text-[#51483e]">{ticket.status === "resolved" ? "Résolue" : ticket.status === "closed" ? "Clôturée" : ticket.status === "in_progress" ? "En cours de traitement" : "Ouverte"}</span>}</div>
          <div className="my-4 space-y-3">
            {ticketQuery.isLoading ? <p className="text-xs text-gray-500">Chargement de la conversation…</p> : messages.length ? messages.map((item) => <div key={item.id} className={`max-w-[90%] rounded-2xl p-3 ${item.authorRole === "support" ? "mr-auto bg-[#f3f0e9]" : "ml-auto bg-[#fceee5]"}`}><div className="mb-1 flex items-center justify-between gap-3 text-[10px] font-bold text-[#776b5d]"><span>{item.authorRole === "support" ? "Équipe Texerra" : "Vous"}</span><span>{item.createdAt ? new Date(item.createdAt).toLocaleString("fr-FR") : ""}</span></div><p className="whitespace-pre-wrap break-words text-sm leading-6 text-[#29231f]">{item.message}</p>{item.attachments?.length ? <div className="mt-3 grid grid-cols-2 gap-2">{item.attachments.map((file) => <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border bg-white"><img src={file.url} alt={file.name} className="h-28 w-full object-cover"/><span className="block truncate px-2 py-1 text-[10px]">{file.name}</span></a>)}</div> : null}</div>) : <div className="rounded-xl bg-[#faf8f4] p-4 text-xs leading-5 text-[#625b52]"><MessageCircle className="mb-2 h-5 w-5 text-[#b95634]"/>Expliquez précisément ce qui s’est passé. Le contexte de cette commande sera transmis avec votre message pour éviter de vous demander les mêmes informations.</div>}
          </div>
          <label className="mb-2 block text-xs font-bold text-[#51483e]">Votre message</label>
          <textarea value={message} onChange={(event) => setMessage(event.target.value)} rows={4} maxLength={2000} placeholder="Décrivez le problème rencontré sur cette commande…" className="w-full resize-y rounded-xl border border-[#ded7cb] px-3 py-3 text-sm outline-none focus:border-[#c56b45]"/>
          <label className="mt-3 mb-1.5 block text-xs font-bold text-[#51483e]">Joindre des captures d’écran (facultatif, 3 maximum)</label>
          <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(event) => setFiles(Array.from(event.target.files || []).slice(0, 3))} className="w-full rounded-xl border border-dashed border-[#c9bcae] bg-[#faf8f4] p-3 text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-[#f0e3d9] file:px-3 file:py-2 file:text-xs file:font-bold file:text-[#8e482e]"/>
          <p className="mt-1 text-[10px] text-gray-400">JPG, PNG ou WEBP · 8 Mo maximum par image. {files.length}/3 sélectionnée(s).</p>
          {files.map((file) => <p key={file.name + file.size} className="mt-1 truncate text-[11px] text-[#725f50]">{file.name} · {(file.size / 1024 / 1024).toFixed(2)} Mo</p>)}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] text-gray-400">{message.length}/2 000 caractères · texte facultatif si capture jointe</span><button type="button" disabled={sendMutation.isPending || (message.trim().length < 8 && files.length === 0) || files.some((file) => file.size > 8 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type))} onClick={() => sendMutation.mutate()} className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-3 text-xs font-bold text-white disabled:opacity-50">{sendMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin"/> : <Send className="h-4 w-4"/>} Envoyer à l’assistance</button></div>
          {notice && <p className="mt-3 text-xs text-emerald-700">{notice}</p>}{error && <p className="mt-3 text-xs text-red-700">{error}</p>}{ticketQuery.isError && <p className="mt-3 text-xs text-red-700">{(ticketQuery.error as Error).message}</p>}
        </section>}
        {!orderId && !ordersQuery.isLoading && <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">Aucune commande sélectionnée. Choisissez une commande dans la liste pour ouvrir une demande contextualisée.</p>}
      </div>
    </main>
  );
}


type TopupClaimMessage = {
  id: string;
  authorRole: string;
  authorName?: string;
  message: string;
  createdAt: string;
  attachments?: Array<{ name: string; url: string; contentType?: string }>;
};
type TopupClaimPayload = {
  topup: { id: string; amountEur: number; status: string; method?: string; provider?: string; reference?: string; createdAt?: string };
  claim: { status: string; customerEmail?: string; lastMessage?: string; decision?: string | null; adminDecisionNote?: string | null } | null;
  messages: TopupClaimMessage[];
};

function TopupClaimPage({ topupId }: { topupId: string }) {
  useMeta({
    title: "Réclamation d’un dépôt — Texerra SMS",
    description: "Signalez un dépôt débité qui n’a pas crédité votre portefeuille.",
    canonical: "https://texerra.site/support",
    noindex: true,
  });
  const { user } = useAuth();
  const qc = useQueryClient();
  const [email, setEmail] = useState(user?.email || "");
  const [message, setMessage] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!email && user?.email) setEmail(user.email);
  }, [email, user?.email]);

  const claimQuery = useQuery<TopupClaimPayload>({
    queryKey: ["/api/support/topups", topupId],
    queryFn: async () => {
      const token = await user?.getIdToken();
      const response = await fetch("/api/support/topups/" + encodeURIComponent(topupId), {
        headers: token ? { Authorization: "Bearer " + token } : {},
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Impossible de charger ce dépôt.");
      return payload;
    },
    enabled: !!user && !!topupId,
    refetchInterval: 20_000,
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      const token = await user?.getIdToken();
      const screenshots = await Promise.all(files.map(uploadSupportImage));
      const response = await fetch("/api/support/topups/" + encodeURIComponent(topupId), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify({ email, message, screenshots }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Envoi impossible.");
      return payload;
    },
    onSuccess: async () => {
      setMessage("");
      setFiles([]);
      setNotice("Votre réclamation et vos preuves ont été transmises à Texerra.");
      setError("");
      await qc.invalidateQueries({ queryKey: ["/api/support/topups", topupId] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Envoi impossible."),
  });

  const payload = claimQuery.data;
  const topup = payload?.topup;
  const messages = payload?.messages ?? [];
  const claimStatus = payload?.claim?.status;
  const statusLabel = (value: string) => ({
    open: "Reçue",
    in_progress: "En cours de traitement",
    resolved: "Résolue",
    closed: "Clôturée",
  }[value] || value);

  return (
    <main className="min-h-screen bg-[#f7f5ef] px-4 py-8 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <Link href="/wallet" className="mb-5 inline-flex items-center gap-2 text-xs font-bold text-[#725f50]">
          <ArrowLeft className="h-4 w-4" /> Retour au portefeuille
        </Link>
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f8e9df] text-[#b95634]"><LifeBuoy className="h-6 w-6" /></div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#b95634]">Assistance portefeuille</p>
            <h1 className="text-2xl font-black text-[#29231f]">Réclamation de dépôt</h1>
            <p className="mt-1 text-xs text-gray-500">Un paiement effectué qui n’apparaît pas sur votre solde ? Envoyez-nous les preuves.</p>
          </div>
        </div>

        {claimQuery.isLoading ? (
          <div className="rounded-2xl border bg-white p-5 text-sm text-gray-500">Chargement du dépôt…</div>
        ) : claimQuery.isError ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{(claimQuery.error as Error).message}</div>
        ) : topup ? (
          <>
            <section className="rounded-2xl border border-[#e4ded3] bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-gray-500">Dépôt concerné</p>
                  <p className="mt-1 text-xl font-black text-[#29231f]">{Number(topup.amountEur || 0).toFixed(2)} €</p>
                  <p className="mt-1 text-[11px] text-gray-500">Référence : {topup.reference || topup.id}</p>
                </div>
                <span className="rounded-full bg-[#f7f4ed] px-3 py-1.5 text-xs font-bold text-[#51483e]">
                  {topup.status === "completed" ? "Crédité" : topup.status === "failed" ? "Échoué" : "En attente"}
                </span>
              </div>
              <p className="mt-3 text-xs text-gray-500">
                {topup.createdAt ? new Date(topup.createdAt).toLocaleString("fr-FR") : ""} · {topup.provider || topup.method || "Moyen de paiement"}
              </p>
            </section>

            {payload.claim && (
              <section className="mt-4 rounded-2xl border border-[#e4ded3] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-[#29231f]">Suivi de votre réclamation</p>
                  <span className="rounded-full bg-[#f7f4ed] px-3 py-1 text-[10px] font-bold text-[#51483e]">{statusLabel(claimStatus || "open")}</span>
                </div>
                <p className="mt-1 text-xs text-gray-500">E-mail de contact : {payload.claim.customerEmail || email}</p>
                {payload.claim.decision === "rejected" && payload.claim.adminDecisionNote && <p className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-5 text-red-800"><strong>Motif du refus :</strong> {payload.claim.adminDecisionNote}</p>}
              </section>
            )}

            {messages.length > 0 && (
              <section className="mt-4 rounded-2xl border border-[#e4ded3] bg-white p-4 sm:p-5">
                <h2 className="mb-3 text-sm font-extrabold text-[#29231f]">Échanges et preuves</h2>
                <div className="space-y-3">
                  {messages.map((item) => (
                    <div key={item.id} className={"max-w-[95%] rounded-2xl p-3 " + (item.authorRole === "support" ? "mr-auto bg-[#f3f0e9]" : "ml-auto bg-[#fceee5]")}>
                      <div className="mb-1 flex items-center justify-between gap-3 text-[10px] font-bold text-[#776b5d]">
                        <span>{item.authorRole === "support" ? "Équipe Texerra" : "Vous"}</span>
                        <span>{item.createdAt ? new Date(item.createdAt).toLocaleString("fr-FR") : ""}</span>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-[#29231f]">{item.message}</p>
                      {item.attachments?.length ? (
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {item.attachments.map((file) => (
                            <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-[#e4ded3] bg-white">
                              <img src={file.url} alt={file.name} className="h-28 w-full object-cover" />
                              <span className="block truncate px-2 py-1.5 text-[10px] font-semibold text-[#725f50]">{file.name}</span>
                            </a>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {topup.status !== "completed" ? (
              <section className="mt-4 rounded-2xl border border-[#e4ded3] bg-white p-4 sm:p-5">
                <h2 className="text-sm font-extrabold text-[#29231f]">{payload.claim ? "Compléter votre réclamation" : "Expliquer le problème"}</h2>
                <p className="mt-1 text-xs leading-5 text-gray-500">Indiquez l’adresse e-mail où nous pouvons vous joindre et joignez une capture montrant le paiement ou son reçu. Une capture est obligatoire pour vérifier l’opération.</p>
                <label className="mt-4 mb-1.5 block text-xs font-bold text-[#51483e]">Votre adresse e-mail</label>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="vous@exemple.com" className="w-full rounded-xl border border-[#ded7cb] px-3 py-3 text-sm outline-none focus:border-[#c56b45]" />
                <label className="mt-4 mb-1.5 block text-xs font-bold text-[#51483e]">Que s’est-il passé ?</label>
                <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} maxLength={2000} placeholder="J’ai effectué le paiement, mais mon portefeuille n’a pas été crédité…" className="w-full resize-y rounded-xl border border-[#ded7cb] px-3 py-3 text-sm outline-none focus:border-[#c56b45]" />
                <label className="mt-4 mb-1.5 block text-xs font-bold text-[#51483e]">Captures d’écran du paiement (1 à 3 images)</label>
                <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 3))} className="w-full rounded-xl border border-dashed border-[#c9bcae] bg-[#faf8f4] p-3 text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-[#f0e3d9] file:px-3 file:py-2 file:text-xs file:font-bold file:text-[#8e482e]" />
                <p className="mt-1 text-[10px] text-gray-400">JPG, PNG ou WEBP · 8 Mo maximum par image. {files.length}/3 sélectionnée(s).</p>
                {files.map((file) => <p key={file.name + file.size} className="mt-1 truncate text-[11px] text-[#725f50]">{file.name} · {(file.size / 1024 / 1024).toFixed(2)} Mo</p>)}
                <button
                  type="button"
                  disabled={sendMutation.isPending || !email.trim() || message.trim().length < 8 || files.length < 1 || files.some((file) => file.size > 8 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type))}
                  onClick={() => { setError(""); sendMutation.mutate(); }}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#b95634] px-4 py-3 text-xs font-bold text-white disabled:opacity-50"
                >
                  {sendMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  {sendMutation.isPending ? "Envoi de la réclamation…" : "Envoyer la réclamation"}
                </button>
                {notice && <p className="mt-3 text-xs text-emerald-700">{notice}</p>}
                {error && <p className="mt-3 text-xs text-red-700">{error}</p>}
              </section>
            ) : (
              <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-xs leading-5 text-emerald-800">Cette recharge est déjà créditée sur votre portefeuille. Merci d’avoir utilisé Texerra.</div>
            )}
          </>
        ) : null}
      </div>
    </main>
  );
}

export default function SupportPage() {
  const params = new URLSearchParams(window.location.search);
  const topupId = params.get("topup") || "";
  const orderId = params.get("order") || "";
  if (topupId) return <TopupClaimPage topupId={topupId} />;
  if (orderId) return <OrderSupportPage />;
  return <SupportMessenger />;
}
