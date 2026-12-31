"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { isNativeApp } from "web/lib/nativeApp";

const APK_URL = "https://github.com/Agnibha007/Strumm/releases";

// Always-visible download button in the home page top section, mobile only.
// Unlike ApkDownloadPrompt this never disappears — it is the permanent way in
// for users who dismissed the popup. Android only: an APK cannot install on
// iOS, so showing it there would be a dead button.
//
// The Android check runs after mount (not during render) so the server HTML
// and the first client render match — no hydration mismatch.
export default function ApkDownloadButton() {
  const [isAndroid, setIsAndroid] = useState(false);

  useEffect(() => {
    setIsAndroid(/Android/i.test(navigator.userAgent) && !isNativeApp());
  }, []);

  if (!isAndroid) return null;

  return (
    <a
      href={APK_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] text-xs font-semibold transition md:hidden"
      aria-label="Download Strumm Android app"
      title="Download the Android app"
    >
      <Download className="w-3.5 h-3.5" />
      Get the app
    </a>
  );
}
