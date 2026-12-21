"use client";

import { useLastPlayedPlaylistStore } from "web/store/useLastPlayedPlaylistStore";
import { Play, ArrowUpRight } from "lucide-react";
import Link from "next/link";

export default function RecentlyPlayedPlaylist() {
  const lastPlayed = useLastPlayedPlaylistStore((s) => s.lastPlayed);

  if (!lastPlayed) return null;

  return (
    <section aria-label="Most recently played playlist" className="space-y-3">
      <header className="flex items-baseline justify-between border-b border-border pb-2.5">
        <h2 className="font-editorial text-xl text-text font-bold">Jump back in</h2>
        <span className="text-xs text-muted">Last playlist</span>
      </header>

      <Link
        href={`/playlist/${lastPlayed.id}`}
        className="group flex items-stretch border border-border hover:border-border-strong bg-background hover:bg-surface-hover transition cursor-pointer"
      >
        <figure className="w-24 h-24 sm:w-28 sm:h-28 overflow-hidden flex-shrink-0 relative m-0 border-r border-border bg-surface">
          {lastPlayed.coverUrl ? (
            <img
              src={lastPlayed.coverUrl}
              alt=""
              className="w-full h-full object-cover"
              loading="lazy"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Play className="w-6 h-6 text-primary fill-current" />
            </div>
          )}
        </figure>
        <div className="min-w-0 flex-1 p-4 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-2">
            <span className="text-xs text-muted">Recently played</span>
            <ArrowUpRight className="w-4 h-4 text-muted group-hover:text-primary transition flex-shrink-0" strokeWidth={1.6} />
          </div>
          <div>
            <div className="font-editorial text-lg font-bold text-text truncate group-hover:text-primary transition">
              {lastPlayed.name}
            </div>
            <div className="text-xs font-mono text-muted tabular-nums mt-0.5">
              {lastPlayed.songCount} track{lastPlayed.songCount === 1 ? "" : "s"}
            </div>
          </div>
        </div>
      </Link>
    </section>
  );
}
