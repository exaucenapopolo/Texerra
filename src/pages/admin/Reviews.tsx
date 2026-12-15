import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Star, XCircle } from "lucide-react";
import { Link } from "wouter";
import { useAuth } from "../../lib/auth-context.js";

type Review = {
  id: string;
  displayName: string;
  rating: number;
  comment: string;
  verifiedOrderCount: number;
  createdAt?: string;
  updatedAt?: string;
  adminNote?: string;
};

export default function AdminReviewsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [error, setError] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});

  const query = useQuery<{ reviews: Review[] }>({
    queryKey: ["/api/reviews/admin"],
    queryFn: async () => {
      const token = await user?.getIdToken();
      const response = await fetch("/api/reviews/admin", {
        headers: token ? { Authorization: "Bearer " + token } : {},
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Chargement impossible.");
      return data;
    },
    enabled: !!user,
  });

  const moderate = useMutation({
    mutationFn: async ({ id, status, note }: { id: string; status: "approved" | "rejected"; note: string }) => {
      const token = await user?.getIdToken();
      const response = await fetch("/api/reviews/admin/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify({ status, note }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Modération impossible.");
      return data;
    },
    onSuccess: (_data, variables) => {
      setNotes((current) => ({ ...current, [variables.id]: "" }));
      setError("");
      qc.invalidateQueries({ queryKey: ["/api/reviews/admin"] });
    },
    onError: (reason) => setError(reason instanceof Error ? reason.message : "Modération impossible."),
  });

  return (
    <main className="min-h-screen bg-[#f5f3ee] p-4 sm:p-7">
      <div className="mx-auto max-w-5xl">
        <Link href="/admin" className="text-xs font-bold text-[#9a4c2d]">← Administration</Link>
        <h1 className="mt-2 text-2xl font-black text-[#29231f]">Modération des avis</h1>
        <p className="mt-1 text-xs text-gray-500">Les avis restent en attente jusqu’à une décision de l’administration. Une note est facultative pour publier et obligatoire pour refuser.</p>
        {error && <p className="mt-3 text-xs text-red-700">{error}</p>}
        {query.isLoading ? (
          <p className="mt-6 text-sm text-gray-500">Chargement…</p>
        ) : query.isError ? (
          <p className="mt-6 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{(query.error as Error).message}</p>
        ) : (
          <div className="mt-6 space-y-3">
            {(query.data?.reviews ?? []).map((review) => (
              <article key={review.id} className="rounded-2xl border bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-bold text-[#29231f]">{review.displayName}</h2>
                    <div className="mt-1 flex text-amber-500">
                      {Array.from({ length: 5 }, (_, index) => (
                        <Star key={index} className="h-4 w-4" fill={index < review.rating ? "currentColor" : "none"} />
                      ))}
                    </div>
                    <p className="mt-1 text-[10px] text-gray-500">
                      {review.verifiedOrderCount} commande(s) réussie(s) vérifiée(s) · {review.createdAt ? new Date(review.createdAt).toLocaleString("fr-FR") : ""}
                    </p>
                  </div>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-700">Client vérifié</span>
                </div>
                <p className="mt-4 whitespace-pre-wrap text-sm leading-6 text-[#51483e]">{review.comment}</p>
                <label className="mt-4 mb-1 block text-xs font-bold text-[#51483e]">Note à communiquer au client</label>
                <textarea
                  value={notes[review.id] ?? ""}
                  onChange={(event) => setNotes((current) => ({ ...current, [review.id]: event.target.value }))}
                  rows={2}
                  maxLength={1200}
                  placeholder="Facultative pour publier ; obligatoire pour refuser et expliquer la décision."
                  className="w-full rounded-xl border p-3 text-xs outline-none focus:border-[#b95634]"
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    disabled={moderate.isPending}
                    onClick={() => moderate.mutate({ id: review.id, status: "approved", note: notes[review.id] ?? "" })}
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50"
                  >
                    {moderate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                    Publier
                  </button>
                  <button
                    disabled={moderate.isPending || (notes[review.id] ?? "").trim().length < 8}
                    onClick={() => moderate.mutate({ id: review.id, status: "rejected", note: notes[review.id] ?? "" })}
                    className="inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-bold text-red-700 disabled:opacity-50"
                  >
                    <XCircle className="h-4 w-4" />
                    Refuser avec motif
                  </button>
                </div>
              </article>
            ))}
            {!query.data?.reviews?.length && <div className="rounded-2xl border bg-white p-7 text-sm text-gray-500">Aucun avis à modérer.</div>}
          </div>
        )}
      </div>
    </main>
  );
}
