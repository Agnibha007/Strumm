"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  HardDrive,
  ListMusic,
  Play,
  Radio,
  RefreshCw,
  Search,
  Trash2,
  WifiOff,
} from "lucide-react";
import { Song } from "@strumm/types";
import SafePodcastImage from "web/components/SafePodcastImage";
import { authFetch } from "web/lib/auth-client";
import { apiUrl } from "web/lib/api";
import { usePlayerStore } from "web/store/usePlayerStore";
import { playHostAudioUrl } from "web/lib/host-audio";
import {
  formatDownloadSize,
  listAllDownloads,
  removePodcastDownload,
  removeSongDownload,
  preparePodcastDownloadPlayback,
  prepareSongDownloadPlayback,
  type PodcastDownloadRecord,
} from "web/lib/podcast-downloads";

type StorageEstimate = {
  usage?: number;
  quota?: number;
};

type DownloadGroup = {
  key: string;
  name: string;
  type: "podcast" | "playlist" | "song";
  thumbnail: string;
  records: PodcastDownloadRecord[];
};

function collectionFor(record: PodcastDownloadRecord) {
  const type = record.collectionType || "podcast";
  const name = record.collectionName || record.showTitle || (type === "song" ? "Songs" : "Podcasts");
  const id = record.collectionId || record.episodeId;
  return { type, name, id, key: type + ":" + id + ":" + name };
}

function isSongRecord(record: PodcastDownloadRecord) {
  return record.collectionType === "song" || record.contentType === "song" || record.id.startsWith("song-");
}

export default function DownloadsPage() {
  const { playSong, setPodcastMode, setPlayerError } = usePlayerStore();
  const [downloads, setDownloads] = useState<PodcastDownloadRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [storageEstimate, setStorageEstimate] = useState<StorageEstimate | null>(null);
  const [online, setOnline] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [mp3ExportingId, setMp3ExportingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  const refreshDownloads = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const records = await listAllDownloads();
      setDownloads(records);
      if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
        const estimate = await navigator.storage.estimate().catch(() => null);
        if (estimate) setStorageEstimate(estimate);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to read this device's offline library.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshDownloads();
    const updateOnline = () => setOnline(navigator.onLine);
    updateOnline();
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    window.addEventListener("strumm:downloads-changed", refreshDownloads);
    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
      window.removeEventListener("strumm:downloads-changed", refreshDownloads);
    };
  }, [refreshDownloads]);

  const filteredDownloads = useMemo(() => {
    const query = search.trim().toLowerCase();
    return downloads.filter((record) => {
      // Music downloads have been removed — only podcast downloads remain
      if (isSongRecord(record)) return false;
      if (!query) return true;
      return [
        record.title,
        record.showTitle,
        record.collectionName,
        record.sourcePlaylistName,
      ].some((value) => value?.toLowerCase().includes(query));
    });
  }, [downloads, search]);

  const groups = useMemo<DownloadGroup[]>(() => {
    const grouped = new Map<string, DownloadGroup>();
    for (const record of filteredDownloads) {
      const collection = collectionFor(record);
      const existing = grouped.get(collection.key);
      if (existing) {
        existing.records.push(record);
      } else {
        grouped.set(collection.key, {
          key: collection.key,
          name: collection.name,
          type: collection.type,
          thumbnail: record.thumbnail,
          records: [record],
        });
      }
    }

    return [...grouped.values()]
      .map((group) => ({
        ...group,
        records: group.records.sort((a, b) => b.savedAt - a.savedAt),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredDownloads]);

  const handlePlay = (record: PodcastDownloadRecord) => {
    const songRecord = isSongRecord(record);
    const actualVideoId = record.videoId || record.episodeId || record.id.replace(/^song-/, "");
    const playbackUrl = songRecord
      ? prepareSongDownloadPlayback(actualVideoId, record.blob)
      : preparePodcastDownloadPlayback(record.id, record.blob);
    const song: Song = {
      videoId: songRecord ? actualVideoId : record.id,
      title: record.title,
      artist: songRecord ? (record.showTitle || "Unknown Artist") : (record.showTitle || "Podcast"),
      thumbnail: record.thumbnail,
      duration: record.duration,
      metadata: {
        album: record.showTitle || (songRecord ? "Downloaded Songs" : "Podcasts"),
        audioUrl: record.audioUrl,
        mediaType: "audio",
      },
    };
    setPodcastMode(songRecord ? "audio" : "audio");
    setPlayerError(null);
    playSong(song, [song]);
    void playHostAudioUrl(playbackUrl).catch(() => {
      setPlayerError(songRecord ? "Unable to start this downloaded song. Tap Play in the player to retry." : "Unable to start this downloaded episode. Tap Play in the player to retry.");
    });
  };

  const handleRemove = async (record: PodcastDownloadRecord) => {
    setRemovingId(record.id);
    setError(null);
    try {
      if (isSongRecord(record)) {
        await removeSongDownload(record.videoId || record.episodeId || record.id.replace(/^song-/, ""));
      } else {
        await removePodcastDownload(record.id);
      }
      setDownloads((current) => current.filter((item) => item.id !== record.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove this download.");
    } finally {
      setRemovingId(null);
    }
  };

  const handleMp3Export = async (record: PodcastDownloadRecord) => {
    setMp3ExportingId(record.id);
    setError(null);
    try {
      let mp3Blob: Blob;
      const mimeType = (record.mimeType || record.blob.type || "").split(";")[0].trim().toLowerCase();
      if (mimeType === "audio/mpeg" || mimeType === "audio/mp3") {
        mp3Blob = record.blob;
      } else {
        const form = new FormData();
        form.append("file", record.blob, isSongRecord(record) ? "song-audio" : "podcast-audio");
        form.append("title", record.title);
        const response = await authFetch(apiUrl("/podcasts/convert/mp3"), {
          method: "POST",
          body: form,
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          throw new Error(body?.detail || body?.error || "Unable to convert this audio to MP3.");
        }
        mp3Blob = await response.blob();
      }

      if (!mp3Blob.size) throw new Error("The MP3 file is empty.");
      const url = URL.createObjectURL(mp3Blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = (record.title.replace(/[\\/:*?"<>|]/g, "-").trim() || (isSongRecord(record) ? "song" : "podcast-episode")) + ".mp3";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to export this audio as MP3.");
    } finally {
      setMp3ExportingId(null);
    }
  };

  // Export the playlist the record belongs to as a Spotify-/YTM-compatible CSV.
  // The backend emits a header row of ``title,artist,album`` which both
  // Spotify and YouTube Music accept when importing a CSV. A single export is
  // allowed per user per day; the backend enforces that quota.
  const handlePlaylistExport = async (record: PodcastDownloadRecord) => {
    const playlistId = record.sourcePlaylistId || (record.collectionType === "playlist" ? record.collectionId : undefined);
    if (!playlistId) return;

    try {
      const res = await authFetch(apiUrl(`/playlists/${encodeURIComponent(playlistId)}/export`));
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.detail?.includes("Daily playlist export limit")) {
          alert("You have already exported a playlist today. Daily limit reached.");
          return;
        }
        throw new Error(json?.error || json?.detail || "Could not export this playlist.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `strumm-playlist-${playlistId}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      alert("Could not export this playlist. Try again when you're back online.");
    }
  };


  const totalSize = downloads.reduce((total, record) => total + record.size, 0);
  const podcastCount = downloads.filter((record) => !isSongRecord(record) && (record.collectionType || "podcast") !== "playlist").length;
  const songCount = downloads.filter((record) => isSongRecord(record)).length;
  const playlistCount = downloads.filter((record) => record.collectionType === "playlist").length;

  const toggleGroup = (key: string) => {
    setExpandedGroups((current) => ({ ...current, [key]: current[key] === false }));
  };

  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-8 md:px-0 md:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-3">
          <Link href="/" className="inline-flex items-center gap-2 text-xs font-semibold text-muted transition hover:text-text">
            <ArrowLeft className="h-4 w-4" />
            Home
          </Link>
          <div>
            <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-primary">Your device library</p>
            <h1 className="font-editorial text-4xl font-bold tracking-tight text-text md:text-5xl">Downloads</h1>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
              Podcast episodes saved for offline listening stay on this browser and device.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-border/60 bg-surface/60 px-3.5 py-2.5 text-xs font-semibold text-muted">
          {online ? <HardDrive className="h-4 w-4 text-primary" /> : <WifiOff className="h-4 w-4 text-primary" />}
          {online ? "Offline-ready library" : "You're offline"}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border/60 bg-surface/40 p-4">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Items saved</p>
          <p className="mt-2 text-2xl font-bold text-text">{downloads.length}</p>
        </div>
        <div className="rounded-xl border border-border/60 bg-surface/40 p-4">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Download size</p>
          <p className="mt-2 text-2xl font-bold text-text">{formatDownloadSize(totalSize)}</p>
          <p className="mt-1 text-[10px] text-muted">
            {podcastCount} podcast episode{podcastCount === 1 ? "" : "s"}{playlistCount ? " · " + playlistCount + " playlist item" + (playlistCount === 1 ? "" : "s") : ""}
          </p>
        </div>
        <div className="rounded-xl border border-border/60 bg-surface/40 p-4">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">Browser storage used</p>
          <p className="mt-2 text-2xl font-bold text-text">
            {storageEstimate?.usage !== undefined ? formatDownloadSize(storageEstimate.usage) : "—"}
          </p>
          {storageEstimate?.quota !== undefined && (
            <p className="mt-1 text-[10px] text-muted">Estimated limit: {formatDownloadSize(storageEstimate.quota)}</p>
          )}
        </div>
      </div>

      {!online && (
        <div className="flex items-start gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm text-text">
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <p className="leading-relaxed">You&apos;re offline. Saved episodes can play now; other tracks need an internet connection.</p>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm leading-relaxed text-primary" role="alert">{error}</div>
      )}

      {error && (
        <div className="flex justify-start">
          <button
            type="button"
            onClick={() => void refreshDownloads()}
            className="inline-flex items-center gap-2 rounded-lg border border-border/70 px-4 py-2.5 text-xs font-semibold text-muted transition hover:bg-surface-elevated hover:text-text"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {!loading && downloads.length > 0 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search downloaded songs, podcasts, or episodes"
            aria-label="Search downloads"
            className="w-full rounded-xl border border-border/60 bg-surface/40 py-3 pl-10 pr-4 text-sm text-text outline-none transition placeholder:text-muted focus:border-primary/60"
          />
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-border/50 bg-surface/30 py-20 text-center text-sm text-muted">Loading offline library…</div>
      ) : downloads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border/70 bg-surface/20 px-6 py-16 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-border/60 bg-surface">
            <Download className="h-6 w-6 text-primary" />
          </div>
          <h2 className="font-editorial text-2xl font-bold text-text">Nothing saved yet</h2>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted">
            Download songs or podcast episodes and keep them ready for offline listening.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <Link href="/" className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-xs font-semibold text-[var(--text-on-primary)] transition hover:bg-primary-hover">
              <Play className="h-4 w-4 fill-current" />
              Browse music
            </Link>
            <Link href="/podcasts" className="inline-flex items-center gap-2 rounded-lg border border-border/70 px-4 py-2.5 text-xs font-semibold text-muted transition hover:bg-surface-elevated hover:text-text">
              <Radio className="h-4 w-4" />
              Browse podcasts
            </Link>
          </div>
        </div>
      ) : filteredDownloads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border/70 bg-surface/20 px-6 py-12 text-center">
          <Search className="mx-auto mb-3 h-6 w-6 text-muted" />
          <h2 className="font-editorial text-xl font-bold text-text">No matching downloads</h2>
          <p className="mt-2 text-sm text-muted">Try a different song, podcast, or episode title.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((group) => {
            const expanded = expandedGroups[group.key] !== false;
            const groupSize = group.records.reduce((total, record) => total + record.size, 0);
            return (
              <section key={group.key} className="overflow-hidden rounded-2xl border border-border/60 bg-surface/30">
                <button
                  type="button"
                  onClick={() => toggleGroup(group.key)}
                  aria-expanded={expanded}
                  className="flex w-full items-center gap-3 p-4 text-left transition hover:bg-surface/60 sm:p-5"
                >
                  {expanded ? <ChevronDown className="h-4 w-4 shrink-0 text-muted" /> : <ChevronRight className="h-4 w-4 shrink-0 text-muted" />}
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-border/50 bg-surface">
                    {group.thumbnail ? (
                      <SafePodcastImage src={group.thumbnail} alt={group.name} loading="lazy" decoding="async" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        {group.type === "playlist" ? <ListMusic className="h-6 w-6 text-muted" /> : group.type === "song" ? <Play className="h-6 w-6 text-muted" /> : <Radio className="h-6 w-6 text-muted" />}
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-primary">
                      {group.type === "playlist" ? "Playlist downloads" : group.type === "song" ? "Songs" : "Podcast"}
                    </span>
                    <h2 className="truncate font-editorial text-lg font-bold text-text sm:text-xl">{group.name}</h2>
                    <p className="mt-1 text-xs text-muted">
                      {group.records.length} episode{group.records.length === 1 ? "" : "s"} · {formatDownloadSize(groupSize)}
                    </p>
                  </div>
                </button>

                {expanded && (
                  <div className="space-y-2 border-t border-border/50 p-3 sm:p-4">
                    {group.records.map((record) => {
                      const songRecord = isSongRecord(record);
                      return (
                      <article key={record.id} className="flex flex-col gap-3 rounded-xl border border-border/40 bg-background/40 p-3 sm:flex-row sm:items-center sm:gap-4">
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-sm font-semibold text-text">{record.title}</h3>
                          <p className="mt-1 truncate text-xs text-muted">{songRecord ? (record.showTitle || "Unknown Artist") : (record.showTitle || group.name)}</p>
                          {record.sourceProvider && (
                            <div className="mt-1 space-y-1 text-[11px] text-muted">
                              {record.sourceUrl && (
                                <a href={record.sourceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex text-primary hover:underline">
                                  Source: {record.sourceProvider === "yt-dlp" ? "YouTube (yt-dlp)" : record.sourceProvider === "browser-wasm" ? "YouTube (browser WASM)" : "Direct source"}
                                </a>
                              )}
                            </div>
                          )}
                          {record.license && (
                            <p className="mt-1 truncate text-[11px] text-muted">
                              Track licence: {record.license}
                              {record.licenseUrl && <> · <a href={record.licenseUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">View licence</a></>}
                            </p>
                          )}
                          {record.attribution && <p className="mt-1 text-[11px] leading-relaxed text-muted">{record.attribution}</p>}
                          {record.copyrightLine && <p className="mt-1 truncate text-[11px] text-muted">{record.copyrightLine}</p>}
                          {record.producerCopyrightLine && <p className="mt-1 truncate text-[11px] text-muted">{record.producerCopyrightLine}</p>}
                          {record.sourcePlaylistName && group.type !== "playlist" && (
                            <p className="mt-1 truncate text-[11px] text-muted">Playlist: {record.sourcePlaylistName}</p>
                          )}
                          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                            <span>{formatDownloadSize(record.size)}</span>
                            {record.duration > 0 && <span>{Math.floor(record.duration / 60)} min</span>}
                            <span>Saved {new Date(record.savedAt).toLocaleDateString()}</span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <button type="button" onClick={() => handlePlay(record)} className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-xs font-semibold text-[var(--text-on-primary)] transition hover:bg-primary-hover">
                            <Play className="h-3.5 w-3.5 fill-current" />
                            Play
                          </button>
                          {record.collectionType === "playlist" && (
                            <button
                              type="button"
                              onClick={() => handlePlaylistExport(record)}
                              className="inline-flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2.5 text-xs font-semibold text-muted transition hover:bg-surface-elevated hover:text-text"
                              aria-label={"Export " + record.title + " as CSV"}
                            >
                              <ListMusic className="h-3.5 w-3.5" />
                              Export CSV
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleMp3Export(record)}
                            disabled={mp3ExportingId === record.id}
                            className="inline-flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2.5 text-xs font-semibold text-muted transition hover:bg-surface-elevated hover:text-text disabled:opacity-50"
                            aria-label={(songRecord ? "Download " : "Export ") + record.title + " as MP3"}
                          >
                            <Download className="h-3.5 w-3.5" />
                            {mp3ExportingId === record.id ? "Preparing…" : "MP3"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRemove(record)}
                            disabled={removingId === record.id}
                            className="inline-flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2.5 text-xs font-semibold text-muted transition hover:bg-surface-elevated hover:text-text disabled:opacity-50"
                            aria-label={"Remove " + record.title}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {removingId === record.id ? "Removing…" : "Remove"}
                          </button>
                        </div>
                      </article>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
