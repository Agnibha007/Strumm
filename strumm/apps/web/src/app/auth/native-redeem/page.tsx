"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiUrl } from "web/lib/api";
import { safeRedirectPath } from "web/lib/routes";
import { useAuthStore } from "web/store/useAuthStore";

export default function NativeAuthRedeemPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { login } = useAuthStore();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = searchParams.get("code");
    // Never trust a redirect target handed over by the deep link.
    const next = safeRedirectPath(searchParams.get("next"));
    if (!code) {
      setError("Missing login code.");
      return;
    }

    const run = async () => {
      try {
        const res = await fetch(apiUrl("/auth/native-redeem"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
        const json = await res.json();
        if (!json.success || !json.data?.token || !json.data?.user) {
          setError(json.error || "Login could not be completed.");
          return;
        }
        login(json.data.token, json.data.user, json.data.refreshToken);
        router.replace(next);
      } catch (e) {
        setError("Login could not be completed. Please try again.");
      }
    };

    void run();
  }, [searchParams, login, router]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background text-text p-6">
      <div className="max-w-sm w-full text-center space-y-3">
        <h1 className="font-editorial text-2xl font-semibold">Signing you in…</h1>
        {error ? (
          <p className="text-sm text-red-400">{error}</p>
        ) : (
          <p className="text-sm text-muted">Completing login.</p>
        )}
      </div>
    </div>
  );
}
