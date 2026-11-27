"use client";

import { useEffect, useState, useRef, useMemo } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import { usePlayerStore } from "web/store/usePlayerStore";
import { useThemeStore } from "web/store/useThemeStore";
import { Search, Play, Plus, Heart, Radio, FolderHeart, User, HelpCircle, X, Loader2, FolderPlus, Shuffle, Check, ShieldAlert } from "lucide-react";
import { Song, Playlist, PodcastShow } from "@strumm/types";
import { motion, AnimatePresence } from "framer-motion";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText } from "web/lib/api";
import { searchYouTube, getPlaylistItems } from "web/lib/search";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_MEDIUM } from "web/lib/media";
import SafePodcastImage from "web/components/SafePodcastImage";
import JsonLdList from "web/components/JsonLdList";
import { useNotificationStore } from "web/store/useNotificationStore";
import {
  pushRecentSearch,
  readRecentSearches,
  writeRecentSearches,
} from "web/lib/recent-searches";
import Link from "next/link";

interface SearchResults {
  songs: Song[];
  playlists: Playlist[];
  podcasts: PodcastShow[];
  users: any[];
  artists: any[];
  albums: any[];
}

/**
 * A failed search must not be rendered next to the previous query's results —
 * that reads as "here is what we found" instead of "this did not run".
 */
function emptySearchResults(): SearchResults {
  return { songs: [], playlists: [], podcasts: [], users: [], artists: [], albums: [] };
}

/** mm:ss, or an em dash when the provider gave no usable duration. */
function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

export default function SearchPage() {
  const { token, user } = useAuthStore();
  const { playSong, playSongAndContinue, addToQueue, queue, currentSong, isRadio, triggerRadio } = usePlayerStore();
  const { show } = useNotificationStore();
  
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  // A failed search and an empty result set are different messages. Without
  // this, an outage rendered as "No records found".
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchRetry, setSearchRetry] = useState(0);
  const [trending] = useState<string[]>(["Lofi Beats", "Indian Classical", "Rain Ambient", "Electronic Focus", "Jazz Cafe"]);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [activeFilter, setActiveFilter] = useState<"All" | "Songs" | "Artists" | "Albums" | "Podcasts" | "Playlists" | "Profiles">("All");
  const searchCacheRef = useRef<Record<string, any>>({});
  
  // Curation results: songs found inside the user's own playlists
  interface CurationSong extends Song {
    fromPlaylist: string;
  }
  const [curationSongs, setCurationSongs] = useState<CurationSong[]>([]);
  const [isLoadingCuration, setIsLoadingCuration] = useState(false);
  const [curationError, setCurationError] = useState<string | null>(null);
  const { isAnimated } = useThemeStore();
  
  const [results, setResults] = useState<{
    songs: Song[];
    playlists: Playlist[];
    podcasts: PodcastShow[];
    users: any[];
    artists: any[];
    albums: any[];
  }>({
    songs: [],
    playlists: [],
    podcasts: [],
    users: [],
    artists: [],
    albums: []
  });

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchFailedNotified = useRef(false);

  // Playlist addition states & effects
  const [userPlaylists, setUserPlaylists] = useState<Playlist[]>([]);
  const [addingToPlaylistSong, setAddingToPlaylistSong] = useState<Song | null>(null);

  // Album tracks state
  const [selectedAlbum, setSelectedAlbum] = useState<any | null>(null);
  const [albumTracks, setAlbumTracks] = useState<Song[]>([]);
  const [loadingAlbumTracks, setLoadingAlbumTracks] = useState(false);

  // Fetch album tracks when selectedAlbum changes (via Invidious playlist endpoint)
  useEffect(() => {
    if (!selectedAlbum) {
      setAlbumTracks([]);
      return;
    }
    const loadTracks = async () => {
      setLoadingAlbumTracks(true);
      try {
        const tracks = await getPlaylistItems(selectedAlbum.id);
        if (tracks.length > 0) {
          setAlbumTracks(tracks);
        } else {
          show("No tracks found for this album/playlist.", "warning");
        }
      } catch (e) {
        show("Failed to load album tracks.", "error");
      } finally {
        setLoadingAlbumTracks(false);
      }
    };
    loadTracks();
  }, [selectedAlbum]);

  const handlePlayAlbum = () => {
    if (albumTracks.length === 0) return;
    playSong(albumTracks[0], albumTracks);
  };

  const handleShuffleAlbum = () => {
    if (albumTracks.length === 0) return;
    const shuffled = [...albumTracks].sort(() => Math.random() - 0.5);
    playSong(shuffled[0], shuffled);
  };

  const loadUserPlaylists = async () => {
    if (!user) return;
    try {
      const response = await authFetch(apiUrl("/playlists"), {
        headers: { "Authorization": `Bearer ${token}` }
      });
      const json = await response.json();
      if (json.success && json.data) {
        setUserPlaylists(json.data);
      }
    } catch (e) {
      console.warn("Unable to fetch playlists for search selection.");
    }
  };

  useEffect(() => {
    loadUserPlaylists();
  }, [token]);

  // Curation search: find matching songs inside the user's own playlists.
  // Runs in parallel with the normal search so curation results stream in
  // independently and appear first ("From your curation" section).
  useEffect(() => {
    if (!query.trim() || !user || !token) {
      setCurationSongs([]);
      setIsLoadingCuration(false);
      setCurationError(null);
      return;
    }

    let cancelled = false;
    const q = query.trim().toLowerCase();

    const timer = setTimeout(async () => {
      setIsLoadingCuration(true);
      setCurationError(null);
      try {
        // Fetch user's playlists
        const response = await authFetch(apiUrl("/playlists"), {
          headers: { "Authorization": `Bearer ${token}` }
        });
        const json = await response.json();
        if (!json.success || !json.data) {
          if (!cancelled) { setCurationSongs([]); setIsLoadingCuration(false); }
          return;
        }

        const playlists: Playlist[] = json.data;
        const matchedSongs: CurationSong[] = [];
        const seenIds = new Set<string>();

        for (const playlist of playlists) {
          if (cancelled) break;
          const songs = playlist.songs || [];
          for (const song of songs) {
            const title = (song.title || "").toLowerCase();
            const artist = (song.artist || "").toLowerCase();
            if (title.includes(q) || artist.includes(q)) {
              if (!seenIds.has(song.videoId)) {
                seenIds.add(song.videoId);
                matchedSongs.push({ ...song, fromPlaylist: playlist.name });
              }
            }
          }
        }

        if (!cancelled) {
          setCurationSongs(matchedSongs);
          setIsLoadingCuration(false);
        }
      } catch (e) {
        if (!cancelled) {
          setCurationError("Unable to search your curations.");
          setIsLoadingCuration(false);
        }
      }
    }, 300); // Faster debounce so curation appears before normal search

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, user, token]);

  const handleAddSongToPlaylist = async (playlistId: string, song: Song) => {
    try {
      const response = await authFetch(apiUrl(`/playlists/${encodeURIComponent(playlistId)}/songs`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ song })
      });
      const json = await response.json();
      if (json.success) {
        show(`Added "${song.title}" to playlist!`, "success");
        setAddingToPlaylistSong(null);
        loadUserPlaylists();
      } else {
        show(json.error || "Failed to add song to playlist.", json.error?.includes("already") ? "warning" : "error");
      }
    } catch (e) {
      show("Failed to connect to backend server.", "error");
    }
  };

  // 1. Keyboard shortcut: Ctrl + K to focus search
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // 2. Load recent searches from localStorage
  useEffect(() => {
    setRecentSearches(readRecentSearches());
  }, []);

  // 3. Search query debounce and execution with local cache
  // Uses Invidious API directly from the browser — no backend hop.
  useEffect(() => {
    if (!query.trim()) {
      setResults(emptySearchResults());
      setSearchError(null);
      setLoading(false);
      return;
    }

    const categoryParam = activeFilter === "All" ? "" : activeFilter.toLowerCase();
    const cacheKey = `${query.trim()}:${categoryParam}`;

    if (searchCacheRef.current[cacheKey]) {
      setResults(searchCacheRef.current[cacheKey]);
      setSearchError(null);
      setLoading(false);
      return;
    }

    // `cancelled` is the race guard. The debounce timer is cleared on every
    // query/filter change, but a request that has already left the browser
    // cannot be aborted through this path — so a slow "ab" search could land
    // after a fast "abc" search and overwrite the newer results with stale
    // ones. Every write below is gated on this effect still being current.
    let cancelled = false;

    const timer = setTimeout(async () => {
      setLoading(true);
      setSearchError(null);
      try {
        const q = cleanText(query, 120);

        if (activeFilter === "Profiles") {
          // User search still goes through backend (local MongoDB)
          const response = await authFetch(apiUrl(`/users/search?q=${encodeURIComponent(q)}`));
          const json = await response.json().catch(() => null);
          if (cancelled) return;
          if (json?.success) {
            const fetchedResults = {
              songs: [], playlists: [], podcasts: [], users: json.data || [], artists: [], albums: []
            };
            setResults(fetchedResults);
            searchCacheRef.current[cacheKey] = fetchedResults;
          } else {
            // Previously swallowed, which rendered as "No records found".
            setResults(emptySearchResults());
            setSearchError(json?.error || "Profile search failed. Please try again.");
          }
        } else {
          // Client-side search via Invidious API
          const type = getInvidiousTypeParam(activeFilter);
          const youtubeResults = await searchYouTube({ query: q, type });
          if (cancelled) return;

          // Fetch podcasts from backend (separate route, not /search)
          let podcasts: PodcastShow[] = [];
          if (activeFilter === "All" || activeFilter === "Podcasts") {
            try {
              const podRes = await authFetch(apiUrl(`/podcasts/shows?query=${encodeURIComponent(q)}&limit=6`));
              const podJson = await podRes.json();
              if (podJson.success) {
                podcasts = podJson.data || [];
              }
            } catch { /* podcast search offline */ }
          }

          // Fetch local Strumm playlists from backend (separate route, not /search)
          let playlists: Playlist[] = [];
          if (activeFilter === "All" || activeFilter === "Playlists") {
            try {
              const plRes = await authFetch(apiUrl(`/playlists/search?q=${encodeURIComponent(q)}`));
              const plJson = await plRes.json();
              if (plJson.success) {
                playlists = plJson.data || [];
              }
            } catch { /* playlist search offline */ }
          }

          // Detect external search failure (YouTube + Invidious both returned empty)
          const hasExternalResults =
            (youtubeResults.songs && youtubeResults.songs.length > 0) ||
            (youtubeResults.artists && youtubeResults.artists.length > 0) ||
            (youtubeResults.albums && youtubeResults.albums.length > 0);

          if (
            !hasExternalResults &&
            (activeFilter === "All" || activeFilter === "Songs" || activeFilter === "Artists" || activeFilter === "Albums") &&
            !searchFailedNotified.current
          ) {
            searchFailedNotified.current = true;
            show(
              "YouTube search is temporarily unavailable — song, artist, and album results may be limited. Podcasts and playlists are unaffected.",
              "warning",
              6000,
            );
          }

          const fetchedResults = {
            songs: youtubeResults.songs || [],
            playlists,
            podcasts,
            users: [],
            artists: youtubeResults.artists || [],
            albums: youtubeResults.albums || [],
          };
          setResults(fetchedResults);
          searchCacheRef.current[cacheKey] = fetchedResults;

          if (query.trim().length >= 2) {
            saveRecentSearch(query.trim());
          }
        }
      } catch (err) {
        if (cancelled) return;
        console.warn("Search request failed.", err);
        setResults(emptySearchResults());
        setSearchError(
          "Search is unavailable right now. Check your connection and try again.",
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, activeFilter, searchRetry]);

  function getInvidiousTypeParam(filter: string): "video" | "playlist" | "channel" | "all" {
    switch (filter) {
      case "Songs": return "video";
      case "Albums": return "playlist";
      case "Artists": return "channel";
      case "Playlists": return "playlist";
      default: return "all";
    }
  }

  // 4. Save recent searches
  const saveRecentSearch = (term: string) => {
    const updated = pushRecentSearch(readRecentSearches(), term);
    writeRecentSearches(updated);
    setRecentSearches(updated);
  };

  const handleSelectSearchTerm = (term: string) => {
    setQuery(term);
    saveRecentSearch(term);
  };

  const clearRecentSearch = (term: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = recentSearches.filter((t) => t !== term);
    setRecentSearches(updated);
    writeRecentSearches(updated);
  };

  const handleLikeSong = async (song: Song) => {
    try {
      const response = await authFetch(apiUrl("/liked"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify(song)
      });
      const json = await response.json();
      if (json.success) {
        show(json.data.message, "success");
      }
    } catch (e) {
      show("Failed to update liked songs.", "error");
    }
  };

  // Stagger animation variants for search result grids
  const staggerContainerVariants = {
    hidden: { opacity: 0 },
    show: {
      opacity: 1,
      transition: {
        staggerChildren: 0.06,
        delayChildren: 0.05,
      },
    },
  };

  const staggerItemVariants = {
    hidden: { opacity: 0, y: 12 },
    show: {
      opacity: 1,
      y: 0,
      transition: {
        type: "spring" as const,
        stiffness: 200,
        damping: 20,
      },
    },
  };

  // Memoized MusicGroup JSON-LD for artist results — individual <script> per artist
  const artistSchemas = useMemo(() =>
    results.artists.map((artist: any) => ({
      "@context": "https://schema.org",
      "@type": "MusicGroup",
      name: artist.name,
      ...(artist.thumbnail ? { image: { "@type": "ImageObject", url: artist.thumbnail } } : {}),
    })),
    [results.artists]
  );

  // Memoized MusicAlbum JSON-LD for album results — individual <script> per album
  const albumSchemas = useMemo(() =>
    results.albums.map((album: any) => ({
      "@context": "https://schema.org",
      "@type": "MusicAlbum",
      name: album.title || album.name,
      byArtist: {
        "@type": "MusicGroup",
        name: album.artist,
      },
      ...(album.thumbnail ? { image: { "@type": "ImageObject", url: album.thumbnail } } : {}),
      ...(album.year ? { datePublished: album.year } : {}),
    })),
    [results.albums]
  );

  return (
    <div className="space-y-10 max-w-6xl soft-enter">
      {/* Individual JSON-LD script tags for each artist */}
      <JsonLdList schemas={artistSchemas} />
      {/* Individual JSON-LD script tags for each album */}
      <JsonLdList schemas={albumSchemas} />

      <header className="reform-panel p-6 sm:p-8">
        <span className="reform-chip">Universal Portal</span>
        <h1 className="reform-heading-xl text-text mt-3">
          Search <span className="text-primary">Directory</span>
        </h1>
        <p className="mt-3 text-sm sm:text-base text-muted font-medium max-w-2xl">
          Find songs, artists, albums, podcasts, playlists, and profiles in one bold sweep.
        </p>
      </header>

      {/* Input */}
      <div className="relative">
        <Search className="absolute left-5 top-1/2 -translate-y-1/2 w-5 h-5 text-primary" />
        <input
          ref={searchInputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search songs, artists, playlists, podcasts, curators..."
          className="reform-input w-full pl-14 pr-28 py-4 sm:py-5 text-base sm:text-lg font-bold placeholder:text-muted/70 shadow-lg"
        />
        <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center gap-2">
          {query && (
            <button
              onClick={() => setQuery("")}
              className="p-2 hover:bg-primary/10 text-muted hover:text-primary rounded-xl border border-transparent hover:border-primary/30 transition"
            >
              <X className="w-4.5 h-4.5" />
            </button>
          )}
          <span className="hidden sm:inline-block px-2.5 py-1.5 text-[10px] font-extrabold tracking-wider text-primary bg-primary/10 border border-primary/30 rounded-lg select-none">
            CTRL+K
          </span>
        </div>
      </div>

      {/* Filter Pills */}
      <div className="flex flex-wrap gap-2 overflow-x-auto pb-1 scrollbar-none">
        {(["All", "Songs", "Artists", "Albums", "Podcasts", "Playlists", "Profiles"] as const).map((filter) => (
          <button
            key={filter}
            onClick={() => setActiveFilter(filter)}
            className={`px-4 py-1.5 text-xs font-semibold rounded-full border transition cursor-pointer select-none whitespace-nowrap ${
              activeFilter === filter
                ? "bg-primary border-primary text-text shadow-lg"
                : "bg-surface/50 border-border/60 text-muted hover:border-border hover:text-text"
            }`}
          >
            {filter}
          </button>
        ))}
      </div>

      {/* Main Results / Recommendations */}
      <AnimatePresence mode="wait">
        {!query.trim() ? (
          <motion.div
            key="suggestions"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
            className="grid grid-cols-1 md:grid-cols-2 gap-10"
          >
            {/* Recent searches */}
            {recentSearches.length > 0 && (
              <div className="space-y-4">
                <h2 className="font-editorial text-lg text-text border-b border-border/20 pb-2">
                  Recent Curations
                </h2>
                <div className="space-y-1">
                  {recentSearches.map((term) => (
                    <div
                      key={term}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleSelectSearchTerm(term)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          handleSelectSearchTerm(term);
                        }
                      }}
                      className="flex items-center justify-between p-3 rounded-lg bg-surface/30 hover:bg-surface border border-border/20 hover:border-border/60 text-sm text-text cursor-pointer transition select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                    >
                      <span className="font-medium">{term}</span>
                      <button
                        onClick={(e) => clearRecentSearch(term, e)}
                        aria-label={`Remove "${term}" from recent searches`}
                        className="p-1 hover:bg-surface-elevated text-muted hover:text-text rounded transition"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Trending terms */}
            <div className="space-y-4">
              <h2 className="font-editorial text-lg text-text border-b border-border/20 pb-2">
                Trending Waves
              </h2>
              <div className="flex flex-wrap gap-2.5">
                {trending.map((term) => (
                  <button
                    key={term}
                    onClick={() => handleSelectSearchTerm(term)}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-surface/40 hover:bg-primary/10 border border-border/40 hover:border-primary/20 text-muted hover:text-primary transition cursor-pointer select-none"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="results"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="space-y-10"
          >
            {loading && (
              <div className="flex items-center justify-center py-6 gap-2 text-xs text-muted">
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
                <span>Searching archives...</span>
              </div>
            )}

            {!loading && searchError && (
              <div
                role="alert"
                className="text-center py-16 space-y-2 border border-red-500/30 rounded-xl bg-red-500/5"
              >
                <ShieldAlert className="w-8 h-8 text-red-400 mx-auto" />
                <p className="font-editorial text-lg text-text">Search didn&apos;t complete</p>
                <p className="text-xs text-muted max-w-sm mx-auto">{searchError}</p>
                <button
                  onClick={() => {
                    // Re-run the effect for the same query, bypassing the cache.
                    setSearchRetry((n) => n + 1);
                  }}
                  className="mt-3 px-4 py-2 bg-surface-elevated hover:bg-surface border border-border text-text text-xs font-semibold rounded-lg transition cursor-pointer"
                >
                  Try again
                </button>
              </div>
            )}

            {!loading &&
              !searchError &&
              (results.songs || []).length === 0 &&
              (results.playlists || []).length === 0 &&
              (results.podcasts || []).length === 0 &&
              (results.users || []).length === 0 &&
              (results.artists || []).length === 0 &&
              (results.albums || []).length === 0 && (
                <div className="text-center py-16 space-y-2 border border-dashed border-border/60 rounded-xl bg-surface/20">
                  <HelpCircle className="w-8 h-8 text-muted mx-auto" />
                  <p className="font-editorial text-lg text-text">No records found</p>
                  <p className="text-xs text-muted max-w-xs mx-auto">
                    Try checking spelling or exploring trending search terms.
                  </p>
                </div>
              )}

            {/* From your curation — songs from your own playlists */}
            {curationSongs.length > 0 || isLoadingCuration && (
              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-4 border-b border-border/20 pb-2">
                  <h2 className="font-editorial text-xl text-text">
                    From Your Curation
                  </h2>
                  <span className="text-[11px] text-muted font-mono flex-shrink-0">
                    {curationSongs.length} {curationSongs.length === 1 ? "match" : "matches"}
                  </span>
                </div>
                <motion.div
                  initial={isAnimated ? "hidden" : undefined}
                  animate={isAnimated ? "show" : undefined}
                  variants={staggerContainerVariants}
                  className="space-y-1.5"
                >
                  {isLoadingCuration ? (
                    // One-by-one skeleton loaders
                    [1, 2, 3, 4, 5].map((i) => (
                      <motion.div
                        key={i}
                        initial={isAnimated ? "hidden" : undefined}
                        animate={isAnimated ? "show" : undefined}
                        variants={staggerItemVariants}
                        className="flex items-center gap-3 p-2.5 rounded-xl border border-border/40 bg-surface/40 animate-pulse"
                      >
                        <div className="w-10 h-10 rounded-lg bg-border/40 animate-pulse flex-shrink-0" />
                        <div className="min-w-0 flex-grow space-y-1">
                          <div className="h-3 w-3/4 bg-border/40 rounded animate-pulse" />
                          <div className="h-3 w-1/2 bg-border/40 rounded animate-pulse" />
                        </div>
                      </motion.div>
                    ))
                  ) : (
                    curationSongs.map((song) => {
                      const title = cleanText(song.title || "", 200);
                      const artist = cleanText(song.artist || "", 120);
                      const playlistName = song.fromPlaylist || "Your playlist";
                      return (
                        <motion.div
                          key={song.videoId}
                          initial={isAnimated ? "hidden" : undefined}
                          animate={isAnimated ? "show" : undefined}
                          variants={staggerItemVariants}
                          className="flex flex-wrap items-center gap-3 p-2.5 rounded-xl border border-border/40 bg-surface/40 hover:bg-surface hover:border-border/80 transition group"
                        >
                          <div className="relative w-10 h-10 rounded-lg overflow-hidden flex-shrink-0 shadow">
                            <SongArtwork song={song} className="w-full h-full" quality={ARTWORK_QUALITY_MEDIUM} />
                            <button
                              onClick={() => playSongAndContinue(song)}
                              aria-label={`Play ${title} by ${artist}`}
                              className="absolute inset-0 bg-black/60 flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
                            >
                              <Play className="w-4 h-4 text-white fill-current" />
                            </button>
                          </div>
                          <div className="min-w-0 flex-grow text-left">
                            <div className="text-sm font-semibold truncate">{title}</div>
                            <div className="text-xs text-muted truncate mt-0.5">
                              {artist}
                              <span className="text-muted/70 ml-1">• {playlistName}</span>
                            </div>
                          </div>
                          <button
                            onClick={() => triggerRadio(song.videoId)}
                            className="p-1.5 hover:bg-surface-elevated text-muted hover:text-primary rounded-lg transition"
                            title="Start Radio from this song"
                          >
                            <Radio className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleLikeSong(song)}
                            className="p-1.5 hover:bg-surface-elevated text-muted hover:text-primary rounded-lg transition"
                            title="Like track"
                          >
                            <Heart className="w-4 h-4" />
                          </button>
                          {(() => {
                            const isInQueue = queue.some((item) => item.videoId === song.videoId);
                            return (
                              <button
                                onClick={() => !isInQueue && addToQueue(song)}
                                className={`p-1.5 rounded-lg transition ${isInQueue ? "text-muted/40 cursor-default" : "hover:bg-surface-elevated text-muted hover:text-text cursor-pointer"}`}
                                title={isInQueue ? "Added to queue" : "Add to queue"}
                              >
                                {isInQueue ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                              </button>
                            );
                          })()}
                          <button
                            onClick={() => setAddingToPlaylistSong(song)}
                            className="p-1.5 hover:bg-surface-elevated text-muted hover:text-accent rounded-lg transition"
                            title="Add to playlist"
                          >
                            <FolderPlus className="w-4 h-4" />
                          </button>
                        </motion.div>
                      )
                    })
                  )}
                </motion.div>
                {curationError && (
                  <p className="text-xs text-red-400">{curationError}</p>
                )}
              </div>
            )}

            {/* Render Song Matches */}
            {(activeFilter === "All" || activeFilter === "Songs") && results.songs.length > 0 && (
              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-4 border-b border-border/20 pb-2">
                  <h2 className="font-editorial text-xl text-text">
                    Song Results
                  </h2>
                  <span className="text-[11px] text-muted font-mono flex-shrink-0">
                    {results.songs.length} {results.songs.length === 1 ? "match" : "matches"}
                  </span>
                </div>
                <motion.div
                  variants={staggerContainerVariants}
                  initial="hidden"
                  animate="show"
                  className="space-y-1.5"
                >
                  {results.songs.map((song) => {
                    // Result text arrives from several providers and can carry
                    // HTML entities (`&amp;`, `&#39;`, `&quot;`). The player
                    // store decodes them on the way into the queue, so the
                    // player showed clean titles while this list showed the raw
                    // entities — the same song rendered two different ways.
                    const title = cleanText(song.title || "", 200);
                    const artist = cleanText(song.artist || "", 120);
                    const album = cleanText(song.metadata?.album || "", 120);
                    const isCurrent = currentSong?.videoId === song.videoId;
                    return (
                    <motion.div
                      key={song.videoId}
                      variants={staggerItemVariants}
                      className={`flex flex-wrap items-center gap-3.5 p-2.5 rounded-xl border transition group relative ${
                        isCurrent
                          ? "bg-primary/10 border-primary/40"
                          : "bg-surface/40 border-border/40 hover:bg-surface hover:border-border/80"
                      }`}
                    >
                      <div className="relative w-10 h-10 rounded-lg overflow-hidden flex-shrink-0 shadow">
                         <SongArtwork song={song} className="w-full h-full" quality={ARTWORK_QUALITY_MEDIUM} />
                        <button
                          onClick={() => playSongAndContinue(song)}
                          aria-label={`Play ${title} by ${artist}`}
                          className="absolute inset-0 bg-black/60 flex items-center justify-center opacity-0 group-hover:opacity-100 transition cursor-pointer"
                        >
                          <Play className="w-4 h-4 text-white fill-current" />
                        </button>
                      </div>
                      <div className="min-w-0 flex-grow text-left">
                        <div className={`text-sm font-semibold truncate ${isCurrent ? "text-primary" : "text-text"}`}>
                          {title}
                        </div>
                        <div className="text-xs text-muted truncate mt-0.5">
                          {artist}
                          {album && <span className="text-muted/70"> &middot; {album}</span>}
                        </div>
                      </div>
                      {isCurrent && (
                        <span className="text-[10px] uppercase tracking-widest text-primary flex-shrink-0 hidden sm:inline">
                          Playing
                        </span>
                      )}
                      {song.duration > 0 && (
                        <span className="text-[11px] font-mono text-muted flex-shrink-0 hidden sm:inline">
                          {formatDuration(song.duration)}
                        </span>
                      )}
                      <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition">
                        <button
                          onClick={() => triggerRadio(song.videoId)}
                          className={`p-1.5 rounded-lg transition ${isRadio ? "text-primary text-glow" : "hover:bg-surface-elevated text-muted hover:text-primary"}`}
                          title={isRadio ? "Radio active" : "Start Radio from this song"}
                        >
                          <Radio className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleLikeSong(song)}
                          className="p-1.5 hover:bg-surface-elevated text-muted hover:text-primary rounded-lg transition"
                          title="Like track"
                        >
                          <Heart className="w-4 h-4" />
                        </button>
                        {(() => {
                          const isInQueue = queue.some((item) => item.videoId === song.videoId);
                          return (
                            <button
                              onClick={() => !isInQueue && addToQueue(song)}
                              className={`p-1.5 rounded-lg transition ${isInQueue ? "text-muted/40 cursor-default" : "hover:bg-surface-elevated text-muted hover:text-text cursor-pointer"}`}
                              title={isInQueue ? "Added to queue" : "Add to queue"}
                            >
                              {isInQueue ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                            </button>
                          );
                        })()}
                        <button
                          onClick={() => setAddingToPlaylistSong(song)}
                          className="p-1.5 hover:bg-surface-elevated text-muted hover:text-accent rounded-lg transition"
                          title="Add to playlist"
                        >
                          <FolderPlus className="w-4 h-4" />
                        </button>
                      </div>
                    </motion.div>
                    );
                  })}
                </motion.div>
              </div>
            )}

            {/* Render Artists */}
            {(activeFilter === "All" || activeFilter === "Artists") && results.artists && results.artists.length > 0 && (
              <div className="space-y-4">
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2">
                  Artists
                </h2>
                <motion.div
                  variants={staggerContainerVariants}
                  initial="hidden"
                  animate="show"
                  className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4"
                >
                  {results.artists.map((artist) => (
                    <motion.div
                      key={artist.id}
                      variants={staggerItemVariants}
                      className="p-4 bg-surface/30 border border-border/40 rounded-xl hover:bg-surface hover:border-border/80 transition text-center"
                    >
                      <div className="w-16 h-16 rounded-full bg-surface-elevated overflow-hidden border border-border/60 mx-auto relative shadow flex items-center justify-center">
                        {artist.thumbnail ? (
                          <img src={artist.thumbnail} alt={artist.name} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        ) : (
                          <User className="w-6 h-6 text-accent/65" />
                        )}
                      </div>
                      <div className="text-xs font-semibold text-text mt-3.5 truncate leading-tight">
                        {artist.name}
                      </div>
                    </motion.div>
                  ))}
                </motion.div>
              </div>
            )}

            {/* Render Albums */}
            {(activeFilter === "All" || activeFilter === "Albums") && results.albums && results.albums.length > 0 && (
              <div className="space-y-4">
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2">
                  Albums
                </h2>
                <motion.div
                  variants={staggerContainerVariants}
                  initial="hidden"
                  animate="show"
                  className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4"
                >
                  {results.albums.map((album) => (
                    <motion.div
                      key={album.id}
                      variants={staggerItemVariants}
                      onClick={() => setSelectedAlbum(album)}
                      className="p-3 bg-surface/30 border border-border/40 rounded-xl hover:bg-surface hover:border-border/80 transition text-left font-sans cursor-pointer"
                    >
                      <div className="w-full aspect-square rounded-lg bg-surface-elevated overflow-hidden border border-border/40 shadow relative">
                        {album.thumbnail ? (
                          <img src={album.thumbnail} alt={album.title} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        ) : (
                          <FolderHeart className="w-8 h-8 text-accent/60 mx-auto mt-8" />
                        )}
                      </div>
                      <div className="font-editorial text-sm text-text font-bold mt-3.5 truncate">
                        {album.title}
                      </div>
                      <div className="text-[10px] text-muted truncate mt-1">
                        By {album.artist} {album.year ? `• ${album.year}` : ""}
                      </div>
                    </motion.div>
                  ))}
                </motion.div>
              </div>
            )}

            {/* Render Playlists */}
            {(activeFilter === "All" || activeFilter === "Playlists") && results.playlists.length > 0 && (
              <div className="space-y-4">
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2">
                  Shared Playlists
                </h2>
                <motion.div
                  variants={staggerContainerVariants}
                  initial="hidden"
                  animate="show"
                  className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4"
                >
                  {results.playlists.map((playlist) => (
                    <motion.div
                      key={playlist.id}
                      variants={staggerItemVariants}
                    >
                      <Link
                        href={`/playlist/${playlist.id}`}
                        className="p-3 bg-surface/30 border border-border/40 rounded-xl hover:bg-surface hover:border-border/80 transition text-left block"
                      >
                      <div className="w-full aspect-square rounded-lg bg-surface-elevated flex items-center justify-center border border-border/40 overflow-hidden relative shadow">
                        <FolderHeart className="w-8 h-8 text-accent/60" />
                      </div>
                      <div className="font-editorial text-sm text-text font-bold mt-3.5 truncate">
                        {playlist.name}
                      </div>
                      <div className="text-[10px] text-muted truncate mt-1">
                        {playlist.followers || 0} followers
                      </div>
                      </Link>
                    </motion.div>
                  ))}
                </motion.div>
              </div>
            )}

            {/* Render Podcast Shows */}
            {(activeFilter === "All" || activeFilter === "Podcasts") && results.podcasts.length > 0 && (
              <div className="space-y-4">
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2">
                  Podcast Feeds
                </h2>
                <motion.div
                  variants={staggerContainerVariants}
                  initial="hidden"
                  animate="show"
                  className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4"
                >
                  {results.podcasts.map((podcast) => (
                    <motion.div
                      key={podcast.id}
                      variants={staggerItemVariants}
                    >
                      <Link
                        href={`/podcasts/show/${podcast.id}`}
                        className="p-3 bg-surface/30 border border-border/40 rounded-xl hover:bg-surface hover:border-border/80 transition text-left block"
                      >
                      <div className="w-full aspect-square rounded-lg bg-surface-elevated overflow-hidden border border-border/40 shadow relative">
                        <SafePodcastImage
                          src={podcast.image}
                          alt={podcast.title}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute right-2 bottom-2 p-1.5 bg-black/60 rounded-full">
                          <Radio className="w-3.5 h-3.5 text-primary" />
                        </div>
                      </div>
                      <div className="font-editorial text-sm text-text font-bold mt-3.5 truncate">
                        {podcast.title}
                      </div>
                      <div className="text-[10px] text-muted truncate mt-1">
                        By {podcast.author}
                      </div>
                      </Link>
                    </motion.div>
                  ))}
                </motion.div>
              </div>
            )}

            {/* Render Users / Curators */}
            {(activeFilter === "All" || activeFilter === "Profiles") && results.users.length > 0 && (
              <div className="space-y-4">
                <h2 className="font-editorial text-xl text-text border-b border-border/20 pb-2">
                  Strumm Curators
                </h2>
                <motion.div
                  variants={staggerContainerVariants}
                  initial="hidden"
                  animate="show"
                  className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4"
                >
                  {results.users.map((curator) => (
                    <motion.div
                      key={curator.id}
                      variants={staggerItemVariants}
                    >
                      <Link
                        href={`/profile?username=${curator.username}`}
                        className="p-4 bg-surface/30 border border-border/40 rounded-xl hover:bg-surface hover:border-border/80 transition text-center block"
                      >
                      <div className="w-16 h-16 rounded-full bg-surface-elevated overflow-hidden border border-border/60 mx-auto relative shadow flex items-center justify-center">
                        {curator.avatar ? (
                          <img src={curator.avatar} alt={curator.displayName} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                        ) : (
                          <User className="w-6 h-6 text-accent/65" />
                        )}
                      </div>
                      <div className="text-xs font-semibold text-text mt-3.5 truncate leading-tight">
                        {curator.displayName}
                      </div>
                      <div className="text-[9px] text-muted truncate mt-0.5">
                        @{curator.username}
                      </div>
                      </Link>
                    </motion.div>
                  ))}
                </motion.div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
      {/* Add to Playlist Modal */}
      <AnimatePresence>
        {addingToPlaylistSong && (
          <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-surface border border-border/80 rounded-xl p-6 max-w-sm w-full shadow-2xl space-y-4 relative"
            >
              <div className="flex justify-between items-center border-b border-border/20 pb-3">
                <h2 className="font-editorial text-lg text-text font-bold">Add to Playlist</h2>
                <button
                  onClick={() => setAddingToPlaylistSong(null)}
                  className="p-1 hover:bg-surface-elevated text-muted hover:text-text rounded-md transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-3 max-h-60 overflow-y-auto">
                {userPlaylists.length === 0 ? (
                  <p className="text-xs text-muted py-4 text-center italic">No playlists created yet. Create one in the Playlists section!</p>
                ) : (
                  userPlaylists.map((playlist) => (
                    <button
                      key={playlist.id}
                      onClick={() => handleAddSongToPlaylist(playlist.id, addingToPlaylistSong)}
                      className="w-full text-left p-3 rounded-lg bg-surface-elevated hover:bg-primary/10 border border-border/40 hover:border-primary/20 transition cursor-pointer text-sm font-semibold text-text flex items-center justify-between"
                    >
                      <span>{playlist.name}</span>
                      <span className="text-[10px] text-muted">{playlist.songs.length} tracks</span>
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Album Tracks Overlay/Modal */}
      <AnimatePresence>
        {selectedAlbum && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-surface border border-border/80 rounded-2xl p-6 max-w-2xl w-full shadow-2xl space-y-6 relative flex flex-col max-h-[85vh] overflow-hidden"
            >
              {/* Header section */}
              <div className="flex justify-between items-start gap-4">
                <div className="flex gap-4 min-w-0">
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-lg bg-surface-elevated overflow-hidden border border-border/40 shadow-md relative flex-shrink-0">
                    {selectedAlbum.thumbnail ? (
                      <img src={selectedAlbum.thumbnail} alt={selectedAlbum.title} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-muted">
                        <FolderHeart className="w-8 h-8 text-accent/60" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex flex-col justify-center text-left">
                    <span className="reform-chip">
                      Album Release
                    </span>
                    <h3 className="font-editorial text-xl sm:text-2xl text-text font-bold leading-tight mt-1 truncate">
                      {selectedAlbum.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-muted mt-1 truncate">
                      By {selectedAlbum.artist} {selectedAlbum.year ? `• ${selectedAlbum.year}` : ""}
                    </p>
                    <div className="flex gap-2.5 mt-3 flex-wrap">
                      <button
                        onClick={handlePlayAlbum}
                        disabled={loadingAlbumTracks || albumTracks.length === 0}
                        className="px-4 py-1.5 bg-primary hover:bg-primary/90 disabled:opacity-50 text-white text-xs font-semibold rounded-lg flex items-center gap-1.5 transition cursor-pointer select-none"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Play
                      </button>
                      <button
                        onClick={handleShuffleAlbum}
                        disabled={loadingAlbumTracks || albumTracks.length === 0}
                        className="px-4 py-1.5 bg-surface-elevated hover:bg-surface-elevated/80 border border-border/40 disabled:opacity-50 text-text text-xs font-semibold rounded-lg flex items-center gap-1.5 transition cursor-pointer select-none"
                      >
                        <Shuffle className="w-3.5 h-3.5" />
                        Shuffle
                      </button>
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedAlbum(null)}
                  className="p-1.5 hover:bg-surface-elevated text-muted hover:text-text rounded-md transition cursor-pointer flex-shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Tracks List */}
              <div className="flex-1 overflow-y-auto space-y-2 pr-1 text-left min-h-[200px]">
                {loadingAlbumTracks ? (
                  <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted">
                    <Loader2 className="w-8 h-8 animate-spin text-primary" />
                    <span className="text-xs uppercase tracking-widest">Retrieving tracklists...</span>
                  </div>
                ) : albumTracks.length === 0 ? (
                  <p className="text-xs text-muted py-12 text-center italic">No songs found in this album.</p>
                ) : (
                  albumTracks.map((song, idx) => {
                    return (
                      <div
                        key={song.videoId}
                        className="flex items-center justify-between p-2.5 rounded-xl bg-surface-elevated/20 border border-border/20 hover:border-border/60 hover:bg-surface-elevated/40 transition group gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="text-xs font-mono text-muted w-5 text-center flex-shrink-0">{idx + 1}</span>
                          <button
                            onClick={() => playSong(song, albumTracks)}
                            className="p-1.5 bg-primary/10 border border-primary/20 text-primary hover:bg-primary hover:text-white rounded-lg transition flex-shrink-0"
                          >
                            <Play className="w-3 h-3 fill-current" />
                          </button>
                          <div className="min-w-0 text-left">
                            <span className="text-xs sm:text-sm font-semibold text-text block truncate">{song.title}</span>
                            <span className="text-[10px] text-muted block truncate mt-0.5">{song.artist}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 flex-shrink-0">
                          <span className="text-[11px] font-mono text-muted">{formatDuration(song.duration)}</span>
                          <div className="flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition">
                            <button
                              onClick={() => handleLikeSong(song)}
                              className="p-1 hover:bg-surface-elevated text-muted hover:text-primary rounded-md transition"
                              title="Like track"
                            >
                              <Heart className="w-3.5 h-3.5" />
                            </button>
                            {(() => {
                              const isInQueue = queue.some((item) => item.videoId === song.videoId);
                              return (
                                <button
                                  onClick={() => !isInQueue && addToQueue(song)}
                                  className={`p-1 rounded-md transition ${isInQueue ? "text-muted/40 cursor-default" : "hover:bg-surface-elevated text-muted hover:text-text cursor-pointer"}`}
                                  title={isInQueue ? "Added to queue" : "Add to queue"}
                                >
                                  {isInQueue ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                                </button>
                              );
                            })()}
                            <button
                              onClick={() => {
                                setAddingToPlaylistSong(song);
                              }}
                              className="p-1 hover:bg-surface-elevated text-muted hover:text-accent rounded-md transition"
                              title="Add to playlist"
                            >
                              <FolderPlus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
