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
  useMeta({
    title: "État des services — Texerra SMS",
    description: "Consultez l’état actuel de l’API Texerra, du catalogue et des stocks de numéros.",
    canonical: "https://texerra.site/status",
  });
  const query = useQuery<StatusResponse>({
    queryKey: ["/api/status"],
    queryFn: async () => {
      const response = await fetch("/api/status", { cache: "no-store" });
      if (!response.ok) throw new Error("Le statut n’a pas pu être chargé.");
      return response.json();
    },
    refetchInterval: 60_000,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });

  const overall = query.data?.overall ?? (query.isError ? "unavailable" : "degraded");
  const meta = statusMeta[overall];
  const OverallIcon = meta.icon;

  return (
    <main className="min-h-[70vh] w-full min-w-0 bg-[#f7f5ef] px-3.5 py-7 sm:px-5 sm:py-10">
      <div className="mx-auto w-full min-w-0 max-w-3xl">
        <header className="mb-6 text-center sm:mb-7">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#b95634] sm:text-xs sm:tracking-[0.2em]">Transparence & disponibilité</p>
          <h1 className="mt-2 text-2xl font-black tracking-tight text-[#29231f] sm:text-4xl">État des services</h1>
          <p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-[#625b52]">Suivez les informations de disponibilité de Texerra et du catalogue de numéros. Les stocks peuvent varier selon le pays et le service.</p>
        </header>

        <section className={`w-full min-w-0 rounded-2xl border p-4 sm:p-6 ${meta.tone}`}>
          <div className="flex min-w-0 flex-col items-center gap-3 text-center sm:flex-row sm:text-left">
            <OverallIcon className="h-7 w-7 shrink-0" />
            <div className="min-w-0 w-full flex-1">
              <p className="text-xs font-semibold uppercase tracking-wider opacity-75">État général</p>
              <h2 className="mt-0.5 text-xl font-extrabold">{meta.label}</h2>
            </div>
            <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-current/20 bg-white/75 px-4 py-2.5 text-xs font-bold disabled:opacity-50 sm:ml-auto sm:w-auto">
              <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
              {query.isFetching ? "Actualisation…" : "Actualiser"}
            </button>
          </div>
          {query.data?.checkedAt && <p className="mt-3 flex min-w-0 items-start justify-center gap-1.5 break-words text-center text-xs opacity-80 sm:justify-start sm:text-left"><Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>Dernière vérification : {new Date(query.data.checkedAt).toLocaleString("fr-FR")}</span></p>}
        </section>

        <section className="mt-4 w-full min-w-0 space-y-3">
          {query.isLoading ? (
            <div className="rounded-2xl border border-[#e4ded3] bg-white p-5 text-center text-sm text-[#625b52]">Vérification des services…</div>
          ) : (query.data?.components ?? []).map((component) => {
            const itemMeta = statusMeta[component.status];
            const Icon = itemMeta.icon;
            return (
              <article key={component.id} className="flex w-full min-w-0 flex-col items-center gap-2 rounded-2xl border border-[#e4ded3] bg-white p-4 text-center sm:flex-row sm:items-start sm:gap-3 sm:p-5 sm:text-left">
                <Icon className={`h-5 w-5 shrink-0 ${component.status === "operational" ? "text-emerald-600" : component.status === "degraded" ? "text-amber-600" : "text-red-600"}`} />
                <div className="min-w-0 w-full flex-1">
                  <h3 className="break-words text-sm font-bold text-[#29231f]">{component.label}</h3>
                  <p className="mt-1 break-words text-xs leading-5 text-[#625b52]">{component.detail}</p>
                </div>
                <span className={`inline-flex max-w-full shrink-0 items-center justify-center rounded-full px-2.5 py-1 text-[10px] font-bold ${itemMeta.tone}`}>{itemMeta.label}</span>
              </article>
            );
          })}
          {query.isError && <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-center text-sm text-red-700">Les informations d’état ne sont pas accessibles pour le moment.</p>}
        </section>

        {query.data?.metrics && (
          <section className="mt-4 grid w-full min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="min-w-0 rounded-xl border border-[#e4ded3] bg-white p-4 text-center">
              <div className="break-words text-2xl font-black tabular-nums text-[#29231f]">{query.data.metrics.services.toLocaleString("fr-FR")}</div>
              <div className="mt-1 text-xs text-[#625b52]">Services en stock</div>
            </div>
            <div className="min-w-0 rounded-xl border border-[#e4ded3] bg-white p-4 text-center">
              <div className="break-words text-2xl font-black tabular-nums text-[#29231f]">{query.data.metrics.countries.toLocaleString("fr-FR")}</div>
              <div className="mt-1 text-xs text-[#625b52]">Pays en stock</div>
            </div>
            <div className="min-w-0 rounded-xl border border-[#e4ded3] bg-white p-4 text-center">
              <div className="break-all text-2xl font-black tabular-nums text-[#29231f]">{query.data.metrics.availableNumbers.toLocaleString("fr-FR")}</div>
              <div className="mt-1 text-xs text-[#625b52]">Numéros visibles</div>
            </div>
          </section>
        )}

        <div className="mt-6 flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-center">
          <Link href="/faq" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-[#29231f] px-4 py-3 text-center text-xs font-bold text-white sm:w-auto">Consulter l’aide</Link>
          <Link href="/dashboard" className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-[#d8d0c4] bg-white px-4 py-3 text-center text-xs font-bold text-[#29231f] sm:w-auto">Mon tableau de bord</Link>
        </div>

        <p className="mt-5 break-words text-center text-[11px] leading-5 text-[#81796f]">Cette page présente une vérification à l’instant où elle est effectuée. Elle ne constitue pas un historique de disponibilité ni une garantie de stock pour une commande future.</p>
      </div>
    </main>
  );
}
