"use client";

import { useEffect, useState } from "react";
import { Download, X, Smartphone } from "lucide-react";

const PROMPT_STORAGE_KEY = "strumm-apk-prompt-shown";

// URL of the released APK (GitHub Releases or B2).
// Will be updated after upload. For now use the raw GitHub URL pattern.
const APK_URL =
  "https://github.com/Agnibha007/Strumm/releases/latest/download/strumm-release-final.apk";

function isMobileDevice() {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(max-width: 768px)").matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function isAndroidDevice() {
  if (typeof window === "undefined") return false;
  return /Android/i.test(navigator.userAgent);
}

// Pop-up shown once on mobile devices telling the user an APK is available.
// "No" dismisses it permanently (stored in localStorage).
export default function ApkDownloadPrompt() {
  const [showPrompt, setShowPrompt] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // Don't show if the user has dismissed before.
    if (localStorage.getItem(PROMPT_STORAGE_KEY) === "true") return;
    // Don't show in standalone mode (already installed).
    if (isMobileDevice() && typeof window.matchMedia !== "undefined" && window.matchMedia("(display-mode: standalone)").matches) return;
    if (!isMobileDevice()) return;

    // Only Android can install APKs.
    if (!isAndroidDevice()) return;

    // Show after a short delay so the page has loaded.
    const timer = window.setTimeout(() => setShowPrompt(true), 1500);
    return () => window.clearTimeout(timer);
  }, []);

  const dismiss = () => {
    localStorage.setItem(PROMPT_STORAGE_KEY, "true");
    setShowPrompt(false);
  };

  const download = () => {
    window.location.href = APK_URL;
  };

  if (!showPrompt) return null;

  return (
    <div className="fixed left-3 right-3 bottom-40 z-[80] md:hidden">
      <div className="bg-surface-elevated/95 border border-border/80 rounded-xl shadow-2xl p-4 flex items-start gap-3 backdrop-blur-xl">
        <Smartphone className="w-5 h-5 text-primary flex-shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-editorial font-bold text-text">Download the Strumm APK</h3>
          <p className="text-[11px] text-muted leading-relaxed mt-1">
            Install the app for native performance and background music playback (works even when the screen is locked).
          </p>
          <div className="flex items-center gap-2 mt-3">
            <button
              type="button"
              onClick={download}
              className="px-3 py-2 rounded-lg bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] text-xs font-semibold flex items-center gap-2"
            >
              <Download className="w-3.5 h-3.5" />
              Download APK
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="px-3 py-2 rounded-lg border border-border/70 text-muted hover:text-text text-xs font-semibold"
            >
              No thanks
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={dismiss}
          className="p-1 rounded-md text-muted hover:text-text hover:bg-white/5"
          title="Dismiss"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
