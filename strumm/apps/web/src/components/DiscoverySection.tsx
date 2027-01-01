"use client";

import { useEffect, useState, useRef } from "react";
import { usePlayerStore } from "web/store/usePlayerStore";
import { useThemeStore } from "web/store/useThemeStore";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText } from "web/lib/api";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_MEDIUM } from "web/lib/media";
import Link from "next/link";
import { Play, Loader2, Radio, Plus } from "lucide-react";
import { Song } from "@strumm/types";
import { useNotificationStore } from "web/store/useNotificationStore";

type RecommendedSong = Song & { reason?: string };

export default function DiscoverySection({ token }: { token: string | null }) {
  const { playSong, addToQueue, isRadio, isRadioLoading, triggerRadio } = usePlayerStore();
  const notify = useNotificationStore((s) => s.show);
  const { isAnimated } = useThemeStore();
  const [recommendations, setRecommendations] = useState<RecommendedSong[]>([]);
  const [transitioningIndices, setTransitioningIndices] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);

  const isAnimatedRef = useRef(isAnimated);

  useEffect(() => {
    isAnimatedRef.current = isAnimated;
  }, [isAnimated]);

  useEffect(() => {
    if (!token) return;
    let active = true;

    let cached: Song[] = [];
    try {
      const stored = localStorage.getItem("strumm_last_recommendations");
      if (stored) {
        cached = JSON.parse(stored);
        if (Array.isArray(cached) && cached.length > 0) {
          setRecommendations(cached);
          setLoading(false);
        }
      }
    } catch (e) {
      console.warn("Failed to load cached recommendations from localStorage", e);
    }

    const transitionSongsOneByOne = async (oldSongs: Song[], newSongs: Song[]) => {
      let currentList = [...oldSongs];
      if (currentList.length < newSongs.length) {
        const padding = newSongs.slice(currentList.length);
        currentList = [...currentList, ...padding];
        if (!active) return;
        setRecommendations(currentList);
      }

      for (let i = 0; i < newSongs.length; i++) {
        if (!active) return;
        setTransitioningIndices((prev) => [...prev, i]);
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (!active) return;

        setRecommendations((prev) => {
          const next = [...prev];
          next[i] = newSongs[i];
          return next;
        });

        await new Promise((resolve) => setTimeout(resolve, 40));
        if (!active) return;
        setTransitioningIndices((prev) => prev.filter((idx) => idx !== i));
      }

      if (!active) return;
      if (newSongs.length < currentList.length) {
        setRecommendations(newSongs);
      }
      localStorage.setItem("strumm_last_recommendations", JSON.stringify(newSongs));
    };

    const fetchData = async () => {
      if (cached.length === 0) setLoading(true);
      try {
        const resp = await authFetch(apiUrl("/explore-mix"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await resp.json();
        if (json.success && json.data && active) {
          const newSongs: Song[] = json.data.songs || [];

          if (cached.length > 0) {
            const isDifferent =
              newSongs.length !== cached.length ||
              newSongs.some((song, idx) => song.videoId !== cached[idx]?.videoId);

            if (isDifferent) {
              if (isAnimatedRef.current) {
                await transitionSongsOneByOne(cached, newSongs);
              } else {
                setRecommendations(newSongs);
                localStorage.setItem("strumm_last_recommendations", JSON.stringify(newSongs));
              }
            }
          } else {
            setRecommendations(newSongs);
            localStorage.setItem("strumm_last_recommendations", JSON.stringify(newSongs));
          }
        }
      } catch {
        console.warn("Failed to load recommendations.");
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchData();

    return () => {
      active = false;
      setTransitioningIndices([]);
    };
  }, [token]);

  if (loading) return <DiscoverySkeleton />;

  return (
    <section aria-label="Personalized music recommendations" className="space-y-4">
      <header className="flex items-baseline justify-between border-b border-border pb-2.5">
        <h2 className="font-editorial text-xl text-text font-bold">Discovery Mix</h2>
        <span className="text-xs text-muted">Based on your listening</span>
      </header>

      {recommendations.length === 0 ? (
        <div className="py-10 px-4 border border-border bg-surface space-y-3">
          <p className="text-sm text-muted">Play a few tracks to build your mix.</p>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("strumm:focus-search"))}
            className="inline-block px-3 py-1.5 border border-border text-text text-xs font-medium hover:bg-text hover:text-background transition cursor-pointer"
          >
            Find a track
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-0 border-t border-border">
          {recommendations.map((song, idx) => {
            const isTransitioning = transitioningIndices.includes(idx);
            const title = cleanText(song.title || "", 200);
            const artist = cleanText(song.artist || "", 120);
            return (
              <article
                key={`rec-${song.videoId}-${idx}`}
                className={`border-b border-border group hover:bg-surface-hover transition ${
                  isTransitioning ? "opacity-0" : "opacity-100"
                }`}
              >
                <div className="flex items-center gap-3 py-2.5 px-1.5 w-full">
                  <button
                    type="button"
                    onClick={() => playSong(song, recommendations)}
                    className="flex items-center gap-3 flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <figure className="w-12 h-12 overflow-hidden flex-shrink-0 relative m-0 border border-border bg-surface">
                      <SongArtwork
                        song={song}
                        className="w-full h-full object-cover"
                        quality={ARTWORK_QUALITY_MEDIUM}
                      />
                      <figcaption className="sr-only">
                        {title} by {artist}
                      </figcaption>
                      <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                        <Play className="w-4 h-4 text-white fill-current" />
                      </div>
                    </figure>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-text truncate group-hover:text-primary transition">
                        {title}
                      </div>
                      <div className="text-xs text-muted truncate mt-0.5">{artist}</div>
                      {song.reason && (
                        <div className="text-[11px] text-muted/80 truncate mt-0.5">{song.reason}</div>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      addToQueue(song, (e.currentTarget as HTMLElement).getBoundingClientRect());
                      notify(`Added "${title}" to queue`, "success", 2200);
                    }}
                    className="p-2 transition flex-shrink-0 cursor-pointer text-muted hover:text-text opacity-0 group-hover:opacity-100 focus:opacity-100"
                    title="Add to queue"
                    aria-label={`Add ${title} to queue`}
                  >
                    <Plus className="w-4 h-4" strokeWidth={1.6} />
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerRadio(song.videoId)}
                    disabled={isRadioLoading}
                    className={`p-2 transition flex-shrink-0 cursor-pointer ${
                      isRadioLoading
                        ? "animate-pulse text-primary"
                        : isRadio
                        ? "text-primary"
                        : "text-muted hover:text-primary opacity-0 group-hover:opacity-100 focus:opacity-100"
                    }`}
                    title={isRadioLoading ? "Loading radio..." : "Start radio from this track"}
                    aria-label={`Start radio from ${title}`}
                  >
                    {isRadioLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Radio className="w-4 h-4" strokeWidth={1.6} />
                    )}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function DiscoverySkeleton() {
  return (
    <section aria-label="Personalized music recommendations" className="space-y-4 animate-pulse">
      <header className="flex items-baseline justify-between border-b border-border pb-2.5">
        <div className="h-5 w-32 bg-surface" />
        <div className="h-3 w-24 bg-surface" />
      </header>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="py-2.5 border-b border-border flex items-center gap-3">
            <div className="w-12 h-12 bg-surface flex-shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-3/4 bg-surface" />
              <div className="h-3 w-1/2 bg-surface" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
