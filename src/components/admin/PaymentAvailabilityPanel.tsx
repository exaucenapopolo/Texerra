import { useCallback, useEffect, useState } from "react";

type PaymentItem = {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  message: string;
};

const DEFAULT_ITEMS: PaymentItem[] = [
  {
    key: "payment_mobile_money",
    label: "Mobile Money — AccountPe",
    description: "Orange Money, MTN, Airtel et autres opérateurs via AccountPe.",
    enabled: true,
    message: "Le paiement Mobile Money est temporairement indisponible.",
  },
  {
    key: "payment_card",
    label: "Carte bancaire / PayPal — NelsiusPay",
    description: "Paiements Visa, Mastercard et PayPal.",
    enabled: true,
    message: "Le paiement par carte bancaire et PayPal est temporairement indisponible.",
  },
  {
    key: "payment_ashtech",
    label: "AshTech Pay",
    description: "Paiements Mobile Money avec USSD, OTP et Wave selon le pays.",
    enabled: true,
    message: "AshTech Pay est temporairement en maintenance.",
  },
];

export default function PaymentAvailabilityPanel({ token }: { token: string }) {
  const [items, setItems] = useState<PaymentItem[]>(DEFAULT_ITEMS);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin/payment-availability", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Chargement impossible.");
      const rows = data.items || {};
      setItems(DEFAULT_ITEMS.map((base) => ({
        ...base,
        ...(rows[base.key] || {}),
      })));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur de chargement.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  const updateItem = (key: string, patch: Partial<PaymentItem>) => {
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  };

  const save = async (item: PaymentItem) => {
    setSavingKey(item.key);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/payment-availability", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          key: item.key,
          enabled: item.enabled,
          message: item.message,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Enregistrement impossible.");
      const rows = data.items || {};
      setItems((current) => current.map((row) => row.key === item.key
        ? { ...row, ...(rows[item.key] || {}) }
        : row));
      setNotice(item.label + " : paramètres enregistrés.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur d'enregistrement.");
    } finally {
      setSavingKey("");
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Disponibilité des moyens de paiement</h2>
          <p className="mt-1 text-sm text-slate-500">
            Désactivez temporairement un partenaire sans retirer son option du portefeuille.
            Les paiements déjà lancés restent vérifiables.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || !!savingKey}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Actualiser
        </button>
      </div>

      {error && <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{notice}</p>}
      {loading ? (
        <p className="py-5 text-sm text-slate-500">Chargement des moyens de paiement…</p>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div key={item.key} className="rounded-xl border border-slate-200 p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-slate-900">{item.label}</h3>
                  <p className="mt-0.5 text-xs text-slate-500">{item.description}</p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
                  <input
                    type="checkbox"
                    checked={item.enabled}
                    onChange={(event) => updateItem(item.key, { enabled: event.target.checked })}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  <span className={item.enabled ? "text-emerald-700" : "text-amber-700"}>
                    {item.enabled ? "Disponible" : "Maintenance"}
                  </span>
                </label>
              </div>
              {!item.enabled && (
                <div className="mt-3">
                  <label className="mb-1 block text-xs font-semibold text-slate-600">Message affiché aux utilisateurs</label>
                  <textarea
                    value={item.message}
                    onChange={(event) => updateItem(item.key, { message: event.target.value })}
                    maxLength={250}
                    rows={2}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-800 outline-none focus:border-amber-500"
                    placeholder="Expliquez brièvement l'indisponibilité…"
                  />
                  <p className="mt-1 text-right text-[11px] text-slate-400">{item.message.length}/250</p>
                </div>
              )}
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => void save(item)}
                  disabled={savingKey === item.key}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-50"
                >
                  {savingKey === item.key ? "Enregistrement…" : "Enregistrer"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
