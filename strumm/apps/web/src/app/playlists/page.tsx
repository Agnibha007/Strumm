"use client";

import { useEffect, useState } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import dynamic from "next/dynamic";
import { Plus, BookOpen, FilePlus2, Upload, X, Search, ShieldAlert, FileDown, Loader2 } from "lucide-react";
import { Playlist } from "@strumm/types";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText } from "web/lib/api";
import { useRouter } from "next/navigation";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_HIGH } from "web/lib/media";

const PlaylistImport = dynamic(() => import("web/components/PlaylistImport"), {
  loading: () => (
    <div className="p-4 bg-surface/30 border border-border/40 rounded-lg animate-pulse">
      <div className="h-4 w-40 bg-border/40 rounded mb-3" />
      <div className="h-10 bg-border/30 rounded" />
    </div>
  ),
  ssr: false,
});

export default function PlaylistsPage() {
  const { token, user } = useAuthStore();
  const router = useRouter();
  const [userPlaylists, setUserPlaylists] = useState<Playlist[]>([]);
  const [createMode, setCreateMode] = useState<null | "choose" | "empty" | "import">(null);
  const [loading, setLoading] = useState(true);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [newPlaylistDescription, setNewPlaylistDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  // Distinguishes "your collection is empty" from "we could not load it".
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [openingPlaylistId, setOpeningPlaylistId] = useState<string | null>(null);

  const filteredPlaylists = userPlaylists.filter(
    (p) =>
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.description && p.description.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const loadPlaylists = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await authFetch(apiUrl("/playlists"), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      const json = await response.json().catch(() => null);
      if (json?.success && Array.isArray(json.data)) {
        setUserPlaylists(json.data);
      } else if (!json) {
        setLoadError("The playlist server sent a response we could not read.");
      } else {
        setLoadError(json.error || json.detail || "Could not load your playlists.");
      }
    } catch (e) {
      // A failed load used to look identical to "you have no playlists", which
      // could make someone think their collection had been deleted.
      setLoadError("Could not reach the playlist server. Check your connection.");
    } finally {
      setLoading(false);
    }
  };

  const retryPlaylists = () => {
    setLoading(true);
    void loadPlaylists();
  };

  const handleExportCsv = async (playlist: Playlist) => {
    setExportingId(playlist.id);
    setExportError(null);
    try {
      const response = await authFetch(apiUrl(`/playlists/${playlist.id}/export`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(json?.error || json?.detail || "Could not export this playlist.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `strumm-playlist-${playlist.id}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setExportError("Could not export this playlist. Try again when you're back online.");
    } finally {
      setExportingId(null);
    }
  };

  useEffect(() => {
    loadPlaylists();
  }, [user]);

  const handleCreateEmptyPlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlaylistName.trim()) return;

    setCreating(true);
    try {
      const response = await authFetch(apiUrl("/playlists"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          name: cleanText(newPlaylistName, 120),
          description: cleanText(newPlaylistDescription || "Personal playlist.", 1000)
        })
      });
      const json = await response.json();
      if (json.success && json.data) {
        setCreateMode(null);
        setNewPlaylistName("");
        setNewPlaylistDescription("");
        router.push(`/playlist/${json.data.id}`);
      } else {
        alert(json.error || "Failed to create playlist.");
      }
    } catch (e) {
      alert("Failed to connect to backend server.");
    } finally {
      setCreating(false);
    }
  };

  const PlaylistSkeleton = () => (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {Array.from({ length: 6 }).map((_, idx) => (
        <div key={idx} className="p-4 rounded-lg border border-border/40 bg-surface/30 space-y-4">
          <div className="w-full aspect-square rounded-lg bg-border/40 animate-pulse" />
          <div className="space-y-2">
            <div className="h-4 w-3/4 rounded bg-border/50 animate-pulse" />
            <div className="h-3 w-24 rounded bg-border/40 animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="space-y-10 soft-enter">
      {/* Header */}
      <header className="reform-panel p-6 sm:p-8 flex flex-col sm:flex-row sm:justify-between sm:items-end gap-5">
        <div>
          <span className="reform-chip">Library</span>
          <h1 className="reform-heading-xl text-text mt-3">
            Playlists
          </h1>
          <p className="mt-3 text-sm text-muted max-w-xl">
            Build, import, and manage your playlists.
          </p>
        </div>
        
        <button
          onClick={() => setCreateMode("choose")}
          className="flex items-center justify-center gap-2 px-5 py-3 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] text-xs font-semibold cursor-pointer transition"
        >
          <Plus className="w-4 h-4" />
          Create Playlist
        </button>
      </header>

      {createMode && (
        <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between border-b border-border/20 pb-3">
            <h3 className="font-editorial text-xl text-text">
              {createMode === "choose" ? "Create Playlist" : createMode === "empty" ? "Empty Playlist" : "Import Playlist"}
            </h3>
            <button
              onClick={() => setCreateMode(null)}
              className="p-1.5 text-muted hover:text-text hover:bg-surface-elevated rounded transition"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {createMode === "choose" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <button
                onClick={() => setCreateMode("empty")}
                className="p-5 rounded-lg bg-background/40 border border-border/50 hover:border-primary/40 hover:bg-surface-elevated/50 text-left transition cursor-pointer"
              >
                <FilePlus2 className="w-5 h-5 text-primary mb-4" />
                <div className="font-editorial text-lg text-text font-bold">Start Empty</div>
                <div className="text-xs text-muted mt-1">Create a clean playlist and add tracks from search.</div>
              </button>
              <button
                onClick={() => setCreateMode("import")}
                className="p-5 rounded-lg bg-background/40 border border-border/50 hover:border-primary/40 hover:bg-surface-elevated/50 text-left transition cursor-pointer"
              >
                <Upload className="w-5 h-5 text-primary mb-4" />
                <div className="font-editorial text-lg text-text font-bold">Import Playlist</div>
                <div className="text-xs text-muted mt-1">Bring in a CSV, Spotify link, or YouTube Music link.</div>
              </button>
            </div>
          )}

          {createMode === "empty" && (
            <form onSubmit={handleCreateEmptyPlaylist} className="space-y-4 max-w-xl">
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold">Name</label>
                <input
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50"
                  placeholder="Late night archive"
                  required
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-muted mb-1.5 font-semibold">Description</label>
                <textarea
                  value={newPlaylistDescription}
                  onChange={(e) => setNewPlaylistDescription(e.target.value)}
                  className="w-full bg-background border border-border rounded-lg px-3 py-2.5 text-sm text-text focus:outline-none focus:border-primary/50"
                  rows={3}
                  placeholder="A short note for this curation."
                />
              </div>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-2 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] text-xs font-semibold rounded-lg flex items-center gap-2 cursor-pointer transition disabled:opacity-50"
              >
                {creating ? "Creating..." : "Create Empty Playlist"}
              </button>
            </form>
          )}

          {createMode === "import" && (
            <PlaylistImport onImported={loadPlaylists} />
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 items-start">
        <div className="bg-surface border border-border/60 rounded-xl p-6 space-y-4">
          <h2 className="font-editorial text-xl text-text border-b border-border pb-2">
            Your playlists
          </h2>

          {loading ? (
            <PlaylistSkeleton />
          ) : loadError ? (
            <div
              role="alert"
              className="text-center py-10 border border-red-500/30 rounded-xl bg-red-500/5 space-y-2"
            >
              <ShieldAlert className="w-8 h-8 text-red-400 mx-auto" />
              <p className="font-editorial text-base text-text">
                Couldn&apos;t load your playlists
              </p>
              <p className="text-[11px] text-muted max-w-xs mx-auto">{loadError}</p>
              <button
                onClick={retryPlaylists}
                className="mt-2 px-4 py-2 bg-surface-elevated hover:bg-surface border border-border text-text text-xs font-semibold rounded-lg transition cursor-pointer"
              >
                Try again
              </button>
            </div>
          ) : exportError ? (
            <div
              role="alert"
              className="text-center py-10 border border-amber-500/30 rounded-xl bg-amber-500/5 space-y-2"
            >
              <ShieldAlert className="w-8 h-8 text-amber-400 mx-auto" />
              <p className="font-editorial text-base text-text">Couldn&apos;t export this playlist</p>
              <p className="text-[11px] text-muted max-w-xs mx-auto">{exportError}</p>
            </div>
          ) : userPlaylists.length === 0 ? (
            <p className="text-xs text-muted italic py-6">No playlists found. Build a custom record folder.</p>
          ) : (
            <div className="space-y-4">
              {userPlaylists.length > 0 && (
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <Search className="h-4 w-4 text-muted" />
                  </div>
                  <input
                    type="text"
                    placeholder="Search curations by name or description..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full bg-background/50 border border-border/60 hover:border-border/80 focus:border-primary/50 rounded-xl pl-9 pr-9 py-2 text-xs text-text focus:outline-none transition shadow-sm"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery("")}
                      className="absolute inset-y-0 right-0 pr-3 flex items-center text-muted hover:text-text cursor-pointer"
                      title="Clear search"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              )}

              {filteredPlaylists.length === 0 ? (
                <div className="text-center py-10 border border-dashed border-border/40 rounded-xl bg-background/10">
                  <Search className="w-8 h-8 text-muted mx-auto mb-2" />
                  <p className="font-editorial text-base text-text">No playlists match your search</p>
                  <p className="text-[11px] text-muted">Try typing a different name or keyword.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {filteredPlaylists.map((p) => {
                    const isOpening = openingPlaylistId === p.id;
                    return (
                    <div
                      key={p.id}
                      onClick={() => {
                        setOpeningPlaylistId(p.id);
                        router.push(`/playlist/${p.id}`);
                      }}
                      aria-busy={isOpening}
                      className={`p-4 rounded-lg bg-background/40 border text-left cursor-pointer transition group soft-enter hover:-translate-y-0.5 ${
                        isOpening
                          ? "border-primary bg-surface-elevated/60"
                          : "border-border/40 hover:border-primary/40 hover:bg-surface-elevated/40"
                      }`}
                    >
                      <div className="w-full aspect-square rounded-lg bg-surface-elevated overflow-hidden border border-border/40 shadow relative mb-4">
                        {isOpening && (
                          <div className="absolute inset-0 z-10 bg-background/70 flex flex-col items-center justify-center gap-2">
                            <Loader2 className="w-6 h-6 text-primary animate-spin" />
                            <span className="text-[11px] font-mono uppercase tracking-wider text-text">Opening…</span>
                          </div>
                        )}
                        {p.songs.length === 1 ? (
                          <SongArtwork song={p.songs[0]} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                        ) : p.songs.length === 2 ? (
                          <div className="grid grid-cols-2 w-full h-full">
                            <SongArtwork song={p.songs[0]} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                            <SongArtwork song={p.songs[1]} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                          </div>
                        ) : p.songs.length === 3 ? (
                          <div className="grid grid-cols-2 grid-rows-2 w-full h-full">
                            <div className="col-span-2 row-span-1 w-full h-full overflow-hidden">
                              <SongArtwork song={p.songs[0]} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                            </div>
                            <div className="col-span-1 w-full h-full overflow-hidden">
                              <SongArtwork song={p.songs[1]} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                            </div>
                            <div className="col-span-1 w-full h-full overflow-hidden">
                              <SongArtwork song={p.songs[2]} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                            </div>
                          </div>
                        ) : p.songs.length >= 4 ? (
                          <div className="grid grid-cols-2 grid-rows-2 w-full h-full">
                            {p.songs.slice(0, 4).map((song, idx) => (
                              <SongArtwork key={`${song.videoId}-${idx}`} song={song} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_HIGH} />
                            ))}
                          </div>
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <BookOpen className="w-10 h-10 text-accent/50" />
                          </div>
                        )}
                      </div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-editorial text-lg text-text font-bold leading-tight truncate group-hover:text-primary transition">{p.name}</div>
                          <div className="text-xs text-muted mt-1">{p.songs.length} songs</div>
                        </div>
                        <div className="flex items-center gap-2 flex-shrink-0 mt-1">
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleExportCsv(p);
                            }}
                            disabled={exportingId === p.id || p.songs.length === 0}
                            title={p.songs.length === 0 ? "Add tracks before exporting" : "Export playlist as CSV"}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-surface-elevated hover:bg-surface border border-border/60 hover:border-primary/40 text-text text-[11px] font-semibold rounded-lg transition disabled:opacity-50 cursor-pointer"
                          >
                            <FileDown className="w-3.5 h-3.5" />
                            {exportingId === p.id ? "Exporting…" : "Export CSV"}
                          </button>
                          <BookOpen className="w-4 h-4 text-muted group-hover:text-primary transition flex-shrink-0 mt-1" />
                        </div>
                      </div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
