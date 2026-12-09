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
  const [providers, setProviders] = useState<PaymentProvider[]>([]);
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
      setItems(DEFAULT_ITEMS.map(base => ({ ...base, ...(rows[base.key] || {}) })));

      const nextProviders = Array.isArray(data.providers) ? data.providers as PaymentProvider[] : [];
      setProviders(nextProviders);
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

  const commitItem = async (item: PaymentItem, confirmNotifications: boolean) => {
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
          confirmNotifications,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible d'enregistrer cette disponibilité.");

      const rows = data.items || {};
      setItems(current => current.map(row =>
        row.key === item.key ? { ...row, ...(rows[item.key] || {}) } : row
      ));
      if (Array.isArray(data.providers)) setProviders(data.providers as PaymentProvider[]);
      setNotice(
        "Disponibilité générale enregistrée." +
        (data.campaignQueued ? " La campagne d'information a été mise en file d'envoi." : "")
      );
      setPendingGlobalItem(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Erreur d'enregistrement.");
      setPendingGlobalItem(null);
    } finally {
      setSavingKey("");
    }
  };

  const saveItem = (item: PaymentItem) => {
    if (!item.enabled) {
      setPendingGlobalItem(item);
      return;
    }
    void commitItem(item, false);
  };

  const confirmGlobalItemChange = () => {
    if (!pendingGlobalItem) return;
    void commitItem(pendingGlobalItem, true);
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
    confirmNotifications: boolean
  ) => {
    if (!selectedProvider || (!change.countryCodes.length && change.countryScopeMode !== "all")) return;
    setCountrySaving(true);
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
          providerKey: selectedProvider.key,
          ...(change.countryScopeMode === "all" ? { countryScopeMode: "all" } : {
            countryCodes: change.countryCodes,
            enabled: change.enabled,
            ...(change.onlySelected ? { onlySelected: true } : {}),
            ...(change.methods ? { methods: change.methods } : {}),
          }),
          confirmNotifications,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Impossible d'enregistrer les pays.");

      if (Array.isArray(data.providers)) setProviders(data.providers as PaymentProvider[]);
      const names = selectedProvider.countries
        .filter(country => change.countryCodes.includes(country.code))
        .map(country => country.name);
      const actionLabel = change.onlySelected
        ? " : disponibilité limitée aux pays sélectionnés."
        : change.countryScopeMode === "all"
          ? " : limite par sélection retirée. Les blocages individuels sont conservés."
          : (change.enabled ? " : disponibilité enregistrée." : " : indisponibilité enregistrée.");
      setNotice(
        (change.countryScopeMode === "all" ? "Tous les pays du catalogue" : (names.length > 1 ? names.length + " pays" : (names[0] || "Pays"))) +
        actionLabel +
        (data.campaignQueued ? " Les notifications et les e-mails d'information sont mis en file d'envoi." : "")
      );
      setPendingCountryChange(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Erreur d'enregistrement.");
      setPendingCountryChange(null);
    } finally {
      setCountrySaving(false);
    }
  };

  const beginCountryChange = (change: {
    countryCodes: string[];
    enabled: boolean;
    methods?: Record<string, boolean>;
    onlySelected?: boolean;
  }) => {
    if (!change.countryCodes.length) {
      setError("Sélectionnez au moins un pays.");
      return;
    }
    if (change.onlySelected || !change.enabled || Object.values(change.methods || {}).some(methodEnabled => methodEnabled === false)) {
      setPendingCountryChange(change);
      return;
    }
    void commitCountryChange(change, false);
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
    void commitCountryChange({ countryCodes: [], enabled: true, countryScopeMode: "all" }, false);
  };

  const confirmCountryChange = () => {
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
              Confirmer l'information de maintenance
            </h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Vous allez rendre indisponible : <strong>{pendingGlobalItem.label}</strong>.
              Après confirmation, le réglage sera enregistré et l'information sera mise en file d'envoi.
            </p>
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
              {pendingGlobalItem.message} Vous pouvez choisir une autre option affichée comme disponible sur la page de recharge.
              Les soldes déjà crédités ne sont pas concernés. Si un débit a été effectué sans crédit, invitez le client
              à transmettre sa référence de transaction à l'assistance.
              <p className="mt-2 text-xs">
                Notification dans l'application et push aux comptes ayant activé les notifications.
                E-mail réservé aux comptes ayant déjà effectué une tentative de paiement, avec un maximum
                de 30 e-mails de notification par jour pour l'ensemble de la plateforme.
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
                onClick={confirmGlobalItemChange}
                disabled={!!savingKey}
                className="rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {savingKey ? "Enregistrement…" : "Confirmer et enregistrer"}
              </button>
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
              Confirmer la notification de maintenance
            </h3>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              {pendingCountryChange.onlySelected
                ? "Vous allez limiter ce moyen de paiement aux pays cochés. Les autres pays actuellement accessibles deviendront indisponibles pour ce partenaire, sans modifier les réglages globaux ni les autres partenaires."
                : <>Vous allez enregistrer une indisponibilité pour les éléments sélectionnés chez {" "}{selectedProvider.label}. Après confirmation, le réglage sera enregistré et la campagne d'information sera mise en file d'envoi.</>}
              </p>
            <div className="mt-3 max-h-28 overflow-y-auto rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              {pendingCountryChange.onlySelected
                ? selectedProvider.countries
                    .filter(country => country.enabled && !pendingCountryChange.countryCodes.includes(country.code))
                    .map(country => (country.methods.filter(method => method.enabled).map(method => method.label).join(", ") || "Moyens de paiement") + " — " + country.name + " (" + country.code + ")")
                    .join(" ; ") || "Aucun autre pays ne sera retiré."
                : selectedProvider.countries
                    .filter(country => pendingCountryChange.countryCodes.includes(country.code))
                    .map(country => {
                      const disabledMethods = pendingCountryChange.methods
                        ? Object.entries(pendingCountryChange.methods).filter(([, enabled]) => enabled === false).map(([key]) => key)
                        : [];
                      const labels = disabledMethods.length
                        ? country.methods.filter(method => disabledMethods.includes(method.key)).map(method => method.label)
                        : country.methods.filter(method => method.enabled).map(method => method.label);
                      return (labels.join(", ") || "Moyen de paiement") + " — " + country.name + " (" + country.code + ")";
                    })
                    .join(" ; ")}
            </div>
            <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
              <strong>Aperçu du message destiné aux clients :</strong>
              <p className="mt-1">
                {pendingCountryChange.onlySelected
                  ? "Dès maintenant, seuls les pays indiqués comme autorisés resteront disponibles. Les autres pays de ce moyen de paiement seront temporairement bloqués."
                  : "Nous vous informons que les moyens de paiement et les pays indiqués ci-dessus sont temporairement indisponibles. Les autres moyens affichés comme disponibles sur la page de recharge restent utilisables."}
                {" "}Les soldes déjà crédités ne sont pas concernés. En cas de débit sans crédit, le client devra contacter l’assistance avec sa référence de transaction.
              </p>
              <p className="mt-2 text-xs">
                Notification dans l'application et push aux comptes concernés ayant activé les notifications.
                E-mail destiné à 30 comptes ayant déjà tenté un paiement. Les campagnes non transactionnelles
                partagent un plafond de 60 e-mails par jour sur l'enveloppe de 100, afin de préserver la capacité
                des e-mails transactionnels.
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
                onClick={confirmCountryChange}
                disabled={countrySaving}
                className="rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {countrySaving ? "Enregistrement…" : "Confirmer et enregistrer"}
              </button>
            </div>
          </div>
        </div>
      )}

    </section>
  );
}
