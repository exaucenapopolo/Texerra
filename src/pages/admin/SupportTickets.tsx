import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, MessageSquare, Send } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "../../lib/auth-context.js";

type Ticket = { id: string; orderId: string; customerName?: string; customerEmail?: string; serviceName?: string; phoneNumber?: string; countryName?: string; orderStatus?: string; status: string; lastMessage?: string; lastMessageAt?: string };
type TicketMessage = { id: string; authorRole: string; authorName?: string; message: string; createdAt: string; attachments?: Array<{name:string;url:string;contentType?:string}> };
type Detail = { ticket: Ticket; messages: TicketMessage[] };

export default function AdminSupportTicketsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [status, setStatus] = useState("open");
  const [selectedId, setSelectedId] = useState("");
  const [reply, setReply] = useState("");
  const [error, setError] = useState("");
  const token = async () => user?.getIdToken();
  const list = useQuery<{ tickets: Ticket[] }>({
    queryKey: ["/api/support/admin/tickets", status],
    queryFn: async () => { const t=await token(); const r=await fetch("/api/support/admin/tickets?status="+status,{headers:t?{Authorization:"Bearer "+t}:{}}); const d=await r.json(); if(!r.ok)throw new Error(d.error||"Chargement impossible"); return d; },
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const tickets = list.data?.tickets ?? [];
  const activeId = selectedId || tickets[0]?.id || "";
  const detail = useQuery<Detail>({
    queryKey: ["/api/support/admin/tickets", activeId],
    queryFn: async () => { const t=await token(); const r=await fetch("/api/support/admin/tickets/"+encodeURIComponent(activeId),{headers:t?{Authorization:"Bearer "+t}:{}}); const d=await r.json(); if(!r.ok)throw new Error(d.error||"Lecture impossible"); return d; },
    enabled: !!user && !!activeId,
  });
  const replyMutation = useMutation({
    mutationFn: async () => { const t=await token(); const r=await fetch("/api/support/admin/tickets/"+encodeURIComponent(activeId)+"/reply",{method:"POST",headers:{"Content-Type":"application/json",...(t?{Authorization:"Bearer "+t}:{})},body:JSON.stringify({message:reply})}); const d=await r.json(); if(!r.ok)throw new Error(d.error||"Réponse impossible"); return d; },
    onSuccess: async () => { setReply(""); setError(""); await qc.invalidateQueries({queryKey:["/api/support/admin/tickets",activeId]}); await qc.invalidateQueries({queryKey:["/api/support/admin/tickets",status]}); },
    onError: (e)=>setError(e instanceof Error?e.message:"Réponse impossible."),
  });
  const statusMutation = useMutation({
    mutationFn: async (nextStatus:string) => { const t=await token(); const r=await fetch("/api/support/admin/tickets/"+encodeURIComponent(activeId),{method:"PATCH",headers:{"Content-Type":"application/json",...(t?{Authorization:"Bearer "+t}:{})},body:JSON.stringify({status:nextStatus})}); const d=await r.json(); if(!r.ok)throw new Error(d.error||"Mise à jour impossible"); return d; },
    onSuccess: async ()=>{ await qc.invalidateQueries({queryKey:["/api/support/admin/tickets",activeId]}); await qc.invalidateQueries({queryKey:["/api/support/admin/tickets"]}); },
    onError:(e)=>setError(e instanceof Error?e.message:"Mise à jour impossible."),
  });
  const selected=detail.data?.ticket;
  const messages=detail.data?.messages??[];
  const statusLabel=(value:string)=>({open:"Ouverte",in_progress:"En cours",resolved:"Résolue",closed:"Clôturée"}[value]||value);
  return (
    <main className="min-h-screen bg-[#f5f3ee] p-4 sm:p-7"><div className="mx-auto max-w-7xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><div><Link href="/admin" className="text-xs font-bold text-[#9a4c2d]">← Administration</Link><h1 className="mt-2 text-2xl font-black text-[#29231f]">Assistance par commande</h1><p className="mt-1 text-xs text-gray-500">Chaque conversation est liée à la commande concernée.</p><a href="/admin/topup-claims" className="mt-2 inline-flex rounded-lg border border-[#e7cabb] bg-[#fff7f1] px-3 py-2 text-xs font-bold text-[#9a4c2d]">Ouvrir les réclamations de dépôts</a></div><select value={status} onChange={e=>{setStatus(e.target.value);setSelectedId("");}} className="rounded-xl border bg-white px-3 py-2 text-sm"><option value="open">Ouvertes</option><option value="in_progress">En cours</option><option value="resolved">Résolues</option><option value="closed">Clôturées</option><option value="all">Toutes</option></select></div>
      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <section className="space-y-2 rounded-2xl border bg-white p-3">{list.isLoading?<p className="p-4 text-sm text-gray-500">Chargement…</p>:tickets.map(ticket=><button key={ticket.id} onClick={()=>setSelectedId(ticket.id)} className={`w-full rounded-xl border p-3 text-left ${activeId===ticket.id?"border-[#b95634] bg-[#fff7f1]":"border-gray-100 hover:bg-gray-50"}`}><div className="flex items-center justify-between gap-2"><span className="text-xs font-bold text-[#29231f]">{ticket.customerName||"Client"}</span><span className="text-[10px] text-gray-500">{statusLabel(ticket.status)}</span></div><p className="mt-1 text-xs font-semibold text-gray-700">{ticket.serviceName||"Commande"} · {ticket.countryName||ticket.countryCode||"Pays"}</p><p className="mt-1 line-clamp-2 text-[11px] text-gray-500">{ticket.lastMessage||"Nouvelle demande"}</p><p className="mt-2 text-[10px] text-gray-400">{ticket.lastMessageAt?new Date(ticket.lastMessageAt).toLocaleString("fr-FR"):ticket.id}</p></button>)}{!list.isLoading&&!tickets.length&&<p className="p-4 text-xs text-gray-500">Aucune demande dans cette vue.</p>}</section>
        <section className="min-h-[520px] rounded-2xl border bg-white p-4 sm:p-5">{!activeId?<div className="flex h-full items-center justify-center text-sm text-gray-500"><MessageSquare className="mr-2 h-4 w-4"/>Sélectionnez une demande.</div>:detail.isLoading?<p className="text-sm text-gray-500">Chargement de la conversation…</p>:selected&&<><div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4"><div><h2 className="font-extrabold text-[#29231f]">{selected.customerName||"Client"} · {selected.serviceName||"Commande"}</h2><p className="mt-1 text-xs text-gray-500">{selected.customerEmail} · {selected.phoneNumber} · {selected.countryName}</p><p className="mt-1 text-[10px] text-gray-400">Commande {selected.orderId} · statut {selected.orderStatus}</p></div><div className="flex flex-wrap gap-2"><button onClick={()=>statusMutation.mutate("in_progress")} className="rounded-lg border px-2.5 py-2 text-[10px] font-bold">Prendre en charge</button><button onClick={()=>statusMutation.mutate("resolved")} className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[10px] font-bold text-emerald-700"><CheckCircle2 className="mr-1 inline h-3 w-3"/>Résoudre</button><button onClick={()=>statusMutation.mutate("closed")} className="rounded-lg border px-2.5 py-2 text-[10px] font-bold">Clôturer</button></div></div>
          <div className="my-4 max-h-[420px] space-y-3 overflow-y-auto">{messages.map(msg=><div key={msg.id} className={`max-w-[90%] rounded-xl p-3 ${msg.authorRole==="support"?"mr-auto bg-[#f3f0e9]":"ml-auto bg-[#fff1e7]"}`}><div className="mb-1 flex justify-between gap-3 text-[10px] font-bold text-gray-500"><span>{msg.authorRole==="support"?"Équipe Texerra":msg.authorName||"Client"}</span><span>{msg.createdAt?new Date(msg.createdAt).toLocaleString("fr-FR"):""}</span></div><p className="whitespace-pre-wrap text-sm leading-6 text-[#29231f]">{msg.message}</p>{msg.attachments?.length ? <div className="mt-3 grid grid-cols-2 gap-2">{msg.attachments.map((file) => <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border bg-white"><img src={file.url} alt={file.name} className="h-32 w-full object-cover"/><span className="block truncate px-2 py-1.5 text-[10px]">{file.name}</span></a>)}</div> : null}</div>)}</div>
          <div className="border-t pt-4"><textarea value={reply} onChange={e=>setReply(e.target.value)} rows={3} maxLength={2000} placeholder="Votre réponse au client…" className="w-full rounded-xl border p-3 text-sm outline-none focus:border-[#b95634]"/><div className="mt-2 flex justify-between gap-2"><span className="text-[10px] text-gray-400">{statusLabel(selected.status)}</span><button onClick={()=>replyMutation.mutate()} disabled={replyMutation.isPending||reply.trim().length<2} className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">{replyMutation.isPending?<Loader2 className="h-4 w-4 animate-spin"/>:<Send className="h-4 w-4"/>}Envoyer la réponse</button></div>{error&&<p className="mt-2 text-xs text-red-700">{error}</p>}</div></>}</section>
      </div>
    </div></main>
  );
}
