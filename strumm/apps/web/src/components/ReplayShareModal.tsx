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
  { id: "Obsidian", label: "Signal", bg: "#0A0A0A", bg2: "#141414", surface: "#141414", primary: "#FF3B1F", accent: "#FF3B1F", text: "#F2F0EA", muted: "#B5B2A8" },
  { id: "Paper", label: "Paper", bg: "#F2F0EA", bg2: "#E8E5DD", surface: "#E8E5DD", primary: "#B82A15", accent: "#B82A15", text: "#111111", muted: "#4A4945" },
  { id: "Aurora", label: "Acid", bg: "#0C0D0A", bg2: "#151712", surface: "#151712", primary: "#B8FF3C", accent: "#B8FF3C", text: "#EEF2E6", muted: "#B4BBA8" },
  { id: "Ocean Drive", label: "Cobalt", bg: "#0A0C10", bg2: "#131720", surface: "#131720", primary: "#4D7CFF", accent: "#4D7CFF", text: "#EEF3FF", muted: "#B4BED2" },
  { id: "Monochrome", label: "Monochrome", bg: "#080808", bg2: "#121212", surface: "#121212", primary: "#D4D4D8", accent: "#E4E4E7", text: "#F4F4F5", muted: "#A8A8B0" },
  { id: "Black Cherry", label: "Black Cherry", bg: "#0A0607", bg2: "#150D0F", surface: "#150D0F", primary: "#FF3B64", accent: "#FFE066", text: "#F7F1F3", muted: "#C7A3AB" },
  { id: "Vinyl Classic", label: "Vinyl Classic", bg: "#0B0907", bg2: "#171310", surface: "#171310", primary: "#FFB347", accent: "#E0C097", text: "#F5EFE7", muted: "#C8B097" },
  { id: "Cyberpunk", label: "Cyberpunk", bg: "#08080A", bg2: "#121216", surface: "#121216", primary: "#FAFF00", accent: "#00E5FF", text: "#F5F5F7", muted: "#B2B2BA" },
  { id: "Sunset Blvd", label: "Sunset Blvd", bg: "#0C0810", bg2: "#181020", surface: "#181020", primary: "#FFB000", accent: "#FF62D8", text: "#FAF4EB", muted: "#CFB28E" },
  { id: "Sage Forest", label: "Sage Forest", bg: "#080B09", bg2: "#121714", surface: "#121714", primary: "#9AE6B4", accent: "#DCE8E0", text: "#F0F5F2", muted: "#ACC0B4" },
  { id: "Midnight Amethyst", label: "Amethyst", bg: "#09070D", bg2: "#14101C", surface: "#14101C", primary: "#B07CFF", accent: "#FDE047", text: "#F6F3FA", muted: "#BEB1D6" },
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
    <div className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80" onClick={onClose}>
      <div className="w-full sm:max-w-6xl h-[96dvh] sm:h-auto sm:max-h-[92vh] overflow-hidden bg-background border border-border-strong flex flex-col" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 sm:py-4 border-b border-border shrink-0">
          <div className="min-w-0">
            <h2 className="font-editorial text-base sm:text-lg font-bold text-text flex items-center gap-2"><Sparkles className="w-4 h-4 text-primary" /> Share your Replay</h2>
            <p className="text-xs text-muted mt-0.5 truncate">Pick a period, choose a theme, preview, and export.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-2 hover:bg-surface-hover text-muted hover:text-text transition shrink-0 cursor-pointer"><X className="w-5 h-5" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_minmax(320px,420px)] gap-5 sm:gap-6">
            {/* Preview */}
            <div className="space-y-2 lg:order-2">
              <label className="text-xs font-medium text-muted flex items-center gap-2">
                Preview {loading && <Loader2 className="w-3 h-3 animate-spin" />}
              </label>
              <div className="border border-border bg-surface p-2 sm:p-3 flex justify-center overflow-hidden">
                <div
                  ref={previewWrapRef}
                  style={{
                    width: "100%",
                    maxWidth: 420,
                    aspectRatio: "1080 / 1350",
                    overflow: "hidden",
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
                <label className="text-xs font-medium text-muted block">Period</label>
                <div className="flex flex-wrap border border-border w-fit">
                  {PERIODS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setPeriod(p.id)}
                      className={`px-3 py-1.5 text-xs font-medium border-r last:border-r-0 border-border transition cursor-pointer ${period === p.id ? "bg-text text-background font-semibold" : "bg-background text-muted hover:text-text hover:bg-surface-hover"}`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Theme */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-muted block">Card theme</label>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-0 border-t border-l border-border">
                  {THEMES.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setSelectedThemeId(t.id)}
                      className={`group relative border-r border-b border-border p-2.5 text-left transition cursor-pointer ${selectedThemeId === t.id ? "outline-2 outline-primary -outline-offset-2 z-10" : ""}`}
                      style={{ background: t.bg }}
                    >
                      <div className="flex gap-1 mb-2">
                        <span className="w-3 h-3" style={{ background: t.primary }} />
                        <span className="w-3 h-3" style={{ background: t.accent }} />
                      </div>
                      <span className="text-[11px] font-medium truncate block" style={{ color: t.text }}>{t.label}</span>
                      {selectedThemeId === t.id && (
                        <span className="absolute top-2 right-2 w-4 h-4 flex items-center justify-center" style={{ background: t.primary, color: t.bg }}><Check className="w-2.5 h-2.5" strokeWidth={3} /></span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              {/* Actions */}
              <div className="space-y-2">
                <label className="text-xs font-medium text-muted block">Export</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button onClick={handleDownload} disabled={!!exporting || loading || !pngReady} className="flex items-center justify-center gap-2 px-4 py-2.5 bg-primary text-[var(--text-on-primary)] font-semibold text-xs hover:bg-primary-hover transition disabled:opacity-50 cursor-pointer">
                    {exporting === "png" ? <Loader2 className="w-4 h-4 animate-spin" /> : exported === "png" ? <Check className="w-4 h-4" /> : <Download className="w-4 h-4" />}
                    {exported === "png" ? "Downloaded" : !pngReady ? "Preparing..." : "Download PNG"}
                  </button>
                  <button onClick={handleCopy} disabled={!!exporting || loading || !pngReady} className="flex items-center justify-center gap-2 px-4 py-2.5 bg-background border border-border text-text font-medium text-xs hover:border-border-strong transition disabled:opacity-50 cursor-pointer">
                    {exporting === "copy" ? <Loader2 className="w-4 h-4 animate-spin" /> : exported === "copy" ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    {exported === "copy" ? "Copied" : !pngReady ? "Preparing..." : "Copy image"}
                  </button>
                  <button onClick={handleShare} disabled={!!exporting || loading || !pngReady} className="flex items-center justify-center gap-2 px-4 py-2.5 bg-background border border-border text-text font-medium text-xs hover:border-border-strong transition disabled:opacity-50 cursor-pointer">
                    {exporting === "share" ? <Loader2 className="w-4 h-4 animate-spin" /> : exported === "share" ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                    {!pngReady ? "Preparing..." : "Share"}
                  </button>
                </div>
                <p className="text-xs text-muted">PNG is pre-rendered for instant sharing or copying.</p>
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
        background: theme.bg,
        color: theme.text,
        fontFamily: "'IBM Plex Sans', 'Space Grotesk', system-ui, sans-serif",
      }}
    >
      {/* Crisp brutalist frame */}
      <div style={{ position: "absolute", inset: 28, border: `2px solid ${theme.text}` }} />

      {/* Content */}
      <div style={{ position: "relative", height: "100%", padding: "56px 64px", display: "flex", flexDirection: "column" }}>
        {/* Top bar */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 40, borderBottom: `2px solid ${theme.text}`, paddingBottom: 28 }}>
          <div>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
              <div style={{ width: 10, height: 10, background: theme.primary }} />
              <span style={{ fontSize: 15, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: theme.muted }}>Strumm Replay</span>
            </div>
            <div style={{ fontSize: 66, fontWeight: 700, lineHeight: 0.98, letterSpacing: "-0.04em", maxWidth: 680 }}>
              {displayName}&apos;s
              <span style={{ display: "block", color: theme.primary }}>{periodLabel}</span>
            </div>
          </div>
          <div style={{ textAlign: "right", paddingTop: 8 }}>
            <div style={{ fontSize: 13, letterSpacing: "0.08em", textTransform: "uppercase", color: theme.muted, fontWeight: 600 }}>Personality</div>
            <div style={{ fontSize: 28, fontWeight: 700, marginTop: 8, color: theme.text, maxWidth: 260, lineHeight: 1.15 }}>{personality}</div>
          </div>
        </div>

        {/* Stat hero row */}
        <div style={{ display: "grid", gridTemplateColumns: "1.3fr 1fr 1fr 1fr", gap: 0, marginBottom: 36, border: `1px solid ${hexToRgba(theme.text, 0.25)}` }}>
          {[
            { label: "Minutes", value: totalMinutes.toLocaleString(), accent: theme.primary },
            { label: "Tracks", value: trackCount.toLocaleString(), accent: theme.text },
            { label: "Artists", value: uniqueArtists.toLocaleString(), accent: theme.text },
            { label: "Discovery", value: `${discoveryScore}/100`, accent: theme.text },
          ].map((s, idx) => (
            <div key={s.label} style={{ padding: "22px 20px", background: idx === 0 ? theme.surface : "transparent", borderLeft: idx > 0 ? `1px solid ${hexToRgba(theme.text, 0.2)}` : "none" }}>
              <div style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase", color: theme.muted, fontWeight: 600, marginBottom: 10 }}>{s.label}</div>
              <div style={{ fontSize: s.label === "Minutes" ? 44 : 34, fontWeight: 700, color: s.accent, lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Top songs */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12, borderBottom: `1px solid ${hexToRgba(theme.text, 0.2)}`, paddingBottom: 10 }}>
            <div style={{ fontSize: 14, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: theme.muted }}>Top Tracks</div>
            <div style={{ fontSize: 13, color: theme.muted, fontVariantNumeric: "tabular-nums" }}>{topSongs.length ? `${topSongs.length} most played` : "No plays yet"}</div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 0, flex: 1 }}>
            {loading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <div key={i} style={{ height: 72, borderBottom: `1px solid ${hexToRgba(theme.text, 0.14)}`, background: i % 2 === 0 ? theme.surface : "transparent" }} />
              ))
            ) : topSongs.length > 0 ? (
              topSongs.map((song, i) => {
                const w = Math.max(8, ((song.plays || 0) / maxPlays) * 100);
                return (
                  <div key={`${song.title}-${i}`} style={{ display: "flex", alignItems: "center", gap: 16, padding: "16px 14px", borderBottom: `1px solid ${hexToRgba(theme.text, 0.18)}`, position: "relative", overflow: "hidden" }}>
                    <div style={{ position: "absolute", left: 0, bottom: 0, height: 3, width: `${w}%`, background: theme.primary }} />
                    <div style={{ width: 38, fontSize: 22, fontWeight: 700, color: i === 0 ? theme.primary : theme.muted, fontVariantNumeric: "tabular-nums" }}>{String(i + 1).padStart(2, "0")}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 24, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", lineHeight: 1.2 }}>{song.title || "Unknown Track"}</div>
                      <div style={{ fontSize: 15, color: theme.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", marginTop: 2 }}>{song.artist || "Unknown Artist"}</div>
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 600, color: i === 0 ? theme.primary : theme.muted, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{song.plays} plays</div>
                  </div>
                );
              })
            ) : (
              <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", border: `1px dashed ${hexToRgba(theme.text, 0.25)}`, color: theme.muted, fontSize: 20 }}>
                Listen to a few tracks to build your replay.
              </div>
            )}
          </div>
        </div>

        {/* Bottom row */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginTop: 28, gap: 24 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: theme.muted, marginBottom: 10 }}>Top Artists</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {(topArtists.length ? topArtists : [{ artist: "No data yet" }]).map((a, i) => (
                <span key={`${a.artist}-${i}`} style={{ padding: "8px 14px", background: i === 0 ? theme.primary : "transparent", border: `1px solid ${i === 0 ? theme.primary : hexToRgba(theme.text, 0.25)}`, fontSize: 14, fontWeight: 600, color: i === 0 ? theme.bg : theme.text, maxWidth: 220, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {a.artist}
                </span>
              ))}
            </div>
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div style={{ fontSize: 34, fontWeight: 700, letterSpacing: "-0.04em" }}>strumm</div>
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
