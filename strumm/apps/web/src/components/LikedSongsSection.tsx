"use client";

import { useEffect, useState } from "react";
import { usePlayerStore } from "web/store/usePlayerStore";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText } from "web/lib/api";
import { formatTime } from "web/lib/format";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_LOW } from "web/lib/media";
import Link from "next/link";
import { Play } from "lucide-react";
import { Song } from "@strumm/types";

export default function LikedSongsSection({ token }: { token: string | null }) {
  const { playSong } = usePlayerStore();
  const [likedSongs, setLikedSongs] = useState<Song[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!token) return;

    const fetchData = async () => {
      setLoading(true);
      try {
        const resp = await authFetch(apiUrl("/liked?limit=10"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await resp.json();
        if (json.success && json.data) {
          setLikedSongs(json.data.map((item: any) => item.song) || []);
        }
      } catch {
        console.warn("Failed to load liked songs.");
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [token]);

  if (loading) return <LikedSongsSkeleton />;

  return (
    <section aria-label="Your liked songs" className="space-y-4">
      <header className="flex items-baseline justify-between border-b border-border pb-2.5">
        <h2 className="font-editorial text-xl text-text font-bold">Liked songs</h2>
        <span className="text-xs font-mono text-muted tabular-nums">
          {likedSongs.length}
        </span>
      </header>

      {likedSongs.length === 0 ? (
        <div className="py-10 px-4 border border-border bg-surface space-y-3">
          <p className="text-sm text-muted">Songs you like will appear here.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event("strumm:focus-search"))}
              className="px-3 py-1.5 bg-text text-background text-xs font-semibold hover:bg-primary hover:text-[var(--text-on-primary)] transition cursor-pointer"
            >
              Search music
            </button>
            <Link
              href="/podcasts"
              className="px-3 py-1.5 border border-border text-text text-xs font-medium hover:border-border-strong transition"
            >
              Browse podcasts
            </Link>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border border-t border-b border-border">
          {likedSongs.map((song, idx) => {
            const title = cleanText(song.title || "", 180);
            const artist = cleanText(song.artist || "", 140);
            return (
              <article key={`liked-${song.videoId}-${idx}`}>
                <button
                  type="button"
                  onClick={() => playSong(song, likedSongs)}
                  className="py-2.5 px-1.5 hover:bg-surface-hover transition flex items-center gap-3 text-left w-full cursor-pointer group"
                >
                  <div className="w-10 h-10 overflow-hidden border border-border flex-shrink-0 relative bg-surface">
                    <SongArtwork
                      song={song}
                      className="w-full h-full object-cover"
                      quality={ARTWORK_QUALITY_LOW}
                    />
                    <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                      <Play className="w-3.5 h-3.5 text-white fill-current ml-0.5" />
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-text truncate group-hover:text-primary transition">
                      {title}
                    </div>
                    <div className="text-xs text-muted truncate mt-0.5">{artist}</div>
                  </div>
                  {song.duration > 0 && (
                    <span className="text-xs font-mono text-muted tabular-nums flex-shrink-0 pr-1">
                      {formatTime(song.duration)}
                    </span>
                  )}
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function LikedSongsSkeleton() {
  return (
    <section aria-label="Your liked songs" className="space-y-4 animate-pulse">
      <header className="flex items-baseline justify-between border-b border-border pb-2.5">
        <div className="h-5 w-28 bg-surface" />
        <div className="h-3 w-6 bg-surface" />
      </header>
      <div className="divide-y divide-border border-t border-b border-border">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 py-2.5">
            <div className="w-10 h-10 bg-surface flex-shrink-0" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3.5 w-3/4 bg-surface" />
              <div className="h-3 w-1/3 bg-surface" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
