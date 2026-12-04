import { useState } from "react";
import { Link } from "wouter";
import {
  Activity, AlertCircle, BookOpen, Check, Code2, Copy, ExternalLink,
  KeyRound, Lightbulb, ShieldCheck, Terminal,
} from "lucide-react";
import { useMeta } from "../lib/use-meta";

type Language = "curl" | "node" | "python" | "php" | "java" | "csharp";

const languageLabels: Record<Language, string> = {
  curl: "cURL",
  node: "JavaScript · Node.js",
  python: "Python",
  php: "PHP",
  java: "Java",
  csharp: "C# · .NET",
};

const codeExamples: Record<Language, string> = {
  curl: [
    'curl --get "https://www.texerra.site/api/v1/services" \\',
    '  --data-urlencode "country=CM" \\',
    '  --header "Authorization: Bearer $TEXERRA_API_KEY"',
  ].join("\n"),
  node: [
    'const baseUrl = "https://www.texerra.site/api/v1";',
    "const apiKey = process.env.TEXERRA_API_KEY;",
    "",
    'if (!apiKey) throw new Error("Variable TEXERRA_API_KEY absente");',
    "",
    'const response = await fetch(baseUrl + "/services?country=CM", {',
    '  headers: { Authorization: "Bearer " + apiKey },',
    "});",
    "const result = await response.json();",
    "",
    'if (!response.ok) {',
    '  throw new Error(result.error?.message || "Erreur API Texerra");',
    "}",
    "",
    "console.log(result.data);",
  ].join("\n"),
  python: [
    "import json",
    "import os",
    "from urllib.request import Request, urlopen",
    "from urllib.error import HTTPError",
    "",
    'api_key = os.environ.get("TEXERRA_API_KEY")',
    'if not api_key:',
    '    raise RuntimeError("Variable TEXERRA_API_KEY absente")',
    "",
    'url = "https://www.texerra.site/api/v1/services?country=CM"',
    'request = Request(url, headers={"Authorization": "Bearer " + api_key})',
    "",
    "try:",
    "    with urlopen(request, timeout=20) as response:",
    "        result = json.loads(response.read().decode('utf-8'))",
    "    print(result.get('data', []))",
    "except HTTPError as error:",
    "    details = json.loads(error.read().decode('utf-8'))",
    "    raise RuntimeError(details.get('error', {}).get('message', str(error)))",
  ].join("\n"),
  php: [
    '$apiKey = getenv("TEXERRA_API_KEY");',
    'if (!$apiKey) { throw new RuntimeException("Variable TEXERRA_API_KEY absente"); }',
    "",
    '$curl = curl_init("https://www.texerra.site/api/v1/services?country=CM");',
    "curl_setopt_array($curl, [",
    "    CURLOPT_RETURNTRANSFER => true,",
    '    CURLOPT_HTTPHEADER => ["Authorization: Bearer " . $apiKey],',
    "    CURLOPT_TIMEOUT => 20,",
    "]);",
    "$body = curl_exec($curl);",
    "$status = curl_getinfo($curl, CURLINFO_HTTP_CODE);",
    'if ($body === false) { throw new RuntimeException(curl_error($curl)); }',
    "curl_close($curl);",
    "$result = json_decode($body, true);",
    'if ($status < 200 || $status >= 300) {',
    '    throw new RuntimeException($result["error"]["message"] ?? "Erreur API Texerra");',
    "}",
    'print_r($result["data"] ?? []);',
  ].join("\n"),
  java: [
    "import java.net.URI;",
    "import java.net.http.HttpClient;",
    "import java.net.http.HttpRequest;",
    "import java.net.http.HttpResponse;",
    "",
    "public class TexerraExample {",
    "  public static void main(String[] args) throws Exception {",
    '    String apiKey = System.getenv("TEXERRA_API_KEY");',
    '    if (apiKey == null || apiKey.isBlank()) throw new IllegalStateException("Variable TEXERRA_API_KEY absente");',
    "",
    "    HttpClient client = HttpClient.newHttpClient();",
    "    HttpRequest request = HttpRequest.newBuilder()",
    '        .uri(URI.create("https://www.texerra.site/api/v1/services?country=CM"))',
    '        .header("Authorization", "Bearer " + apiKey)',
    "        .GET()",
    "        .build();",
    "",
    "    HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());",
    "    if (response.statusCode() < 200 || response.statusCode() >= 300) {",
    '      throw new RuntimeException("Erreur API Texerra : " + response.body());',
    "    }",
    "    System.out.println(response.body());",
    "  }",
    "}",
  ].join("\n"),
  csharp: [
    "using System.Net.Http.Headers;",
    "",
    'var apiKey = Environment.GetEnvironmentVariable("TEXERRA_API_KEY");',
    'if (string.IsNullOrWhiteSpace(apiKey)) throw new Exception("Variable TEXERRA_API_KEY absente");',
    "",
    "using var client = new HttpClient();",
    'client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);',
    'var response = await client.GetAsync("https://www.texerra.site/api/v1/services?country=CM");',
    "var body = await response.Content.ReadAsStringAsync();",
    "if (!response.IsSuccessStatusCode) {",
    '    throw new Exception("Erreur API Texerra : " + body);',
    "}",
    "Console.WriteLine(body);",
  ].join("\n"),
};

const aiPrompt = [
  "Je veux intégrer l’API Texerra SMS dans mon projet.",
  "Documentation : https://www.texerra.site/developers",
  "Base URL : https://www.texerra.site/api/v1",
  "Je veux pouvoir consulter les pays et services disponibles, afficher les prix Texerra, commander un numéro, consulter le statut et le code SMS, afficher l’historique et annuler une commande encore active.",
  "Respecte les règles de la documentation : authentification Bearer côté serveur, clé stockée dans une variable d’environnement, Idempotency-Key unique pour chaque nouvelle commande, vérification du solde et gestion des erreurs HTTP.",
  "Ne place jamais la clé API dans le navigateur, le code public ou une application mobile distribuée. Ne me demande pas de coller ma clé dans la conversation : indique-moi où la configurer dans mon environnement sécurisé.",
  "Avant de coder, examine la structure de mon projet et adapte l’intégration à son langage et à son architecture. Explique les variables à configurer et les fichiers modifiés.",
].join("\n");

export default function DeveloperPage() {
  useMeta({
    title: "Documentation API — Texerra SMS",
    description: "Guide d’intégration de l’API Texerra : authentification, catalogue, prix, commandes et réception des SMS.",
    canonical: "https://texerra.site/developers",
    noindex: true,
  });

  const [language, setLanguage] = useState<Language>("node");
  const [copied, setCopied] = useState("");
  const [briefCopied, setBriefCopied] = useState(false);
  const [copyError, setCopyError] = useState("");

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setCopyError("");
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      setCopyError("La copie automatique n’a pas fonctionné. Sélectionnez le texte du bloc et copiez-le manuellement.");
    }
  };

  const copyAiPrompt = async () => {
    try {
      await navigator.clipboard.writeText(aiPrompt);
      setBriefCopied(true);
      setCopyError("");
      window.setTimeout(() => setBriefCopied(false), 1800);
    } catch {
      setCopyError("La copie automatique n’a pas fonctionné. Vous pouvez sélectionner le texte du brief.");
    }
  };

  return (
    <div className="min-h-screen bg-[#f1eee7] px-3.5 py-5 sm:px-6 sm:py-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-3xl">
              <div className="mb-3 inline-flex items-center gap-2 rounded-full bg-[#f7e9df] px-3 py-1 text-xs font-bold text-[#a94f2d]">
                <Code2 className="h-3.5 w-3.5" /> TEXERRA DEVELOPER API
              </div>
              <h1 className="text-2xl font-extrabold tracking-tight text-[#29231f] sm:text-3xl">Intégrez Texerra à votre site ou application</h1>
              <p className="mt-3 text-sm leading-6 text-[#756d63]">
                Cette API permet à votre propre plateforme de consulter les pays et les services disponibles, d’afficher les tarifs Texerra, de commander des numéros virtuels et de récupérer les SMS reçus. Les commandes sont rattachées à votre compte Texerra.
              </p>
            </div>
            <div className="rounded-2xl bg-[#f8f5ef] p-3 text-[#b95634]">
              <BookOpen className="h-7 w-7" />
            </div>
          </div>
          <div className="mt-6 flex flex-wrap gap-2 text-xs font-semibold text-[#6e675f]">
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">Catalogue et prix publics</span>
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">Commandes via votre solde</span>
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">Réception des SMS</span>
            <span className="rounded-full border border-[#e9e2d8] px-3 py-1.5">API REST · JSON</span>
          </div>
        </header>

        <Link href="/status" className="flex w-full min-w-0 items-center gap-3 rounded-2xl border border-[#e6ded2] bg-white p-4 shadow-sm transition-colors hover:border-[#d9c0ae] hover:bg-[#fffaf6]">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#f7e9df] text-[#b95634]"><Activity className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-extrabold text-[#29231f]">État des services Texerra</span>
            <span className="mt-0.5 block text-xs leading-5 text-[#756d63]">Consulter la disponibilité de l’API, du catalogue et des stocks.</span>
          </span>
          <ExternalLink className="h-4 w-4 shrink-0 text-[#a94f2d]" />
        </Link>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex items-center gap-2">
            <Lightbulb className="h-5 w-5 text-[#b95634]" />
            <h2 className="text-lg font-extrabold text-[#29231f]">Commencer en quelques étapes</h2>
          </div>
          <ol className="mt-5 grid gap-4 sm:grid-cols-2">
            {[
              ["1", "Préparez votre compte", "Créez un compte Texerra et rechargez votre portefeuille. Les achats effectués depuis l’API utilisent ce même solde."],
              ["2", "Générez votre clé", "Ouvrez Tableau de bord → Profil → Clé API Texerra. Générez une clé et copiez-la immédiatement dans un endroit sécurisé."],
              ["3", "Configurez votre serveur", "Ajoutez la clé dans les variables d’environnement de votre serveur. Votre code côté serveur l’utilisera pour appeler l’API."],
              ["4", "Connectez vos fonctionnalités", "Récupérez le catalogue, affichez les prix, créez les commandes puis consultez leur statut et les SMS reçus."],
            ].map(([number, title, description]) => (
              <li key={number} className="flex gap-3 rounded-2xl bg-[#faf8f4] p-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#f2e5da] text-sm font-extrabold text-[#a94f2d]">{number}</span>
                <div>
                  <h3 className="text-sm font-bold text-[#29231f]">{title}</h3>
                  <p className="mt-1 text-xs leading-5 text-[#756d63]">{description}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Link href="/dashboard?section=profile" className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-3 text-sm font-bold text-white hover:bg-[#98452a]">
              <KeyRound className="h-4 w-4" /> Gérer ma clé dans mon profil
            </Link>
            <span className="text-xs text-[#81796f]">Vous devez être connecté à votre compte Texerra.</span>
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Adresse de l’API et authentification</h2>
          <p className="mt-2 text-sm leading-6 text-[#756d63]">Toutes les routes ci-dessous utilisent la même adresse de base. Les réponses sont au format JSON.</p>
          <div className="mt-4 rounded-2xl bg-[#292722] p-4 text-sm text-white">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#d8b7a5]">Base URL</p>
            <code className="mt-2 block break-all">https://www.texerra.site/api/v1</code>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-[#eee5db] p-4">
              <h3 className="text-sm font-bold text-[#29231f]">En-tête recommandé</h3>
              <pre className="mt-2 whitespace-pre-wrap break-all rounded-xl bg-[#f7f4ed] p-3 text-xs leading-5 text-[#51483e]"><code>{'Authorization: Bearer VOTRE_CLE_API'}</code></pre>
              <p className="mt-2 text-xs leading-5 text-[#756d63]">Vous pouvez aussi utiliser l’en-tête <code>X-Texerra-Key</code>. Pour les requêtes avec un corps JSON, ajoutez <code>Content-Type: application/json</code>.</p>
            </div>
            <div className="rounded-2xl border border-[#eee5db] p-4">
              <h3 className="text-sm font-bold text-[#29231f]">Où conserver la clé ?</h3>
              <p className="mt-2 text-xs leading-5 text-[#756d63]">Uniquement sur un serveur contrôlé par votre application, dans une variable d’environnement ou un gestionnaire de secrets. Ne l’intégrez jamais dans le JavaScript envoyé au navigateur, une application mobile distribuée ou un dépôt public.</p>
            </div>
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-extrabold text-[#29231f]">Exemple de code selon votre langage</h2>
              <p className="mt-1 text-sm text-[#756d63]">Choisissez votre langage, puis copiez l’exemple adapté. Il montre comment demander le catalogue d’un pays sans effectuer d’achat.</p>
            </div>
            <Terminal className="h-6 w-6 text-[#b95634]" />
          </div>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <label className="block w-full sm:max-w-xs">
              <span className="mb-1.5 block text-xs font-bold text-[#51483e]">Langage de programmation</span>
              <select value={language} onChange={(event) => setLanguage(event.target.value as Language)} className="w-full rounded-xl border border-[#e5ded4] bg-[#faf8f4] px-3 py-3 text-sm text-[#29231f] outline-none focus:border-[#b95634]">
                {(Object.keys(languageLabels) as Language[]).map((key) => <option key={key} value={key}>{languageLabels[key]}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => void copyText(codeExamples[language], "code")} className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#e5ded4] px-4 py-3 text-sm font-bold text-[#51483e] hover:bg-[#faf8f4]">
              {copied === "code" ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
              {copied === "code" ? "Copié" : "Copier le code"}
            </button>
          </div>
          <div className="mt-3 overflow-hidden rounded-2xl bg-[#292722]">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
              <span className="text-xs font-semibold text-[#d7cfc5]">{languageLabels[language]}</span>
              <span className="text-[10px] text-[#a69b8f]">GET /services?country=CM</span>
            </div>
            <pre className="whitespace-pre-wrap break-all p-4 text-xs leading-6 text-[#f4eee6]"><code>{codeExamples[language]}</code></pre>
          </div>
          <p className="mt-3 text-xs leading-5 text-[#756d63]">Configurez d’abord la variable d’environnement <code>TEXERRA_API_KEY</code> avec la clé générée dans votre profil. Cet exemple ne commande aucun numéro et ne débite pas votre portefeuille.</p>
          {copyError && <p className="mt-3 flex items-start gap-2 text-xs text-red-700"><AlertCircle className="h-4 w-4 shrink-0" />{copyError}</p>}
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Comprendre le catalogue et les prix</h2>
          <div className="mt-4 space-y-3 text-sm leading-6 text-[#625b52]">
            <p><code>GET /account</code> renvoie le solde disponible du portefeuille lié à votre clé, ainsi que la devise du compte. Votre application peut vérifier ce solde avant de proposer un achat.</p>
            <p><code>GET /countries</code> renvoie les pays qui disposent actuellement d’au moins un service, avec leur code ISO, le nombre de services disponibles et le prix minimum constaté.</p>
            <p><code>GET /countries?service=whatsapp</code> renvoie la disponibilité des pays pour l’identifiant exact du service (champ <code>id</code> de <code>GET /services</code>). La réponse fournit le pourcentage <code>successRate</code>, l’indicateur <code>reliable</code> et la recommandation <code>recommended</code> quand l’historique est suffisamment documenté. Les volumes et les nombres exacts de commandes ne sont jamais transmis.</p>
            <p><code>GET /services</code> renvoie le catalogue actualisé, avec les noms, catégories, disponibilités et les champs <code>iconUrl</code> et <code>iconFallbackUrl</code> pour afficher le logo d’un service. Ajoutez <code>?country=CM</code> pour les prix des services disponibles au Cameroun.</p>
            <p><code>GET /usage</code> indique le nombre de requêtes total et quotidien, le quota utilisé pendant la minute courante et l’heure de réinitialisation.</p>
            <p><strong className="text-[#51483e]">Réception du SMS :</strong> le délai habituel est de 2 à 7 minutes ; certains messages peuvent prendre jusqu’à environ 18 à 19 minutes. Le compte à rebours de chaque commande indique sa durée réelle de validité. L’API renvoie le code, le texte complet et l’heure de réception lorsque le SMS arrive.</p>
            <p><strong className="text-[#51483e]">Limites d’une activation :</strong> une commande attribue un numéro temporaire pour une activation. La validité et l’ouverture de l’annulation suivent les informations renvoyées pour cette activation. Le remboursement n’est confirmé qu’après validation de la libération du numéro ; une annulation trop tôt ou un SMS déjà reçu renvoie un conflit HTTP <code>409</code>.</p>
            <p><strong className="text-[#51483e]">Compatibilité :</strong> les stocks et l’acceptation des numéros varient selon le pays et le service tiers. Une plateforme peut refuser certains numéros virtuels ; Texerra ne garantit pas l’acceptation universelle ni le succès d’une inscription externe.</p>
            <p><strong className="text-[#51483e]">Idempotence des achats :</strong> fournissez un <code>Idempotency-Key</code> unique de 8 à 128 caractères pour chaque nouvel achat. En cas de délai réseau, renvoyez la même requête avec la même clé ; pour un nouvel achat, générez une autre clé. Ne relancez pas une commande incertaine avec une nouvelle clé avant d’avoir vérifié son état.</p>
            <p>Chaque service possède un identifiant dans le champ <code>id</code>. Utilisez cet identifiant exact pour commander : ne devinez pas le nom ni le code du service. Les montants retournés sont les prix de vente affichés par Texerra, en EUR, et non les coûts internes des fournisseurs.</p>
          </div>
          <div className="mt-4 rounded-2xl bg-[#faf8f4] p-4">
            <p className="text-xs font-bold text-[#51483e]">Exemples d’appels</p>
            <div className="mt-2 space-y-2 font-mono text-xs text-[#51483e]">
              <p>GET /countries</p>
              <p>GET /countries?service=whatsapp</p>
              <p>GET /services?country=CM</p>
              <p>GET /services</p>
            </div>
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Passer une commande</h2>
          <p className="mt-2 text-sm leading-6 text-[#756d63]">Une commande API est une vraie commande. Son prix est débité du portefeuille Texerra associé à la clé. Vérifiez donc le solde, le pays, le service et le prix affiché avant de lancer la requête.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-[#faf8f4] p-4">
              <p className="text-xs font-bold text-[#51483e]">Méthode et route</p>
              <p className="mt-2 font-mono text-sm font-bold text-[#a94f2d]">POST /orders</p>
            </div>
            <div className="rounded-2xl bg-[#faf8f4] p-4">
              <p className="text-xs font-bold text-[#51483e]">En-têtes obligatoires</p>
              <p className="mt-2 font-mono text-xs leading-5 text-[#51483e]">Authorization: Bearer …</p>
              <p className="font-mono text-xs leading-5 text-[#51483e]">Content-Type: application/json</p>
              <p className="font-mono text-xs leading-5 text-[#51483e]">Idempotency-Key: identifiant-unique</p>
            </div>
          </div>
          <div className="mt-4">
            <p className="mb-2 text-xs font-bold text-[#51483e]">Corps JSON à envoyer</p>
            <pre className="whitespace-pre-wrap break-all rounded-2xl bg-[#292722] p-4 text-xs leading-6 text-[#f4eee6]"><code>{'{\n  "country": "CM",\n  "service": "whatsapp"\n}'}</code></pre>
          </div>
          <div className="mt-4">
            <p className="mb-2 text-xs font-bold text-[#51483e]">Exemple de réponse après une commande acceptée</p>
            <pre className="whitespace-pre-wrap break-all rounded-2xl bg-[#292722] p-4 text-xs leading-6 text-[#f4eee6]"><code>{'{\n  "ok": true,\n  "data": {\n    "id": "IDENTIFIANT_COMMANDE",\n    "service": "whatsapp",\n    "serviceName": "WhatsApp",\n    "country": { "code": "CM", "name": "Cameroun" },\n    "phoneNumber": "+237XXXXXXXXX",\n    "smsCode": null,\n    "status": "active",\n    "price": 0.19,\n    "currency": "EUR",\n    "expiresAt": "DATE_D_EXPIRATION"\n  }\n}'}</code></pre>
            <p className="mt-2 text-xs leading-5 text-[#756d63]">Les valeurs de cet exemple sont illustratives : le numéro, le prix, l’identifiant et la date dépendent de la commande réellement créée. Le code SMS reste à <code>null</code> jusqu’à sa réception.</p>
          </div>
          <div className="mt-4 space-y-2 text-xs leading-5 text-[#756d63]">
            <p><strong className="text-[#51483e]">country :</strong> code pays ISO à deux lettres (par exemple <code>CM</code> pour le Cameroun).</p>
            <p><strong className="text-[#51483e]">service :</strong> identifiant <code>id</code> obtenu dans le catalogue pour le service souhaité.</p>
            <p><strong className="text-[#51483e]">Idempotency-Key :</strong> identifiant unique de 8 à 128 caractères pour chaque nouvelle commande. Si votre application doit répéter la même requête après une coupure réseau, réutilisez la même clé d’idempotence : cela évite de lancer un nouvel achat par erreur. Pour une autre commande, créez une nouvelle valeur.</p>
            <p><strong className="text-[#51483e]">Résultat :</strong> une réponse de création réussie contient notamment l’identifiant de commande, le numéro attribué, le service, le pays, le prix, la devise et le statut.</p>
          </div>
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-900">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            N’exécutez pas une requête <code>POST /orders</code> simplement pour vérifier la connexion : elle peut acheter un vrai numéro et débiter votre solde. Pour consulter le catalogue sans achat, utilisez les routes <code>GET</code>.
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Suivre une commande et recevoir le SMS</h2>
          <div className="mt-4 space-y-3 text-sm leading-6 text-[#625b52]">
            <p><code>GET /orders</code> renvoie l’historique des commandes appartenant au compte lié à la clé. Vous pouvez utiliser <code>?limit=20</code> (de 1 à 100) et filtrer avec <code>?status=active</code>.</p>
            <p><code>GET /orders/{'{id}'}</code> récupère une commande précise. Tant que le SMS n’est pas reçu, le champ <code>smsCode</code> peut être <code>null</code>. Rappelez cette route périodiquement pour actualiser le statut et vérifier l’arrivée du code ; évitez les appels chaque seconde.</p>
            <p><code>POST /orders/{'{id}'}/cancel</code> demande l’annulation d’une commande encore active. Une commande déjà terminée ou qui n’est plus active ne peut pas être relancée en annulation.</p>
          </div>
          <div className="mt-4 rounded-2xl bg-[#faf8f4] p-4">
            <p className="text-xs font-bold text-[#51483e]">Routes de suivi</p>
            <div className="mt-2 space-y-2 font-mono text-xs text-[#51483e]">
              <p>GET /orders?limit=20</p>
              <p>GET /orders/IDENTIFIANT_COMMANDE</p>
              <p>POST /orders/IDENTIFIANT_COMMANDE/cancel</p>
            </div>
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#b95634]" />
            <h2 className="text-lg font-extrabold text-[#29231f]">Règles importantes et sécurité</h2>
          </div>
          <ul className="mt-4 space-y-3 text-sm leading-6 text-[#625b52]">
            <li><strong className="text-[#29231f]">Clé privée :</strong> ne la partagez pas, ne la publiez pas et ne la placez pas dans le navigateur. Si elle est exposée, révoquez-la depuis votre profil et générez-en une nouvelle.</li>
            <li><strong className="text-[#29231f]">Une clé active par compte :</strong> la régénération invalide immédiatement la précédente. Les intégrations qui utilisent l’ancienne clé doivent être mises à jour.</li>
            <li><strong className="text-[#29231f]">Limite d’utilisation :</strong> 120 requêtes par minute et par clé. Consultez <code>GET /usage</code> pour connaître votre consommation et le quota restant. Une réponse <code>429</code> inclut <code>Retry-After</code>.</li>
            <li><strong className="text-[#29231f]">Webhooks :</strong> configurez vos événements dans Tableau de bord → Profil → Webhooks développeur. Vérifiez la signature HMAC-SHA256 sur votre serveur et dédupliquez chaque livraison.</li>
            <li><strong className="text-[#29231f]">Utilisation autorisée :</strong> l’API est destinée aux usages licites, aux applications que vous possédez ou exploitez et aux tests autorisés. Ne l’utilisez pas pour contourner les contrôles de sécurité, d’identité ou d’inscription de services tiers.</li>
            <li><strong className="text-[#29231f]">Solde :</strong> l’API utilise le portefeuille de votre compte Texerra. Elle ne recharge pas automatiquement le compte : vous devez approvisionner votre portefeuille par les moyens habituels.</li>
            <li><strong className="text-[#29231f]">Données privées :</strong> une clé ne peut consulter que le solde, les commandes et les informations du compte auquel elle appartient.</li>
            <li><strong className="text-[#29231f]">Disponibilité :</strong> les pays, les services, les stocks et les prix peuvent évoluer. Consultez le catalogue au moment où votre utilisateur souhaite commander.</li>
            <li><strong className="text-[#29231f]">Taux de réussite :</strong> avec <code>GET /countries?service=ID_SERVICE</code>, utilisez le pourcentage uniquement lorsque <code>reliable</code> vaut <code>true</code>. La recommandation est indiquée par <code>recommended: true</code>. Aucun nombre de commandes réussies, échouées ou observées n’est communiqué à vos intégrations.</li>
            <li><strong className="text-[#29231f]">Logos :</strong> <code>iconUrl</code> fournit une première source d’image et <code>iconFallbackUrl</code> une seconde source. Gardez une image de remplacement dans votre interface si les deux hébergeurs externes sont momentanément indisponibles.</li>
          </ul>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Webhooks : recevoir les événements automatiquement</h2>
          <div className="mt-4 space-y-3 text-sm leading-6 text-[#625b52]">
            <p>Un webhook informe votre serveur lorsqu’un événement survient, sans interrogation répétée de l’API. Configurez une URL HTTPS et choisissez les événements depuis votre profil.</p>
            <p>Événements : <code>order.created</code>, <code>sms.received</code>, <code>order.refunded</code> et <code>order.expired</code>.</p>
            <p>La signature est transmise dans <code>X-Texerra-Signature</code> sous la forme <code>t=HORODATAGE,v1=HMAC_SHA256</code> calculée sur <code>horodatage.corps_brut</code>. Vérifiez la signature avec le secret affiché lors de la création et utilisez <code>X-Texerra-Delivery</code> pour éviter de traiter deux fois un même événement.</p>
            <p>Les livraisons récentes et leur résultat HTTP sont consultables dans le profil. Les redirections ne sont pas suivies et une indisponibilité de votre endpoint ne doit pas interrompre vos opérations Texerra.</p>
            <p>Les secrets de signature sont chiffrés côté serveur avant leur enregistrement ; conservez le secret affiché lors de la configuration dans votre propre gestionnaire de secrets.</p>
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-lg font-extrabold text-[#29231f]">Comprendre les réponses et les erreurs</h2>
          <p className="mt-2 text-sm leading-6 text-[#756d63]">Une réponse réussie contient généralement <code>ok: true</code> et les informations dans <code>data</code>. Une erreur contient <code>ok: false</code> et un objet <code>error</code> avec un code et un message.</p>
          <div className="mt-4 whitespace-pre-wrap break-all">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead><tr className="border-b border-[#e9e2d8] text-[#81796f]"><th className="py-3 pr-3 font-bold">Code HTTP</th><th className="py-3 pr-3 font-bold">Signification</th><th className="py-3 font-bold">Que faire ?</th></tr></thead>
              <tbody className="text-[#625b52]">
                {[
                  ["400", "Paramètre ou requête invalide", "Vérifiez le pays, l’identifiant du service et le corps JSON."],
                  ["401", "Clé absente, invalide ou révoquée", "Vérifiez la variable d’environnement ou créez une nouvelle clé dans votre profil."],
                  ["402", "Solde insuffisant", "Rechargez le portefeuille Texerra associé à la clé."],
                  ["404", "Compte ou commande introuvable", "Vérifiez l’identifiant et utilisez la clé du compte propriétaire."],
                  ["409", "Conflit ou service indisponible", "Vérifiez le stock et ne réutilisez pas une clé d’idempotence pour une autre commande."],
                  ["429", "Trop de requêtes", "Réduisez la fréquence des appels et réessayez après une courte attente."],
                  ["503", "Service ou catalogue temporairement indisponible", "Réessayez plus tard ; ne relancez pas un nouvel achat avec une nouvelle clé d’idempotence sans vérifier l’état précédent."],
                ].map(([status, meaning, action]) => (
                  <tr key={status} className="border-b border-[#f0ebe4] align-top">
                    <td className="py-3 pr-3 font-mono font-bold text-[#a94f2d]">{status}</td>
                    <td className="py-3 pr-3 font-semibold text-[#51483e]">{meaning}</td>
                    <td className="py-3">{action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Lightbulb className="h-5 w-5 text-[#b95634]" />
                <h2 className="text-lg font-extrabold text-[#29231f]">Vous utilisez une IA pour réaliser l’intégration ?</h2>
              </div>
              <p className="mt-2 text-sm leading-6 text-[#756d63]">Copiez ce brief et transmettez-le à votre assistant IA avec les fichiers de votre projet. Il lui donne le périmètre, les routes et les règles essentielles.</p>
            </div>
            <button type="button" onClick={() => void copyAiPrompt()} className="inline-flex items-center gap-2 rounded-xl border border-[#e5ded4] px-3 py-2.5 text-xs font-bold text-[#51483e] hover:bg-[#faf8f4]">
              {briefCopied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
              {briefCopied ? "Brief copié" : "Copier le brief"}
            </button>
          </div>
          <pre className="mt-4 max-h-56 overflow-auto whitespace-pre-wrap rounded-2xl bg-[#f7f4ed] p-4 text-xs leading-5 text-[#51483e]"><code>{aiPrompt}</code></pre>
          <p className="mt-3 text-xs leading-5 text-[#756d63]">Ne transmettez jamais votre clé API à une IA dans une conversation. Configurez-la directement dans les variables d’environnement ou le gestionnaire de secrets de votre projet.</p>
          {copyError && <p className="mt-3 flex items-start gap-2 text-xs text-red-700"><AlertCircle className="h-4 w-4 shrink-0" />{copyError}</p>}
        </section>

        <footer className="rounded-3xl border border-[#e6ded2] bg-white p-5 shadow-sm sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-extrabold text-[#29231f]">Prêt à connecter votre projet ?</h2>
              <p className="mt-1 text-xs leading-5 text-[#756d63]">Générez votre clé dans votre profil, puis revenez à cette documentation pour intégrer les routes nécessaires.</p>
            </div>
            <Link href="/dashboard?section=profile" className="inline-flex items-center gap-2 rounded-xl bg-[#b95634] px-4 py-3 text-sm font-bold text-white hover:bg-[#98452a]">
              Ouvrir mon profil <ExternalLink className="h-4 w-4" />
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}
