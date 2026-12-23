import { useCallback, useEffect, useMemo, useState } from "react";

type PaymentItem = {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  message: string;
};

type ProviderMethod = { key: string; label: string; enabled: boolean };
type ProviderCountry = {
  code: string;
  name: string;
  currency: string;
  enabled: boolean;
  methods: ProviderMethod[];
};
type PaymentProvider = {
  key: string;
  label: string;
  description: string;
  availabilityMode: "all" | "selected";
  allowedCountryCodes: string[];
  countries: ProviderCountry[];
};
type AvailabilityNoticeItem = { label: string; enabled: boolean; countryCode?: string; methodKey?: string };
type CampaignRecipient = { userId: string; name: string; email: string; lastSignInAt: string; activityCount: number; lastPaymentAt: string };
type PaymentAvailabilityPreview = {
  previewId: string; recipients: CampaignRecipient[]; hasMore: boolean; activeDays: number;
  batchSize: number; remainingDailyQuota: number; title: string; message: string;
};
type PaymentCampaignContext = { providerKey: string; affectedItems: AvailabilityNoticeItem[]; excludeUserIds: string[] };

function diffProviderAvailability(previous: PaymentProvider | undefined, next: PaymentProvider | undefined): AvailabilityNoticeItem[] {
  if (!previous || !next) return [];
  const changes: AvailabilityNoticeItem[] = [];
  for (const country of next.countries) {
    const before = previous.countries.find(item => item.code === country.code);
    if (!before) continue;
    const countryChanged = before.enabled !== country.enabled;
    if (countryChanged) {
      const visibleMethods = (country.enabled ? country.methods : before.methods)
        .filter(method => method.enabled)
        .map(method => method.label);
      changes.push({
        label: (visibleMethods.join(", ") || previous.label) + " — " + country.name,
        enabled: country.enabled,
        countryCode: country.code,
      });
    }
    if (!countryChanged || country.enabled) {
      for (const method of country.methods) {
        const oldMethod = before.methods.find(item => item.key === method.key);
        if (oldMethod && oldMethod.enabled !== method.enabled) {
          changes.push({ label: method.label + " — " + country.name, enabled: method.enabled, countryCode: country.code, methodKey: method.key });
        }
      }
    }
  }
  return changes;
}

const DEFAULT_ITEMS: PaymentItem[] = [
  {
    key: "payment_mobile_money",
    label: "Mobile Money — AccountPe",
    description: "Disponibilité générale de ce moyen de paiement.",
    enabled: true,
    message: "Le paiement Mobile Money est temporairement indisponible.",
  },
  {
    key: "payment_card",
    label: "Cartes et portefeuilles — NelsiusPay",
    description: "Disponibilité générale des paiements par carte et portefeuille.",
    enabled: true,
    message: "Le paiement par carte bancaire et PayPal est temporairement indisponible.",
  },
  {
    key: "payment_ashtech",
    label: "Paiement Afrique et cryptomonnaie — AshTech Pay",
    description: "Disponibilité générale de ce service.",
    enabled: true,
    message: "Le paiement Afrique & cryptomonnaie est temporairement indisponible.",
  },
];

export default function PaymentAvailabilityPanel({ token }: { token: string }) {
  const [items, setItems] = useState<PaymentItem[]>(DEFAULT_ITEMS);
  const [savedItems, setSavedItems] = useState<PaymentItem[]>(DEFAULT_ITEMS);
  const [providers, setProviders] = useState<PaymentProvider[]>([]);
  const [savedProviders, setSavedProviders] = useState<PaymentProvider[]>([]);
  const [emailPreview, setEmailPreview] = useState<PaymentAvailabilityPreview | null>(null);
  const [emailSelectedIds, setEmailSelectedIds] = useState<string[]>([]);
  const [campaignContext, setCampaignContext] = useState<PaymentCampaignContext | null>(null);
  const [emailNextBatchAvailable, setEmailNextBatchAvailable] = useState(false);
  const [emailPreparing, setEmailPreparing] = useState(false);
  const [emailQueueing, setEmailQueueing] = useState(false);
  const [selectedProviderKey, setSelectedProviderKey] = useState("payment_ashtech");
  const [selectedCountryCode, setSelectedCountryCode] = useState("");
  const [selectedCountryCodes, setSelectedCountryCodes] = useState<string[]>([]);
  const [pendingCountryChange, setPendingCountryChange] = useState<{
    countryCodes: string[];
    enabled: boolean;
    methods?: Record<string, boolean>;
    onlySelected?: boolean;
    countryScopeMode?: "all";
  } | null>(null);
  const [pendingGlobalItem, setPendingGlobalItem] = useState<PaymentItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState("");
  const [countrySaving, setCountrySaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selectedProvider = useMemo(
    () => providers.find(provider => provider.key === selectedProviderKey) || null,
    [providers, selectedProviderKey]
  );
  const selectedCountry = useMemo(
    () => selectedProvider?.countries.find(country => country.code === selectedCountryCode) || null,
    [selectedProvider, selectedCountryCode]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/payment-availability", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible de charger les paramètres de paiement.");

      const rows = data.items || {};
      const nextItems = DEFAULT_ITEMS.map(base => ({ ...base, ...(rows[base.key] || {}) }));
      setItems(nextItems);
      setSavedItems(nextItems);

      const nextProviders = Array.isArray(data.providers) ? data.providers as PaymentProvider[] : [];
      setProviders(nextProviders);
      setSavedProviders(nextProviders);
      const selected = nextProviders.find(provider => provider.key === selectedProviderKey) || nextProviders[0];
      if (selected) {
        setSelectedProviderKey(selected.key);
        setSelectedCountryCode(current =>
          selected.countries.some(country => country.code === current)
            ? current
            : (selected.countries[0]?.code || "")
        );
        setSelectedCountryCodes(current => {
          const valid = current.filter(code => selected.countries.some(country => country.code === code));
          return valid.length ? valid : (selected.countries[0]?.code ? [selected.countries[0].code] : []);
        });
      } else {
        setSelectedCountryCode("");
        setSelectedCountryCodes([]);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Erreur de chargement.");
    } finally {
      setLoading(false);
    }
  }, [token, selectedProviderKey]);

  useEffect(() => { void load(); }, [load]);

  const updateItem = (key: string, patch: Partial<PaymentItem>) => {
    setItems(current => current.map(item => item.key === key ? { ...item, ...patch } : item));
  };

  const prepareEmailPreview = async (context: PaymentCampaignContext) => {
    if (!context.affectedItems.length) {
      setNotice("La disponibilité est enregistrée. Aucun changement effectif ne nécessite d'e-mail.");
      return;
    }
    setEmailPreparing(true);
    setError("");
    setNotice("");
    setCampaignContext(context);
    try {
      const response = await fetch("/api/admin/payment-availability/preview", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          providerKey: context.providerKey,
          affectedItems: context.affectedItems,
          excludeUserIds: context.excludeUserIds,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible de préparer la liste des destinataires.");
      const preview = data as PaymentAvailabilityPreview;
      setEmailPreview(preview);
      setEmailSelectedIds((preview.recipients || []).map(recipient => recipient.userId));
      setEmailNextBatchAvailable(false);
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : "Impossible de préparer la liste des destinataires.");
    } finally {
      setEmailPreparing(false);
    }
  };

  const commitItem = async (item: PaymentItem, prepareEmails: boolean) => {
    setSavingKey(item.key);
    setError("");
    setNotice("");
    const previous = savedItems.find(row => row.key === item.key);
    const affectedItems: AvailabilityNoticeItem[] = previous && previous.enabled !== item.enabled
      ? [{ label: item.label, enabled: item.enabled }]
      : [];
    try {
      const response = await fetch("/api/admin/payment-availability", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ key: item.key, enabled: item.enabled, message: item.message }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible d'enregistrer cette disponibilité.");

      const rows = data.items || {};
      const nextItems = items.map(row => row.key === item.key ? { ...row, ...(rows[item.key] || {}) } : row);
      setItems(nextItems);
      setSavedItems(nextItems);
      if (Array.isArray(data.providers)) {
        setProviders(data.providers as PaymentProvider[]);
        setSavedProviders(data.providers as PaymentProvider[]);
      }
      setPendingGlobalItem(null);
      setCampaignContext(null);
      setEmailNextBatchAvailable(false);
      setNotice("Disponibilité générale enregistrée sans envoyer de notification.");
      if (prepareEmails && affectedItems.length) {
        await prepareEmailPreview({ providerKey: item.key, affectedItems, excludeUserIds: [] });
      } else if (prepareEmails) {
        setNotice("Les réglages ont été enregistrés. Aucun changement de disponibilité ne nécessite d'e-mail.");
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Erreur d'enregistrement.");
    } finally {
      setSavingKey("");
    }
  };

  const saveItem = (item: PaymentItem) => setPendingGlobalItem(item);

  const saveGlobalWithoutNotifying = () => {
    if (!pendingGlobalItem) return;
    void commitItem(pendingGlobalItem, false);
  };
  const saveGlobalAndPrepareEmails = () => {
    if (!pendingGlobalItem) return;
    void commitItem(pendingGlobalItem, true);
  };

  const queueSelectedEmailBatch = async () => {
    if (!emailPreview || !emailSelectedIds.length || emailSelectedIds.length > 30) return;
    setEmailQueueing(true);
    setError("");
    try {
      const response = await fetch("/api/admin/payment-availability/campaign", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ previewId: emailPreview.previewId, selectedUserIds: emailSelectedIds }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible de mettre les e-mails en file d'envoi.");
      const excluded = [...new Set([
        ...(campaignContext?.excludeUserIds || []),
        ...emailPreview.recipients.map(recipient => recipient.userId),
      ])];
      setCampaignContext(campaignContext ? { ...campaignContext, excludeUserIds: excluded } : null);
      setEmailNextBatchAvailable(emailPreview.hasMore);
      setNotice(`${data.queuedCount || emailSelectedIds.length} e-mail(s) ont été mis en file d'envoi, dans un lot limité à 30.`);
      setEmailPreview(null);
      setEmailSelectedIds([]);
    } catch (queueError) {
      setError(queueError instanceof Error ? queueError.message : "Impossible de mettre les e-mails en file d'envoi.");
    } finally {
      setEmailQueueing(false);
    }
  };

  const prepareNextEmailBatch = () => {
    if (!campaignContext || !emailNextBatchAvailable) return;
    void prepareEmailPreview(campaignContext);
  };

  const updateSelectedCountry = (patch: Partial<ProviderCountry>) => {
    if (!selectedProvider || !selectedCountry) return;
    setProviders(current => current.map(provider => {
      if (provider.key !== selectedProvider.key) return provider;
      return {
        ...provider,
        countries: provider.countries.map(country =>
          country.code === selectedCountry.code ? { ...country, ...patch } : country
        ),
      };
    }));
  };

  const updateSelectedMethod = (methodKey: string, enabled: boolean) => {
    if (!selectedCountry) return;
    updateSelectedCountry({
      methods: selectedCountry.methods.map(method =>
        method.key === methodKey ? { ...method, enabled } : method
      ),
    });
  };

  const commitCountryChange = async (
    change: { countryCodes: string[]; enabled: boolean; methods?: Record<string, boolean>; onlySelected?: boolean; countryScopeMode?: "all" },
    prepareEmails: boolean
  ) => {
    if (!selectedProvider || (!change.countryCodes.length && change.countryScopeMode !== "all")) return;
    const previousProvider = savedProviders.find(provider => provider.key === selectedProvider.key);
    setCountrySaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/payment-availability", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          providerKey: selectedProvider.key,
          ...(change.countryScopeMode === "all" ? { countryScopeMode: "all" } : {
            countryCodes: change.countryCodes,
            enabled: change.enabled,
            ...(change.onlySelected ? { onlySelected: true } : {}),
            ...(change.methods ? { methods: change.methods } : {}),
          }),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible d'enregistrer les pays.");

      const nextProviders = Array.isArray(data.providers) ? data.providers as PaymentProvider[] : providers;
      const nextProvider = nextProviders.find(provider => provider.key === selectedProvider.key);
      const affectedItems = diffProviderAvailability(previousProvider, nextProvider);
      setProviders(nextProviders);
      setSavedProviders(nextProviders);
      setPendingCountryChange(null);
      const names = change.countryScopeMode === "all"
        ? ["la portée complète du catalogue"]
        : selectedProvider.countries.filter(country => change.countryCodes.includes(country.code)).map(country => country.name);
      const actionLabel = change.onlySelected
        ? " : disponibilité limitée aux pays sélectionnés."
        : change.countryScopeMode === "all"
          ? " : limite par sélection retirée. Les blocages manuels sont conservés."
          : (change.enabled ? " : disponibilité enregistrée." : " : indisponibilité enregistrée.");
      setCampaignContext(null);
      setEmailNextBatchAvailable(false);
      setNotice((names.length > 1 ? names.length + " pays" : (names[0] || "Pays")) + actionLabel + " Aucun client n'a été notifié.");
      if (prepareEmails && affectedItems.length) {
        await prepareEmailPreview({ providerKey: selectedProvider.key, affectedItems, excludeUserIds: [] });
      } else if (prepareEmails) {
        setNotice("Les réglages ont été enregistrés. Aucun changement effectif de disponibilité ne nécessite d'e-mail.");
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Erreur d'enregistrement.");
    } finally {
      setCountrySaving(false);
    }
  };

  const beginCountryChange = (change: {
    countryCodes: string[];
    enabled: boolean;
    methods?: Record<string, boolean>;
    onlySelected?: boolean;
    countryScopeMode?: "all";
  }) => {
    if (!change.countryCodes.length && change.countryScopeMode !== "all") {
      setError("Sélectionnez au moins un pays.");
      return;
    }
    setPendingCountryChange(change);
  };

  const saveCountry = () => {
    if (!selectedProvider || !selectedCountry) return;
    beginCountryChange({
      countryCodes: [selectedCountry.code],
      enabled: selectedCountry.enabled,
      methods: Object.fromEntries(selectedCountry.methods.map(method => [method.key, method.enabled])),
    });
  };

  const applySelectedCountries = (enabled: boolean) => {
    beginCountryChange({ countryCodes: selectedCountryCodes, enabled });
  };

  const limitToSelectedCountries = () => {
    beginCountryChange({ countryCodes: selectedCountryCodes, enabled: true, onlySelected: true });
  };

  const restoreAllCountries = () => {
    beginCountryChange({ countryCodes: [], enabled: true, countryScopeMode: "all" });
  };

  const saveCountryWithoutNotifying = () => {
    if (!pendingCountryChange) return;
    void commitCountryChange(pendingCountryChange, false);
  };
  const saveCountryAndPrepareEmails = () => {
    if (!pendingCountryChange) return;
    void commitCountryChange(pendingCountryChange, true);
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Disponibilité des moyens de paiement</h2>
          <p className="mt-1 text-sm text-slate-500">
            Les réglages globaux restent actifs. Vous pouvez aussi couper un pays ou un moyen précis sans affecter les autres.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading || !!savingKey || countrySaving}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          Actualiser
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {notice}
        </p>
      )}
      {emailNextBatchAvailable && campaignContext && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
          <p className="text-xs text-blue-900">D'autres utilisateurs actifs correspondent à ce changement. Ils ne font pas partie du lot déjà confirmé.</p>
          <button type="button" onClick={prepareNextEmailBatch} disabled={emailPreparing} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {emailPreparing ? "Préparation…" : "Préparer les 30 suivants"}
          </button>
        </div>
      )}
      {!emailPreview && campaignContext && !emailNextBatchAvailable && error && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
          <p className="text-xs text-amber-900">Le réglage a été enregistré, mais la liste d'e-mails n'a pas pu être préparée. Aucun e-mail n'a été envoyé.</p>
          <button type="button" onClick={() => void prepareEmailPreview(campaignContext)} disabled={emailPreparing} className="rounded-lg bg-amber-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">
            {emailPreparing ? "Préparation…" : "Réessayer"}
          </button>
        </div>
      )}

      {loading ? (
        <p className="py-5 text-sm text-slate-500">Chargement des paramètres de paiement…</p>
      ) : (
        <>
          <div className="space-y-3">
            {items.map(item => (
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
                      onChange={event => updateItem(item.key, { enabled: event.target.checked })}
                      className="h-4 w-4 accent-emerald-600"
                    />
                    <span className={item.enabled ? "text-emerald-700" : "text-amber-700"}>
                      {item.enabled ? "Disponible" : "Indisponible"}
                    </span>
                  </label>
                </div>

                {!item.enabled && (
                  <div className="mt-3">
                    <label className="mb-1 block text-xs font-semibold text-slate-600">
                      Message affiché aux utilisateurs
                    </label>
                    <textarea
                      value={item.message}
                      onChange={event => updateItem(item.key, { message: event.target.value })}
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
                    onClick={() => void saveItem(item)}
                    disabled={savingKey === item.key || countrySaving}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    {savingKey === item.key ? "Enregistrement…" : "Enregistrer"}
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 border-t border-slate-200 pt-5">
            <h3 className="text-base font-bold text-slate-900">Disponibilité par pays et par moyen de paiement</h3>
            <p className="mt-1 text-sm text-slate-500">
              Choisissez l'un des trois fournisseurs, puis un pays. Le pays peut être indisponible alors que certains de ses moyens restent configurés séparément.
            </p>

            {providers.length > 0 ? (
              <div className="mt-4 space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1 block text-xs font-semibold text-slate-600">Partenaire de paiement</span>
                    <select
                      value={selectedProviderKey}
                      onChange={event => {
                        const nextKey = event.target.value;
                        const nextProvider = providers.find(provider => provider.key === nextKey);
                        setSelectedProviderKey(nextKey);
                        setSelectedCountryCode(nextProvider?.countries[0]?.code || "");
                        setSelectedCountryCodes(nextProvider?.countries[0]?.code ? [nextProvider.countries[0].code] : []);
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800"
                    >
                      {providers.map(provider => (
                        <option key={provider.key} value={provider.key}>{provider.label}</option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-xs font-semibold text-slate-600">Pays</span>
                    <select
                      value={selectedCountryCode}
                      onChange={event => setSelectedCountryCode(event.target.value)}
                      disabled={!selectedProvider?.countries.length}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-800 disabled:opacity-50"
                    >
                      {selectedProvider?.countries.map(country => (
                        <option key={country.code} value={country.code}>
                          {country.name} ({country.code}){country.enabled ? "" : " — indisponible"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {selectedProvider && (
                  <>
                    <p className="text-xs text-slate-500">{selectedProvider.description}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2.5">
                      <div>
                        <p className="text-xs font-semibold text-slate-800">
                          {selectedProvider.availabilityMode === "selected" ? "Mode limité aux pays sélectionnés" : "Catalogue complet avec exceptions manuelles"}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {selectedProvider.availabilityMode === "selected"
                            ? selectedProvider.allowedCountryCodes.length + " pays autorisés pour ce partenaire."
                            : "Les exceptions manuelles par pays restent appliquées."}
                        </p>
                      </div>
                      {selectedProvider.availabilityMode === "selected" && (
                        <button
                          type="button"
                          onClick={restoreAllCountries}
                          disabled={countrySaving || !!savingKey}
                          className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Retirer la limite par sélection
                        </button>
                      )}
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-bold text-slate-800">Sélection multiple des pays</h4>
                          <p className="text-xs text-slate-500">{selectedCountryCodes.length} pays sélectionné(s)</p>
                        </div>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedCountryCodes(selectedProvider.countries.map(country => country.code))}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Tout sélectionner
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedCountryCodes([])}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Effacer
                          </button>
                        </div>
                      </div>
                      <div className="grid max-h-52 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                        {selectedProvider.countries.map(country => (
                          <label key={country.code} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-xs hover:bg-slate-50">
                            <input
                              type="checkbox"
                              checked={selectedCountryCodes.includes(country.code)}
                              onChange={event => setSelectedCountryCodes(current =>
                                event.target.checked
                                  ? [...new Set([...current, country.code])]
                                  : current.filter(code => code !== country.code)
                              )}
                              className="h-4 w-4 accent-amber-600"
                            />
                            <span className="min-w-0 flex-1 truncate text-slate-700">{country.name}</span>
                            <span className={country.enabled ? "text-emerald-700" : "text-amber-700"}>
                              {country.enabled ? "Disponible" : "Indisponible"}
                            </span>
                          </label>
                        ))}
                      </div>
                      <div className="mt-3 flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => applySelectedCountries(true)}
                          disabled={!selectedCountryCodes.length || countrySaving || !!savingKey}
                          className="rounded-lg border border-emerald-200 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
                        >
                          Rendre disponibles
                        </button>
                        <button
                          type="button"
                          onClick={limitToSelectedCountries}
                          disabled={!selectedCountryCodes.length || countrySaving || !!savingKey}
                          className="rounded-lg border border-blue-200 px-3 py-2 text-xs font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                        >
                          Uniquement ces pays
                        </button>
                        <button
                          type="button"
                          onClick={() => applySelectedCountries(false)}
                          disabled={!selectedCountryCodes.length || countrySaving || !!savingKey}
                          className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                        >
                          Rendre indisponibles
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {selectedCountry ? (
                  <div className="rounded-xl border border-slate-200 p-3 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h4 className="font-semibold text-slate-900">
                          {selectedCountry.name}
                          <span className="ml-1 text-xs font-normal text-slate-500">({selectedCountry.currency})</span>
                        </h4>
                        <p className="mt-0.5 text-xs text-slate-500">
                          Ce réglage concerne uniquement ce pays et ce fournisseur.
                        </p>
                      </div>
                      <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold">
                        <input
                          type="checkbox"
                          checked={selectedCountry.enabled}
                          onChange={event => updateSelectedCountry({ enabled: event.target.checked })}
                          className="h-4 w-4 accent-emerald-600"
                        />
                        <span className={selectedCountry.enabled ? "text-emerald-700" : "text-amber-700"}>
                          {selectedCountry.enabled ? "Pays disponible" : "Pays indisponible"}
                        </span>
                      </label>
                    </div>

                    <div className="mt-4">
                      <h5 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">
                        Moyens de paiement dans ce pays
                      </h5>
                      {selectedCountry.methods.length > 0 ? (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {selectedCountry.methods.map(method => (
                            <label
                              key={method.key}
                              className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 text-sm"
                            >
                              <span className="font-medium text-slate-700">{method.label}</span>
                              <span className="flex items-center gap-2 text-xs font-semibold">
                                <input
                                  type="checkbox"
                                  checked={method.enabled}
                                  onChange={event => updateSelectedMethod(method.key, event.target.checked)}
                                  className="h-4 w-4 accent-emerald-600"
                                />
                                <span className={method.enabled ? "text-emerald-700" : "text-amber-700"}>
                                  {method.enabled ? "Disponible" : "Indisponible"}
                                </span>
                              </span>
                            </label>
                          ))}
                        </div>
                      ) : (
                        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
                          Aucun moyen de paiement individuel n'est retourné pour ce pays.
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex justify-end">
                      <button
                        type="button"
                        onClick={() => void saveCountry()}
                        disabled={countrySaving || !!savingKey}
                        className="rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-700 disabled:opacity-50"
                      >
                        {countrySaving ? "Enregistrement…" : "Enregistrer le pays"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800">
                    Le catalogue de ce fournisseur est indisponible. Actualisez après avoir vérifié la connexion.
                  </p>
                )}
              </div>
            ) : (
              <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800">
                Les catalogues des fournisseurs n'ont pas pu être chargés.
              </p>
            )}
          </div>
        </>
      )}

      {pendingGlobalItem && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="payment-global-confirm-title"
            className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl"
          >
            <h3 id="payment-global-confirm-title" className="text-lg font-bold text-slate-900">
              Confirmer le changement de disponibilité
            </h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Vous allez {pendingGlobalItem.enabled ? "rendre disponible" : "rendre indisponible"} : <strong>{pendingGlobalItem.label}</strong>.
              Le réglage sera enregistré sans informer les utilisateurs, sauf si vous choisissez ensuite de préparer une campagne d'e-mails.
            </p>
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm leading-6 text-slate-700">
              {pendingGlobalItem.enabled
                ? "Les clients pourront de nouveau utiliser ce moyen de paiement."
                : pendingGlobalItem.message + " Les autres moyens affichés comme disponibles sur la page de recharge restent utilisables."}
              <p className="mt-2 text-xs">
                Pour préparer un e-mail, la liste proposée sera limitée à 30 utilisateurs actifs : comptes non désactivés,
                connexion au cours des 90 derniers jours et tentative de recharge avec ce moyen de paiement.
                Aucun push ni message dans l'application ne sera envoyé.
              </p>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => { setPendingGlobalItem(null); void load(); }}
                disabled={!!savingKey}
                className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={saveGlobalWithoutNotifying}
                disabled={!!savingKey}
                className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {savingKey ? "Enregistrement…" : "Enregistrer sans prévenir"}
              </button>
              {savedItems.find(item => item.key === pendingGlobalItem.key)?.enabled !== pendingGlobalItem.enabled && (
                <button
                  type="button"
                  onClick={saveGlobalAndPrepareEmails}
                  disabled={!!savingKey || emailPreparing}
                  className="rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {savingKey || emailPreparing ? "Préparation…" : "Enregistrer et voir les destinataires"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {pendingCountryChange && selectedProvider && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 p-4" role="presentation">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="payment-availability-confirm-title"
            className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl"
          >
            <h3 id="payment-availability-confirm-title" className="text-lg font-bold text-slate-900">
              Confirmer le changement de disponibilité
            </h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              {pendingCountryChange.onlySelected
                ? "Vous allez limiter ce partenaire aux pays cochés. Les autres pays actuellement accessibles deviendront indisponibles pour ce partenaire."
                : pendingCountryChange.countryScopeMode === "all"
                  ? "Vous allez retirer la limite par sélection. Les blocages individuels enregistrés pour certains pays resteront appliqués."
                  : <>Vous allez enregistrer la disponibilité des pays et des moyens de paiement sélectionnés chez {" "}{selectedProvider.label}.</>}
              {" "}Aucun e-mail ni notification n'est envoyé à cette étape.
            </p>
            <div className="mt-3 max-h-28 overflow-y-auto rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              {pendingCountryChange.onlySelected
                ? selectedProvider.countries
                    .filter(country => country.enabled && !pendingCountryChange.countryCodes.includes(country.code))
                    .map(country => (country.methods.filter(method => method.enabled).map(method => method.label).join(", ") || "Moyens de paiement") + " — deviendra indisponible : " + country.name + " (" + country.code + ")")
                    .join(" ; ") || "Aucun autre pays ne sera retiré."
                : pendingCountryChange.countryScopeMode === "all"
                  ? selectedProvider.countries
                      .filter(country => !country.enabled)
                      .map(country => (country.methods.filter(method => method.enabled).map(method => method.label).join(", ") || "Moyens de paiement") + " — pourra être réactivé : " + country.name + " (" + country.code + ")")
                      .join(" ; ") || "Aucun pays supplémentaire ne sera réactivé."
                  : selectedProvider.countries
                      .filter(country => pendingCountryChange.countryCodes.includes(country.code))
                      .map(country => {
                        const beforeCountry = savedProviders.find(provider => provider.key === selectedProvider.key)?.countries.find(item => item.code === country.code);
                        const changedMethods = country.methods.filter(method =>
                          beforeCountry?.methods.find(oldMethod => oldMethod.key === method.key)?.enabled !== method.enabled
                        );
                        const labels = pendingCountryChange.methods
                          ? changedMethods.map(method => method.label + (method.enabled ? " (disponible)" : " (indisponible)"))
                          : country.methods.filter(method => method.enabled).map(method => method.label);
                        return (labels.join(", ") || "Moyens de paiement") + " — " + country.name + " (" + country.code + ")";
                      })
                      .join(" ; ")}
            </div>
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
              <strong>Changement qui sera enregistré :</strong>
              <p className="mt-1">
                {pendingCountryChange.onlySelected
                  ? "Seuls les pays sélectionnés resteront accessibles."
                  : pendingCountryChange.countryScopeMode === "all"
                    ? "La restriction par liste blanche sera retirée ; les blocages manuels par pays seront conservés."
                    : pendingCountryChange.methods
                      ? "Les pays et les moyens individuels seront configurés selon les cases sélectionnées."
                      : pendingCountryChange.enabled
                        ? "Les pays sélectionnés seront rendus disponibles."
                        : "Les pays sélectionnés seront rendus indisponibles."}
                {" "}Les réglages ne déclenchent aucun e-mail ni notification.
              </p>
              <p className="mt-2 text-xs">
                Si tu choisis de préparer un e-mail, une liste de 30 comptes maximum sera affichée avant tout envoi.
                Les comptes doivent être non désactivés, s'être connectés au cours des 90 derniers jours et avoir tenté une recharge
                correspondant au fournisseur, au pays ou au moyen concerné. Aucun push ni message dans l'application ne sera envoyé.
              </p>
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => { setPendingCountryChange(null); void load(); }}
                disabled={countrySaving}
                className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Annuler
              </button>
              <button
                type="button"
                onClick={saveCountryWithoutNotifying}
                disabled={countrySaving}
                className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {countrySaving ? "Enregistrement…" : "Enregistrer sans prévenir"}
              </button>
              <button
                type="button"
                onClick={saveCountryAndPrepareEmails}
                disabled={countrySaving || emailPreparing}
                className="rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {countrySaving || emailPreparing ? "Préparation…" : "Enregistrer et voir les destinataires"}
              </button>
            </div>
          </div>
        </div>
      )}

      {emailPreview && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-3 sm:p-4" role="presentation">
          <div role="dialog" aria-modal="true" aria-labelledby="payment-email-preview-title" className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
            <div className="border-b border-slate-200 px-5 py-4">
              <h3 id="payment-email-preview-title" className="text-lg font-bold text-slate-900">Vérifier les destinataires avant l'envoi</h3>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                Seuls les comptes actifs, non désactivés, connectés au cours des {emailPreview.activeDays} derniers jours et ayant effectué une recharge correspondant au changement sont proposés.
              </p>
              <p className="mt-2 text-xs font-semibold text-slate-800">
                {emailPreview.recipients.length} destinataire(s) proposés · maximum {emailPreview.batchSize} par lot · {emailSelectedIds.length} sélectionné(s)
              </p>
              <p className="mt-1 text-[11px] text-slate-500">Aucun e-mail ne partira sans ta confirmation finale. Aucun push ni message dans l'application ne sera envoyé pour cette opération.</p>
              {emailPreview.remainingDailyQuota < emailPreview.batchSize && (
                <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Capacité restante aujourd'hui : {emailPreview.remainingDailyQuota} e-mail(s). Le reste de ce lot attendra le prochain créneau disponible.
                </p>
              )}
              {emailPreview.hasMore && <p className="mt-2 text-xs text-blue-700">D'autres utilisateurs éligibles existent, mais ils ne sont pas inclus dans ce lot.</p>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
              <div className="mb-2 flex justify-end">
                <button type="button" onClick={() => setEmailSelectedIds(emailPreview.recipients.map(recipient => recipient.userId))} className="text-xs font-semibold text-blue-700">Tout sélectionner</button>
                <span className="mx-2 text-slate-300">·</span>
                <button type="button" onClick={() => setEmailSelectedIds([])} className="text-xs font-semibold text-slate-500">Tout désélectionner</button>
              </div>
              {emailPreview.recipients.length ? (
                <div className="space-y-2">
                  {emailPreview.recipients.map(recipient => (
                    <label key={recipient.userId} className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 hover:bg-slate-50">
                      <input type="checkbox" checked={emailSelectedIds.includes(recipient.userId)} onChange={event => setEmailSelectedIds(current => event.target.checked ? [...current, recipient.userId] : current.filter(id => id !== recipient.userId))} className="mt-1 h-4 w-4 accent-emerald-600"/>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-900">{recipient.name || "Utilisateur Texerra"}</span>
                        <span className="block truncate text-xs text-slate-600">{recipient.email}</span>
                        <span className="mt-1 block text-[10px] leading-4 text-slate-500">
                          Dernière connexion : {new Date(recipient.lastSignInAt).toLocaleString("fr-FR")} · {recipient.activityCount} tentative(s) de recharge · dernière activité : {new Date(recipient.lastPaymentAt).toLocaleDateString("fr-FR")}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Aucun compte actif correspondant n'a été trouvé. Aucun e-mail ne sera envoyé.</div>
              )}
              <details className="mt-4 rounded-xl border border-slate-200 p-3">
                <summary className="cursor-pointer text-xs font-semibold text-slate-700">Aperçu du message envoyé</summary>
                <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-slate-600">{emailPreview.message}</p>
              </details>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-4 py-3">
              <button type="button" onClick={() => { setEmailPreview(null); setEmailSelectedIds([]); }} disabled={emailQueueing} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700">Ne pas envoyer</button>
              <button type="button" onClick={() => void queueSelectedEmailBatch()} disabled={emailQueueing || !emailSelectedIds.length || emailSelectedIds.length > 30} className="rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
                {emailQueueing ? "Confirmation…" : `Confirmer l'envoi à ${emailSelectedIds.length} utilisateur(s)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
