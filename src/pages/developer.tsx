import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertCircle, BookOpen, Check, CheckCircle2, Code2, Copy, KeyRound,
  Loader2, LockKeyhole, RefreshCw, ShieldCheck, Terminal, Trash2,
} from "lucide-react";
import { useAuth } from "../lib/auth-context";
import { useMeta } from "../lib/use-meta";

type ApiKeyInfo = {
  active: boolean;
  prefix?: string;
  createdAt?: string | null;
  lastUsedAt?: string | null;
};

type ApiResponse<T> = {
  ok?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
};

async function readJson<T>(response: Response): Promise<ApiResponse<T>> {
  return response.json().catch(() => ({} as ApiResponse<T>));
}

function dateLabel(value?: string | null): string {
  if (!value) return "Jamais";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

const javascriptExample = [
  'const API_URL = "https://www.texerra.site/api/v1";',
  'const API_KEY = process.env.TEXERRA_API_KEY;',
  "",
  "async function texerra(path, options = {}) {",
  "  const response = await fetch(API_URL + path, {",
  "    ...options,",
  "    headers: {",
  '      "Authorization": "Bearer " + API_KEY,',
  '      "Content-Type": "application/json",',
  "      ...(options.headers || {}),",
  "    },",
  "  });",
  "  const result = await response.json();",
  "  if (!response.ok) throw new Error(result.error?.message || 'Texerra API error');",
  "  return result.data;",
  "}",
  "",
  "const services = await texerra('/services?country=CM');",
  "const order = await texerra('/orders', {",
  '  method: "POST",',
  "  headers: { 'Idempotency-Key': crypto.randomUUID() },",
  '  body: JSON.stringify({ country: "CM", service: "whatsapp" }),',
  "});",
  "console.log(order.phoneNumber, order.id);",
].join("\n");

const phpExample = [
  '$apiKey = getenv("TEXERRA_API_KEY");',
  '$baseUrl = "https://www.texerra.site/api/v1";',
  '$response = file_get_contents($baseUrl . "/services?country=CM", false, stream_context_create([',
  '  "http" => ["header" => "Authorization: Bearer " . $apiKey . "\\r\\n"]',
  ']));',
  '$services = json_decode($response, true)["data"];',
].join("\n");

export default function DeveloperPage() {
  useMeta({
    title: "Documentation API — Texerra SMS",
    description: "Intégrez le catalogue, les tarifs et les commandes Texerra dans votre site ou application.",
    canonical: "https://texerra.site/developers",
    noindex: true,
  });

  const { user, loading: authLoading } = useAuth();
  const [keyInfo, setKeyInfo] = useState<ApiKeyInfo | null>(null);
  const [freshKey, setFreshKey] = useState("");
  const [loadingKey, setLoadingKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState("");
  const [testKey, setTestKey] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testResults, setTestResults] = useState<Array<{
    id: string;
    method: string;
    path: string;
    status: number;
    passed: boolean;
    durationMs: number;
    detail: string;
  }>>([]);
  const [testError, setTestError] = useState("");
  const [liveOrderCountry, setLiveOrderCountry] = useState("CM");
  const [liveOrderService, setLiveOrderService] = useState("whatsapp");
  const [liveOrderBusy, setLiveOrderBusy] = useState(false);
  const [liveOrderError, setLiveOrderError] = useState("");
  const [liveOrderResult, setLiveOrderResult] = useState<{
    id: string;
    phoneNumber?: string | null;
    serviceName?: string;
    price: number;
    status: string;
    smsCode?: string | null;
    historyConfirmed: boolean;
  } | null>(null);
  const apiBase = useMemo(() => (typeof window !== "undefined" ? window.location.origin + "/api/v1" : "https://www.texerra.site/api/v1"), []);

  const loadKey = useCallback(async () => {
    if (!user) {
      setKeyInfo(null);
      setLoadingKey(false);
      return;
    }
    setLoadingKey(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/key", {
        headers: { Authorization: "Bearer " + token },
      });
      const result = await readJson<ApiKeyInfo>(response);
      if (!response.ok || !result.data) throw new Error(result.error?.message || "Impossible de charger la clé API.");
      setKeyInfo(result.data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Impossible de charger la clé API.");
    } finally {
      setLoadingKey(false);
    }
  }, [user]);

  useEffect(() => {
    void loadKey();
  }, [loadKey]);

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setError("La copie automatique n’a pas fonctionné. Sélectionnez le texte pour le copier.");
    }
  };

  const createKey = async () => {
    if (!user) return;
    if (keyInfo?.active && !window.confirm("Créer une nouvelle clé révoquera immédiatement l’ancienne. Continuer ?")) return;
    setBusy(true);
    setError("");
    setNotice("");
    setFreshKey("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/key", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await readJson<{ key: string }>(response);
      if (!response.ok || !result.data?.key) throw new Error(result.error?.message || "La clé n’a pas pu être créée.");
      setFreshKey(result.data.key);
      setTestKey(result.data.key);
      setTestResults([]);
      setNotice("Votre nouvelle clé est active. Copiez-la et conservez-la dans un environnement serveur sécurisé.");
      await loadKey();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "La clé n’a pas pu être créée.");
    } finally {
      setBusy(false);
    }
  };

  const revokeKey = async () => {
    if (!user || !keyInfo?.active) return;
    if (!window.confirm("Révoquer cette clé ? Les intégrations qui l’utilisent cesseront immédiatement de fonctionner.")) return;
    setBusy(true);
    setError("");
    setNotice("");
    setFreshKey("");
    setTestKey("");
    setTestResults([]);
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/key", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
      });
      const result = await readJson<{ revoked: boolean }>(response);
      if (!response.ok) throw new Error(result.error?.message || "La révocation a échoué.");
      setNotice("La clé API a été révoquée.");
      await loadKey();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "La révocation a échoué.");
    } finally {
      setBusy(false);
    }
  };

  const runApiDiagnostics = async () => {
    const secret = testKey.trim();
    if (!secret) {
      setTestError("Saisissez votre clé API ou générez-en une ci-dessus.");
      return;
    }

    setTestBusy(true);
    setTestError("");
    setTestResults([]);

    const checks = [
      { id: "account", method: "GET", path: "/account", expectedStatus: 200, body: undefined },
      { id: "countries", method: "GET", path: "/countries", expectedStatus: 200, body: undefined },
      { id: "services", method: "GET", path: "/services?country=CM", expectedStatus: 200, body: undefined },
      { id: "history", method: "GET", path: "/orders?limit=5", expectedStatus: 200, body: undefined },
      // Le schéma invalide doit être rejeté avant toute réservation de solde ou achat.
      { id: "validation", method: "POST", path: "/orders", expectedStatus: 400, body: {} },
    ] as const;

    try {
      const results = await Promise.all(checks.map(async (check) => {
        const startedAt = performance.now();
        try {
          const response = await fetch(apiBase + check.path, {
            method: check.method,
            headers: {
              "X-Texerra-Key": secret,
              ...(check.body ? { "Content-Type": "application/json" } : {}),
            },
            ...(check.body ? { body: JSON.stringify(check.body) } : {}),
          });
          const payload = await response.json().catch(() => ({} as ApiResponse<any>));
          const durationMs = Math.round(performance.now() - startedAt);
          const expectedError = check.id === "validation" ? payload?.error?.code === "invalid_request" : true;
          const passed = response.status === check.expectedStatus && expectedError;

          let detail = "";
          if (check.id === "account" && response.ok) {
            const balance = Number(payload?.data?.balance ?? 0);
            detail = "Solde API : " + (Number.isFinite(balance) ? balance.toFixed(2) : "—") + " EUR";
          } else if (check.id === "countries" && response.ok) {
            detail = String(Array.isArray(payload?.data) ? payload.data.length : 0) + " pays disponibles";
          } else if (check.id === "services" && response.ok) {
            const services = Array.isArray(payload?.data) ? payload.data : [];
            detail = String(services.length) + " services listés pour le Cameroun";
          } else if (check.id === "history" && response.ok) {
            detail = String(Array.isArray(payload?.data) ? payload.data.length : 0) + " commande(s) dans les 5 dernières";
          } else if (check.id === "validation" && response.status === 400) {
            detail = "Requête invalide rejetée avant tout achat";
          } else {
            detail = payload?.error?.message || payload?.message || "Réponse HTTP " + response.status;
          }

          return {
            id: check.id,
            method: check.method,
            path: check.path,
            status: response.status,
            passed,
            durationMs,
            detail,
          };
        } catch (reason) {
          return {
            id: check.id,
            method: check.method,
            path: check.path,
            status: 0,
            passed: false,
            durationMs: Math.round(performance.now() - startedAt),
            detail: reason instanceof Error ? reason.message : "Erreur réseau ou CORS",
          };
        }
      }));

      setTestResults(results);
      const failed = results.filter((result) => !result.passed).length;
      if (failed === 0) setNotice("Les 5 vérifications API ont réussi. Aucun numéro n’a été acheté et aucun solde n’a été débité.");
      else setTestError(failed + " vérification(s) ont échoué. Consultez les réponses ci-dessous.");
    } finally {
      setTestBusy(false);
    }
  };

  const runLiveOrderTest = async () => {
    const secret = testKey.trim();
    const country = liveOrderCountry.trim().toUpperCase();
    const service = liveOrderService.trim().toLowerCase();

    if (!secret) {
      setLiveOrderError("Saisissez d’abord une clé API valide.");
      return;
    }
    if (!/^[A-Z]{2}$/.test(country) || !service) {
      setLiveOrderError("Renseignez un code pays ISO et un identifiant de service valides.");
      return;
    }

    setLiveOrderBusy(true);
    setLiveOrderError("");
    setLiveOrderResult(null);

    try {
      const headers = { "X-Texerra-Key": secret };
      const catalogResponse = await fetch(apiBase + "/services?country=" + encodeURIComponent(country), { headers });
      const catalogPayload = await readJson<{ data?: Array<{ id: string; name: string; available: boolean; price: number | null; currency: string }> }>(catalogResponse);
      if (!catalogResponse.ok) throw new Error(catalogPayload.error?.message || "Impossible de charger les tarifs Texerra.");
      const selected = (catalogPayload.data ?? []).find((item) => item.id.toLowerCase() === service);
      if (!selected || !selected.available || selected.price === null) {
        throw new Error("Ce service n’est pas disponible dans ce pays. Vérifiez le catalogue avant de recommencer.");
      }

      const confirmed = window.confirm(
        "COMMANDE RÉELLE — " + selected.name + " / " + country + "\n" +
        "Prix Texerra : " + selected.price.toFixed(4) + " EUR.\n\n" +
        "Cette action va débiter votre portefeuille Texerra et acheter un vrai numéro. " +
        "Le numéro restera dans votre historique et pourra recevoir un SMS. Continuer ?"
      );
      if (!confirmed) return;

      const idempotencyKey = crypto.randomUUID();
      const orderResponse = await fetch(apiBase + "/orders", {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ country, service }),
      });
      const orderPayload = await readJson<{ data?: {
        id: string;
        phoneNumber?: string | null;
        serviceName?: string;
        price: number;
        status: string;
      } }>(orderResponse);

      if (!orderResponse.ok || !orderPayload.data?.id) {
        throw new Error(orderPayload.error?.message || "La commande réelle a échoué.");
      }

      const order = orderPayload.data;
      const [detailResponse, historyResponse] = await Promise.all([
        fetch(apiBase + "/orders/" + encodeURIComponent(order.id), { headers }),
        fetch(apiBase + "/orders?limit=10", { headers }),
      ]);
      const detailPayload = await readJson<{ data?: { smsCode?: string | null; status?: string } }>(detailResponse);
      const historyPayload = await readJson<{ data?: Array<{ id: string }> }>(historyResponse);
      setLiveOrderResult({
        id: order.id,
        phoneNumber: order.phoneNumber ?? null,
        serviceName: order.serviceName ?? selected.name,
        price: Number(order.price ?? selected.price),
        status: detailPayload.data?.status ?? order.status,
        smsCode: detailPayload.data?.smsCode ?? null,
        historyConfirmed: Array.isArray(historyPayload.data) && historyPayload.data.some((entry) => entry.id === order.id),
      });
    } catch (reason) {
      setLiveOrderError(reason instanceof Error ? reason.message : "Impossible de terminer le test de commande réelle.");
    } finally {
      setLiveOrderBusy(false);
    }
  };

  const endpoints = [
    { method: "GET", path: "/account", description: "Solde disponible et devise du compte." },
    { method: "GET", path: "/countries", description: "Pays disposant actuellement d’au moins un service." },
    { method: "GET", path: "/services?country=CM", description: "Catalogue et prix exacts pour un pays ISO." },
    { method: "POST", path: "/orders", description: "Commander un numéro ; envoi de l’en-tête Idempotency-Key obligatoire." },
    { method: "GET", path: "/orders", description: "Historique des commandes du compte (paramètre limit de 1 à 100)." },
    { method: "GET", path: "/orders/{id}", description: "État d’une commande et code SMS dès sa réception." },
    { method: "POST", path: "/orders/{id}/cancel", description: "Annuler une commande encore active et demander le remboursement." },
  ];

  return (
    <div className="min-h-screen bg-[#f1eee7] px-3.5 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-[#f7e9df] px-3 py-1 text-xs font-bold text-[#a94f2d]">
                <Code2 className="h-3.5 w-3.5" /> TEXERRA DEVELOPER API
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-[#29231f] sm:text-3xl">Connectez votre plateforme à Texerra</h1>
              <p className="mt-3 text-sm leading-6 text-[#756d63]">
                Chargez le catalogue, récupérez les tarifs en temps réel et passez des commandes depuis votre propre site ou application, avec le compte et le portefeuille Texerra associés à votre clé.
              </p>
            </div>
            <div className="rounded-2xl bg-[#f8f5ef] p-3 text-[#b95634]">
              <BookOpen className="h-7 w-7" />
            </div>
          </div>
          <div className="mt-6 flex flex-wrap gap-2 text-xs font-semibold text-[#6e675f]">
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">Tarifs Texerra</span>
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">Clé privée</span>
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">Historique inclus</span>
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">EUR</span>
          </div>
        </header>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-[#29231f]">
                <KeyRound className="h-5 w-5 text-[#b95634]" />
                <h2 className="text-lg font-extrabold">Votre clé API</h2>
              </div>
              <p className="mt-1 text-sm text-[#81796f]">Une clé privée relie votre intégration à votre compte et à votre solde Texerra.</p>
            </div>
            {keyInfo?.active && <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" /> Active</span>}
          </div>

          {authLoading || loadingKey ? (
            <div className="mt-5 flex items-center gap-2 py-4 text-sm text-[#81796f]"><Loader2 className="h-4 w-4 animate-spin" /> Chargement de votre espace API…</div>
          ) : !user ? (
            <div className="mt-5 rounded-2xl border border-[#eee5db] bg-[#faf8f4] p-5">
              <p className="text-sm text-[#625b52]">Connectez-vous à votre compte Texerra pour générer et gérer une clé API. La documentation reste consultable ci-dessous.</p>
              <Link href="/sign-in" className="mt-4 inline-flex items-center rounded-xl bg-[#b95634] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#98452a]">Se connecter</Link>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {keyInfo?.active ? (
                <div className="rounded-2xl border border-[#e8e1d8] bg-[#faf9f6] p-4">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#91877b]">Clé actuellement active</p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                    <code className="rounded-lg bg-white px-3 py-2 text-sm font-bold tracking-wide text-[#37312b]">{keyInfo.prefix}••••••••••••••••</code>
                    <button type="button" onClick={revokeKey} disabled={busy} className="inline-flex items-center gap-2 rounded-xl border border-red-200 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /> Révoquer</button>
                  </div>
                  <div className="mt-3 grid gap-2 text-xs text-[#82796f] sm:grid-cols-2">
                    <p>Créée le : <strong className="text-[#514a42]">{dateLabel(keyInfo.createdAt)}</strong></p>
                    <p>Dernière utilisation : <strong className="text-[#514a42]">{dateLabel(keyInfo.lastUsedAt)}</strong></p>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-[#d9cfc1] bg-[#faf9f6] p-5 text-sm text-[#756d63]">Aucune clé API active sur ce compte.</div>
              )}

              {freshKey && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4">
                  <div className="flex items-center gap-2 text-sm font-extrabold text-amber-900"><LockKeyhole className="h-4 w-4" /> Copiez votre clé maintenant</div>
                  <p className="mt-1 text-xs leading-5 text-amber-800">Pour votre sécurité, la clé complète ne sera plus affichée après avoir quitté cette page ou actualisé le navigateur.</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <code className="min-w-0 flex-1 break-all rounded-xl border border-amber-200 bg-white p-3 text-xs text-[#3d342c]">{freshKey}</code>
                    <button type="button" onClick={() => void copyText(freshKey, "key")} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#a94f2d] px-4 py-3 text-sm font-bold text-white hover:bg-[#8f4026]">{copied === "key" ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} Copier</button>
                  </div>
                </div>
              )}

              <button type="button" onClick={createKey} disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-[#98452a] disabled:cursor-not-allowed disabled:opacity-50">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {keyInfo?.active ? "Régénérer la clé API" : "Générer ma clé API"}
              </button>
            </div>
          )}

          {error && <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
          {notice && <div className="mt-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{notice}</div>}
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex items-center gap-2 text-[#29231f]"><ShieldCheck className="h-5 w-5 text-[#b95634]" /><h2 className="text-lg font-extrabold">Authentification et règles</h2></div>
          <div className="mt-4 grid gap-3 text-sm leading-6 text-[#6f675e] sm:grid-cols-2">
            <div className="rounded-2xl bg-[#faf8f4] p-4"><strong className="text-[#3e3831]">URL de base</strong><p className="mt-1 break-all font-mono text-xs">{apiBase}</p></div>
            <div className="rounded-2xl bg-[#faf8f4] p-4"><strong className="text-[#3e3831]">En-tête requis</strong><p className="mt-1 font-mono text-xs">Authorization: Bearer VOTRE_CLE</p></div>
            <div className="rounded-2xl bg-[#faf8f4] p-4"><strong className="text-[#3e3831]">Facturation</strong><p className="mt-1">Les commandes sont débitées du portefeuille Texerra du compte associé à la clé. La devise de facturation API est l’euro (EUR).</p></div>
            <div className="rounded-2xl bg-[#faf8f4] p-4"><strong className="text-[#3e3831]">Limitation</strong><p className="mt-1">120 requêtes par minute et par clé. Les réponses d’erreur utilisent les codes HTTP habituels.</p></div>
          </div>
          <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">
            <strong>Important : gardez votre clé côté serveur.</strong> Ne l’insérez jamais dans le code JavaScript public de votre site, une application mobile ou un dépôt Git. Une clé exposée permettrait à une autre personne d’utiliser le solde de votre compte. Révoquez-la immédiatement en cas de fuite.
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-[#29231f]">
                <CheckCircle2 className="h-5 w-5 text-[#b95634]" />
                <h2 className="text-lg font-extrabold">Tester l’API directement ici</h2>
              </div>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-[#81796f]">
                Lancez de vrais appels HTTP depuis cette page. Aucun autre site n’est nécessaire.
              </p>
            </div>
            <span className="rounded-full bg-[#edf6ef] px-3 py-1.5 text-xs font-bold text-[#277048]">Tests sans achat</span>
          </div>

          <label className="mt-5 block text-xs font-bold text-[#514a42]" htmlFor="texerra-api-test-key">Clé API à tester</label>
          <input
            id="texerra-api-test-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={testKey}
            onChange={(event) => setTestKey(event.target.value)}
            placeholder="tx_live_…"
            className="mt-2 w-full rounded-xl border border-[#e2d9ce] bg-[#fbfaf7] px-4 py-3 font-mono text-sm text-[#39332d] outline-none transition focus:border-[#b95634] focus:ring-2 focus:ring-[#b95634]/10"
          />
          <p className="mt-2 text-xs leading-5 text-[#8a8177]">La clé reste uniquement dans la mémoire de cette page. Elle n’est pas enregistrée dans le navigateur. Une clé créée juste au-dessus est insérée automatiquement.</p>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void runApiDiagnostics()}
              disabled={testBusy || !testKey.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-3 text-sm font-bold text-white hover:bg-[#98452a] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {testBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Terminal className="h-4 w-4" />}
              {testBusy ? "Vérifications en cours…" : "Lancer les 5 tests"}
            </button>
            {testResults.length > 0 && (
              <span className="text-xs font-semibold text-[#756d63]">
                {testResults.filter((result) => result.passed).length}/5 tests réussis
              </span>
            )}
          </div>

          {testError && <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{testError}</div>}

          {testResults.length > 0 && (
            <div className="mt-5 overflow-hidden rounded-2xl border border-[#e8e1d8]">
              {testResults.map((result) => (
                <div key={result.id} className="flex flex-col gap-2 border-b border-[#eee8df] bg-white p-3 last:border-b-0 sm:flex-row sm:items-center sm:gap-3">
                  <span className={"inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold " + (result.passed ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700")}>
                    {result.passed ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
                    {result.passed ? "Réussi" : "Échec"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-extrabold text-[#514a42]">{result.method}</span>
                      <code className="text-xs text-[#39332d]">{result.path}</code>
                      <span className="text-[10px] text-[#92897f]">HTTP {result.status || "—"} · {result.durationMs} ms</span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-[#81796f]">{result.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 rounded-xl border border-[#e7dfd4] bg-[#faf8f4] p-3 text-xs leading-5 text-[#756d63]">
            Le cinquième test envoie volontairement une commande incomplète. Le serveur doit répondre <code>400 invalid_request</code> avant de réserver le moindre montant ou de contacter le fournisseur. Ces vérifications ne créent aucune commande payante.
          </div>

          <div className="mt-5 border-t border-[#eee8df] pt-5">
            <div className="flex items-center gap-2 text-[#29231f]">
              <LockKeyhole className="h-4 w-4 text-[#b95634]" />
              <h3 className="text-sm font-extrabold">Test facultatif d’une vraie commande</h3>
            </div>
            <p className="mt-2 text-xs leading-5 text-[#81796f]">
              Ce test vérifie également l’achat, le débit du portefeuille, la lecture de la commande et son apparition dans l’historique. Il effectue un achat réel : aucun débit n’a lieu sans votre confirmation explicite.
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-bold text-[#514a42]">
                Pays (code ISO)
                <input
                  value={liveOrderCountry}
                  onChange={(event) => setLiveOrderCountry(event.target.value.toUpperCase())}
                  maxLength={2}
                  placeholder="CM"
                  className="mt-2 w-full rounded-xl border border-[#e2d9ce] bg-[#fbfaf7] px-3 py-2.5 font-mono text-sm outline-none focus:border-[#b95634]"
                />
              </label>
              <label className="block text-xs font-bold text-[#514a42]">
                Identifiant du service
                <input
                  value={liveOrderService}
                  onChange={(event) => setLiveOrderService(event.target.value.toLowerCase())}
                  placeholder="whatsapp"
                  className="mt-2 w-full rounded-xl border border-[#e2d9ce] bg-[#fbfaf7] px-3 py-2.5 font-mono text-sm outline-none focus:border-[#b95634]"
                />
              </label>
            </div>
            <button
              type="button"
              onClick={() => void runLiveOrderTest()}
              disabled={liveOrderBusy || !testKey.trim()}
              className="mt-4 inline-flex items-center gap-2 rounded-xl border border-[#c77c5d] bg-[#fff7f1] px-4 py-3 text-sm font-bold text-[#9a482b] hover:bg-[#ffede1] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {liveOrderBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {liveOrderBusy ? "Vérification de la commande…" : "Lancer une vraie commande"}
            </button>
            {liveOrderError && <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs leading-5 text-red-700">{liveOrderError}</div>}
            {liveOrderResult && (
              <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-800"><CheckCircle2 className="h-4 w-4" />Commande créée via l’API</div>
                <div className="mt-3 grid gap-2 text-xs text-emerald-900 sm:grid-cols-2">
                  <p>Service : <strong>{liveOrderResult.serviceName}</strong></p>
                  <p>Numéro : <strong>{liveOrderResult.phoneNumber || "En cours d’attribution"}</strong></p>
                  <p>Débit : <strong>{liveOrderResult.price.toFixed(4)} EUR</strong></p>
                  <p>Statut : <strong>{liveOrderResult.status}</strong></p>
                  <p>Historique : <strong>{liveOrderResult.historyConfirmed ? "Commande retrouvée" : "Vérification en attente"}</strong></p>
                  {liveOrderResult.smsCode && <p>Code SMS : <strong>{liveOrderResult.smsCode}</strong></p>}
                </div>
                <p className="mt-3 break-all font-mono text-[10px] text-emerald-800">ID : {liveOrderResult.id}</p>
              </div>
            )}
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex items-center gap-2 text-[#29231f]"><Terminal className="h-5 w-5 text-[#b95634]" /><h2 className="text-lg font-extrabold">Exemple d’intégration JavaScript côté serveur</h2></div>
          <p className="mt-2 text-sm text-[#81796f]">Exemple Node.js : le navigateur de votre client appelle votre serveur, et votre serveur appelle Texerra avec la clé privée.</p>
          <div className="relative mt-4 overflow-hidden rounded-2xl bg-[#211f1c]">
            <button type="button" onClick={() => void copyText(javascriptExample, "js")} className="absolute right-3 top-3 inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2 text-xs font-bold text-white hover:bg-white/20">{copied === "js" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} Copier</button>
            <pre className="overflow-x-auto p-5 pt-14 text-xs leading-6 text-[#f0eae1]"><code>{javascriptExample}</code></pre>
          </div>
          <div className="mt-5 flex items-center justify-between gap-3"><h3 className="text-sm font-extrabold text-[#39332d]">Exemple PHP</h3><button type="button" onClick={() => void copyText(phpExample, "php")} className="inline-flex items-center gap-1.5 rounded-lg border border-[#e8e1d8] px-3 py-2 text-xs font-bold text-[#5f574e]">{copied === "php" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} Copier</button></div>
          <pre className="mt-3 overflow-x-auto rounded-2xl bg-[#f6f3ed] p-5 text-xs leading-6 text-[#39332d]"><code>{phpExample}</code></pre>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Référence des endpoints</h2>
          <p className="mt-1 text-sm text-[#81796f]">Tous les montants du catalogue sont les tarifs de vente Texerra, et non les coûts internes d’approvisionnement.</p>
          <div className="mt-4 divide-y divide-[#eee8df]">
            {endpoints.map((endpoint) => (
              <div key={endpoint.method + endpoint.path} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:gap-4">
                <span className={"w-14 shrink-0 rounded-md px-2 py-1 text-center font-mono text-[10px] font-extrabold " + (endpoint.method === "GET" ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700")}>{endpoint.method}</span>
                <code className="min-w-[190px] text-xs font-bold text-[#39332d]">{endpoint.path}</code>
                <p className="text-xs leading-5 text-[#81796f]">{endpoint.description}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Créer une commande</h2>
          <p className="mt-2 text-sm leading-6 text-[#756d63]">Envoyez un code pays ISO (CM, CI, SN…), l’identifiant stable du service retourné par le catalogue et une clé Idempotency-Key différente pour chaque nouvelle tentative d’achat.</p>
          <pre className="mt-4 overflow-x-auto rounded-2xl bg-[#211f1c] p-5 text-xs leading-6 text-[#f0eae1]"><code>{'POST ' + apiBase + '/orders\nAuthorization: Bearer VOTRE_CLE\nIdempotency-Key: commande-unique-001\nContent-Type: application/json\n\n{\n  "country": "CM",\n  "service": "whatsapp"\n}'}</code></pre>
          <p className="mt-3 text-xs leading-5 text-[#81796f]">Une répétition avec la même clé de requête ne crée pas une seconde commande : Texerra renvoie la commande déjà enregistrée ou signale qu’elle est encore en cours.</p>
        </section>

        <footer className="flex items-start gap-2 px-1 pb-6 text-xs leading-5 text-[#81796f]">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0" />
          Les identifiants internes d’approvisionnement, les coûts d’achat et les données d’autres comptes ne sont jamais inclus dans les réponses API.
        </footer>
      </div>
    </div>
  );
}
