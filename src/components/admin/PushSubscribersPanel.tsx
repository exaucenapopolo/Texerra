import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Bell, CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, Smartphone } from "lucide-react";
import { useAuth } from "../../lib/auth-context";

type Subscriber = {
  id: string;
  name: string;
  email: string;
  createdAt: string | null;
  lastDeviceAt: string | null;
  devicesCount: number;
  platforms: string[];
  canReceive: boolean;
};
type SubscriberPage = {
  totalEnabled: number;
  subscribers: Subscriber[];
  hasMore: boolean;
  nextCursor: string | null;
  pageSize: number;
};

const nf = new Intl.NumberFormat("fr-FR");
function formatDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("fr-FR", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export default function PushSubscribersPanel() {
  const { user, loading } = useAuth();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;

  const query = useQuery({
    queryKey: ["admin-push-subscribers", user?.uid, cursor],
    enabled: !!user && !loading,
    queryFn: async () => {
      const params = new URLSearchParams({ limit: "25" });
      if (cursor) params.set("cursor", cursor);
      const response = await fetch("/api/admin/notifications/subscribers?" + params.toString(), {
        headers: { Authorization: "Bearer " + await user!.getIdToken() },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible de charger les abonnés.");
      return data as SubscriberPage;
    },
    staleTime: 60_000,
  });

  const page = query.data;
  const subscribers = page?.subscribers ?? [];
  const refresh = () => { void query.refetch(); };

  return (
    <section className="overflow-hidden rounded-2xl border bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b p-4 sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-orange-700">
            <Bell className="h-5 w-5" />
          </span>
          <div>
            <h2 className="font-semibold text-slate-900">Abonnés aux notifications push</h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
              Utilisateurs ayant autorisé les notifications. Le nombre d’appareils permet de distinguer une préférence activée d’un appareil réellement enregistré.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={query.isFetching}
          className="inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50"
        >
          <RefreshCw className={"h-3.5 w-3.5 " + (query.isFetching ? "animate-spin" : "")} />
          Actualiser
        </button>
      </div>

      <div className="grid gap-3 border-b bg-slate-50/70 p-4 sm:grid-cols-2">
        <div className="rounded-xl border bg-white p-3">
          <p className="text-xs font-medium text-slate-500">Comptes avec notifications activées</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{nf.format(page?.totalEnabled ?? 0)}</p>
        </div>
        <div className="rounded-xl border bg-white p-3">
          <p className="text-xs font-medium text-slate-500">Comptes visibles pouvant recevoir un push</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{nf.format(subscribers.filter((item) => item.canReceive).length)}</p>
          <p className="mt-1 text-[11px] text-slate-500">Sur cette page de 25 comptes maximum</p>
        </div>
      </div>

      {query.error instanceof Error && (
        <div className="m-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {query.error.message}
        </div>
      )}

      {query.isLoading ? (
        <div className="p-8 text-center text-sm text-slate-500">Chargement des abonnés…</div>
      ) : subscribers.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-500">Aucun utilisateur n’a encore activé les notifications push.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3 font-semibold">Utilisateur</th>
                <th className="px-4 py-3 font-semibold">Appareils</th>
                <th className="px-4 py-3 font-semibold">Plateformes</th>
                <th className="px-4 py-3 font-semibold">Dernière activité appareil</th>
                <th className="px-4 py-3 font-semibold">État</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {subscribers.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{item.name || "Nom non renseigné"}</p>
                    <p className="mt-0.5 break-all text-xs text-slate-500">{item.email || "E-mail non renseigné"}</p>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400">{item.id}</p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums">
                      <Smartphone className="h-3.5 w-3.5 text-slate-400" />
                      {nf.format(item.devicesCount)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{item.platforms.length ? item.platforms.join(", ") : "—"}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{formatDate(item.lastDeviceAt)}</td>
                  <td className="px-4 py-3">
                    {item.canReceive ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" /> Appareil enregistré
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-700">
                        <AlertCircle className="h-3 w-3" /> Aucun appareil actif
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between border-t bg-slate-50 px-4 py-3">
        <button
          type="button"
          disabled={cursors.length <= 1 || query.isFetching}
          onClick={() => setCursors((value) => value.slice(0, -1))}
          className="inline-flex items-center gap-1 rounded-lg border bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" /> Précédent
        </button>
        <span className="text-xs text-slate-500">Page {cursors.length}</span>
        <button
          type="button"
          disabled={!page?.hasMore || query.isFetching}
          onClick={() => { if (page?.nextCursor) setCursors((value) => [...value, page.nextCursor]); }}
          className="inline-flex items-center gap-1 rounded-lg border bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-40"
        >
          Suivant <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}
