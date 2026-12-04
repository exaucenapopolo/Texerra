import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle, Check, CheckCircle2, Copy, KeyRound, Loader2,
  RefreshCw, ShieldCheck, Trash2,
} from "lucide-react";
import { useAuth } from "../lib/auth-context";
import { Link } from "wouter";

type ApiKeyInfo = {
  active: boolean;
  prefix?: string;
  createdAt?: string | null;
  lastUsedAt?: string | null;
  totalRequests?: number;
  requestsToday?: number;
  rateLimitPerMinute?: number;
};

type ApiResponse<T> = {
  ok?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
};

async function readJson<T>(response: Response): Promise<ApiResponse<T>> {
  return response.json().catch(() => ({} as ApiResponse<T>));
}

function formatDate(value?: string | null): string {
  if (!value) return "Jamais";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

export default function ApiKeyManager() {
  const { user, loading: authLoading } = useAuth();
  const [keyInfo, setKeyInfo] = useState<ApiKeyInfo | null>(null);
  const [freshKey, setFreshKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);

  const loadKey = useCallback(async () => {
    if (!user) {
      setKeyInfo(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/key", {
        headers: { Authorization: "Bearer " + token },
      });
      const result = await readJson<ApiKeyInfo>(response);
      if (!response.ok || !result.data) {
        throw new Error(result.error?.message || "Impossible de charger l’état de votre clé API.");
      }
      setKeyInfo(result.data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Impossible de charger l’état de votre clé API.");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!authLoading) void loadKey();
  }, [authLoading, loadKey]);

  const createKey = async () => {
    if (!user) return;
    if (keyInfo?.active && !window.confirm("Générer une nouvelle clé révoquera immédiatement l’ancienne. Les intégrations qui utilisent l’ancienne clé ne fonctionneront plus. Continuer ?")) return;

    setBusy(true);
    setError("");
    setNotice("");
    setFreshKey("");
    setCopied(false);
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/key", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      const result = await readJson<{ key: string; prefix?: string; createdAt?: string }>(response);
      if (!response.ok || !result.data?.key) {
        throw new Error(result.error?.message || "La clé API n’a pas pu être générée.");
      }
      setFreshKey(result.data.key);
      setNotice("Votre clé est prête. Copiez-la maintenant : elle ne sera plus affichée intégralement.");
      await loadKey();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "La clé API n’a pas pu être générée.");
    } finally {
      setBusy(false);
    }
  };

  const revokeKey = async () => {
    if (!user || !keyInfo?.active) return;
    if (!window.confirm("Révoquer cette clé ? Toutes les intégrations qui l’utilisent cesseront immédiatement de fonctionner.")) return;

    setBusy(true);
    setError("");
    setNotice("");
    setFreshKey("");
    try {
      const token = await user.getIdToken();
      const response = await fetch("/api/developer/key", {
        method: "DELETE",
        headers: { Authorization: "Bearer " + token },
      });
      const result = await readJson<{ revoked: boolean }>(response);
      if (!response.ok) {
        throw new Error(result.error?.message || "La révocation de la clé API a échoué.");
      }
      setNotice("La clé API a été révoquée. Les intégrations utilisant cette clé ne peuvent plus appeler l’API.");
      await loadKey();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "La révocation de la clé API a échoué.");
    } finally {
      setBusy(false);
    }
  };

  const copyKey = async () => {
    if (!freshKey) return;
    try {
      await navigator.clipboard.writeText(freshKey);
      setCopied(true);
      setNotice("Clé copiée. Collez-la directement dans le gestionnaire de secrets de votre serveur.");
    } catch {
      setError("La copie automatique n’a pas fonctionné. Sélectionnez la clé affichée et copiez-la manuellement.");
    }
  };

  return (
    <section className="rounded-2xl p-5 sm:p-6 space-y-4" style={{ background: "#FFFFFF", border: "1px solid #D9D2C6" }}>
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" style={{ background: "#F2E5DA", color: "#B95634" }}>
          <KeyRound className="w-5 h-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-extrabold text-gray-900">Clé API Texerra</h3>
          <p className="text-xs text-gray-500 mt-1 leading-relaxed">
            Reliez votre site ou votre application à votre compte Texerra. Les commandes API utilisent le même portefeuille et le même historique que vos commandes habituelles.
          </p>
        </div>
        {keyInfo?.active && (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-700 shrink-0">
            <CheckCircle2 className="w-3.5 h-3.5" /> Active
          </span>
        )}
      </div>

      {authLoading || loading ? (
        <div className="flex items-center gap-2 py-3 text-sm text-gray-500">
          <Loader2 className="w-4 h-4 animate-spin" /> Chargement de votre clé API…
        </div>
      ) : !user ? (
        <p className="text-sm text-gray-600">Connectez-vous à votre compte Texerra pour générer ou gérer une clé API.</p>
      ) : (
        <>
          {keyInfo?.active ? (
            <div className="rounded-xl p-4 space-y-2" style={{ background: "#F7F4ED", border: "1px solid #EEE9DF" }}>
              <p className="text-[11px] uppercase tracking-wide font-bold text-gray-500">Clé active</p>
              <p className="font-mono text-sm text-gray-900 break-all">{keyInfo.prefix || "tx_live_"}••••••••••••••••</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-gray-500">
                <p>Créée le : <strong className="text-gray-700">{formatDate(keyInfo.createdAt)}</strong></p>
                <p>Dernière utilisation : <strong className="text-gray-700">{formatDate(keyInfo.lastUsedAt)}</strong></p>
                <p>Requêtes totales : <strong className="text-gray-700">{(keyInfo.totalRequests ?? 0).toLocaleString("fr-FR")}</strong></p>
                <p>Requêtes aujourd’hui : <strong className="text-gray-700">{(keyInfo.requestsToday ?? 0).toLocaleString("fr-FR")}</strong></p>
                <p>Limite : <strong className="text-gray-700">{keyInfo.rateLimitPerMinute ?? 120} / minute</strong></p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl p-4 text-sm text-gray-600" style={{ background: "#F7F4ED", border: "1px solid #EEE9DF" }}>
              Aucune clé API active. Générez-en une lorsque vous êtes prêt à connecter une application.
            </div>
          )}

          {freshKey && (
            <div className="rounded-xl p-4 space-y-3" style={{ background: "#FFF8E9", border: "1px solid #E8D5A9" }}>
              <div className="flex items-start gap-2 text-sm font-bold text-amber-900">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                Copiez et sauvegardez votre clé maintenant
              </div>
              <code className="block rounded-lg bg-white border border-amber-200 p-3 text-xs leading-5 text-gray-900 break-all select-all">{freshKey}</code>
              <button type="button" onClick={() => void copyKey()} className="inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-xs font-bold text-white" style={{ background: "#B95634" }}>
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                {copied ? "Clé copiée" : "Copier la clé"}
              </button>
              <p className="text-[11px] leading-relaxed text-amber-900">
                Pour votre sécurité, Texerra ne conserve pas la clé en clair et ne pourra pas vous la réafficher. Si vous la perdez, générez-en une nouvelle.
              </p>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" onClick={() => void createKey()} disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-white disabled:opacity-60" style={{ background: "#B95634" }}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : keyInfo?.active ? <RefreshCw className="w-4 h-4" /> : <KeyRound className="w-4 h-4" />}
              {keyInfo?.active ? "Régénérer la clé" : "Générer une clé API"}
            </button>
            {keyInfo?.active && (
              <button type="button" onClick={() => void revokeKey()} disabled={busy} className="inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-red-700 border border-red-200 hover:bg-red-50 disabled:opacity-60">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                Révoquer
              </button>
            )}
          </div>
        </>
      )}

      {notice && <p className="text-xs leading-relaxed text-emerald-700">{notice}</p>}
      {error && <p className="flex items-start gap-2 text-xs leading-relaxed text-red-700"><AlertCircle className="w-4 h-4 shrink-0" />{error}</p>}

      <div className="rounded-xl p-3 text-xs leading-relaxed text-gray-600" style={{ background: "#F7F4ED" }}>
        <strong className="text-gray-800">À retenir :</strong> ne placez jamais cette clé dans le code visible par les visiteurs, dans une application mobile distribuée ou dans un dépôt public. Conservez-la dans une variable d’environnement sur votre serveur.
        <div className="mt-2">
          <Link href="/developers" className="font-bold underline" style={{ color: "#B95634" }}>Consulter le guide d’intégration API</Link>
        </div>
      </div>
    </section>
  );
}
