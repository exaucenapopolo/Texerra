import { useCallback, useEffect, useState } from "react";

type MetricKey =
  | "newUsers"
  | "completedTopups"
  | "topupAmount"
  | "completedOrders"
  | "revenue"
  | "margin";

type MonthlyMetrics = Record<MetricKey, number> & {
  truncated?: boolean;
  scannedOrders?: number;
  scannedTopups?: number;
};

type ObjectivesResponse = {
  month: string;
  hasObjective: boolean;
  targets: Record<MetricKey, number>;
  actual: MonthlyMetrics;
  previous: MonthlyMetrics;
  period: {
    daysInMonth: number;
    elapsedDays: number;
    remainingDays: number;
    previousMonth: string;
    previousElapsedDays: number;
  };
  truncated: boolean;
};

type Props = { token: string };

const METRICS: Array<{
  key: MetricKey;
  label: string;
  unit: "count" | "money";
}> = [
  { key: "newUsers", label: "Nouveaux utilisateurs", unit: "count" },
  { key: "completedTopups", label: "Dépôts réussis", unit: "count" },
  { key: "topupAmount", label: "Montant des dépôts réussis", unit: "money" },
  { key: "completedOrders", label: "Commandes réussies", unit: "count" },
  { key: "revenue", label: "Revenus des commandes réussies", unit: "money" },
  { key: "margin", label: "Marge générée", unit: "money" },
];

const EMPTY_TARGETS: Record<MetricKey, string> = {
  newUsers: "0",
  completedTopups: "0",
  topupAmount: "0",
  completedOrders: "0",
  revenue: "0",
  margin: "0",
};

function getCurrentDoualaMonth(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Douala",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "2026";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

function formatCount(value: number): string {
  return Math.round(value || 0).toLocaleString("fr-FR");
}

function formatMoney(value: number): string {
  return `${Number(value || 0).toLocaleString("fr-FR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} €`;
}

function formatMetric(value: number, unit: "count" | "money"): string {
  return unit === "money" ? formatMoney(value) : formatCount(value);
}

function formatPace(value: number, unit: "count" | "money"): string {
  return unit === "count" ? formatCount(Math.ceil(value)) : formatMoney(value);
}

function monthLabel(month: string): string {
  return new Intl.DateTimeFormat("fr-FR", {
    month: "long",
    year: "numeric",
    timeZone: "Africa/Douala",
  }).format(new Date(`${month}-01T12:00:00+01:00`));
}

function comparisonLabel(current: number, previous: number): string {
  if (previous === 0) return current === 0 ? "Stable" : "En hausse";
  const percent = ((current - previous) / previous) * 100;
  const sign = percent > 0 ? "+" : "";
  return `${sign}${percent.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
}

function comparisonClass(current: number, previous: number): string {
  if (current > previous) return "text-emerald-700";
  if (current < previous) return "text-rose-700";
  return "text-slate-500";
}

export default function AdminMonthlyObjectivesPanel({ token }: Props) {
  const [month, setMonth] = useState(getCurrentDoualaMonth);
  const [data, setData] = useState<ObjectivesResponse | null>(null);
  const [targets, setTargets] = useState<Record<MetricKey, string>>(EMPTY_TARGETS);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [growthPercent, setGrowthPercent] = useState("10");
  const [customGrowthPercent, setCustomGrowthPercent] = useState("35");
  const [proposal, setProposal] = useState<{
    previousMonth: string;
    actual: MonthlyMetrics;
    targets: Record<MetricKey, number>;
    percent: number;
  } | null>(null);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPhrase, setResetPhrase] = useState("");
  const [resetting, setResetting] = useState(false);

  const load = useCallback(async (syncTargets = false) => {
    if (syncTargets) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/objectives?month=${encodeURIComponent(month)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || `Erreur API ${response.status}`);
      const payload = result as ObjectivesResponse;
      setData(payload);
      if (syncTargets) {
        setProposal(null);
        const next = { ...EMPTY_TARGETS };
        for (const metric of METRICS) {
          next[metric.key] = String(payload.targets?.[metric.key] ?? 0);
        }
        setTargets(next);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de charger les objectifs.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [month, token]);

  useEffect(() => {
    void load(true);
    const interval = window.setInterval(() => void load(false), 60_000);
    const handleTopupUpdated = () => { void load(false); };
    window.addEventListener("texerra:topup-updated", handleTopupUpdated);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("texerra:topup-updated", handleTopupUpdated);
    };
  }, [load]);

  async function saveObjectives() {
    if (!hasUnsavedChanges) return;
    const parsed = {} as Record<MetricKey, number>;
    for (const metric of METRICS) {
      const normalized = targets[metric.key].trim().replace(",", ".");
      const value = Number(normalized);
      if (!normalized || !Number.isFinite(value) || value < 0 || (metric.unit === "count" && !Number.isInteger(value))) {
        setError(`Vérifie la valeur de l'objectif « ${metric.label} ».`);
        return;
      }
      parsed[metric.key] = value;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/objectives", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ month, targets: parsed }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || `Erreur API ${response.status}`);
      await load(true);
      setProposal(null);
      setNotice(`Les objectifs de ${monthLabel(month)} ont été enregistrés.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "L'enregistrement a échoué.");
    } finally {
      setSaving(false);
    }
  }

  async function generateProposal() {
    const percent = growthPercent === "custom"
      ? Number(customGrowthPercent.trim().replace(",", "."))
      : Number(growthPercent);
    if (
      (growthPercent === "custom" && !customGrowthPercent.trim()) ||
      !Number.isFinite(percent) ||
      percent <= 0 ||
      percent > 100
    ) {
      setError("Saisis un pourcentage valide compris entre 1 et 100 %.");
      return;
    }
    setProposalLoading(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/objectives/previous-month?month=${encodeURIComponent(month)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || `Erreur API ${response.status}`);
      const actual = result.actual as MonthlyMetrics;
      if (actual?.truncated) {
        throw new Error("Les données financières du mois précédent dépassent la limite de lecture. Je préfère ne pas proposer des montants incomplets.");
      }
      const proposed = {} as Record<MetricKey, number>;
      const next = { ...EMPTY_TARGETS };
      for (const metric of METRICS) {
        const base = Number(actual?.[metric.key] ?? 0);
        const increased = base * (1 + percent / 100);
        const rounded = metric.unit === "count" ? Math.ceil(increased) : Math.round(increased * 100) / 100;
        proposed[metric.key] = rounded;
        next[metric.key] = String(rounded);
      }
      setTargets(next);
      setProposal({ previousMonth: String(result.previousMonth), actual, targets: proposed, percent });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de préparer les objectifs.");
    } finally {
      setProposalLoading(false);
    }
  }

  async function resetObjectives() {
    if (resetPhrase !== "REINITIALISER") return;
    setResetting(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/objectives?month=${encodeURIComponent(month)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error || `Erreur API ${response.status}`);
      setResetOpen(false);
      setResetPhrase("");
      await load(true);
      setNotice(`Les objectifs enregistrés pour ${monthLabel(month)} ont été réinitialisés. Les résultats réels sont conservés.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "La réinitialisation a échoué.");
    } finally {
      setResetting(false);
    }
  }

  const hasUnsavedChanges = Boolean(data && METRICS.some((metric) => {
    const currentText = targets[metric.key].trim().replace(",", ".");
    const currentValue = Number(currentText);
    const savedValue = Number(data.targets?.[metric.key] ?? 0);
    return !currentText || !Number.isFinite(currentValue) || currentValue !== savedValue;
  }));

  const previousMonthLabel = data?.period?.previousMonth
    ? monthLabel(data.period.previousMonth)
    : "mois précédent";

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Objectifs mensuels</h2>
          <p className="mt-1 text-sm text-slate-500">
            Définis tes cibles et suis leur progression à mesure que les utilisateurs,
            dépôts et commandes sont enregistrés.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(event) => {
              setLoading(true);
              setRefreshing(false);
              setData(null);
              setTargets({ ...EMPTY_TARGETS });
              setMonth(event.target.value);
              setNotice(null);
              setProposal(null);
              setError(null);
            }}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            aria-label="Mois des objectifs"
          />
          <button
            type="button"
            onClick={() => void load(false)}
            disabled={refreshing || loading}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {refreshing ? "Actualisation…" : "Actualiser"}
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</div>}

      <div className="rounded-xl border border-orange-100 bg-orange-50/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold text-slate-900">Définir les objectifs de {monthLabel(month)}</h3>
            <p className="text-xs text-slate-500 mt-1">Les valeurs sont conservées séparément pour chaque mois et peuvent être modifiées.</p>
          </div>
          <span className="text-xs text-slate-500">{data?.hasObjective ? "Objectifs enregistrés" : "Pas encore d'objectif enregistré"}</span>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-orange-100 bg-white p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-slate-600">Progression proposée (jusqu’à 100 %)</span>
              <select
                value={growthPercent}
                onChange={(event) => {
                  setGrowthPercent(event.target.value);
                  setProposal(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {Array.from({ length: 20 }, (_, index) => (index + 1) * 5).map((percent) => (
                  <option key={percent} value={String(percent)}>+{percent} %</option>
                ))}
                <option value="custom">Personnaliser le pourcentage…</option>
              </select>
            </label>
            {growthPercent === "custom" && (
              <label className="block space-y-1">
                <span className="block text-xs font-medium text-slate-600">Pourcentage personnalisé (1 à 100 %)</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="100"
                    step="0.1"
                    inputMode="decimal"
                    value={customGrowthPercent}
                    onChange={(event) => {
                      setCustomGrowthPercent(event.target.value);
                      setProposal(null);
                    }}
                    onFocus={(event) => event.currentTarget.select()}
                    className="w-32 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100"
                    aria-label="Pourcentage personnalisé"
                  />
                  <span className="text-sm text-slate-500">%</span>
                </div>
              </label>
            )}
            <button
              type="button"
              onClick={() => void generateProposal()}
              disabled={proposalLoading || loading}
              className="rounded-lg border border-orange-300 bg-orange-50 px-4 py-2 text-sm font-semibold text-orange-800 hover:bg-orange-100 disabled:opacity-50"
            >
              {proposalLoading ? "Analyse du mois passé…" : "Proposer automatiquement"}
            </button>
          </div>
          <button
            type="button"
            onClick={() => { setResetPhrase(""); setResetOpen(true); }}
            disabled={!data?.hasObjective || resetting}
            className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40"
          >
            Réinitialiser les objectifs
          </button>
        </div>

        {proposal && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3">
            <div>
              <h4 className="font-semibold text-emerald-950">Proposition calculée à partir de {monthLabel(proposal.previousMonth)}</h4>
              <p className="mt-1 text-xs text-emerald-900/80">
                Chaque cible reprend le résultat réellement obtenu le mois précédent, augmenté de {proposal.percent} %. Rien n’est enregistré tant que tu ne confirmes pas.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
              {METRICS.map((metric) => (
                <div key={metric.key} className="rounded-lg border border-emerald-100 bg-white p-3">
                  <div className="text-[11px] text-slate-500">{metric.label}</div>
                  <div className="mt-1 flex items-baseline justify-between gap-2">
                    <span className="text-xs text-slate-500">Réel : {formatMetric(Number(proposal.actual[metric.key] ?? 0), metric.unit)}</span>
                    <strong className="text-sm text-emerald-800">{formatMetric(proposal.targets[metric.key], metric.unit)}</strong>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setProposal(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
              >
                Ajuster manuellement
              </button>
              <button
                type="button"
                onClick={() => void saveObjectives()}
                disabled={saving || loading || !hasUnsavedChanges}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {saving ? "Enregistrement…" : hasUnsavedChanges ? "Confirmer et enregistrer cette proposition" : "Cette proposition ne change pas les objectifs"}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {METRICS.map((metric) => (
            <label key={metric.key} className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">{metric.label}</span>
              <input
                type="text"
                inputMode={metric.unit === "count" ? "numeric" : "decimal"}
                value={targets[metric.key]}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => {
                  setTargets((current) => ({ ...current, [metric.key]: event.target.value }));
                  setProposal(null);
                  setNotice(null);
                  setError(null);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100"
              />
            </label>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-slate-500">Montants exprimés en euros. Les dépôts et commandes sont comptés uniquement lorsqu'ils sont réussis.</p>
          {!proposal && (
            <button
              type="button"
              onClick={() => void saveObjectives()}
              disabled={saving || loading || !hasUnsavedChanges}
              title={hasUnsavedChanges ? "Enregistrer les changements apportés aux objectifs" : "Les objectifs affichés correspondent déjà aux valeurs enregistrées."}
              className={`inline-flex items-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-100 ${
                hasUnsavedChanges
                  ? "border-orange-600 bg-orange-600 text-white hover:bg-orange-700 disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800"
              }`}
            >
              {saving ? "Enregistrement…" : hasUnsavedChanges ? "Enregistrer les modifications" : data?.hasObjective ? "✓ Objectifs enregistrés" : "Aucune modification à enregistrer"}
            </button>
          )}
        </div>
      </div>

      {loading && !data ? (
        <p className="py-5 text-center text-sm text-slate-500">Calcul des résultats du mois…</p>
      ) : data ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-slate-900">Progression de {monthLabel(month)}</h3>
              <p className="text-xs text-slate-500 mt-1">
                {data.period.elapsedDays > 0
                  ? `Du 1er au ${data.period.elapsedDays} du mois · comparaison avec ${previousMonthLabel} sur ${data.period.previousElapsedDays} jour(s)`
                  : "Ce mois n'a pas encore commencé."}
              </p>
            </div>
            <span className="text-xs text-slate-500">Actualisation automatique toutes les 60 secondes</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {METRICS.map((metric) => {
              const actual = Number(data.actual?.[metric.key] ?? 0);
              const target = Number(data.targets?.[metric.key] ?? 0);
              const previous = Number(data.previous?.[metric.key] ?? 0);
              const remaining = Math.max(0, target - actual);
              const progress = target > 0 ? (actual / target) * 100 : 0;
              const daysLeft = data.period.remainingDays;
              const dailyNeeded = daysLeft > 0 ? remaining / daysLeft : 0;
              const weeklyNeeded = daysLeft > 0 ? dailyNeeded * Math.min(7, daysLeft) : 0;
              const goalReached = target > 0 && actual >= target;
              const noTarget = target <= 0;

              return (
                <article key={metric.key} className="rounded-xl border border-slate-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <h4 className="text-sm font-semibold text-slate-800">{metric.label}</h4>
                    {noTarget ? (
                      <span className="text-[11px] text-slate-400">À définir</span>
                    ) : (
                      <span className={`text-xs font-semibold ${goalReached ? "text-emerald-700" : "text-orange-700"}`}>
                        {progress.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %
                      </span>
                    )}
                  </div>

                  <div>
                    <div className="text-xl font-bold text-slate-900">{formatMetric(actual, metric.unit)}</div>
                    <div className="text-xs text-slate-500 mt-0.5">Objectif : {noTarget ? "non défini" : formatMetric(target, metric.unit)}</div>
                  </div>

                  {!noTarget && (
                    <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                      <div
                        className={`h-full rounded-full ${goalReached ? "bg-emerald-500" : "bg-orange-500"}`}
                        style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-lg bg-slate-50 p-2">
                      <div className="text-slate-500">Reste à faire</div>
                      <div className="mt-1 font-semibold text-slate-800">{noTarget ? "—" : formatMetric(remaining, metric.unit)}</div>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-2">
                      <div className="text-slate-500">Vs {previousMonthLabel}</div>
                      <div className={`mt-1 font-semibold ${comparisonClass(actual, previous)}`}>{comparisonLabel(actual, previous)}</div>
                      <div className="text-[11px] text-slate-500">{formatMetric(previous, metric.unit)}</div>
                    </div>
                  </div>

                  <div className="border-t border-slate-100 pt-3 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <div className="text-slate-500">Rythme quotidien nécessaire</div>
                      <div className="mt-1 font-semibold text-slate-800">
                        {noTarget ? "Définir la cible" : goalReached ? "Objectif atteint" : daysLeft > 0 ? formatPace(dailyNeeded, metric.unit) : "Mois terminé"}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Sur les 7 prochains jours</div>
                      <div className="mt-1 font-semibold text-slate-800">
                        {noTarget ? "Définir la cible" : goalReached ? "Objectif atteint" : daysLeft > 0 ? formatPace(weeklyNeeded, metric.unit) : "Mois terminé"}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {data.truncated && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              Une période dépasse la limite de lecture de {formatCount(50_000)} opérations. Les nombres de dépôts et de commandes restent exacts, mais les montants et la marge peuvent être partiels. Consulte une période plus courte pour une ventilation financière exhaustive.
            </div>
          )}
          <p className="text-[11px] text-slate-500">
            Les utilisateurs sont comptés à leur date d'inscription. Les dépôts et commandes sont comptés uniquement au statut « réussi ». La marge utilise d'abord marginNum/margin enregistré ; pour les anciennes commandes sans marge enregistrée, le taux de secours historique de 65 % du prix est conservé.
          </p>
        </>
      ) : null}
      {resetOpen && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/55 p-4" role="presentation">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="objective-reset-title">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700">!</div>
              <div>
                <h3 id="objective-reset-title" className="text-base font-bold text-slate-900">Réinitialiser les objectifs de {monthLabel(month)} ?</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  Cette action supprimera les cibles enregistrées pour ce mois. Les commandes, dépôts, revenus et autres résultats réels ne seront pas supprimés.
                </p>
              </div>
            </div>
            <label className="mt-4 block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Pour confirmer, saisis exactement REINITIALISER</span>
              <input
                type="text"
                value={resetPhrase}
                onChange={(event) => setResetPhrase(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="REINITIALISER"
                className="w-full rounded-lg border border-rose-200 px-3 py-2.5 text-sm outline-none focus:border-rose-500 focus:ring-2 focus:ring-rose-100"
              />
            </label>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => { setResetOpen(false); setResetPhrase(""); }}
                disabled={resetting}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={() => void resetObjectives()}
                disabled={resetting || resetPhrase !== "REINITIALISER"}
                className="rounded-lg bg-rose-700 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-800 disabled:opacity-40"
              >
                {resetting ? "Réinitialisation…" : "Confirmer la réinitialisation"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
