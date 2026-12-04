import { Link, useLocation } from "wouter";
import { createContext, useContext, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import { useAuth } from "../lib/auth-context";
import { useQuery } from "@tanstack/react-query";
import { Wallet, LogOut, LayoutDashboard, Menu, X, Plus, ShoppingBag, HelpCircle, ArrowLeft, MessageCircle, Code2, RefreshCw } from "lucide-react";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

const AppShellBackActionContext = createContext<Dispatch<SetStateAction<(() => void) | null>>>(() => {});

export function useAppShellBackAction() {
  return useContext(AppShellBackActionContext);
}

interface UserProfile {
  balance: number;
}

async function fetchApi<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw { status: res.status, data: errorData };
  }
  return res.json();
}


const APP_NAV = [
  { href: "/dashboard", label: "Accueil", icon: LayoutDashboard },
  { href: "/order", label: "Commander", icon: ShoppingBag },
  { href: "/wallet", label: "Portefeuille", icon: Wallet },
  { href: "/developers", label: "API", icon: Code2 },
  { href: "/faq", label: "Aide", icon: HelpCircle },
] as const;

function NativeAppShell({
  location,
  displayName,
  avatarInitial,
  balance,
  onSignOut,
  children,
}: {
  location: string;
  displayName: string;
  avatarInitial: string;
  balance?: number;
  onSignOut: () => void;
  children: ReactNode;
}) {
  const [backAction, setBackAction] = useState<(() => void) | null>(null);
  const pageTitle =
    location === "/dashboard" ? "Vue d’ensemble" :
    location === "/partners" ? "Devenir partenaire" :
    location === "/order" ? "Commander" :
    location === "/wallet" ? "Portefeuille" :
    location === "/developers" ? "API développeurs" :
    location === "/faq" ? "Centre d’aide" :
    location === "/status" ? "État des services" : "Votre espace";
  const showBackAction = location !== "/dashboard" || Boolean(backAction);

  const handleHeaderBack = () => {
    if (backAction) {
      backAction();
      return;
    }
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    window.location.assign(basePath + "/dashboard");
  };

  const balanceLabel =
    typeof balance === "number" && Number.isFinite(balance)
      ? balance.toFixed(2) + " €"
      : "—";

  return (
    <AppShellBackActionContext.Provider value={setBackAction}>
    <div className="app-shell min-h-[100dvh] lg:pl-[260px]">
      <aside className="app-sidebar fixed inset-y-0 left-0 z-40 hidden w-[260px] flex-col border-r border-[#e3ded4] bg-[#f7f5ef] lg:flex">
        <Link href="/dashboard" className="flex h-[78px] items-center px-6">
          <img src={basePath + "/logo-full.png"} alt="Texerra SMS" className="h-10 w-auto object-contain object-left" />
        </Link>

        <div className="px-6 pb-2 pt-5 text-[10px] font-extrabold uppercase tracking-[0.18em] text-[#a39a8d]">
          Espace personnel
        </div>

        <nav aria-label="Navigation principale" className="flex flex-col gap-1.5 px-3">
          {APP_NAV.map(({ href, label, icon: Icon }) => {
            const active = location === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={
                  "app-nav-link flex items-center gap-3 rounded-xl px-4 py-3 text-[13px] font-semibold transition-all " +
                  (active
                    ? "bg-[#fff1e8] text-[#b9562d] shadow-[inset_3px_0_0_#c55a34]"
                    : "text-[#77736d] hover:bg-[#f7f5f1] hover:text-[#25221f]")
                }
              >
                <Icon className="h-[18px] w-[18px] shrink-0" strokeWidth={active ? 2.3 : 1.9} />
                <span>{label}</span>
                {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#c55a34]" />}
              </Link>
            );
          })}
        </nav>

        <div className="mt-auto px-4 pb-5">
          <Link href="/wallet" className="mb-4 block rounded-2xl border border-[#f0e7df] bg-gradient-to-br from-[#fff9f4] to-[#fff1e7] p-4 transition-transform hover:-translate-y-0.5">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[#8b7668]">Solde disponible</span>
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white text-[#c55a34] shadow-sm">
                <Wallet className="h-4 w-4" />
              </span>
            </div>
            <div className="flex items-end justify-between gap-2">
              <strong className="text-[22px] font-extrabold tracking-tight text-[#29221e]">{balanceLabel}</strong>
              <span className="mb-0.5 flex items-center gap-1 text-[11px] font-bold text-[#b9562d]">
                Recharger <Plus className="h-3.5 w-3.5" />
              </span>
            </div>
          </Link>

          <div className="flex items-center gap-3 rounded-xl border border-[#eeeae4] bg-[#faf9f7] p-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#f6e5d9] text-sm font-extrabold text-[#a94f2d]">
              {avatarInitial}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-bold text-[#2d2925]">{displayName}</p>
              <p className="mt-0.5 text-[10px] text-[#928b82]">Compte Texerra</p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Déconnexion"
              title="Déconnexion"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#91877d] transition-colors hover:bg-red-50 hover:text-red-600"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      <div className="min-h-[100dvh]">
        <header className="app-topbar sticky top-0 z-30 h-[66px] border-b border-[#e3ded4] bg-[#f7f5ef]/94 backdrop-blur-xl">
          <div className="flex h-full items-center gap-3 px-3.5 sm:px-6 lg:px-7">
            {showBackAction && (
              <button
                type="button"
                onClick={handleHeaderBack}
                aria-label="Retour"
                title="Retour"
                className="app-topbar-back flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#e5ded3] bg-[#fbf9f4] text-[#625b52] transition-colors hover:border-[#d9c7b7] hover:bg-[#f4ece3] hover:text-[#a94f2d]"
              >
                <ArrowLeft className="h-[17px] w-[17px]" />
              </button>
            )}
            <div className="flex min-w-0 items-center gap-2.5 lg:hidden">
              <div className="flex min-w-0 flex-col items-start gap-0.5">
                <img src={basePath + "/logo-full.png"} alt="Texerra SMS" className="h-8 w-auto max-w-[96px] min-[420px]:max-w-[128px] shrink-0 object-contain object-left" />
                <p className="truncate text-[10px] font-medium text-[#81776d]">{pageTitle}</p>
              </div>
            </div>

            <div className="hidden min-w-0 lg:block">
              <h1 className="text-[15px] font-extrabold tracking-tight text-[#29231f]">{pageTitle}</h1>
              <p className="mt-0.5 text-[11px] text-[#958d83]">Votre espace Texerra, en toute simplicité</p>
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
              <button type="button" onClick={() => window.location.reload()} aria-label="Actualiser cette page" title="Actualiser cette page" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#e5ded3] bg-[#fbf9f4] text-[#74695e] transition-colors hover:border-[#d9c7b7] hover:bg-[#f4ece3] hover:text-[#a94f2d]">
                <RefreshCw className="h-4 w-4" />
              </button>
              <Link href="/wallet" className="flex shrink-0 items-center gap-1.5 rounded-xl border border-[#eee4dc] bg-[#fffaf6] px-2 py-2 transition-colors hover:border-[#e7c4ae] hover:bg-[#fff3eb] sm:gap-2 sm:px-3">
                <Wallet className="h-4 w-4 text-[#bd5b35]" />
                <span className="hidden text-[10px] font-semibold text-[#8c7c70] sm:inline">Solde</span>
                <strong className="hidden min-[390px]:inline text-xs font-extrabold tabular-nums text-[#302721]">{balanceLabel}</strong>
                <Plus className="hidden h-3.5 w-3.5 text-[#bd5b35] sm:block" />
              </Link>

              <div className="hidden items-center gap-2.5 md:flex">
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#f6e5d9] text-xs font-extrabold text-[#a94f2d]">
                  {avatarInitial}
                </div>
                <span className="max-w-[150px] truncate text-xs font-semibold text-[#625a52]">{displayName}</span>
              </div>

              <button
                type="button"
                onClick={onSignOut}
                aria-label="Déconnexion"
                title="Déconnexion"
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-transparent text-[#948a80] transition-colors hover:border-red-100 hover:bg-red-50 hover:text-red-600"
              >
                <LogOut className="h-[17px] w-[17px]" />
              </button>
            </div>
          </div>
        </header>

        <main className="app-main min-h-[calc(100dvh-66px)]">
          <div key={location} className="app-page-transition">
            {children}
          </div>
        </main>
      </div>

      <nav aria-label="Navigation principale" className="app-bottom-nav lg:hidden">
        {APP_NAV.map(({ href, label, icon: Icon }) => {
          const active = location === href;
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={"app-bottom-link " + (active ? "app-bottom-link-active" : "")}
            >
              <span className="app-bottom-icon">
                <Icon className="h-[19px] w-[19px]" strokeWidth={active ? 2.4 : 1.9} />
              </span>
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      <a
        className="app-support-fab"
        href="https://wa.me/12424542961?text=Bonjour%20Texerra%20SMS%2C%20j%27ai%20besoin%20d%27aide."
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Contacter le support Texerra sur WhatsApp"
      >
        <MessageCircle className="h-[18px] w-[18px]" />
        <span>Support</span>
      </a>
    </div>
    </AppShellBackActionContext.Provider>
  );
}

export default function Layout({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { user, logout } = useAuth();

  const { data: me } = useQuery<UserProfile>({
    queryKey: ["/api/me"],
    queryFn: async () => {
      if (!user) throw new Error("Session utilisateur indisponible");
      return fetchApi<UserProfile>("/api/me", await user.getIdToken());
    },
    enabled: !!user,
    staleTime: 10_000,
  });

  void location;

  const navLinks = [
    { href: "/#services", label: "Services" },
    { href: "/#pays", label: "Pays" },
    { href: "/#faq", label: "FAQ" },
  ];

  const handleSignOut = () => {
    logout();
  };

  const displayName = user?.displayName || user?.email?.split("@")[0] || "Compte";
  const avatarInitial = (user?.displayName?.[0] || user?.email?.[0] || "?").toUpperCase();

  if (user) {
    return (
      <NativeAppShell location={location} displayName={displayName} avatarInitial={avatarInitial} balance={me?.balance} onSignOut={handleSignOut}>
        {children}
      </NativeAppShell>
    );
  }

  return (
    <div className="min-h-[100dvh] flex flex-col bg-background text-foreground">
      <header className="fixed top-0 left-0 w-full z-50">
        <div className="mx-4 mt-3">
          <div className="max-w-7xl mx-auto bg-white/90 backdrop-blur-xl border border-border rounded-2xl px-5 h-[72px] flex items-center justify-between shadow-[0_2px_16px_hsl(32_14%_78%/0.5)]">
            <Link href="/" className="flex items-center shrink-0">
              <img src={`${import.meta.env.BASE_URL}logo-full.png`} alt="Texerra" className="h-[60px] w-auto" />
            </Link>

            <nav className="hidden md:flex items-center gap-6">
              {!user ? (
                navLinks.map(link => (
                  <a key={link.href} href={link.href} className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
                    {link.label}
                  </a>
                ))
              ) : (
                <Link href="/faq" className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors">
                  <HelpCircle className="w-3.5 h-3.5" /> FAQ
                </Link>
              )}
            </nav>

            <div className="hidden md:flex items-center gap-3">
              {!user ? (
                <>
                  <Link href="/sign-in" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors px-3 py-1.5">
                    Se connecter
                  </Link>
                  <Link href="/sign-up" className="text-sm font-semibold bg-primary text-primary-foreground px-4 py-2 rounded-xl hover:bg-primary/90 transition-colors shadow-[0_2px_12px_hsl(24_90%_52%/0.3)]">
                    Démarrer
                  </Link>
                </>
              ) : (
                <>
                  <Link href="/wallet" className="flex items-center gap-1.5 bg-secondary border border-border px-3 py-1.5 rounded-xl text-sm font-semibold hover:bg-muted transition-colors">
                    <Wallet className="w-3.5 h-3.5 text-primary" />
                    <span className="text-foreground">{me ? `${me.balance.toFixed(2)} €` : "—"}</span>
                    <Plus className="w-3 h-3 text-muted-foreground" />
                  </Link>
                  <Link href="/order" className="flex items-center gap-1.5 bg-primary text-primary-foreground px-4 py-2 rounded-xl text-sm font-semibold hover:bg-primary/90 transition-colors shadow-[0_2px_12px_hsl(24_90%_52%/0.3)]">
                    <ShoppingBag className="w-3.5 h-3.5" />
                    Commander
                  </Link>
                  <Link href="/dashboard" className="flex items-center gap-1.5 bg-secondary border border-border px-3 py-2 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors">
                    <LayoutDashboard className="w-3.5 h-3.5" />
                    {displayName}
                  </Link>
                  <button
                    onClick={handleSignOut}
                    className="flex items-center gap-1.5 bg-secondary border border-border px-2.5 py-2 rounded-xl text-sm text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>

            <button
              className="md:hidden p-2 rounded-xl text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
              onClick={() => setMobileOpen(!mobileOpen)}
            >
              {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>

          {mobileOpen && (
            <div className="md:hidden max-w-7xl mx-auto mt-2 bg-white border border-border rounded-2xl p-4 shadow-xl space-y-1">
              {!user ? (
                <>
                  {navLinks.map(link => (
                    <a key={link.href} href={link.href} onClick={() => setMobileOpen(false)} className="block px-4 py-2.5 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                      {link.label}
                    </a>
                  ))}
                  <div className="h-px bg-border my-2" />
                  <Link href="/sign-in" onClick={() => setMobileOpen(false)} className="block px-4 py-2.5 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                    Se connecter
                  </Link>
                  <Link href="/sign-up" onClick={() => setMobileOpen(false)} className="block px-4 py-3 rounded-xl text-sm font-semibold bg-primary text-primary-foreground text-center hover:bg-primary/90 transition-colors">
                    Créer un compte
                  </Link>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-3 px-4 py-3 bg-secondary rounded-xl mb-2">
                    <div className="w-9 h-9 rounded-full bg-primary/15 flex items-center justify-center text-primary font-bold text-sm">
                      {avatarInitial}
                    </div>
                    <div>
                      <div className="text-sm font-semibold">{displayName}</div>
                      <div className="text-xs text-muted-foreground">{me ? `${me.balance.toFixed(2)} € de solde` : "Chargement..."}</div>
                    </div>
                  </div>
                  <Link href="/order" onClick={() => setMobileOpen(false)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold text-primary bg-primary/8 hover:bg-primary/12 transition-colors">
                    <ShoppingBag className="w-4 h-4" /> Commander un numéro
                  </Link>
                  <Link href="/dashboard" onClick={() => setMobileOpen(false)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                    <LayoutDashboard className="w-4 h-4" /> Dashboard
                  </Link>
                  <Link href="/wallet" onClick={() => setMobileOpen(false)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                    <Wallet className="w-4 h-4" /> Portefeuille
                  </Link>
                  <Link href="/faq" onClick={() => setMobileOpen(false)} className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors">
                    <HelpCircle className="w-4 h-4" /> FAQ
                  </Link>
                  <div className="h-px bg-border my-1" />
                  <button onClick={handleSignOut} className="w-full flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors">
                    <LogOut className="w-4 h-4" /> Déconnexion
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </header>

      <main className="flex-1 pt-[88px]">
        {children}
      </main>

      {/* ═══════════════════════════════════════════════════════
          FOOTER — Version restructurée avec sections claires
         ═══════════════════════════════════════════════════════ */}
      <footer className="border-t border-border bg-white pt-12 pb-8">
        <div className="max-w-7xl mx-auto px-6">

          {/* ─── Grille principale : 4 sections ─── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-10 lg:gap-12">

            {/* Section 1 : Marque */}
            <div className="sm:col-span-2 lg:col-span-1">
              <img
                src={`${import.meta.env.BASE_URL}logo-full.png`}
                alt="Texerra"
                className="h-12 w-auto mb-4"
              />
              <p className="text-sm text-muted-foreground leading-relaxed max-w-xs">
                Recevez vos SMS de vérification en ligne, rapidement et en toute simplicité.
              </p>
            </div>

            {/* Section 2 : Navigation */}
            <div>
              <h3 className="text-sm font-semibold text-foreground mb-4">Navigation</h3>
              <ul className="space-y-2.5 text-sm">
                <li>
                  <Link href="/" className="text-muted-foreground hover:text-foreground transition-colors">
                    Accueil
                  </Link>
                </li>
                <li>
                  <Link href="/order" className="text-muted-foreground hover:text-foreground transition-colors">
                    Commander
                  </Link>
                </li>
                <li>
                  <Link href="/faq" className="text-muted-foreground hover:text-foreground transition-colors">FAQ</Link>
                </li>
                <li>
                  <Link href="/avis" className="text-muted-foreground hover:text-foreground transition-colors">Avis clients vérifiés</Link>
                </li>
                <li>
                  <Link href="/status" className="text-muted-foreground hover:text-foreground transition-colors">État des services</Link>
                </li>
                <li>
                  <Link href="/dashboard" className="text-muted-foreground hover:text-foreground transition-colors">
                    Tableau de bord
                  </Link>
                </li>
              </ul>
            </div>

            {/* Section 3 : Informations légales */}
            <div>
              <h3 className="text-sm font-semibold text-foreground mb-4">Informations légales</h3>
              <ul className="space-y-2.5 text-sm">
                <li>
                  <Link href="/mentions-legales" className="text-muted-foreground hover:text-foreground transition-colors">
                    Mentions légales
                  </Link>
                </li>
                <li>
                  <Link href="/conditions-utilisation" className="text-muted-foreground hover:text-foreground transition-colors">
                    Conditions d'utilisation
                  </Link>
                </li>
                <li>
                  <Link href="/conditions-vente" className="text-muted-foreground hover:text-foreground transition-colors">
                    Conditions de vente (CGV)
                  </Link>
                </li>
                <li>
                  <Link href="/confidentialite" className="text-muted-foreground hover:text-foreground transition-colors">
                    Confidentialité
                  </Link>
                </li>
                <li>
                  <Link href="/cookies" className="text-muted-foreground hover:text-foreground transition-colors">
                    Cookies
                  </Link>
                </li>
                <li>
                  <Link href="/utilisation-acceptable" className="text-muted-foreground hover:text-foreground transition-colors">
                    Utilisation acceptable
                  </Link>
                </li>
              </ul>
            </div>

            {/* Section 4 : Contact */}
            <div>
              <h3 className="text-sm font-semibold text-foreground mb-4">Contact</h3>
              <div className="flex flex-col gap-3">
                {/* Bouton Support WhatsApp (message pré-rempli) */}
                <a
                  href="https://wa.me/12424542961?text=Bonjour%20Texerra%20SMS%2C%20j%27ai%20besoin%20d%27aide."
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#20BD5A] text-white text-sm font-semibold transition-colors shadow-sm"
                >
                  <img src="https://cdn.simpleicons.org/whatsapp/ffffff" alt="" className="w-4 h-4" />
                  Support WhatsApp
                </a>

                {/* Bouton Email */}
                <a
                  href="mailto:contact@texerra.site?subject=Demande%20de%20support"
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-secondary border border-border hover:bg-muted text-foreground text-sm font-medium transition-colors"
                >
                  <svg
                    className="w-4 h-4 text-muted-foreground"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <path d="m22 6-10 7L2 6" />
                  </svg>
                  Nous écrire
                </a>
              </div>
            </div>

          </div>

          {/* ─── Barre inférieure : copyright + réseaux sociaux ─── */}
          <div className="border-t border-border mt-10 pt-6">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">

              <p className="text-xs text-muted-foreground text-center sm:text-left">
                © {new Date().getFullYear()} Texerra — Numéros virtuels SMS
              </p>

              <div className="flex items-center gap-2.5">
                {/* Facebook */}
                <a
                  href="https://www.facebook.com/share/1EeWWxhVyX/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-9 h-9 rounded-lg bg-secondary hover:bg-[#1877F2]/10 flex items-center justify-center transition-colors"
                  title="Facebook"
                >
                  <img src="https://cdn.simpleicons.org/facebook/1877F2" alt="Facebook" className="w-4 h-4" />
                </a>

                {/* Instagram */}
                <a
                  href="https://www.instagram.com/texerra.sms?igsh=OWl0MGtod2lhcDkx"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-9 h-9 rounded-lg bg-secondary hover:bg-[#E1306C]/10 flex items-center justify-center transition-colors"
                  title="Instagram"
                >
                  <img src="https://cdn.simpleicons.org/instagram/E1306C" alt="Instagram" className="w-4 h-4" />
                </a>

                {/* WhatsApp Channel */}
                <a
                  href="https://whatsapp.com/channel/0029VbDCWHB0gcfAf1ugqS1w"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-9 h-9 rounded-lg bg-secondary hover:bg-[#25D366]/10 flex items-center justify-center transition-colors"
                  title="Chaîne WhatsApp"
                >
                  <img src="https://cdn.simpleicons.org/whatsapp/25D366" alt="WhatsApp" className="w-4 h-4" />
                </a>

                {/* Telegram — au même niveau que les autres */}
                <a
                  href="https://t.me/+VmvSLjDldkk1Y2Q0"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-9 h-9 rounded-lg bg-secondary hover:bg-[#26A5E4]/10 flex items-center justify-center transition-colors"
                  title="Telegram"
                >
                  <img src="https://cdn.simpleicons.org/telegram/26A5E4" alt="Telegram" className="w-4 h-4" />
                </a>

                {/* YouTube */}
                <a
                  href="https://youtube.com/@texerra-sms?si=Juk4QmB-rUdSB7XB"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-9 h-9 rounded-lg bg-secondary hover:bg-[#FF0000]/10 flex items-center justify-center transition-colors"
                  title="YouTube"
                >
                  <img src="https://cdn.simpleicons.org/youtube/FF0000" alt="YouTube" className="w-4 h-4" />
                </a>
              </div>

            </div>
          </div>

        </div>
      </footer>
    </div>
  );
}
