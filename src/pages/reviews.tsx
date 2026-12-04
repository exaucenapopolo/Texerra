import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Star } from "lucide-react";
import { Link } from "wouter";
import { useMeta } from "../lib/use-meta.js";
import { useAuth } from "../lib/auth-context.js";

type Review = { id: string; displayName: string; rating: number; comment: string; verifiedCustomer: boolean; createdAt?: string | null };

export default function ReviewsPage() {
  useMeta({ title: "Avis clients vérifiés — Texerra SMS", description: "Découvrez les retours publiés de clients ayant réellement effectué une commande Texerra.", canonical: "https://texerra.site/avis" });
  const { user } = useAuth();
  const query = useQuery<Review[]>({
    queryKey: ["/api/reviews"],
    queryFn: async () => {
      const response = await fetch("/api/reviews");
      if (!response.ok) throw new Error("Impossible de charger les avis.");
      const result = await response.json();
      return result.reviews ?? [];
    },
    staleTime: 60_000,
  });
  const reviews = query.data ?? [];
  const average = reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : 0;
  return (
    <main className="min-h-[70vh] bg-[#f7f5ef] px-4 py-10 sm:py-14">
      <div className="mx-auto max-w-5xl">
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-[#b95634]">Retours d’expérience</p>
        <div className="mt-2 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div><h1 className="text-3xl font-black text-[#29231f] sm:text-4xl">Avis clients vérifiés</h1><p className="mt-3 max-w-xl text-sm leading-6 text-[#625b52]">Les avis affichés sont soumis par des comptes ayant au moins une commande réussie. Chaque avis est vérifié et modéré avant publication.</p></div>
          {reviews.length > 0 && <div className="rounded-2xl border border-[#e4ded3] bg-white p-4"><div className="flex items-center gap-2 text-xl font-black text-[#29231f]">{average.toFixed(1)} <span className="flex text-amber-500">{Array.from({length:5},(_,i)=><Star key={i} className="h-4 w-4" fill={i<Math.round(average)?"currentColor":"none"}/>)}</span></div><p className="mt-1 text-[10px] text-[#777067]">{reviews.length} avis publiés</p></div>}
        </div>
        <div className="mt-7 grid gap-4 md:grid-cols-2">
          {query.isLoading && <div className="text-sm text-gray-500">Chargement des avis…</div>}
          {query.isError && <div className="text-sm text-red-700">{(query.error as Error).message}</div>}
          {reviews.map((review) => <article key={review.id} className="rounded-2xl border border-[#e4ded3] bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-3"><div><h2 className="font-bold text-[#29231f]">{review.displayName}</h2><p className="mt-1 text-[10px] text-[#867d72]">{review.createdAt ? new Date(review.createdAt).toLocaleDateString("fr-FR") : ""}</p></div>{review.verifiedCustomer && <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700"><CheckCircle2 className="h-3 w-3"/> Client vérifié</span>}</div><div className="mt-3 flex text-amber-500">{Array.from({length:5},(_,i)=><Star key={i} className="h-4 w-4" fill={i<review.rating?"currentColor":"none"}/>)}</div><p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-[#51483e]">{review.comment}</p></article>)}
          {!query.isLoading && !reviews.length && <div className="rounded-2xl border border-[#e4ded3] bg-white p-7 text-sm text-[#625b52] md:col-span-2">Aucun avis n’a encore été publié. Les retours seront affichés après vérification par notre équipe.</div>}
        </div>
        <div className="mt-8 rounded-2xl border border-[#e4ded3] bg-white p-5"><h2 className="font-extrabold text-[#29231f]">Votre expérience compte</h2><p className="mt-2 text-xs leading-5 text-[#625b52]">Après une commande réussie, vous pourrez déposer un avis depuis votre profil. Les avis ne sont jamais publiés automatiquement.</p>{user && <Link href="/dashboard?section=profile" className="mt-4 inline-flex rounded-xl bg-[#29231f] px-4 py-3 text-xs font-bold text-white">Donner mon avis</Link>}</div>
      </div>
    </main>
  );
}
