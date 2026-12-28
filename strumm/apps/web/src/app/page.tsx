"use client";

import { Suspense, useEffect, useState } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import ApkDownloadPrompt from "web/components/ApkDownloadPrompt";
import ApkDownloadButton from "web/components/ApkDownloadButton";

import Landing from "web/components/Landing";
import DiscoverySection, { DiscoverySkeleton } from "web/components/DiscoverySection";
import LikedSongsSection, { LikedSongsSkeleton } from "web/components/LikedSongsSection";
import RecentlyPlayedPlaylist from "web/components/RecentlyPlayedPlaylist";

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

export default function HomePage() {
  const { user, token } = useAuthStore();
  const [greeting, setGreeting] = useState("Good evening");

  useEffect(() => {
    setGreeting(getGreeting());
  }, []);

  if (!user) {
    return <Landing />;
  }

  return (
    <>
      <ApkDownloadPrompt />

      <div className="space-y-8 pb-8 soft-enter">
        {/* Brutalist page header */}
        <header className="border-b border-border pb-6 flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted">Your library</p>
            <ApkDownloadButton />
          </div>
          <h1 className="reform-heading-xl text-text">{greeting}</h1>
          <p className="text-sm text-muted max-w-xl">
            Pick up where you left off or drop into something new.
          </p>
        </header>

        {/* Asymmetric main grid */}
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)] gap-8 items-start">
          <div className="space-y-8 min-w-0">
            <RecentlyPlayedPlaylist />
            {user.settings?.showDiscoveryMix !== false && (
              <Suspense fallback={<DiscoverySkeleton />}>
                <DiscoverySection token={token} />
              </Suspense>
            )}
          </div>
          <div className="min-w-0">
            <Suspense fallback={<LikedSongsSkeleton />}>
              <LikedSongsSection token={token} />
            </Suspense>
          </div>
        </div>
      </div>
    </>
  );
}
