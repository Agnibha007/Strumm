"use client";

import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

function isMobileDevice() {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(max-width: 768px)").matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export default function AddToHomePrompt() {
  const [showPrompt, setShowPrompt] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !isMobileDevice()) return;

    const timer = window.setTimeout(() => {
      setShowPrompt(true);
    }, 1800);

    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  const dismiss = () => {
    setShowPrompt(false);
  };

  const downloadApk = () => {
    // Open GitHub releases page in a new tab
    window.open("https://github.com/strumm/strumm/releases/tag/v1.0.2", "_blank");
    dismiss();
  };

  if (!showPrompt) return null;

  return (
    <div className="fixed left-3 right-3 bottom-40 z-[80] md:hidden">
      <div className="bg-surface-elevated/95 border border-border/80 rounded-xl shadow-2xl p-4 flex items-start gap-3 backdrop-blur-xl">
        <Download className="w-5 h-5 text-primary flex-shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-editorial font-bold text-text">Download Strumm APK</h3>
          <p className="text-[11px] text-muted leading-relaxed mt-1">
            Get the native Android app with offline playback support.
          </p>
          <div className="flex items-center gap-2 mt-3">
            <button
              type="button"
              onClick={downloadApk}
              className="px-3 py-2 rounded-lg bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] text-xs font-semibold flex items-center gap-2"
            >
              Download APK
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="px-3 py-2 rounded-lg border border-border/70 text-muted hover:text-text text-xs font-semibold"
            >
              Not now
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