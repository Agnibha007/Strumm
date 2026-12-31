"use client";

import { useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { safeRedirectPath } from "web/lib/routes";

/**
 * Entry point opened in the *system browser* by the Android app.
 *
 * The OAuth dance has to start and finish in one cookie jar. If the sign-in
 * request is made from the WebView, NextAuth stores the `state`/PKCE cookies
 * there — but Google redirects back to the browser, which has no matching
 * cookie, and NextAuth aborts with `error=OAuthCallback`. So the app hands the
 * whole flow to the browser: this page immediately kicks off Google sign-in
 * from the browser context, and `/auth/native-callback` later hands the session
 * back to the app through a one-time code + deep link.
 *
 * We read the query string from `window` instead of `useSearchParams()` so the
 * page stays a plain client render with no Suspense/static-generation caveats.
 */
export default function NativeAuthStartPage() {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const params = new URLSearchParams(window.location.search);
    const next = safeRedirectPath(params.get("next"));
    const callbackUrl = `${window.location.origin}/auth/native-callback?next=${encodeURIComponent(next)}`;

    void (async () => {
      try {
        await signIn("google", { callbackUrl });
        // signIn() resolves after issuing the redirect. If we are still here,
        // the redirect never happened (OAuth misconfiguration).
        setError("Could not start Google sign-in. Please go back and try again.");
      } catch {
        setError("Could not start Google sign-in. Please go back and try again.");
      }
    })();
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-text p-6">
      <div className="max-w-sm w-full text-center space-y-3">
        <h1 className="font-editorial text-2xl font-semibold">Signing you in…</h1>
        {error ? (
          <p className="text-sm text-red-400">{error}</p>
        ) : (
          <p className="text-sm text-muted">Opening Google in your browser.</p>
        )}
      </div>
    </div>
  );
}
