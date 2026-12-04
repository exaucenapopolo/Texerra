import { useQuery } from "@tanstack/react-query";
import { Activity, AlertTriangle, CheckCircle2, Clock3, RefreshCw, XCircle } from "lucide-react";
import { Link } from "wouter";
import { useMeta } from "../lib/use-meta.js";

type StatusResponse = {
  overall: "operational" | "degraded" | "unavailable";
  checkedAt: string;
  components: Array<{ id: string; label: string; status: "operational" | "degraded" | "unavailable"; detail: string }>;
  metrics: { services: number; countries: number; availableNumbers: number } | null;
};
const statusMeta = {
  operational: { label: "Opérationnel", icon: CheckCircle2, tone: "text-emerald-700 bg-emerald-50 border-emerald-200" },
  degraded: { label: "Perturbation", icon: AlertTriangle, tone: "text-amber-700 bg-amber-50 border-amber-200" },
  unavailable: { label: "Indisponible", icon: XCircle, tone: "text-red-700 bg-red-50 border-red-200" },
};

export default function StatusPage() {
  useMeta({ title: "État des services — Texerra SMS", description: "Consultez l’état actuel de l’API Texerra, du catalogue et des stocks de numéros.", canonical: "https://texerra.site/status" });
  const query = useQuery<StatusResponse>({
    queryKey: ["/api/status"],
    queryFn: async () => {
      const response = await fetch("/api/status", { cache: "no-store" });
      if (!response.ok) throw new Error("Le statut n’a pas pu être chargé.");
      return response.json();
    },
    refetchInterval: 60_000,
    staleTime: 20_000,
  });
  const overall = query.data?.overall ?? (query.isError ? "unavailable" : "degraded");
  const meta = statusMeta[overall];
  const OverallIcon = meta.icon;
  return (
    <main className="min-h-[70vh] bg-[#f7f5ef] px-4 py-10 sm:py-14">
      <div className="mx-auto max-w-3xl">
        <div className="mb-7">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#b95634]">Transparence & disponibilité</p>
          <h1 className="mt-2 text-3xl font-black tracking-tight text-[#29231f] sm:text-4xl">État des services</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-[#625b52]">Suivez les informations de disponibilité de Texerra et du catalogue de numéros. Les stocks peuvent varier selon le pays et le service.</p>
        </div>
        <section className={`rounded-2xl border p-5 sm:p-6 ${meta.tone}`}>
          <div className="flex items-center gap-3">
            <OverallIcon className="h-7 w-7 shrink-0"/>
            <div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wider opacity-75">État général</p><h2 className="text-xl font-extrabold">{meta.label}</h2></div>
            <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} className="ml-auto inline-flex items-center gap-2 rounded-xl border border-current/20 bg-white/70 px-3 py-2 text-xs font-bold disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`}/> Actualiser</button>
          </div>
          {query.data?.checkedAt && <p className="mt-3 flex items-center gap-1.5 text-xs opacity-80"><Clock3 className="h-3.5 w-3.5"/> Dernière vérification : {new Date(query.data.checkedAt).toLocaleString("fr-FR")}</p>}
        </section>
        <section className="mt-5 space-y-3">
          {query.isLoading ? <div className="rounded-2xl border border-[#e4ded3] bg-white p-5 text-sm text-[#625b52]">Vérification des services…</div> : (query.data?.components ?? []).map((component) => {
            const itemMeta = statusMeta[component.status];
            const Icon = itemMeta.icon;
            return <div key={component.id} className="flex items-start gap-3 rounded-2xl border border-[#e4ded3] bg-white p-4 sm:p-5"><Icon className={`mt-0.5 h-5 w-5 shrink-0 ${component.status === "operational" ? "text-emerald-600" : component.status === "degraded" ? "text-amber-600" : "text-red-600"}`}/><div className="min-w-0 flex-1"><h3 className="text-sm font-bold text-[#29231f]">{component.label}</h3><p className="mt-1 text-xs leading-5 text-[#625b52]">{component.detail}</p></div><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${itemMeta.tone}`}>{itemMeta.label}</span></div>;
          })}
          {query.isError && <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">Les informations d’état ne sont pas accessibles pour le moment.</p>}
        </section>
        {query.data?.metrics && <section className="mt-5 grid grid-cols-3 gap-2"><div className="rounded-xl border border-[#e4ded3] bg-white p-3 text-center"><div className="text-xl font-black text-[#29231f]">{query.data.metrics.services}</div><div className="mt-1 text-[10px] text-[#625b52]">Services en stock</div></div><div className="rounded-xl border border-[#e4ded3] bg-white p-3 text-center"><div className="text-xl font-black text-[#29231f]">{query.data.metrics.countries}</div><div className="mt-1 text-[10px] text-[#625b52]">Pays en stock</div></div><div className="rounded-xl border border-[#e4ded3] bg-white p-3 text-center"><div className="text-xl font-black text-[#29231f]">{query.data.metrics.availableNumbers.toLocaleString("fr-FR")}</div><div className="mt-1 text-[10px] text-[#625b52]">Numéros visibles</div></div></section>}
        <div className="mt-8 flex flex-wrap gap-3"><Link href="/faq" className="rounded-xl bg-[#29231f] px-4 py-3 text-xs font-bold text-white">Consulter l’aide</Link><Link href="/dashboard" className="rounded-xl border border-[#d8d0c4] bg-white px-4 py-3 text-xs font-bold text-[#29231f]">Mon tableau de bord</Link></div>
        <p className="mt-5 text-[11px] leading-5 text-[#81796f]">Cette page présente une vérification à l’instant où elle est effectuée. Elle ne constitue pas un historique de disponibilité ni une garantie de stock pour une commande future.</p>
      </div>
    </main>
  );
}
