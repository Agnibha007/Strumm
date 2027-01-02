"use client";

import { useEffect, useState } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import { signIn } from "next-auth/react";
import { Mail, ShieldAlert, ArrowRight, Chrome, Send, Lock, User, AtSign, Eye, EyeOff, RotateCcw } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText, cleanUsername } from "web/lib/api";
import { consumeSessionExpiredNotice } from "web/lib/session-expiry";
import { loginUrlFor, safeRedirectPath } from "web/lib/routes";
import { isNativeApp } from "web/lib/nativeApp";
import BrandLogo from "web/components/BrandLogo";

type AuthMode = "login" | "signup" | "otp";

export default function AuthSystem() {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaImage, setCaptchaImage] = useState("");
  const [captchaAnswer, setCaptchaAnswer] = useState("");
  const [captchaLoading, setCaptchaLoading] = useState(false);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // True while Google sign-in is happening in the system browser (native app).
  const [browserSignIn, setBrowserSignIn] = useState(false);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [forgotPasswordMode, setForgotPasswordMode] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotStep, setForgotStep] = useState<"email" | "otp" | "password">("email");
  const [forgotOtp, setForgotOtp] = useState("");
  const [forgotResetToken, setForgotResetToken] = useState<string | null>(null);
  const [forgotPassword, setForgotPassword] = useState("");
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState("");
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  
  const { login } = useAuthStore();

  // Show a one-time notice when the user lands on login because their session
  // expired while they were away (see web/lib/auth-client).
  const [sessionExpired, setSessionExpired] = useState(false);
  useEffect(() => {
    setSessionExpired(consumeSessionExpiredNotice());
  }, []);

  const loadCaptcha = async () => {
    setCaptchaLoading(true);
    setCaptchaAnswer("");
    try {
      const response = await authFetch(apiUrl("/auth/captcha"));
      const json = await response.json();
      if (json.success && json.data?.token && json.data?.image) {
        setCaptchaToken(json.data.token);
        setCaptchaImage(json.data.image);
      } else {
        setCaptchaToken("");
        setCaptchaImage("");
      }
    } catch {
      setCaptchaToken("");
      setCaptchaImage("");
    } finally {
      setCaptchaLoading(false);
    }
  };

  useEffect(() => {
    if (mode === "signup") {
      void loadCaptcha();
    }
  }, [mode]);

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim()) {
      setForgotMessage("Please enter your email address.");
      return;
    }

    setLoading(true);
    setForgotMessage(null);
    try {
      const cleanedEmail = cleanText(forgotEmail, 254).toLowerCase();
      const response = await authFetch(apiUrl("/auth/forgot-password"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanedEmail }),
      });
      const json = await response.json();
      if (json.success) {
        setForgotStep("otp");
        setForgotMessage(json.data?.dev_otp
          ? `A verification code was generated. Development code: ${json.data.dev_otp}`
          : "If an account exists with this email, a verification code has been sent.");
      } else {
        setForgotMessage(json.error || "Failed to send verification code.");
      }
    } catch {
      setForgotMessage("Cannot connect to Strumm API. Verify server connection.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyForgotOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(forgotOtp.trim())) {
      setForgotMessage("Enter the 6-digit code from your email.");
      return;
    }

    setLoading(true);
    setForgotMessage(null);
    try {
      const response = await authFetch(apiUrl("/auth/verify-reset-otp"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanText(forgotEmail, 254).toLowerCase(),
          otp: forgotOtp.trim(),
        }),
      });
      const json = await response.json();
      if (json.success && json.data?.reset_token) {
        setForgotResetToken(json.data.reset_token);
        setForgotStep("password");
        setForgotMessage("Email verified. Choose your new password.");
      } else {
        setForgotMessage(json.error || "Invalid or expired verification code.");
      }
    } catch {
      setForgotMessage("Cannot connect to Strumm API. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleSetForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (forgotPassword !== forgotConfirmPassword) {
      setForgotMessage("Passwords do not match.");
      return;
    }
    if (forgotPassword.length < 8 || !/[A-Z]/.test(forgotPassword) ||
        !/[a-z]/.test(forgotPassword) || !/[0-9]/.test(forgotPassword)) {
      setForgotMessage("Use at least 8 characters with uppercase, lowercase and a number.");
      return;
    }
    if (!forgotResetToken) {
      setForgotStep("email");
      setForgotMessage("Your verification expired. Request a new code.");
      return;
    }

    setLoading(true);
    setForgotMessage(null);
    try {
      const response = await authFetch(apiUrl("/auth/reset-password"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanText(forgotEmail, 254).toLowerCase(),
          token: forgotResetToken,
          new_password: forgotPassword,
        }),
      });
      const json = await response.json();
      if (json.success) {
        setForgotMessage("Password changed successfully. You can now log in.");
        setForgotStep("email");
        setForgotOtp("");
        setForgotResetToken(null);
        setForgotPassword("");
        setForgotConfirmPassword("");
        setTimeout(() => {
          setForgotPasswordMode(false);
          setForgotEmail("");
          setForgotMessage(null);
        }, 3500);
      } else {
        setForgotMessage(json.error || "Failed to change password.");
      }
    } catch {
      setForgotMessage("Cannot connect to Strumm API. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setError("Please enter both email and password.");
      return;
    }
    
    setLoading(true);
    setError(null);
    setDevOtpHint(null);
    
    try {
      const cleanedEmail = cleanText(email, 254).toLowerCase();
      const response = await authFetch(apiUrl("/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanedEmail, password }),
      });
      
      const json = await response.json();
      if (json.success && json.data) {
        login(json.data.token, json.data.user, json.data.refreshToken);
      } else {
        setError(json.error || "Invalid email or password.");
      }
    } catch (err) {
      setError("Cannot connect to Strumm Auth API. Please verify the backend is running.");
    } finally {
      setLoading(false);
    }
  };

  const handleSendSignupOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !username.trim() || !displayName.trim() || !password.trim()) {
      setError("All fields are required for sign-up.");
      return;
    }

    if (password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }

    if (!captchaToken || !captchaAnswer.trim()) {
      setError("Please complete the verification challenge.");
      return;
    }
    
    setLoading(true);
    setError(null);
    setDevOtpHint(null);
    
    try {
      const cleanedEmail = cleanText(email, 254).toLowerCase();
      const cleanedUsername = cleanUsername(username);
      const cleanedDisplayName = cleanText(displayName, 120);
      const response = await authFetch(apiUrl("/auth/signup"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: cleanedEmail,
          username: cleanedUsername,
          displayName: cleanedDisplayName,
          password: password,
          captchaToken,
          captchaAnswer: captchaAnswer.trim(),
        }),
      });
      
      const json = await response.json();
      if (json.success) {
        setMode("otp");
        if (json.data.dev_otp) {
          setDevOtpHint(json.data.dev_otp);
        }
      } else {
        setError(json.error || "Failed to generate signup code.");
        void loadCaptcha();
      }
    } catch (err) {
      setError("Cannot connect to Strumm API. Verify server connection.");
      void loadCaptcha();
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otp.trim()) return;
    
    setLoading(true);
    setError(null);
    
    try {
      const response = await authFetch(apiUrl("/auth/verify"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanText(email, 254).toLowerCase(), otp: cleanText(otp, 6) }),
      });
      
      const json = await response.json();
      if (json.success && json.data) {
        login(json.data.token, json.data.user, json.data.refreshToken);
      } else {
        setError(json.error || "Invalid validation code.");
      }
    } catch (err) {
      setError("Verification failed. Check network link.");
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    if (loading) return; // prevent double-submit while a redirect is in flight
    setLoading(true);
    setError(null);
    try {
      // Preserve the redirect target (set by AuthWrapper when an unauthenticated
      // user hits a protected route) so OAuth returns them where they were headed.
      // Validate it here as well as in AuthWrapper: the callback URL is handed to
      // a third party (Google), so it must never carry an off-site destination.
      const redirect = new URLSearchParams(window.location.search).get("redirect");
      const target = safeRedirectPath(redirect);

      if (isNativeApp()) {
        // Inside the app we never run OAuth in the WebView: NextAuth would set
        // its state/PKCE cookies on the WebView while Google hands the callback
        // to the browser, and the mismatch aborts the login (error=OAuthCallback).
        // Instead the whole flow runs in the system browser — which also has the
        // user's saved Google session — and returns via a one-time code.
        setBrowserSignIn(true);
        const { Browser } = await import("@capacitor/browser");
        await Browser.open({
          url: `${window.location.origin}/auth/native-start?next=${encodeURIComponent(target)}`,
        });
        return;
      }

      await signIn("google", {
        callbackUrl: target === "/" ? "/" : loginUrlFor(target),
      });
    } catch (err) {
      setError("Google OAuth connection error.");
    } finally {
      // If the redirect to Google never happened (OAuth config error), unblock
      // the form. On a successful redirect the component unmounts instead.
      setLoading(false);
    }
  };

  return (
    <div className="bg-background border border-border-strong p-6 sm:p-7 max-w-md w-full relative">
      <div className="absolute top-0 left-0 w-full h-1 bg-primary" />

      {sessionExpired && (
        <div className="mb-5 flex items-center gap-2 text-xs text-primary bg-primary/5 border border-primary/20 p-3 rounded-lg">
          <ShieldAlert className="w-4 h-4 flex-shrink-0" />
          <span>Your session expired while you were away. Please sign in again.</span>
        </div>
      )}
      
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="md" priority />
        <p className="text-[10px] tracking-wider uppercase text-primary font-semibold leading-none">
          Where your music lives.
        </p>
      </div>

      <AnimatePresence mode="wait">
        {mode === "login" && (
          <motion.div
            key="login"
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 10 }}
            transition={{ duration: 0.2 }}
            className="space-y-5"
          >
            <div className="text-center mb-4">
              <h1 className="font-editorial text-xl text-text leading-tight font-bold">Welcome Back.</h1>
              <p className="text-[11px] text-muted mt-1 leading-snug">Return to your music universe.</p>
            </div>

            {!forgotPasswordMode ? (
              <form onSubmit={handlePasswordLogin} className="space-y-4">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-3.5 w-4 h-4 text-muted" />
                    <input
                      type="email"
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-3.5 w-4 h-4 text-muted" />
                    <input
                      type={showPassword ? "text" : "password"}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      className="w-full bg-background border border-border rounded-lg pl-10 pr-10 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      title={showPassword ? "Hide password" : "Show password"}
                      className="absolute right-3 top-3 text-muted hover:text-text transition focus:outline-none"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setForgotPasswordMode(true)}
                  className="text-right text-[10px] text-primary hover:underline font-semibold cursor-pointer transition"
                >
                  Forgot password?
                </button>

                {error && (
                  <div className="flex items-center gap-2 text-xs text-primary bg-primary/5 border border-primary/20 p-3 rounded-lg">
                    <ShieldAlert className="w-4 h-4 flex-shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 bg-text text-background hover:bg-white font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50"
                >
                  {loading ? "Entering..." : "Enter Strumm"}
                  <ArrowRight className="w-4 h-4 text-background" />
                </button>

                <div className="relative my-4 flex items-center justify-center">
                  <div className="absolute inset-0 border-t border-border/40" />
                  <span className="relative px-3 bg-surface text-[9px] text-muted tracking-widest uppercase">
                    Or Connect With
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={loading}
                  className="w-full py-2.5 bg-surface-elevated hover:bg-surface border border-border/80 text-text text-xs rounded-lg flex items-center justify-center gap-2 cursor-pointer transition"
                >
                  <Chrome className="w-3.5 h-3.5 text-accent" />
                  {browserSignIn ? "Opening your browser…" : "Sign in with Google"}
                </button>

                {browserSignIn && (
                  <p className="text-[11px] text-muted text-center leading-relaxed">
                    Finish signing in on the Google page in your browser — you’ll come
                    straight back here when you’re done.
                  </p>
                )}
              </form>
            ) : (
              <div className="space-y-3">
                <div className="text-center">
                  <h4 className="font-editorial text-lg text-text font-semibold">
                    {forgotStep === "email" ? "Recover your account" : forgotStep === "otp" ? "Verify your email" : "Choose a new password"}
                  </h4>
                  <p className="text-[11px] text-muted mt-1">
                    {forgotStep === "email" ? "We’ll send a one-time code to your account email." : forgotStep === "otp" ? `Enter the 6-digit code sent to ${forgotEmail}.` : "Your code is verified. Set a new password below."}
                  </p>
                </div>

                {forgotStep === "email" && (
                  <form onSubmit={handleForgotPassword} className="space-y-3">
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">Email Address</label>
                      <div className="relative">
                        <Mail className="absolute left-3.5 top-3 w-4 h-4 text-muted" />
                        <input type="email" placeholder="you@example.com" value={forgotEmail} onChange={(e) => setForgotEmail(e.target.value)} required className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2 text-sm text-text focus:outline-none focus:border-primary/50 transition" />
                      </div>
                    </div>
                    <button type="submit" disabled={loading} className="w-full py-2 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50">
                      {loading ? "Sending code..." : "Send verification code"} <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>
                )}

                {forgotStep === "otp" && (
                  <form onSubmit={handleVerifyForgotOtp} className="space-y-3">
                    <input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" placeholder="6-digit code" value={forgotOtp} onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, "").slice(0, 6))} required className="w-full bg-background border border-border rounded-lg px-4 py-3 text-center text-xl tracking-[0.5em] font-mono text-text focus:outline-none focus:border-primary/50 transition" />
                    <button type="submit" disabled={loading || forgotOtp.length !== 6} className="w-full py-2 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50">
                      {loading ? "Verifying..." : "Verify code"} <ArrowRight className="w-4 h-4" />
                    </button>
                    <button type="button" onClick={() => { setForgotStep("email"); setForgotOtp(""); setForgotMessage(null); }} className="w-full py-2 text-xs text-muted hover:text-text cursor-pointer transition">Change email or request another code</button>
                  </form>
                )}

                {forgotStep === "password" && (
                  <form onSubmit={handleSetForgotPassword} className="space-y-3">
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">New Password</label>
                      <input type="password" autoComplete="new-password" value={forgotPassword} onChange={(e) => setForgotPassword(e.target.value)} required minLength={8} placeholder="At least 8 characters" className="w-full bg-background border border-border rounded-lg px-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">Confirm New Password</label>
                      <input type="password" autoComplete="new-password" value={forgotConfirmPassword} onChange={(e) => setForgotConfirmPassword(e.target.value)} required minLength={8} placeholder="Enter it again" className="w-full bg-background border border-border rounded-lg px-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" />
                    </div>
                    <p className="text-[10px] text-muted">Use 8+ characters, including uppercase, lowercase and a number.</p>
                    <button type="submit" disabled={loading} className="w-full py-2 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50">
                      {loading ? "Changing password..." : "Set new password"} <ArrowRight className="w-4 h-4" />
                    </button>
                  </form>
                )}

                {forgotMessage && (
                  <div className={`flex items-center gap-2 text-xs p-2.5 rounded-lg ${
                    /sent|verified|successfully|development code/i.test(forgotMessage) ? "text-emerald-500 bg-emerald-500/10 border border-emerald-500/20" : "text-primary bg-primary/5 border border-primary/20"
                  }`}>
                    <RotateCcw className="w-4 h-4 flex-shrink-0" />
                    <span>{forgotMessage}</span>
                  </div>
                )}

                <button type="button" onClick={() => { setForgotPasswordMode(false); setForgotStep("email"); setForgotOtp(""); setForgotResetToken(null); setForgotPassword(""); setForgotConfirmPassword(""); setForgotMessage(null); }} className="w-full py-2 text-xs text-muted hover:text-text cursor-pointer transition text-center">
                  Back to login
                </button>
              </div>
            )}

            <div className="text-center pt-2">
              <span className="text-xs text-muted">
                New to Strumm?{" "}
                <button
                  onClick={() => {
                    setMode("signup");
                    setError(null);
                    setPassword("");
                  }}
                  className="text-primary hover:underline font-semibold cursor-pointer"
                >
                  Create your space
                </button>
              </span>
            </div>
          </motion.div>
        )}

        {mode === "signup" && (
          <motion.div
            key="signup"
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 10 }}
            transition={{ duration: 0.2 }}
            className="space-y-5"
          >
            <div className="text-center mb-4">
              <h1 className="font-editorial text-xl text-text leading-tight font-bold">Create your space.</h1>
              <p className="text-[11px] text-muted mt-1 leading-snug">Register your music passport to start listening.</p>
            </div>

            <form onSubmit={handleSendSignupOtp} className="space-y-3.5">
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">
                  Display Name
                </label>
                <div className="relative">
                  <User className="absolute left-3.5 top-3 w-4 h-4 text-muted" />
                  <input
                    type="text"
                    placeholder="e.g. Robin Curation"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    required
                    className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2 text-sm text-text focus:outline-none focus:border-primary/50 transition"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">
                  Choose Username
                </label>
                <div className="relative">
                  <AtSign className="absolute left-3.5 top-3 w-4 h-4 text-muted" />
                  <input
                    type="text"
                    placeholder="robin_curator"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                    className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2 text-sm text-text focus:outline-none focus:border-primary/50 transition lowercase"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-3 w-4 h-4 text-muted" />
                  <input
                    type="email"
                    placeholder="robin@strumm.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2 text-sm text-text focus:outline-none focus:border-primary/50 transition"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1 font-semibold">
                  Password
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-3 w-4 h-4 text-muted" />
                  <input
                    type={showPassword ? "text" : "password"}
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    className="w-full bg-background border border-border rounded-lg pl-10 pr-10 py-2 text-sm text-text focus:outline-none focus:border-primary/50 transition"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    title={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-3 top-2 text-muted hover:text-text transition focus:outline-none"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Human verification (CAPTCHA) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label htmlFor="signup-captcha-input" className="block text-[10px] uppercase tracking-wider text-muted font-semibold">
                    Verification
                  </label>
                  <button
                    type="button"
                    onClick={() => void loadCaptcha()}
                    disabled={captchaLoading}
                    aria-label="Refresh verification image"
                    className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-text transition cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className={`w-3 h-3 ${captchaLoading ? "animate-spin" : ""}`} />
                    New code
                  </button>
                </div>
                <div className="flex items-stretch gap-2">
                  <div className="w-[200px] h-[60px] flex-shrink-0 border border-border bg-surface flex items-center justify-center overflow-hidden">
                    {captchaImage ? (
                      <img
                        src={captchaImage}
                        alt="Verification characters"
                        width={200}
                        height={60}
                        className="w-full h-full object-contain select-none"
                      />
                    ) : (
                      <span className="text-[11px] text-muted font-mono">
                        {captchaLoading ? "Loading..." : "Unavailable"}
                      </span>
                    )}
                  </div>
                  <input
                    id="signup-captcha-input"
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={8}
                    placeholder="Enter code"
                    value={captchaAnswer}
                    onChange={(e) => setCaptchaAnswer(e.target.value.toUpperCase())}
                    required
                    className="flex-1 min-w-0 bg-background border border-border px-3 py-2 text-sm font-mono tracking-widest uppercase text-text focus:outline-none focus:border-border-strong transition"
                  />
                </div>
              </div>

              {error && (
                <div className="flex items-center gap-2 text-xs text-primary bg-primary/5 border border-primary/20 p-2.5 rounded-lg">
                  <ShieldAlert className="w-4 h-4 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50"
              >
                {loading ? "Preparing your space..." : "Start your journey"}
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <div className="text-center pt-2">
              <span className="text-xs text-muted">
                Already registered?{" "}
                <button
                  onClick={() => {
                    setMode("login");
                    setError(null);
                    setPassword("");
                  }}
                  className="text-primary hover:underline font-semibold cursor-pointer"
                >
                  Log in
                </button>
              </span>
            </div>
          </motion.div>
        )}

        {mode === "otp" && (
          <motion.div
            key="otp"
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 10 }}
            transition={{ duration: 0.2 }}
            className="space-y-5"
          >
            <div className="text-center mb-4">
              <h1 className="font-editorial text-xl text-text leading-tight font-bold">Input Passcode</h1>
              <p className="text-[11px] text-muted mt-1 leading-snug">
                Enter the 6-digit code sent to <strong className="text-text">{email}</strong>.
              </p>
            </div>

            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold">
                  Verification Code
                </label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-3.5 w-4 h-4 text-muted" />
                  <input
                    type="text"
                    placeholder="6-digit code"
                    value={otp}
                    onChange={(e) => setOtp(e.target.value)}
                    required
                    maxLength={6}
                    className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition tracking-widest text-center font-bold font-mono"
                  />
                </div>
                
                {devOtpHint && (
                  <div className="mt-3 text-center p-2 bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 text-xs rounded font-mono">
                    Development OTP: <strong className="text-sm tracking-widest">{devOtpHint}</strong>
                  </div>
                )}
              </div>

              {error && (
                <div className="flex items-center gap-2 text-xs text-primary bg-primary/5 border border-primary/20 p-3 rounded-lg">
                  <ShieldAlert className="w-4 h-4 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50"
              >
                {loading ? "Verifying..." : "Verify and Access"}
                <Send className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode(username ? "signup" : "login");
                  setError(null);
                }}
                className="w-full py-2 text-xs text-muted hover:text-text cursor-pointer transition text-center"
              >
                Back to credentials entry
              </button>
            </form>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
