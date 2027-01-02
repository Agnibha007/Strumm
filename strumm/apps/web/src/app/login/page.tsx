"use client";

import dynamic from "next/dynamic";
import { useThemeStore } from "web/store/useThemeStore";

const AuthSystem = dynamic(() => import("web/components/AuthSystem"), {
  loading: () => (
    <div className="w-full max-w-sm mx-auto p-8 bg-background border border-border animate-pulse">
      <div className="h-7 w-28 bg-surface mb-4" />
      <div className="h-4 w-48 bg-surface mb-8" />
      <div className="space-y-3">
        <div className="h-10 bg-surface" />
        <div className="h-10 bg-surface" />
        <div className="h-10 bg-surface" />
      </div>
    </div>
  ),
  ssr: false,
});

export default function LoginPage() {
  const { customImage } = useThemeStore();

  return (
    <div
      className="min-h-screen bg-background text-text flex flex-col justify-between relative"
      style={
        customImage
          ? { backgroundImage: `url(${customImage})`, backgroundSize: "cover", backgroundPosition: "center" }
          : undefined
      }
    >
      {customImage && <div className="fixed inset-0 bg-background/90 pointer-events-none z-0" />}

      <header className="relative z-10 h-14 px-6 border-b border-border flex items-center justify-between">
        <span className="font-editorial text-2xl font-bold tracking-[-0.04em] text-text">
          strumm
        </span>
        <p className="text-xs text-muted">Where your music lives.</p>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-sm">
          <h1 className="sr-only">Sign in to Strumm</h1>
          <AuthSystem />
        </div>
      </main>

      <footer className="relative z-10 px-6 py-4 border-t border-border flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>Free music &amp; podcasts · No Strumm-inserted ads</span>
        <span>Playback providers may show ads</span>
      </footer>
    </div>
  );
}
