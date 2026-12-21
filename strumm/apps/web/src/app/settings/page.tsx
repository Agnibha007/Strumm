"use client";

import { useState, useEffect } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import { usePlayerStore } from "web/store/usePlayerStore";
import { useNotificationStore } from "web/store/useNotificationStore";
import ThemeSwitcher from "web/components/ThemeSwitcher";
import {
  User, Image, Save, AlertCircle, CheckCircle2, Upload, Gauge, WifiLow, Zap,
  Shield, Key, Download, Trash2, Monitor, Smartphone, Eye, EyeOff,
  AlertTriangle, RefreshCw, Mail, LogOut
} from "lucide-react";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText } from "web/lib/api";
import { uploadAvatar } from "web/lib/media-api";

const QUALITY_OPTIONS = [
  { id: "data-saver", label: "Data Saver", detail: "Lower video quality and lighter media preload.", icon: WifiLow },
  { id: "balanced", label: "Balanced", detail: "Default quality for everyday listening.", icon: Gauge },
  { id: "high", label: "High", detail: "Prefer higher YouTube video quality when available.", icon: Zap },
] as const;

interface Session {
  _id: string;
  device: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export default function SettingsPage() {
  const { user, token, setUser, logout } = useAuthStore();
  const { audioQuality, setAudioQuality } = usePlayerStore();
  const { show: showToast } = useNotificationStore();

  // Profile state
  const [displayName, setDisplayName] = useState(user?.displayName || "");
  const [username, setUsername] = useState(user?.username || "");
  const [avatar, setAvatar] = useState(user?.avatar || "");
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Discovery Mix visibility toggle state
  const [showDiscoveryMix, setShowDiscoveryMix] = useState(user?.settings?.showDiscoveryMix !== false);
  const [discoveryToggleLoading, setDiscoveryToggleLoading] = useState(false);
  const [discoveryToggleError, setDiscoveryToggleError] = useState<string | null>(null);

  // Email change state
  const [newEmail, setNewEmail] = useState(user?.email || "");
  const [emailPassword, setEmailPassword] = useState("");
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);

  // Sessions state
  const [sessions, setSessions] = useState<Session[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokeAllLoading, setRevokeAllLoading] = useState(false);
  const [revokeAllSuccess, setRevokeAllSuccess] = useState<string | null>(null);

  // Danger zone state
  const [confirmDelete, setConfirmDelete] = useState("");

  const handleChangeEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.includes("@")) {
      setEmailError("Please enter a valid email address.");
      return;
    }
    if (newEmail === user?.email) {
      setEmailError("New email is the same as your current email.");
      return;
    }
    setEmailLoading(true);
    setEmailError(null);
    setEmailSuccess(null);
    try {
      const response = await authFetch(apiUrl("/auth/change-email"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ password: emailPassword, newEmail }),
      });
      const json = await response.json();
      if (json.success) {
        setUser({ ...user!, email: newEmail });
        setEmailSuccess("Email address changed successfully.");
        showToast(`Email changed to ${newEmail}`, "success");
        setEmailPassword("");
      } else {
        setEmailError(json.error || "Failed to change email.");
      }
    } catch {
      setEmailError("Unable to connect to backend server.");
    } finally {
      setEmailLoading(false);
    }
  };
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Export state
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Active tab
  const [activeSection, setActiveSection] = useState<string>("profile");

  // Sync local profile form fields when user hydrates/updates
  useEffect(() => {
    if (!user) return;
    setDisplayName((prev) => prev || user.displayName || "");
    setUsername((prev) => prev || user.username || "");
    setAvatar((prev) => prev || user.avatar || "");
    setNewEmail((prev) => prev || user.email || "");
    setShowDiscoveryMix(user.settings?.showDiscoveryMix !== false);
  }, [user]);

  // Fetch sessions on mount
  useEffect(() => {
    if (!user) return;
    const fetchSessions = async () => {
      setSessionsLoading(true);
      try {
        const res = await authFetch(apiUrl("/auth/sessions"), {
          headers: { Authorization: `Bearer ${token}` },
        });
        const json = await res.json();
        if (json.success && json.data) {
          setSessions(json.data.sessions || []);
        }
      } catch {
        setSessionsError("Failed to load sessions.");
      } finally {
        setSessionsLoading(false);
      }
    };
    fetchSessions();
  }, [token]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setError("File size must be less than 2MB.");
      setPendingAvatarFile(null);
      return;
    }
    // Store the file for upload on save; use a local object URL just for preview.
    setPendingAvatarFile(file);
    const preview = URL.createObjectURL(file);
    setAvatar(preview);
    setError(null);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const body: Record<string, string> = {
        displayName: cleanText(displayName, 120),
        username: cleanText(username, 50).trim().toLowerCase(),
      };

      // If the user picked a new avatar file, upload it directly to B2 and
      // repoint the profile's avatarMediaId. Fall back to legacy base64 only
      // if B2 is unavailable (e.g. migration in progress / storage disabled).
      if (pendingAvatarFile) {
        try {
          const { mediaId } = await uploadAvatar(pendingAvatarFile);
          body.avatarMediaId = mediaId;
        } catch (uploadErr) {
          const reader = new FileReader();
          const base64 = await new Promise<string>((resolve) => {
            reader.onloadend = () =>
              resolve(typeof reader.result === "string" ? reader.result : "");
            reader.readAsDataURL(pendingAvatarFile);
          });
          if (!base64.startsWith("data:image/")) {
            throw uploadErr;
          }
          body.avatar = base64;
        }
        setPendingAvatarFile(null);
      } else if (avatar.startsWith("data:image/") || avatar.startsWith("http")) {
        // Legacy avatar: a freshly pasted data-URI or external URL — send as-is.
        // B2 signed URLs (current avatar without an edit) are ignored so the
        // existing avatarMediaId is preserved.
        if (avatar.startsWith("data:image/") || !avatar.includes("X-Amz-Signature")) {
          body.avatar = avatar;
        }
      }

      const response = await authFetch(apiUrl("/profile"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (json.success && json.data) {
        setUser(json.data);
        setAvatar(json.data.avatar || "");
        setSuccess("Profile settings updated successfully.");
      } else {
        setError(json.error || "Failed to update profile.");
      }
    } catch {
      setError("Unable to connect to backend server.");
    } finally {
      setLoading(false);
    }
  };

  const handleToggleDiscoveryMix = async () => {
    const next = !showDiscoveryMix;
    setDiscoveryToggleLoading(true);
    setDiscoveryToggleError(null);
    try {
      const response = await authFetch(apiUrl("/profile"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ settings: { showDiscoveryMix: next } }),
      });
      const json = await response.json();
      if (json.success && json.data) {
        setShowDiscoveryMix(next);
        setUser(json.data);
      } else {
        setDiscoveryToggleError(json.error || "Failed to update setting.");
      }
    } catch {
      setDiscoveryToggleError("Unable to connect to backend server.");
    } finally {
      setDiscoveryToggleLoading(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setPwError("New passwords do not match.");
      return;
    }
    if (newPassword.length < 8) {
      setPwError("Password must be at least 8 characters long.");
      return;
    }
    setPwLoading(true);
    setPwError(null);
    setPwSuccess(null);
    try {
      const response = await authFetch(apiUrl("/auth/change-password"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const json = await response.json();
      if (json.success) {
        setPwSuccess("Password changed successfully.");
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
      } else {
        setPwError(json.error || "Failed to change password.");
      }
    } catch {
      setPwError("Unable to connect to backend server.");
    } finally {
      setPwLoading(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    const session = sessions.find((s) => s._id === sessionId);
    const deviceLabel = session?.device
      ? session.device.substring(0, 60)
      : "this device";
    const confirmed = window.confirm(
      `Sign out from "${deviceLabel}"? The session will be revoked immediately.`
    );
    if (!confirmed) return;

    try {
      const response = await authFetch(apiUrl(`/auth/sessions/${sessionId}`), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await response.json();
      if (json.success) {
        setSessions((prev) => prev.filter((s) => s._id !== sessionId));
      }
    } catch {
      setSessionsError("Failed to revoke session.");
    }
  };

  const handleRevokeAllSessions = async () => {
    const otherCount = sessions.length;
    if (otherCount === 0) {
      setRevokeAllSuccess("No other active sessions to revoke.");
      return;
    }
    const confirmed = window.confirm(
      `This will sign out ${otherCount} other device(s). Your current session will remain active. Continue?`
    );
    if (!confirmed) return;

    setRevokeAllLoading(true);
    setRevokeAllSuccess(null);
    setSessionsError(null);
    try {
      const response = await authFetch(apiUrl("/auth/sessions"), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await response.json();
      if (json.success && json.data) {
        setRevokeAllSuccess(json.data.message || "Other sessions revoked.");
      } else {
        setSessionsError(json.error || "Failed to revoke sessions.");
      }
    } catch {
      setSessionsError("Unable to connect to backend server.");
    }

    // Always refresh the sessions list after the operation
    try {
      const res = await authFetch(apiUrl("/auth/sessions"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const sessionsJson = await res.json();
      if (sessionsJson.success && sessionsJson.data) {
        setSessions(sessionsJson.data.sessions || []);
      }
    } catch {
      // Silently fail on the refresh — the delete already succeeded
    } finally {
      setRevokeAllLoading(false);
    }
  };

  const convertToCSV = (data: any): string => {
    const lines: string[] = [];

    // Helper to escape CSV values
    const escapeCSV = (val: any) => {
      if (val === null || val === undefined) return '""';
      const str = String(val);
      if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return `"${str}"`;
    };

    // 1. Profile Section
    lines.push("=== USER PROFILE ===");
    lines.push("ID,Username,Display Name,Email,Created At,Bio");
    const p = data.profile || {};
    lines.push([
      escapeCSV(p.id || p.userId),
      escapeCSV(p.username),
      escapeCSV(p.displayName),
      escapeCSV(p.email),
      escapeCSV(p.createdAt),
      escapeCSV(p.bio || "")
    ].join(","));
    lines.push("");

    // 2. Playlists Section
    lines.push("=== PLAYLISTS ===");
    lines.push("Playlist ID,Playlist Name,Visibility,Song Title,Song Artist,Song Video ID,Song Duration (s)");
    const playlists = data.playlists || [];
    if (playlists.length === 0) {
      lines.push("No playlists found.");
    } else {
      playlists.forEach((pl: any) => {
        const plSongs = pl.songs || [];
        if (plSongs.length === 0) {
          lines.push([
            escapeCSV(pl.id),
            escapeCSV(pl.name),
            escapeCSV(pl.visibility),
            escapeCSV(""),
            escapeCSV(""),
            escapeCSV(""),
            escapeCSV("")
          ].join(","));
        } else {
          plSongs.forEach((song: any) => {
            lines.push([
              escapeCSV(pl.id),
              escapeCSV(pl.name),
              escapeCSV(pl.visibility),
              escapeCSV(song.title),
              escapeCSV(song.artist),
              escapeCSV(song.videoId),
              escapeCSV(song.duration)
            ].join(","));
          });
        }
      });
    }
    lines.push("");

    // 3. Liked Songs Section
    lines.push("=== LIKED SONGS ===");
    lines.push("Song Video ID,Song Title,Song Artist,Song Duration (s),Liked At");
    const likedSongs = data.likedSongs || [];
    if (likedSongs.length === 0) {
      lines.push("No liked songs found.");
    } else {
      likedSongs.forEach((item: any) => {
        const s = item.song || {};
        lines.push([
          escapeCSV(s.videoId || item.videoId),
          escapeCSV(s.title),
          escapeCSV(s.artist),
          escapeCSV(s.duration),
          escapeCSV(item.likedAt)
        ].join(","));
      });
    }
    lines.push("");

    // 4. Listening History Section
    lines.push("=== LISTENING HISTORY ===");
    lines.push("Song Video ID,Song Title,Song Artist,Song Duration (s),Listen Duration (s),Played At");
    const history = data.listeningHistory || [];
    if (history.length === 0) {
      lines.push("No listening history found.");
    } else {
      history.forEach((item: any) => {
        const s = item.song || {};
        lines.push([
          escapeCSV(s.videoId || item.videoId),
          escapeCSV(s.title),
          escapeCSV(s.artist),
          escapeCSV(s.duration),
          escapeCSV(item.listenDuration),
          escapeCSV(item.playedAt)
        ].join(","));
      });
    }
    lines.push("");

    // 5. Memories Section
    lines.push("=== SONG MEMORIES ===");
    lines.push("Memory ID,Song Video ID,Reaction,Created At");
    const memories = data.memories || [];
    if (memories.length === 0) {
      lines.push("No song memories found.");
    } else {
      memories.forEach((m: any) => {
        lines.push([
          escapeCSV(m.id),
          escapeCSV(m.videoId),
          escapeCSV(m.reaction || ""),
          escapeCSV(m.createdAt)
        ].join(","));
      });
    }

    return lines.join("\n");
  };

  const handleExportData = async () => {
    setExportLoading(true);
    setExportError(null);
    try {
      const response = await authFetch(apiUrl("/profile/export"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await response.json();
      if (json.success && json.data) {
        const csvContent = convertToCSV(json.data);
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `strumm-export-${user?.username || "data"}.csv`;
        a.click();
        URL.revokeObjectURL(url);
        setSuccess("Data exported successfully as CSV.");
      } else {
        setExportError(json.error || "Failed to export data.");
      }
    } catch {
      setExportError("Unable to connect to backend server.");
    } finally {
      setExportLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (confirmDelete !== user?.username) {
      setDeleteError("Username does not match. Type your username to confirm deletion.");
      return;
    }
    setDeleteLoading(true);
    setDeleteError(null);
    try {
      const response = await authFetch(apiUrl("/profile"), {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await response.json();
      if (json.success) {
        logout();
      } else {
        setDeleteError(json.error || "Failed to delete account.");
      }
    } catch {
      setDeleteError("Unable to connect to backend server.");
    } finally {
      setDeleteLoading(false);
    }
  };

  if (!user) return null;

  const sections = [
    { id: "profile", label: "Profile", icon: User },
    { id: "security", label: "Security", icon: Shield },
    { id: "sessions", label: "Sessions", icon: Monitor },
    { id: "audio", label: "Audio", icon: Gauge },
    { id: "appearance", label: "Appearance", icon: Eye },
    { id: "export", label: "Export Data", icon: Download },
    { id: "danger", label: "Danger Zone", icon: Trash2 },
  ];

  return (
    <div className="space-y-8 max-w-6xl soft-enter">
      {/* Header */}
      <header className="reform-panel p-6 sm:p-8">
        <span className="reform-chip">Preferences</span>
        <h1 className="reform-heading-xl text-text mt-3">Settings</h1>
        <p className="mt-3 text-sm text-muted max-w-2xl">
          Manage your profile, security, playback, and theme.
        </p>
      </header>

      <div className="flex flex-col lg:flex-row gap-8">
        {/* Left: Section Navigation */}
        <nav className="lg:w-56 flex-shrink-0 space-y-1.5 reform-panel p-3 h-fit" aria-label="Settings sections">
          {sections.map((section) => {
            const Icon = section.icon;
            const active = activeSection === section.id;
            return (
              <button
                key={section.id}
                onClick={() => setActiveSection(section.id)}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-extrabold uppercase tracking-wide transition cursor-pointer text-left border ${
                  active
                    ? "bg-primary text-background border-primary shadow-[0_8px_24px_-12px_var(--glow)]"
                    : "text-muted hover:text-text hover:bg-surface-elevated/70 border-transparent hover:border-border/70"
                }`}
                aria-current={active ? "true" : undefined}
              >
                <Icon className={`w-4 h-4 ${active ? "text-background" : "text-muted"}`} aria-hidden="true" />
                {section.label}
              </button>
            );
          })}
        </nav>

        {/* Right: Active Section Content */}
        <div className="flex-1 min-w-0 space-y-6">
          {/* ─── PROFILE ─── */}
          {activeSection === "profile" && (
            <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-6 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2">Profile Manager</h2>
              </div>
              <form onSubmit={handleSaveProfile} className="space-y-4">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-username">Username</label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-2.5 text-muted text-sm font-semibold select-none" aria-hidden="true">@</span>
                    <input id="settings-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="username" className="w-full bg-background border border-border rounded-lg pl-8 pr-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition font-mono" required />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-displayname">Display Name</label>
                  <div className="relative">
                    <User className="absolute left-3.5 top-3.5 w-4 h-4 text-muted" aria-hidden="true" />
                    <input id="settings-displayname" type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Your display name" className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" required />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold">Profile Picture</label>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-grow">
                      <Image className="absolute left-3.5 top-3.5 w-4 h-4 text-muted" aria-hidden="true" />
                      <input type="text" value={avatar.startsWith("data:image/") || pendingAvatarFile ? "[Uploaded Image]" : avatar} onChange={(e) => { if (!e.target.value.startsWith("[Uploaded")) { setAvatar(e.target.value); setPendingAvatarFile(null); } }} placeholder="https://example.com/avatar.jpg" className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition text-xs font-mono" />
                    </div>
                    <label className="py-2 px-4 bg-surface-elevated hover:bg-surface border border-border/80 text-text text-xs rounded-lg flex items-center justify-center gap-2 cursor-pointer transition select-none">
                      <Upload className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                      Upload Image
                      <input type="file" accept="image/*" onChange={handleFileChange} className="hidden" />
                    </label>
                  </div>
                  {(avatar.startsWith("data:image/") || pendingAvatarFile) && (
                    <div className="mt-2 flex items-center gap-3">
                      <img src={avatar} alt="Profile preview" className="w-12 h-12 rounded-full object-cover border border-primary shadow" />
                      <button type="button" onClick={() => { setAvatar(user?.avatar || ""); setPendingAvatarFile(null); }} className="text-[10px] text-primary hover:underline font-semibold">Remove uploaded image</button>
                    </div>
                  )}
                </div>
                {error && <ErrorBanner message={error} icon={AlertCircle} />}
                {success && <SuccessBanner message={success} icon={CheckCircle2} />}
                <button type="submit" disabled={loading} className="w-full py-2.5 bg-text hover:bg-white text-background font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50">
                  <Save className="w-4 h-4 text-background" aria-hidden="true" />
                  {loading ? "Saving settings..." : "Save Profile Details"}
                </button>
              </form>
            </div>
          )}              {/* ─── SECURITY ─── */}
          {activeSection === "security" && (
            <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-6 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2 flex items-center gap-2">
                  <Shield className="w-5 h-5 text-primary" aria-hidden="true" />
                  Security
                </h2>
              </div>

              {/* Email Change */}
              <form onSubmit={handleChangeEmail} className="space-y-4">
                <h4 className="text-sm font-semibold text-text flex items-center gap-2">
                  <Mail className="w-4 h-4 text-primary" aria-hidden="true" />
                  Change Email Address
                </h4>
                <p className="text-xs text-muted">
                  Current email: <strong className="text-text">{user?.email || "Not set"}</strong>
                </p>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-new-email">New Email</label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-3.5 w-4 h-4 text-muted" aria-hidden="true" />
                    <input id="settings-new-email" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="new@email.com" className="w-full bg-background border border-border rounded-lg pl-10 pr-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" required />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-email-pw">Current Password</label>
                  <div className="relative">
                    <input id="settings-email-pw" type="password" value={emailPassword} onChange={(e) => setEmailPassword(e.target.value)} placeholder="••••••••" className="w-full bg-background border border-border rounded-lg px-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" required />
                  </div>
                </div>
                {emailError && <ErrorBanner message={emailError} icon={AlertCircle} />}
                {emailSuccess && <SuccessBanner message={emailSuccess} icon={CheckCircle2} />}
                <button type="submit" disabled={emailLoading || !newEmail || !emailPassword} className="w-full py-2.5 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50">
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  {emailLoading ? "Updating email..." : "Update Email"}
                </button>
              </form>

              <hr className="border-border/40" />

              <form onSubmit={handleChangePassword} className="space-y-4">
                <h4 className="text-sm font-semibold text-text flex items-center gap-2">
                  <Key className="w-4 h-4 text-primary" aria-hidden="true" />
                  Change Password
                </h4>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-current-pw">Current Password</label>
                  <div className="relative">
                    <input id="settings-current-pw" type={showPassword ? "text" : "password"} value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="••••••••" className="w-full bg-background border border-border rounded-lg px-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-new-pw">New Password</label>
                  <div className="relative">
                    <input id="settings-new-pw" type={showPassword ? "text" : "password"} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="••••••••" className="w-full bg-background border border-border rounded-lg pr-10 pl-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" />
                    <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-3 top-3 text-muted hover:text-text transition focus:outline-none" aria-label={showPassword ? "Hide passwords" : "Show passwords"}>
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-confirm-pw">Confirm New Password</label>
                  <input id="settings-confirm-pw" type={showPassword ? "text" : "password"} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="••••••••" className="w-full bg-background border border-border rounded-lg px-4 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50 transition" />
                </div>
                {pwError && <ErrorBanner message={pwError} icon={AlertCircle} />}
                {pwSuccess && <SuccessBanner message={pwSuccess} icon={CheckCircle2} />}
                <button type="submit" disabled={pwLoading || !currentPassword || !newPassword || !confirmPassword} className="w-full py-2.5 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50">
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  {pwLoading ? "Changing password..." : "Update Password"}
                </button>
              </form>
            </div>
          )}

          {/* ─── SESSIONS ─── */}
          {activeSection === "sessions" && (
            <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-6 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2 flex items-center gap-2">
                  <Monitor className="w-5 h-5 text-primary" aria-hidden="true" />
                  Active Sessions
                </h2>
                <p className="text-xs text-muted mt-2">Manage devices where you&apos;re signed in to Strumm.</p>
              </div>

              {sessionsLoading ? (
                <div className="flex items-center justify-center py-8 text-muted text-sm">
                  <RefreshCw className="w-4 h-4 animate-spin mr-2" aria-hidden="true" />
                  Loading sessions...
                </div>
              ) : sessions.length === 0 ? (
                <div className="text-center py-8 text-muted text-sm border border-dashed border-border/40 rounded-xl">
                  <Monitor className="w-8 h-8 mx-auto mb-2 text-border" aria-hidden="true" />
                  <p>No active sessions found.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {sessions.map((session) => {
                    const device = session.device || "Unknown Device";
                    const isMobile = /mobile|iphone|ipad|android/i.test(device);
                    const createdAt = new Date(session.createdAt).toLocaleDateString();
                    const lastActive = new Date(session.lastActiveAt);
                    const now = new Date();
                    const hoursSinceActive = Math.floor((now.getTime() - lastActive.getTime()) / (1000 * 60 * 60));
                    let lastActiveLabel: string;
                    if (hoursSinceActive < 1) {
                      lastActiveLabel = "Just now";
                    } else if (hoursSinceActive < 24) {
                      lastActiveLabel = `${hoursSinceActive}h ago`;
                    } else if (hoursSinceActive < 24 * 7) {
                      lastActiveLabel = `${Math.floor(hoursSinceActive / 24)}d ago`;
                    } else {
                      lastActiveLabel = lastActive.toLocaleDateString();
                    }
                    return (
                      <div key={session._id} className="flex items-center justify-between p-3 bg-surface-elevated/20 border border-border/40 rounded-xl">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="p-2 rounded-lg bg-surface-elevated text-muted">
                            {isMobile ? <Smartphone className="w-4 h-4" aria-hidden="true" /> : <Monitor className="w-4 h-4" aria-hidden="true" />}
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-text truncate max-w-[200px]">{device.substring(0, 60)}</p>
                            <p className="text-[10px] text-muted mt-0.5">Connected since {createdAt}</p>
                            <p className="text-[10px] text-muted/60 mt-0.5 flex items-center gap-1">
                              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                              Active {lastActiveLabel}
                            </p>
                          </div>
                        </div>
                        <button onClick={() => handleRevokeSession(session._id)} className="px-3 py-1.5 border border-red-500/30 text-red-400 hover:bg-red-500/10 text-[10px] font-bold rounded-lg transition cursor-pointer flex-shrink-0">
                          Revoke
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {revokeAllSuccess && <SuccessBanner message={revokeAllSuccess} icon={CheckCircle2} />}

              <div className="pt-2 border-t border-border/20">
                <button
                  onClick={handleRevokeAllSessions}
                  disabled={revokeAllLoading || sessions.length === 0}
                  className="w-full py-2.5 border border-red-500/30 text-red-400 hover:bg-red-500/10 text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                  {revokeAllLoading ? "Revoking sessions..." : "Logout from all other devices"}
                </button>
              </div>

              {sessionsError && <ErrorBanner message={sessionsError} icon={AlertCircle} />}
            </div>
          )}

          {/* ─── AUDIO ─── */}
          {activeSection === "audio" && (
            <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-5 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2 flex items-center gap-2">
                  <Gauge className="w-5 h-5 text-primary" aria-hidden="true" />
                  Audio Quality
                </h2>
              </div>
              <div className="grid gap-3">
                {QUALITY_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const selected = audioQuality === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setAudioQuality(option.id)}
                      title={`Set streaming quality to ${option.label}: ${option.detail}`}
                      className={`w-full text-left border rounded-lg p-4 transition cursor-pointer flex items-start gap-3 ${
                        selected ? "border-primary bg-primary/10 text-text" : "border-border/60 bg-background/40 hover:border-border text-muted hover:text-text"
                      }`}
                    >
                      <Icon className={`w-4 h-4 mt-0.5 flex-shrink-0 ${selected ? "text-primary" : "text-muted"}`} aria-hidden="true" />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold">{option.label}</span>
                        <span className="block text-[11px] leading-relaxed mt-1 text-muted">{option.detail}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ─── APPEARANCE ─── */}
          {activeSection === "appearance" && (
            <div className="bg-surface border border-border/60 rounded-xl p-6 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2 flex items-center gap-2">
                  <Eye className="w-5 h-5 text-primary" aria-hidden="true" />
                  Appearance
                </h2>
              </div>
              <div className="mt-5">
                <ThemeSwitcher />
              </div>
              <div className="mt-6 pt-5 border-t border-border/20">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-semibold text-text">Discovery Mix</div>
                    <div className="text-xs text-muted mt-0.5 max-w-sm">
                      Show the AI-powered Discovery Mix section on your home page.
                    </div>
                  </div>
                  <button
                    role="switch"
                    aria-checked={showDiscoveryMix}
                    onClick={handleToggleDiscoveryMix}
                    disabled={discoveryToggleLoading}
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer flex-shrink-0 disabled:opacity-50 ${showDiscoveryMix ? "bg-primary" : "bg-border/60"}`}
                  >
                    <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${showDiscoveryMix ? "translate-x-5" : "translate-x-0"}`} />
                  </button>
                </div>
                {discoveryToggleError && <div className="mt-2 text-xs text-red-400">{discoveryToggleError}</div>}
              </div>
            </div>
          )}

          {/* ─── EXPORT DATA ─── */}
          {activeSection === "export" && (
            <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-5 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2 flex items-center gap-2">
                  <Download className="w-5 h-5 text-primary" aria-hidden="true" />
                  Export Your Data
                </h2>
                <p className="text-xs text-muted mt-2">
                  Download a copy of your Strumm data, including your profile, playlists, listening history, and settings.
                </p>
              </div>
              {exportError && <ErrorBanner message={exportError} icon={AlertCircle} />}
              <button
                onClick={handleExportData}
                disabled={exportLoading}
                className="w-full py-2.5 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                {exportLoading ? "Preparing your data..." : "Download My Data"}
              </button>
            </div>
          )}

          {/* ─── DANGER ZONE ─── */}
          {activeSection === "danger" && (
            <div className="bg-surface border border-red-500/30 rounded-xl p-6 space-y-5 soft-enter">
              <div>
                <h2 className="font-editorial text-xl text-red-400 border-b border-red-500/20 pb-2 flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5" aria-hidden="true" />
                  Danger Zone
                </h2>
                <p className="text-xs text-muted mt-2">
                  Irreversible actions that will permanently affect your account.
                </p>
              </div>

              <div className="bg-red-500/5 border border-red-500/20 rounded-xl p-5 space-y-4">
                <div className="flex items-start gap-3">
                  <Trash2 className="w-5 h-5 text-red-400 mt-0.5 flex-shrink-0" aria-hidden="true" />
                  <div>
                    <h3 className="text-sm font-bold text-red-400">Delete Account</h3>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      This will permanently delete your account, playlists, listening history, and all associated data. This action cannot be undone.
                    </p>
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold" htmlFor="settings-confirm-delete">
                    Type <strong className="text-red-400">{user.username}</strong> to confirm
                  </label>
                  <input id="settings-confirm-delete" type="text" value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} placeholder={user.username} className="w-full bg-background border border-red-500/30 rounded-lg px-4 py-2.5 text-sm text-text focus:outline-none focus:border-red-500/50 transition font-mono" />
                </div>
                {deleteError && <ErrorBanner message={deleteError} icon={AlertCircle} />}
                <button
                  onClick={handleDeleteAccount}
                  disabled={deleteLoading || confirmDelete !== user.username}
                  className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white font-editorial text-sm font-semibold rounded-lg flex items-center justify-center gap-2 cursor-pointer transition disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  {deleteLoading ? "Deleting account..." : "Permanently Delete My Account"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ErrorBanner({ message, icon: Icon }: { message: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="flex items-center gap-2 text-xs text-primary bg-primary/5 border border-primary/20 p-3 rounded-lg" role="alert">
      <Icon className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

function SuccessBanner({ message, icon: Icon }: { message: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="flex items-center gap-2 text-xs text-emerald-500 bg-emerald-500/5 border border-emerald-500/20 p-3 rounded-lg" role="status">
      <Icon className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
