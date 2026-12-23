import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link } from "wouter";
import { ArrowLeft, CheckCheck, ImagePlus, LifeBuoy, Loader2, MessageCircle, Palette, Plus, RefreshCw, Send, ShieldCheck, Trash2, UserPlus, X } from "lucide-react";
import { useAuth } from "../../lib/auth-context.js";

const CLOUDINARY_ENDPOINT = "https://api.cloudinary.com/v1_1/do83voiqy/image/upload";
const CLOUDINARY_PRESET = "afrikdigitalo_upload";
const SUPPORT_AGENTS = [
  { id: "amina", name: "Ella", role: "Conseillère Texerra", avatar: "https://images.pexels.com/photos/7689684/pexels-photo-7689684.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop" },
  { id: "david", name: "Exaucé", role: "Conseiller Texerra", avatar: "https://images.pexels.com/photos/30004312/pexels-photo-30004312.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop" },
  { id: "esther", name: "Diane", role: "Conseillère Texerra", avatar: "https://images.pexels.com/photos/30712828/pexels-photo-30712828.jpeg?auto=compress&cs=tinysrgb&w=240&h=240&fit=crop" },
];
const WALLPAPERS = [
  { id: "savings", label: "Épargne", style: { backgroundColor: "#f6f5ef", backgroundImage: "radial-gradient(#d8d5c9 0.7px, transparent 0.7px)", backgroundSize: "16px 16px" } },
  { id: "wallet", label: "Portefeuille", style: { backgroundColor: "#fbf1e8", backgroundImage: "linear-gradient(135deg,rgba(202,137,93,.08) 25%,transparent 25%,transparent 50%,rgba(202,137,93,.08) 50%,rgba(202,137,93,.08) 75%,transparent 75%)", backgroundSize: "28px 28px" } },
  { id: "growth", label: "Objectifs", style: { backgroundColor: "#edf5ee", backgroundImage: "radial-gradient(#b9cfbe 0.7px, transparent 0.7px)", backgroundSize: "18px 18px" } },
];

type Attachment = { name: string; url: string; contentType: string; bytes: number };
type Conversation = {
  id: string; userId: string; userName: string; userEmail: string; userPhotoURL?: string;
  agentId: string; agentName: string; agentAvatar: string; status: string; wallpaper: string;
  lastMessagePreview?: string; lastMessageSender?: string; updatedAt?: string;
  unreadForSupport?: boolean; unreadForUser?: boolean; messageCount?: number;
};
type ChatMessage = {
  id: string; senderUid: string; senderRole: "user" | "support"; senderName: string;
  senderPhotoURL?: string; text: string; attachments?: Attachment[]; createdAt?: string; readAt?: string | null;
};
type TeamMember = { id: string; email: string; displayName?: string; addedAt?: string };

function dateLabel(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
function initials(value: string) {
  return String(value || "?").trim().slice(0, 1).toUpperCase();
}
function Avatar({ src, name, size = "h-11 w-11" }: { src?: string; name: string; size?: string }) {
  return src
    ? <img src={src} alt={name} loading="lazy" referrerPolicy="no-referrer" className={size + " shrink-0 rounded-full border border-white object-cover shadow-sm"} />
    : <span className={size + " flex shrink-0 items-center justify-center rounded-full bg-[#f8e9df] text-sm font-bold text-[#a84e2b]"}>{initials(name)}</span>;
}
async function uploadImage(file: File): Promise<Attachment> {
  const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowed.includes(file.type)) throw new Error("Format non accepté. Utilisez JPG, PNG, WEBP ou GIF.");
  if (file.size < 1 || file.size > 8 * 1024 * 1024) throw new Error("Chaque image doit peser 8 Mo maximum.");
  const form = new FormData();
  form.append("file", file);
  form.append("upload_preset", CLOUDINARY_PRESET);
  form.append("folder", "texerra/support-chat");
  const response = await fetch(CLOUDINARY_ENDPOINT, { method: "POST", body: form });
  const payload = await response.json().catch(() => ({}));
  const url = String(payload?.secure_url || "");
  if (!response.ok || !url.startsWith("https://res.cloudinary.com/do83voiqy/image/upload/")) {
    throw new Error(payload?.error?.message || "Impossible d’envoyer cette image sur Cloudinary.");
  }
  return { name: file.name.slice(0, 120), url, contentType: file.type, bytes: Number(payload.bytes || file.size) };
}

export function SupportMessenger({ adminMode = false }: { adminMode?: boolean }) {
  const { user } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [agentId, setAgentId] = useState(SUPPORT_AGENTS[0].id);
  const [wallpaper, setWallpaper] = useState("savings");
  const [loadingList, setLoadingList] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [newConversation, setNewConversation] = useState(false);
  const [staffMode, setStaffMode] = useState(() => String(user?.email ?? "").trim().toLowerCase() === "exaucenapopolo2@gmail.com");
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [canManageTeam, setCanManageTeam] = useState(false);
  const [teamEmail, setTeamEmail] = useState("");
  const [teamFeedback, setTeamFeedback] = useState("");
  const [teamBusy, setTeamBusy] = useState(false);
  const [adminFilter, setAdminFilter] = useState<"open" | "all">("open");
  const isStaffView = adminMode || staffMode;

  const api = useCallback(async (path: string, method = "GET", body?: unknown) => {
    if (!user) throw new Error("Connectez-vous pour utiliser le support.");
    const token = await user.getIdToken();
    const response = await fetch("/api/support-chat" + path, {
      method, cache: "no-store", credentials: "same-origin",
      headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Le support est momentanément indisponible.");
    return payload;
  }, [user]);

  const loadConversations = useCallback(async (quiet = false) => {
    if (!user) return;
    if (!quiet) setLoadingList(true);
    try {
      const result = await api("/conversations");
      const isStaffResult = result.adminMode === true;
      setStaffMode(isStaffResult);
      if (adminMode && !isStaffResult) {
        setError("Cet espace est réservé aux membres autorisés de l’équipe support.");
        setConversations([]);
        return;
      }
      if (isStaffResult) setNewConversation(false);
      let next = (result.conversations || []) as Conversation[];
      if (isStaffResult && adminFilter === "open") next = next.filter((item) => item.status !== "closed");
      setConversations(next);
      setSelectedId((current) => {
        const requested = new URLSearchParams(window.location.search).get("conversation") || "";
        if (requested && next.some((item) => item.id === requested)) return requested;
        if (current && next.some((item) => item.id === current)) return current;
        return next[0]?.id || "";
      });
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Impossible de charger les conversations.");
    } finally {
      if (!quiet) setLoadingList(false);
    }
  }, [adminFilter, adminMode, api, user]);

  const selected = useMemo(() => conversations.find((item) => item.id === selectedId) || null, [conversations, selectedId]);

  const loadMessages = useCallback(async () => {
    if (!selectedId) { setMessages([]); return; }
    try {
      const result = await api("/messages?conversationId=" + encodeURIComponent(selectedId));
      setMessages((result.messages || []) as ChatMessage[]);
      if (result.conversation) {
        const updated = result.conversation as Conversation;
        setWallpaper(updated.wallpaper || "savings");
        setConversations((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Impossible de charger les messages.");
    } finally {
      setLoadingMessages(false);
    }
  }, [api, selectedId]);

  useEffect(() => { void loadConversations(); }, [loadConversations]);
  useEffect(() => {
    if (!user) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadConversations(true);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [loadConversations, user]);
  useEffect(() => {
    if (!selectedId) { setMessages([]); return undefined; }
    setLoadingMessages(true);
    void loadMessages();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadMessages();
    }, 12000);
    return () => window.clearInterval(timer);
  }, [loadMessages, selectedId]);

  useEffect(() => {
    if (!isStaffView) return;
    void api("/team").then((result) => {
      setTeamMembers((result.members || []) as TeamMember[]);
      setCanManageTeam(true);
    }).catch(() => setCanManageTeam(false));
  }, [api, isStaffView]);

  const chooseConversation = (id: string) => {
    setSelectedId(id);
    setNewConversation(false);
    setText("");
    setPendingFiles([]);
    setError("");
    if (id) {
      const url = new URL(window.location.href);
      url.searchParams.set("conversation", id);
      window.history.replaceState({}, "", url.toString());
    }
  };
  const startNewConversation = () => {
    setSelectedId("");
    setNewConversation(true);
    setMessages([]);
    setText("");
    setPendingFiles([]);
    setError("");
    const url = new URL(window.location.href);
    url.searchParams.delete("conversation");
    window.history.replaceState({}, "", url.toString());
  };
  const backToList = () => {
    setSelectedId("");
    setNewConversation(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("conversation");
    window.history.replaceState({}, "", url.toString());
  };

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    if (pendingFiles.length + files.length > 5) { setError("Vous pouvez joindre 5 images maximum par message."); return; }
    if (files.some((file) => file.size > 8 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type))) {
      setError("Format non accepté ou image supérieure à 8 Mo.");
      return;
    }
    setPendingFiles((current) => [...current, ...files]);
    setError("");
  };

  const sendMessage = async () => {
    if (sending || uploading || (!text.trim() && !pendingFiles.length)) return;
    setSending(true);
    setError("");
    try {
      let attachments: Attachment[] = [];
      if (pendingFiles.length) {
        setUploading(true);
        for (const file of pendingFiles) attachments.push(await uploadImage(file));
        setUploading(false);
      }
      const result = await api("/messages", "POST", {
        ...(selectedId ? { conversationId: selectedId } : {}),
        ...(!selectedId && !isStaffView ? { agentId } : {}),
        text: text.trim(), attachments,
      });
      const conversation = result.conversation as Conversation;
      setText("");
      setPendingFiles([]);
      setNewConversation(false);
      if (conversation?.id) {
        setSelectedId(conversation.id);
        setConversations((current) => [conversation, ...current.filter((item) => item.id !== conversation.id)]);
        const url = new URL(window.location.href);
        url.searchParams.set("conversation", conversation.id);
        window.history.replaceState({}, "", url.toString());
      }
      if (result.message) setMessages((current) => [...current, result.message as ChatMessage]);
      await loadConversations(true);
      await loadMessages();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "Votre message n’a pas pu être envoyé.");
    } finally {
      setUploading(false);
      setSending(false);
    }
  };

  const changeWallpaper = async (value: string) => {
    if (!selectedId || isStaffView) return;
    setWallpaper(value);
    try {
      await api("/wallpaper", "POST", { conversationId: selectedId, wallpaper: value });
    } catch (wallpaperError) {
      setError(wallpaperError instanceof Error ? wallpaperError.message : "Impossible de changer le fond.");
    }
  };
  const assignAgent = async (value: string) => {
    if (!selectedId || !isStaffView) return;
    try {
      const result = await api("/assign", "POST", { conversationId: selectedId, agentId: value });
      const updated = result.conversation as Conversation;
      setConversations((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
    } catch (assignError) {
      setError(assignError instanceof Error ? assignError.message : "Impossible de changer le conseiller.");
    }
  };
  const changeStatus = async () => {
    if (!selectedId || !selected) return;
    const status = selected.status === "closed" ? "open" : "closed";
    try {
      const result = await api("/status", "POST", { conversationId: selectedId, status });
      const updated = result.conversation as Conversation;
      setConversations((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : "Impossible de modifier le statut.");
    }
  };
  const loadTeam = async () => {
    try {
      const result = await api("/team");
      setTeamMembers((result.members || []) as TeamMember[]);
      setCanManageTeam(true);
    } catch (teamError) {
      setTeamFeedback(teamError instanceof Error ? teamError.message : "Gestion de l’équipe indisponible.");
    }
  };
  const manageTeam = async (action: "add" | "remove", email: string) => {
    setTeamBusy(true);
    setTeamFeedback("");
    try {
      await api("/team", "POST", { action, email });
      setTeamEmail("");
      setTeamFeedback(action === "add" ? "Accès support activé pour ce compte." : "Accès support retiré.");
      await loadTeam();
    } catch (teamError) {
      setTeamFeedback(teamError instanceof Error ? teamError.message : "Impossible de modifier l’équipe.");
    } finally {
      setTeamBusy(false);
    }
  };

  const activeAgent = SUPPORT_AGENTS.find((item) => item.id === (selected?.agentId || agentId)) || SUPPORT_AGENTS[0];
  const wallpaperStyle = WALLPAPERS.find((item) => item.id === wallpaper)?.style || WALLPAPERS[0].style;
  const showThread = Boolean(selectedId) || newConversation;
  const showAccessDenied = adminMode && !loadingList && !staffMode;

  if (!user) {
    return <main className="grid min-h-[70vh] place-items-center bg-[#f7f5ef] p-6"><div className="max-w-sm rounded-3xl bg-white p-7 text-center shadow-sm"><LifeBuoy className="mx-auto h-9 w-9 text-[#b95634]"/><h1 className="mt-4 text-lg font-bold">Support Texerra</h1><p className="mt-2 text-sm text-slate-500">Connectez-vous pour contacter notre équipe et retrouver vos conversations.</p><Link href="/sign-in" className="mt-5 inline-flex rounded-xl bg-[#b95634] px-5 py-3 text-sm font-bold text-white">Se connecter</Link></div></main>;
  }

  if (showAccessDenied) {
    return <main className="grid min-h-[70vh] place-items-center bg-[#f7f5ef] p-6"><div className="max-w-md rounded-3xl border bg-white p-7 text-center shadow-sm"><ShieldCheck className="mx-auto h-9 w-9 text-[#b95634]"/><h1 className="mt-4 text-lg font-bold">Accès réservé</h1><p className="mt-2 text-sm leading-6 text-slate-500">{error || "Cet espace est réservé à l’équipe du support Texerra."}</p><Link href="/dashboard" className="mt-5 inline-flex rounded-xl bg-[#29231f] px-5 py-3 text-sm font-bold text-white">Retour au tableau de bord</Link></div></main>;
  }

  return (
    <main className="texerra-support flex h-[100dvh] flex-col overflow-hidden bg-[#f7f5ef] text-[#29231f]">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#e8e1d8] bg-white px-4 py-3 pt-[max(.75rem,env(safe-area-inset-top))]">
        <div className="flex min-w-0 items-center gap-3">
          <Link href={adminMode ? "/admin" : "/dashboard"} aria-label="Retour" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#e8e1d8] text-slate-600"><ArrowLeft className="h-5 w-5"/></Link>
          <div className="min-w-0"><p className="text-[10px] font-extrabold uppercase tracking-[.16em] text-[#b95634]">TEXERRA SMS · SUPPORT</p><h1 className="truncate text-lg font-black">{isStaffView ? "Messagerie du support" : "Service client"}</h1></div>
        </div>
        {!isStaffView && !loadingList && <button type="button" onClick={startNewConversation} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-[#b95634] px-4 text-xs font-bold text-white"><Plus className="h-4 w-4"/> Nouveau</button>}
        {isStaffView && <button type="button" onClick={() => void loadConversations()} className="flex h-10 w-10 items-center justify-center rounded-full border text-slate-600" aria-label="Actualiser"><RefreshCw className="h-4 w-4"/></button>}
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-[1500px] flex-1 flex-col gap-3 p-2 sm:p-4 lg:flex-row">
        <aside className={(showThread ? "hidden lg:flex" : "flex") + " min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-[#e8e1d8] bg-white lg:w-[340px]"}>
          <div className="border-b border-[#eee9e2] p-4">
            <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-extrabold">{isStaffView ? "Demandes reçues" : "Tes conversations"}</h2><span className="rounded-full bg-[#f8eee8] px-2.5 py-1 text-[10px] font-bold text-[#9c4a2c]">{conversations.length}</span></div>
            <p className="mt-1 text-[11px] leading-5 text-slate-500">{isStaffView ? "Répondez aux utilisateurs et suivez les échanges." : "Retrouve tes échanges avec notre équipe."}</p>
            {isStaffView && <div className="mt-3 flex rounded-xl bg-[#f6f4ef] p-1"><button type="button" onClick={() => setAdminFilter("open")} className={"flex-1 rounded-lg px-3 py-2 text-xs font-bold " + (adminFilter === "open" ? "bg-white text-[#a74c2d] shadow-sm" : "text-slate-500")}>Ouvertes</button><button type="button" onClick={() => setAdminFilter("all")} className={"flex-1 rounded-lg px-3 py-2 text-xs font-bold " + (adminFilter === "all" ? "bg-white text-[#a74c2d] shadow-sm" : "text-slate-500")}>Toutes</button></div>}
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {loadingList ? <div className="grid h-32 place-items-center text-slate-400"><Loader2 className="h-5 w-5 animate-spin"/></div> : conversations.map((item) => {
              const agent = SUPPORT_AGENTS.find((entry) => entry.id === item.agentId) || SUPPORT_AGENTS[0];
              const title = isStaffView ? item.userName : (item.agentName || agent.name);
              const photo = isStaffView ? item.userPhotoURL : (item.agentAvatar || agent.avatar);
              return <button type="button" key={item.id} onClick={() => chooseConversation(item.id)} className={"flex w-full items-center gap-3 rounded-2xl p-3 text-left transition-colors " + (selectedId === item.id ? "bg-[#fff2ea]" : "hover:bg-[#faf8f4]")}>
                <span className="relative"><Avatar src={photo} name={title}/>{(isStaffView ? item.unreadForSupport : item.unreadForUser) && <span className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#c45d36]"/>}</span>
                <span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><strong className="truncate text-sm">{title}</strong><time className="shrink-0 text-[9px] text-slate-400">{dateLabel(item.updatedAt)}</time></span><span className="mt-1 block truncate text-xs text-slate-500">{item.lastMessagePreview || "Écris ton premier message"}</span><span className="mt-1 block text-[10px] text-slate-400">{item.status === "closed" ? "Clôturée" : "Ouverte"}{isStaffView ? " · " + (item.agentName || agent.name) : ""}</span></span>
              </button>;
            })}
            {!loadingList && !conversations.length && <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-6 text-center"><MessageCircle className="h-9 w-9 text-[#d5a18b]"/><p className="mt-3 text-sm font-bold">Aucune conversation</p><p className="mt-1 text-xs leading-5 text-slate-500">{isStaffView ? "Les nouvelles demandes apparaîtront ici." : "Démarre une conversation pour obtenir de l’aide."}</p>{!isStaffView && !loadingList && <button type="button" onClick={startNewConversation} className="mt-4 rounded-full bg-[#b95634] px-4 py-2.5 text-xs font-bold text-white">Écrire au support</button>}</div>}
          </div>
        </aside>

        <section className={(showThread ? "flex" : "hidden lg:flex") + " min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[#e8e1d8] bg-white"}>
          {showThread ? (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-[#eee9e2] px-3 py-3 sm:px-4">
                <button type="button" onClick={backToList} className="flex h-9 w-9 items-center justify-center rounded-full border text-slate-500 lg:hidden" aria-label="Retour à la liste"><ArrowLeft className="h-4 w-4"/></button>
                <Avatar src={isStaffView ? selected?.userPhotoURL : activeAgent.avatar} name={isStaffView ? (selected?.userName || "Client") : activeAgent.name}/>
                <div className="min-w-0 flex-1"><h2 className="truncate text-sm font-extrabold">{isStaffView ? (selected?.userName || "Client") : (selected?.agentName || activeAgent.name)}</h2><p className="truncate text-[11px] text-slate-500">{isStaffView ? (selected?.userEmail || "Utilisateur Texerra") : activeAgent.role}</p></div>
                {!isStaffView && selectedId && <div className="relative"><select aria-label="Fond de discussion" value={wallpaper} onChange={(event) => void changeWallpaper(event.target.value)} className="h-9 max-w-[125px] rounded-xl border border-[#e8e1d8] bg-white pl-2 pr-1 text-[10px] font-semibold"><option value="savings">Fond épargne</option><option value="wallet">Fond portefeuille</option><option value="growth">Fond objectifs</option></select><Palette className="pointer-events-none absolute right-2 top-2.5 h-3.5 w-3.5 text-slate-500"/></div>}
                {isStaffView && selected && <><select aria-label="Conseiller attribué" value={selected.agentId} onChange={(event) => void assignAgent(event.target.value)} className="h-9 max-w-[130px] rounded-xl border border-[#e8e1d8] bg-white px-2 text-[10px] font-semibold">{SUPPORT_AGENTS.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select><button type="button" onClick={() => void changeStatus()} className="h-9 rounded-xl border border-[#e8e1d8] px-3 text-[10px] font-bold text-slate-600">{selected.status === "closed" ? "Rouvrir" : "Clôturer"}</button></>}
              </div>
              {!isStaffView && newConversation && <div className="flex shrink-0 items-center gap-3 border-b border-[#eee9e2] bg-[#fffaf7] px-4 py-3"><span className="text-[11px] font-bold text-slate-600">Choisir un conseiller</span><div className="flex min-w-0 flex-1 gap-2 overflow-x-auto">{SUPPORT_AGENTS.map((agent) => <button key={agent.id} type="button" onClick={() => setAgentId(agent.id)} className={"flex shrink-0 items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-bold " + (agentId === agent.id ? "border-[#b95634] bg-[#fff0e7] text-[#a64e2d]" : "border-[#e8e1d8] bg-white text-slate-600")}><Avatar src={agent.avatar} name={agent.name} size="h-6 w-6"/>{agent.name}</button>)}</div></div>}
              {isStaffView && selected?.status === "closed" && <div className="bg-slate-50 px-4 py-2 text-center text-[11px] text-slate-500">Cette conversation est clôturée. Vous pouvez la rouvrir pour répondre.</div>}
              <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-5" style={wallpaperStyle}>
                {loadingMessages ? <div className="grid h-full place-items-center text-slate-400"><Loader2 className="h-5 w-5 animate-spin"/></div> : (
                  <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-end gap-3">
                    {messages.map((message) => {
                      const own = isStaffView ? message.senderRole === "support" : message.senderRole === "user";
                      const senderAvatar = message.senderPhotoURL || (message.senderRole === "support" ? activeAgent.avatar : selected?.userPhotoURL || undefined);
                      return <div key={message.id} className={"flex items-end gap-2 " + (own ? "justify-end" : "justify-start")}>
                        {!own && <Avatar src={senderAvatar} name={message.senderName || "Support"} size="h-7 w-7"/>}
                        <div className={"max-w-[88%] rounded-2xl px-3.5 py-2.5 shadow-sm sm:max-w-[76%] " + (own ? "rounded-br-md bg-[#fbe7dc] text-[#33271f]" : "rounded-bl-md border border-white/70 bg-white/95 text-[#29231f]")}>
                          <div className="mb-1 flex items-center gap-3 text-[9px] font-bold text-slate-500"><span>{message.senderName || (own ? "Vous" : "Support")}</span><time>{dateLabel(message.createdAt)}</time></div>
                          {message.text && <p className="whitespace-pre-wrap break-words text-[13px] leading-6">{message.text}</p>}
                          {message.attachments?.length ? <div className="mt-2 grid grid-cols-2 gap-2">{message.attachments.map((file) => <a key={file.url} href={file.url} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border border-black/5 bg-white"><img src={file.url} alt={file.name} loading="lazy" className="max-h-48 w-full object-cover"/><span className="block truncate px-2 py-1 text-[9px] text-slate-500">{file.name}</span></a>)}</div> : null}
                          {own && <div className="mt-1 flex items-center justify-end gap-1 text-[9px] text-slate-500">{message.readAt ? "Lu" : "Envoyé"} <CheckCheck className="h-3 w-3"/></div>}
                        </div>
                        {own && <Avatar src={senderAvatar} name={message.senderName || (isStaffView ? "Support" : user.displayName || "Vous")} size="h-7 w-7"/>}
                      </div>;
                    })}
                    {!messages.length && <div className="mx-auto my-auto max-w-sm rounded-2xl border border-white/70 bg-white/90 p-5 text-center shadow-sm"><MessageCircle className="mx-auto h-7 w-7 text-[#b95634]"/><p className="mt-3 text-sm font-bold">Votre équipe Texerra est à votre écoute</p><p className="mt-1 text-xs leading-5 text-slate-500">Décrivez votre besoin ou joignez une capture d’écran. Votre adresse e-mail sera associée automatiquement à la conversation.</p></div>}
                  </div>
                )}
              </div>
              <div className="shrink-0 border-t border-[#eee9e2] bg-white p-3 sm:p-4">
                {pendingFiles.length > 0 && <div className="mb-2 flex flex-wrap gap-2">{pendingFiles.map((file, index) => <span key={file.name + index} className="inline-flex max-w-full items-center gap-2 rounded-lg bg-[#f7f3ed] px-2.5 py-1.5 text-[10px] text-slate-600"><span className="max-w-[180px] truncate">{file.name}</span><button type="button" onClick={() => setPendingFiles((current) => current.filter((_, i) => i !== index))} aria-label="Retirer l’image"><X className="h-3 w-3"/></button></span>)}</div>}
                <div className="flex items-end gap-2">
                  <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple className="hidden" onChange={addFiles}/>
                  <button type="button" onClick={() => fileInputRef.current?.click()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#e8e1d8] text-slate-500 hover:bg-[#faf8f4]" aria-label="Ajouter une photo ou une capture"><ImagePlus className="h-5 w-5"/></button>
                  <textarea value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(); } }} rows={2} maxLength={3000} placeholder="Écrire un message…" className="max-h-32 min-h-[44px] min-w-0 flex-1 resize-y rounded-2xl border border-[#e8e1d8] bg-[#fcfbf9] px-3.5 py-3 text-[13px] outline-none focus:border-[#c77a58]"/>
                  <button type="button" disabled={sending || uploading || (!text.trim() && !pendingFiles.length)} onClick={() => void sendMessage()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#b95634] text-white shadow-sm disabled:opacity-40" aria-label="Envoyer"><Send className="h-4 w-4"/></button>
                </div>
                {error && <p role="alert" className="mt-2 text-[11px] text-red-600">{error}</p>}
                <p className="mt-2 text-[9px] text-slate-400">{uploading ? "Envoi des images vers Cloudinary…" : sending ? "Envoi du message…" : "Entrée pour envoyer · Maj + Entrée pour une nouvelle ligne · 5 images maximum, 8 Mo chacune"}</p>
              </div>
            </>
          ) : (
            <div className="flex min-h-[320px] flex-1 flex-col items-center justify-center p-8 text-center">
              <LifeBuoy className="h-10 w-10 text-[#d4a18b]"/><h2 className="mt-4 text-base font-bold">{isStaffView ? "Sélectionnez une conversation" : "Parlons de votre besoin"}</h2><p className="mt-2 max-w-sm text-xs leading-5 text-slate-500">{isStaffView ? "Choisissez un utilisateur dans la liste pour lire et traiter sa demande." : "Notre équipe peut vous aider pour une commande, un numéro, un SMS, un dépôt ou toute autre question sur Texerra."}</p>
              {!isStaffView && <button type="button" onClick={startNewConversation} className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#b95634] px-5 py-3 text-xs font-bold text-white"><MessageCircle className="h-4 w-4"/> Contacter le support</button>}
            </div>
          )}
        </section>
      </div>

      {isStaffView && canManageTeam && <section className="mx-auto mb-3 w-full max-w-[1500px] shrink-0 px-2 sm:px-4">
        <div className="rounded-2xl border border-[#e8e1d8] bg-white p-3 sm:p-4">
          <div className="mb-3 flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-[#b95634]"/><h2 className="text-xs font-extrabold">Gestion de l’équipe support</h2></div>
          <form onSubmit={(event) => { event.preventDefault(); void manageTeam("add", teamEmail.trim()); }} className="flex flex-wrap gap-2">
            <input type="email" required value={teamEmail} onChange={(event) => setTeamEmail(event.target.value)} placeholder="Adresse e-mail du compte Texerra" className="h-10 min-w-[220px] flex-1 rounded-xl border border-[#e8e1d8] px-3 text-xs outline-none focus:border-[#c77a58]"/>
            <button type="submit" disabled={teamBusy} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#29231f] px-4 text-xs font-bold text-white disabled:opacity-50"><UserPlus className="h-4 w-4"/> Ajouter</button>
          </form>
          <p className="mt-2 text-[10px] leading-4 text-slate-500">Seul le compte administrateur principal peut gérer l’équipe. La personne doit d’abord posséder un compte Texerra avec cette adresse e-mail.</p>
          {teamFeedback && <p role="status" className="mt-2 text-[10px] text-[#a34d2c]">{teamFeedback}</p>}
          <div className="mt-3 flex flex-wrap gap-2">{teamMembers.map((member) => <span key={member.id} className="inline-flex max-w-full items-center gap-2 rounded-xl bg-[#f7f5ef] px-3 py-2 text-[10px]"><span className="max-w-[220px] truncate font-semibold">{member.email}</span><button type="button" disabled={teamBusy} onClick={() => void manageTeam("remove", member.email)} aria-label={"Retirer " + member.email} className="text-slate-400 hover:text-red-600"><Trash2 className="h-3.5 w-3.5"/></button></span>)}</div>
        </div>
      </section>}
    </main>
  );
}
