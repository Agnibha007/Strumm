"use client";

import { Suspense, useEffect, useState } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import { ArrowRight, Radio, ListMusic, Podcast, BarChart3 } from "lucide-react";

import AuthSystem from "web/components/AuthSystem";
import DiscoverySection, { DiscoverySkeleton } from "web/components/DiscoverySection";
import LikedSongsSection, { LikedSongsSkeleton } from "web/components/LikedSongsSection";
import RecentlyPlayedPlaylist from "web/components/RecentlyPlayedPlaylist";

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function LandingPage() {
  return (
    <div className="space-y-0 pb-8 soft-enter">
      <section className="border-b border-border pb-10 pt-2">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] gap-10 items-start">
          <div className="space-y-6 max-w-2xl">
            <p className="text-xs font-medium tracking-[0.18em] uppercase text-muted">
              Free music, built around you
            </p>
            <h1 className="font-editorial text-5xl sm:text-6xl lg:text-7xl font-bold tracking-[-0.04em] leading-[0.95] text-text">
              Where your
              <br />
              music lives.
            </h1>
            <p className="text-base sm:text-lg text-muted max-w-xl leading-relaxed">
              Strumm is a music discovery app for playlists, podcasts, lyrics, and listening
              analytics. No Strumm-inserted ads — just your queue, your taste, your flow.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <a
                href="#sign-in"
                className="inline-flex items-center gap-2 px-5 py-3 bg-text text-background font-editorial text-sm font-semibold hover:bg-white transition"
              >
                Start listening
                <ArrowRight className="w-4 h-4" />
              </a>
              <a
                href="/about"
                className="inline-flex items-center gap-2 px-5 py-3 border border-border text-text text-sm font-medium hover:bg-surface-hover transition"
              >
                Learn more
              </a>
            </div>
            <p className="text-xs text-muted">
              Playback providers may show ads. See our{" "}
              <a href="/privacy" className="underline hover:text-text">Privacy Policy</a>.
            </p>
          </div>

          <div id="sign-in" className="w-full max-w-sm lg:ml-auto">
            <AuthSystem />
          </div>
        </div>
      </section>

      <section className="py-10 border-b border-border">
        <p className="text-xs font-medium tracking-[0.18em] uppercase text-muted mb-6">
          What you get
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-px bg-border border border-border">
          {[
            {
              icon: Radio,
              title: "Discovery",
              body: "Find songs through AI-assisted recommendations and mixes tuned to what you actually play.",
            },
            {
              icon: ListMusic,
              title: "Playlists",
              body: "Build playlists, import tracks, and keep your library organized without the clutter.",
            },
            {
              icon: Podcast,
              title: "Podcasts",
              body: "Follow shows and episodes alongside your music in one place.",
            },
            {
              icon: BarChart3,
              title: "Listening stats",
              body: "See your replay, habits, and Sound DNA when you want to look back.",
            },
          ].map(({ icon: Icon, title, body }) => (
            <div key={title} className="bg-background p-6 space-y-3">
              <Icon className="w-5 h-5 text-primary" strokeWidth={1.6} aria-hidden="true" />
              <h2 className="font-editorial text-xl font-semibold text-text">{title}</h2>
              <p className="text-sm text-muted leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="py-10 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <p className="text-xs font-medium tracking-[0.18em] uppercase text-muted mb-2">
            Ready
          </p>
          <h2 className="font-editorial text-3xl sm:text-4xl font-bold tracking-[-0.03em] text-text">
            Your next song is already waiting.
          </h2>
        </div>
        <a
          href="#sign-in"
          className="inline-flex items-center gap-2 text-sm font-semibold text-primary hover:text-primary-hover transition"
        >
          Sign in or create an account
          <ArrowRight className="w-4 h-4" />
        </a>
      </section>
    </div>
  );
}

export default function HomePage() {
  const { user, token } = useAuthStore();
  const [greeting, setGreeting] = useState("Good evening");

  useEffect(() => {
    setGreeting(getGreeting());
  }, []);

  if (!user) {
    return <LandingPage />;
  }

  return (
    <div className="space-y-8 pb-8 soft-enter">
      {/* Brutalist page header */}
      <header className="border-b border-border pb-6 flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <p className="text-xs font-medium text-muted">Your library</p>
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
  );
}
