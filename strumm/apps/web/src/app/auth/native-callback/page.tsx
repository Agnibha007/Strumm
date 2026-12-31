"use client";

import { useEffect, useRef, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import { apiUrl } from "web/lib/api";

/**
 * Runs in the *system browser* at the end of the Google OAuth flow.
 *
 * It mints a short-lived one-time code bound to the freshly created backend
 * session and hands it to the Android app through the `me.strumm.app://` deep
 * link. The app then redeems the code over `/auth/native-redeem`, which creates
 * its own device session — so the WebView and the browser never have to share
 * cookies.
 *
 * The query string is read from `window` (not `useSearchParams`) to keep this a
 * plain client render.
 */
export default function NativeAuthCallbackPage() {
  const { data: session, status } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [deepLink, setDeepLink] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const attempted = useRef(false);

  useEffect(() => {
    if (status === "loading" || attempted.current) return;

    if (status !== "authenticated") {
      // OAuth bounced back without a session (expired/aborted). Restart it from
      // the browser, where the state cookie now lives.
      return;
    }

    if (!(session as any)?.accessToken) {
      setError("Your Google login succeeded but the Strumm session could not be created.");
      return;
    }

    attempted.current = true;

    const run = async () => {
      try {
        const res = await fetch(apiUrl("/auth/native-code"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${(session as any).accessToken}`,
          },
        });
        const json = await res.json();
        if (!json.success || !json.data?.code) {
          setError(json.error || "Could not create login handoff code.");
          return;
        }
        const params = new URLSearchParams(window.location.search);
        const next = params.get("next") || "/";
        const link = `me.strumm.app://auth?code=${encodeURIComponent(json.data.code)}&next=${encodeURIComponent(next)}`;
        setDeepLink(link);
        window.location.href = link;
      } catch {
        setError("Could not return to the app. Please try again.");
      }
    };

    void run();
  }, [status, session]);

  const retrySignIn = async () => {
    setRetrying(true);
    try {
      await signIn("google", { callbackUrl: window.location.href });
    } catch {
      setError("Could not restart Google sign-in.");
      setRetrying(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-text p-6">
      <div className="max-w-sm w-full text-center space-y-4">
        <h1 className="font-editorial text-2xl font-semibold">
          {error ? "Almost there" : "Login successful"}
        </h1>

        {error ? (
          <>
            <p className="text-sm text-red-400">{error}</p>
            <button
              type="button"
              onClick={retrySignIn}
              disabled={retrying}
              className="inline-block px-4 py-2 rounded-lg bg-text text-background text-sm font-semibold disabled:opacity-50"
            >
              {retrying ? "Opening Google…" : "Try Google sign-in again"}
            </button>
          </>
        ) : (
          <>
            <p className="text-sm text-muted">Opening Strumm app…</p>
            {deepLink && (
              <a
                href={deepLink}
                className="inline-block px-4 py-2 rounded-lg bg-text text-background text-sm font-semibold"
              >
                Open Strumm
              </a>
            )}
          </>
        )}
      </div>
    </div>
  );
}
