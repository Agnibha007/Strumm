"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { apiUrl } from "web/lib/api";

export default function NativeAuthCallbackPage() {
  const { data: session, status } = useSession();
  const searchParams = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [deepLink, setDeepLink] = useState<string | null>(null);

  useEffect(() => {
    if (status === "loading") return;
    if (status !== "authenticated" || !(session as any)?.accessToken) {
      setError("Login did not complete. Please try again.");
      return;
    }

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
        const next = searchParams.get("next") || "/";
        const link = `me.strumm.app://auth?code=${encodeURIComponent(json.data.code)}&next=${encodeURIComponent(next)}`;
        setDeepLink(link);
        window.location.href = link;
      } catch (e) {
        setError("Could not return to the app. Please try again.");
      }
    };

    void run();
  }, [status, session, searchParams]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-text p-6">
      <div className="max-w-sm w-full text-center space-y-4">
        <h1 className="font-editorial text-2xl font-semibold">Login successful</h1>
        {error ? (
          <p className="text-sm text-red-400">{error}</p>
        ) : (
          <>
            <p className="text-sm text-muted">Opening Strumm app…</p>
            {deepLink && (
              <a
                href={deepLink}
                className="inline-block px-4 py-2 rounded-lg bg-primary text-[var(--text-on-primary)] text-sm font-semibold"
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
