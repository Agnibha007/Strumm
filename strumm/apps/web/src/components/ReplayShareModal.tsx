"use client";

import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toPng } from "html-to-image";
import { X, Download, Copy, Share2, Check, Loader2, Sparkles } from "lucide-react";
import { useThemeStore } from "web/store/useThemeStore";
import { useAuthStore } from "web/store/useAuthStore";
import { authFetch } from "web/lib/auth-client";
import { apiUrl } from "web/lib/api";

type SharePeriod = "7d" | "30d" | "90d" | "1y" | "all";

interface ShareStats {
  period: SharePeriod;
  periodLabel: string;
  totalMinutes: number;
  totalListeningTime: number;
  topSongs: Array<{ title: string; artist: string; plays: number; minutes?: number }>;
  topArtists: Array<{ artist: string; plays?: number; minutes?: number }>;
  topGenres: string[];
  discoveryScore: number;
  personality: string;
  trackCount: number;
  uniqueArtists: number;
}

interface ThemePalette {
  id: string;
  label: string;
  bg: string;
  bg2: string;
  surface: string;
  primary: string;
  accent: string;
  text: string;
  muted: string;
}

const THEMES: ThemePalette[] = [
  { id: "Obsidian", label: "Obsidian", bg: "#050505", bg2: "#141414", surface: "#181818", primary: "#FF4D00", accent: "#FFD166", text: "#FFFFFF", muted: "#9A9AA2" },
  { id: "Black Cherry", label: "Black Cherry", bg: "#080203", bg2: "#1A0A0E", surface: "#211013", primary: "#FF2D55", accent: "#FFE066", text: "#FFF5F7", muted: "#C08A92" },
  { id: "Vinyl Classic", label: "Vinyl Classic", bg: "#070605", bg2: "#1C1611", surface: "#241D18", primary: "#FFB347", accent: "#E0C097", text: "#FFF8F0", muted: "#C8A889" },
  { id: "Ocean Drive", label: "Ocean Drive", bg: "#02060C", bg2: "#091828", surface: "#0F1A2B", primary: "#38BDF8", accent: "#FF2E93", text: "#F0F9FF", muted: "#93C5FD" },
  { id: "Monochrome", label: "Monochrome", bg: "#000000", bg2: "#121214", surface: "#18181B", primary: "#A1A1AA", accent: "#E4E4E7", text: "#FFFFFF", muted: "#71717A" },
  { id: "Aurora", label: "Aurora", bg: "#010806", bg2: "#082015", surface: "#0A261C", primary: "#00D084", accent: "#7C83FF", text: "#EFFFF8", muted: "#7EE7C4" },
  { id: "Cyberpunk", label: "Cyberpunk", bg: "#000000", bg2: "#111116", surface: "#141418", primary: "#FAFF00", accent: "#00F0FF", text: "#FFFFFF", muted: "#A1A1AA" },
  { id: "Sunset Blvd", label: "Sunset Blvd", bg: "#09040F", bg2: "#1B102A", surface: "#241437", primary: "#FFB000", accent: "#FF4FD8", text: "#FFF7E8", muted: "#F59E0B" },
  { id: "Sage Forest", label: "Sage Forest", bg: "#060907", bg2: "#121A15", surface: "#18221B", primary: "#9AE6B4", accent: "#E2E8F0", text: "#F0FFF4", muted: "#A7C4B5" },
  { id: "Midnight Amethyst", label: "Midnight Amethyst", bg: "#040208", bg2: "#120D20", surface: "#18122A", primary: "#A855F7", accent: "#FDE047", text: "#FAF5FF", muted: "#C4B5FD" },
];

const PERIODS: { id: SharePeriod; label: string }[] = [
  { id: "7d", label: "7 Days" },
  { id: "30d", label: "30 Days" },
  { id: "90d", label: "90 Days" },
  { id: "1y", label: "This Year" },
  { id: "all", label: "All Time" },
];

function formatMinutes(mins: number): string {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  if (!m) return `rgba(255,255,255,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

interface Props {
  open: boolean;
  onClose: () => void;
  initialStats?: ShareStats | null;
}

export default function ReplayShareModal({ open, onClose, initialStats }: Props) {
  const { token, user } = useAuthStore();
  const { currentTheme } = useThemeStore();
  const [period, setPeriod] = useState<SharePeriod>("30d");
  const [selectedThemeId, setSelectedThemeId] = useState<string>(currentTheme || "Obsidian");
  const [stats, setStats] = useState<ShareStats | null>(initialStats ?? null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<"png" | "copy" | "share" | null>(null);
  const [exported, setExported] = useState<"png" | "copy" | "share" | null>(null);
  const [cachedPng, setCachedPng] = useState<string | null>(null);
  const [pngReady, setPngReady] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const previewWrapRef = useRef<HTMLDivElement>(null);
  const [previewScale, setPreviewScale] = useState(0.333333);

  const theme = useMemo(() => THEMES.find((t) => t.id === selectedThemeId) ?? THEMES[0], [selectedThemeId]);

  useEffect(() => {
    if (open) {
      setSelectedThemeId(THEMES.some(t => t.id === currentTheme) ? currentTheme : "Obsidian");
    }
  }, [open, currentTheme]);

  const fetchStats = useCallback(async (p: SharePeriod) => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await authFetch(apiUrl(`/replay/stats?period=${p}`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (json.success && json.data) {
        setStats(json.data as ShareStats);
      }
    } catch {
      // keep previous stats on failure
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (open) fetchStats(period);
  }, [open, period, fetchStats]);

  useEffect(() => {
    if (!exported) return;
    const t = setTimeout(() => setExported(null), 2000);
    return () => clearTimeout(t);
  }, [exported]);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  useEffect(() => {
    const el = previewWrapRef.current;
    if (!el || !open) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setPreviewScale(Math.min(w / 1080, 1));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [open]);

  const exportPng = useCallback(async (): Promise<string | null> => {
    if (!cardRef.current) return null;
    await new Promise((r) => setTimeout(r, 100));
    return toPng(cardRef.current, {
      cacheBust: true,
      pixelRatio: 2,
      width: 1080,
      height: 1350,
      style: { transform: "scale(1)", transformOrigin: "top left" },
    });
  }, []);

  const displayName = user?.displayName || user?.username || "Strumm Listener";

  // Pre-generate PNG for instant share/download/copy (preserves user gesture)
  useEffect(() => {
    if (!open || loading) {
      setPngReady(false);
      return;
    }
    let cancelled = false;
    setPngReady(false);
    const t = setTimeout(async () => {
      try {
        const url = await exportPng();
        if (!cancelled && url) {
          setCachedPng(url);
          setPngReady(true);
        }
      } catch {
        if (!cancelled) setPngReady(false);
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [open, loading, period, selectedThemeId, stats, displayName, exportPng]);

  const getPng = useCallback(async (): Promise<string | null> => {
    if (cachedPng) return cachedPng;
    return exportPng();
  }, [cachedPng, exportPng]);

  const handleDownload = useCallback(async () => {
    setExporting("png");
    try {
      const dataUrl = await getPng();
      if (!dataUrl) return;
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `strumm-replay-${period}.png`;
      a.click();
      setExported("png");
    } finally {
      setExporting(null);
    }
  }, [getPng, period]);

  const handleCopy = useCallback(async () => {
    setExporting("copy");
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        await handleDownload();
        return;
      }
      const blobPromise = getPng().then(async (dataUrl) => {
        if (!dataUrl) throw new Error("Failed to render image");
        const res = await fetch(dataUrl);
        return res.blob();
      });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blobPromise })]);
      setExported("copy");
    } catch {
      try { await handleDownload(); } catch { /* ignore */ }
    } finally {
      setExporting(null);
    }
  }, [getPng, handleDownload]);

  const handleShare = useCallback(async () => {
    setExporting("share");
    try {
      const dataUrl = await getPng();
      if (!dataUrl) return;
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      const file = new File([blob], `strumm-replay-${period}.png`, { type: "image/png" });
      const shareData = {
        files: [file],
        title: "My Strumm Replay",
        text: `Check yours at strumm.me`,
      };
      if (navigator.share && navigator.canShare?.({ files: [file] })) {
        await navigator.share(shareData);
        setExported("share");
      } else if (navigator.share) {
        // Some browsers support share without files
        await navigator.share({ title: "My Strumm Replay", text: "Check yours at strumm.me", url: "https://strumm.me" });
        setExported("share");
      } else {
        await handleDownload();
      }
    } catch {
      // user cancelled or unsupported
    } finally {
      setExporting(null);
    }
  }, [getPng, period, handleDownload]);

  if (!open) return null;


  const topSongs = (stats?.topSongs || []).slice(0, 5);
  const topArtists = (stats?.topArtists || []).slice(0, 4);
  const maxPlays = Math.max(1, ...topSongs.map((s) => s.plays || 0));

  const modal = (
    <div className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="w-full sm:max-w-6xl h-[96dvh] sm:h-auto sm:max-h-[92vh] overflow-hidden bg-surface border border-border/60 rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 sm:py-4 border-b border-border/40 shrink-0">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-text flex items-center gap-2"><Sparkles className="w-4 h-4 text-primary" /> Share Your Replay</h2>
            <p className="text-[11px] sm:text-xs text-muted mt-0.5 truncate">Pick a period, choose a theme, preview, then post.</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-surface-elevated text-muted hover:text-text transition shrink-0"><X className="w-5 h-5" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_minmax(320px,420px)] gap-5 sm:gap-6">
            {/* Preview - first on mobile for instant feedback */}
            <div className="space-y-2 lg:order-2">
              <label className="text-[11px] uppercase tracking-widest font-semibold text-muted flex items-center gap-2">
                Live Preview {loading && <Loader2 className="w-3 h-3 animate-spin" />}
              </label>
              <div className="rounded-2xl border border-border/50 bg-black/40 p-2 sm:p-3 flex justify-center overflow-hidden">
                <div
                  ref={previewWrapRef}
                  style={{
                    width: "100%",
                    maxWidth: 420,
                    aspectRatio: "1080 / 1350",
                    overflow: "hidden",
                    borderRadius: 16,
                    position: "relative",
                  }}
                >
                  <div style={{ transform: `scale(${previewScale})`, transformOrigin: "top left", width: 1080, height: 1350, position: "absolute", top: 0, left: 0 }}>
                    <ReplayCard
                      ref={cardRef}
                      theme={theme}
                      stats={stats}
                      periodLabel={PERIODS.find(p => p.id === period)?.label || "All Time"}
                      displayName={displayName}
                      topSongs={topSongs}
                      topArtists={topArtists}
                      maxPlays={maxPlays}
                      loading={loading}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Controls */}
            <div className="space-y-5 sm:space-y-6 lg:order-1">
              {/* Period */}
              <div className="space-y-2">
                <label className="text-[11px] uppercase tracking-widest font-semibold text-muted">Period</label>
                <div className="flex flex-wrap gap-2">
                  {PERIODS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setPeriod(p.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${period === p.id ? "bg-primary text-black border-primary" : "bg-surface-elevated/50 text-muted border-border/50 hover:text-text hover:border-border"}`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Theme */}
              <div className="space-y-2">
                <label className="text-[11px] uppercase tracking-widest font-semibold text-muted">Card Theme</label>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                  {THEMES.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setSelectedThemeId(t.id)}
                      className={`group relative rounded-xl border p-2 text-left transition ${selectedThemeId === t.id ? "border-primary ring-1 ring-primary/40" : "border-border/50 hover:border-border"}`}
                      style={{ background: `linear-gradient(135deg, ${t.bg}, ${t.bg2})` }}
                    >
                      <div className="flex gap-1 mb-2">
                        <span className="w-3 h-3 rounded-full" style={{ background: t.primary }} />
                        <span className="w-3 h-3 rounded-full" style={{ background: t.accent }} />
                      </div>
                      <span className="text-[10px] font-semibold truncate block" style={{ color: t.text }}>{t.label}</span>
                      {selectedThemeId === t.id && (
                        <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-primary text-black flex items-center justify-center"><Check className="w-2.5 h-2.5" /></span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Actions */}
              <div className="space-y-2">
                <label className="text-[11px] uppercase tracking-widest font-semibold text-muted">Export</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button onClick={handleDownload} disabled={!!exporting || loading || !pngReady} className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-black font-semibold text-sm hover:opacity-90 transition disabled:opacity-50">
                    {exporting === "png" ? <Loader2 className="w-4 h-4 animate-spin" /> : exported === "png" ? <Check className="w-4 h-4" /> : <Download className="w-4 h-4" />}
                    {exported === "png" ? "Downloaded" : !pngReady ? "Preparing..." : "Download PNG"}
                  </button>
                  <button onClick={handleCopy} disabled={!!exporting || loading || !pngReady} className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-surface-elevated border border-border/60 text-text font-semibold text-sm hover:border-border transition disabled:opacity-50">
                    {exporting === "copy" ? <Loader2 className="w-4 h-4 animate-spin" /> : exported === "copy" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    {exported === "copy" ? "Copied" : !pngReady ? "Preparing..." : "Copy Image"}
                  </button>
                  <button onClick={handleShare} disabled={!!exporting || loading || !pngReady} className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-surface-elevated border border-border/60 text-text font-semibold text-sm hover:border-border transition disabled:opacity-50">
                    {exporting === "share" ? <Loader2 className="w-4 h-4 animate-spin" /> : exported === "share" ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                    {!pngReady ? "Preparing..." : "Share"}
                  </button>
                </div>
                <p className="text-[11px] text-muted">PNG is pre-rendered for instant sharing. Share opens your device share sheet (Instagram, WhatsApp, etc. when available).</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modal, document.body) : null;
}

interface CardProps {
  theme: ThemePalette;
  stats: ShareStats | null;
  periodLabel: string;
  displayName: string;
  topSongs: ShareStats["topSongs"];
  topArtists: ShareStats["topArtists"];
  maxPlays: number;
  loading: boolean;
}

const ReplayCard = forwardRef<HTMLDivElement, CardProps>(function ReplayCard(
  { theme, stats, periodLabel, displayName, topSongs, topArtists, maxPlays, loading },
  ref
) {
  const totalMinutes = stats?.totalMinutes ?? 0;
  const personality = stats?.personality ?? "New Listener";
  const discoveryScore = stats?.discoveryScore ?? 0;
  const uniqueArtists = stats?.uniqueArtists ?? 0;
  const trackCount = stats?.trackCount ?? 0;

  return (
    <div
      ref={ref}
      style={{
        width: 1080,
        height: 1350,
        position: "relative",
        overflow: "hidden",
        background: `linear-gradient(160deg, ${theme.bg} 0%, ${theme.bg2} 45%, ${theme.bg} 100%)`,
        color: theme.text,
        fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
      }}
    >
      {/* Glow blobs */}
      <div style={{ position: "absolute", top: -120, right: -80, width: 420, height: 420, borderRadius: "50%", background: hexToRgba(theme.primary, 0.22), filter: "blur(80px)" }} />
      <div style={{ position: "absolute", bottom: -100, left: -60, width: 360, height: 360, borderRadius: "50%", background: hexToRgba(theme.accent, 0.18), filter: "blur(80px)" }} />
      <div style={{ position: "absolute", top: "45%", left: "50%", width: 500, height: 300, transform: "translate(-50%, -50%)", borderRadius: "50%", background: hexToRgba(theme.primary, 0.08), filter: "blur(60px)" }} />

      {/* Border frame */}
      <div style={{ position: "absolute", inset: 24, border: `1px solid ${hexToRgba(theme.primary, 0.25)}`, borderRadius: 32 }} />

      {/* Content */}
      <div style={{ position: "relative", height: "100%", padding: "56px 64px", display: "flex", flexDirection: "column" }}>
        {/* Top bar */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 36 }}>
          <div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 10, padding: "10px 18px", borderRadius: 999, border: `1px solid ${hexToRgba(theme.primary, 0.4)}`, background: hexToRgba(theme.primary, 0.1), marginBottom: 18 }}>
              <div style={{ width: 10, height: 10, borderRadius: "50%", background: theme.primary, boxShadow: `0 0 12px ${theme.primary}` }} />
              <span style={{ fontSize: 14, fontWeight: 700, letterSpacing: "0.22em", textTransform: "uppercase", color: theme.primary }}>Strumm Replay</span>
            </div>
            <div style={{ fontSize: 64, fontWeight: 800, lineHeight: 1.02, letterSpacing: "-0.03em", maxWidth: 680 }}>
              {displayName}&apos;s
              <span style={{ display: "block", color: theme.primary }}>{periodLabel} Sound</span>
            </div>
          </div>
          <div style={{ textAlign: "right", paddingTop: 8 }}>
            <div style={{ fontSize: 13, letterSpacing: "0.18em", textTransform: "uppercase", color: theme.muted, fontWeight: 600 }}>Music Personality</div>
            <div style={{ fontSize: 28, fontWeight: 700, marginTop: 8, color: theme.accent, maxWidth: 260, lineHeight: 1.2 }}>{personality}</div>
          </div>
        </div>

        {/* Stat hero row */}
        <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr 1fr 1fr", gap: 16, marginBottom: 36 }}>
          {[
            { label: "Minutes Listened", value: totalMinutes.toLocaleString(), accent: theme.primary },
            { label: "Tracks Played", value: trackCount.toLocaleString(), accent: theme.text },
            { label: "Artists", value: uniqueArtists.toLocaleString(), accent: theme.text },
            { label: "Discovery", value: `${discoveryScore}/100`, accent: theme.accent },
          ].map((s) => (
            <div key={s.label} style={{ padding: "22px 20px", borderRadius: 20, background: hexToRgba(theme.surface, 0.55), border: `1px solid ${hexToRgba(theme.text, 0.08)}` }}>
              <div style={{ fontSize: 12, letterSpacing: "0.14em", textTransform: "uppercase", color: theme.muted, fontWeight: 600, marginBottom: 10 }}>{s.label}</div>
              <div style={{ fontSize: s.label === "Minutes Listened" ? 44 : 34, fontWeight: 800, color: s.accent, lineHeight: 1 }}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Top songs */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
            <div style={{ fontSize: 14, fontWeight: 700, letterSpacing: "0.2em", textTransform: "uppercase", color: theme.muted }}>Top Tracks</div>
            <div style={{ fontSize: 13, color: theme.muted }}>{topSongs.length ? `${topSongs.length} most played` : "No plays yet"}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
            {loading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <div key={i} style={{ height: 72, borderRadius: 16, background: hexToRgba(theme.surface, 0.45), border: `1px solid ${hexToRgba(theme.text, 0.06)}` }} />
              ))
            ) : topSongs.length > 0 ? (
              topSongs.map((song, i) => {
                const w = Math.max(8, ((song.plays || 0) / maxPlays) * 100);
                return (
                  <div key={`${song.title}-${i}`} style={{ display: "flex", alignItems: "center", gap: 16, padding: "14px 16px", borderRadius: 16, background: hexToRgba(theme.surface, 0.45), border: `1px solid ${hexToRgba(theme.text, 0.06)}`, position: "relative", overflow: "hidden" }}>
                    <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${w}%`, background: `linear-gradient(90deg, ${hexToRgba(theme.primary, 0.18)}, ${hexToRgba(theme.primary, 0.02)})` }} />
                    <div style={{ width: 36, fontSize: 22, fontWeight: 800, color: i === 0 ? theme.primary : theme.muted, position: "relative" }}>{String(i + 1).padStart(2, "0")}</div>
                    <div style={{ flex: 1, minWidth: 0, position: "relative" }}>
                      <div style={{ fontSize: 24, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", lineHeight: 1.2 }}>{song.title || "Unknown Track"}</div>
                      <div style={{ fontSize: 15, color: theme.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", marginTop: 2 }}>{song.artist || "Unknown Artist"}</div>
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 700, color: theme.primary, position: "relative", flexShrink: 0 }}>{song.plays} plays</div>
                  </div>
                );
              })
            ) : (
              <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 20, border: `1px dashed ${hexToRgba(theme.text, 0.15)}`, color: theme.muted, fontSize: 20 }}>
                Listen to some tracks to generate your replay.
              </div>
            )}
          </div>
        </div>

        {/* Bottom row */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: 28, gap: 24 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.18em", textTransform: "uppercase", color: theme.muted, marginBottom: 10 }}>Top Artists</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
              {(topArtists.length ? topArtists : [{ artist: "No data yet" }]).map((a, i) => (
                <span key={`${a.artist}-${i}`} style={{ padding: "10px 14px", borderRadius: 999, background: hexToRgba(theme.primary, i === 0 ? 0.18 : 0.08), border: `1px solid ${hexToRgba(theme.primary, i === 0 ? 0.4 : 0.15)}`, fontSize: 14, fontWeight: 600, color: i === 0 ? theme.primary : theme.text, maxWidth: 220, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {a.artist}
                </span>
              ))}
            </div>
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: "-0.02em" }}>strumm<span style={{ color: theme.primary }}>.</span></div>
            <div style={{ fontSize: 12, color: theme.muted, letterSpacing: "0.12em", textTransform: "uppercase", marginTop: 4 }}>Your music, your stats</div>
          </div>
        </div>

        {/* CTA footer */}
        <div style={{ marginTop: 24, paddingTop: 18, borderTop: `1px solid ${hexToRgba(theme.text, 0.1)}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 13, color: theme.muted, letterSpacing: "0.08em", textTransform: "uppercase", fontWeight: 600 }}>Made with Strumm</div>
          <div style={{ fontSize: 18, fontWeight: 700, color: theme.text }}>
            Check yours at <span style={{ color: theme.primary }}>strumm.me</span>
          </div>
        </div>
      </div>
    </div>
  );
});
