"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useAuthStore } from "web/store/useAuthStore";
import { signOut, useSession } from "next-auth/react";
import { useThemeStore } from "web/store/useThemeStore";
import { usePathname, useRouter } from "next/navigation";
import BrandLogo from "web/components/BrandLogo";
import dynamic from "next/dynamic";
import { ChevronLeft, ChevronRight, Search, ChevronDown, Loader2, Play, Plus, X, LogOut, Download } from "lucide-react";
import { isPublicRoute, loginUrlFor, safeRedirectPath } from "web/lib/routes";
import { isNativeApp } from "web/lib/nativeApp";
import { Song, ThemeType } from "@strumm/types";
import { useUserAvatar } from "web/lib/useUserAvatar";
import { searchYouTube } from "web/lib/search";
import { usePlayerStore } from "web/store/usePlayerStore";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_THUMBNAIL } from "web/lib/media";

const Navigation = dynamic(() => import("web/components/Navigation"), {
  ssr: false,
});

const FriendActivitySidebar = dynamic(() => import("web/components/FriendActivitySidebar"), {
  ssr: false,
});

const QUICK_THEMES: Array<{ value: ThemeType; label: string }> = [
  { value: "Obsidian", label: "Signal" },
  { value: "Paper", label: "Paper" },
  { value: "Aurora", label: "Acid" },
  { value: "Ocean Drive", label: "Cobalt" },
  { value: "Monochrome", label: "Mono" },
  { value: "Black Cherry", label: "Cherry" },
  { value: "Vinyl Classic", label: "Vinyl" },
  { value: "Cyberpunk", label: "Cyber" },
  { value: "Sunset Blvd", label: "Sunset" },
  { value: "Sage Forest", label: "Sage" },
  { value: "Midnight Amethyst", label: "Amethyst" },
  { value: "Custom", label: "Custom" },
];

export default function AuthWrapper({ children }: { children: React.ReactNode }) {
  const { data: session, status: sessionStatus } = useSession();
  const { user, fetchProfile, login, logout } = useAuthStore();
  const avatarUrl = useUserAvatar(user);
  const [loading, setLoading] = useState(true);
  const [showDownload, setShowDownload] = useState(false);
  useEffect(() => {
    setShowDownload(!isNativeApp());
  }, []);
  const [sessionResolved, setSessionResolved] = useState(false);
  const sessionInvalidated = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchContainerMobileRef = useRef<HTMLDivElement>(null);
  const userMenuRef = useRef<HTMLDivElement>(null);
  // The header renders a mobile and a desktop copy of the account menu; both
  // must count as "inside" or a tap on a menu item is treated as an outside
  // click, unmounting the menu before the item's click event can fire.
  const userMenuMobileRef = useRef<HTMLDivElement>(null);
  const pathname = usePathname();
  const router = useRouter();
  const { customImage, currentTheme, setTheme } = useThemeStore();
  const { playSongAndContinue, addToQueue } = usePlayerStore();

  const [topSearch, setTopSearch] = useState("");
  const [searchResults, setSearchResults] = useState<Song[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTrigger, setSearchTrigger] = useState(0);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  // Debounced inline search powering the topbar overlay (no /search page).
  useEffect(() => {
    const q = topSearch.trim();
    if (!q) {
      setSearchResults([]);
      setSearchError(null);
      setIsSearching(false);
      return;
    }

    let cancelled = false;
    setIsSearching(true);
    setSearchError(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await searchYouTube({ query: q, type: "video" });
        if (cancelled) return;
        setSearchResults(res.songs || []);
      } catch {
        if (cancelled) return;
        setSearchResults([]);
        setSearchError("Search is unavailable right now.");
      } finally {
        if (!cancelled) setIsSearching(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [topSearch, searchTrigger]);

  // Allow empty-state CTAs anywhere in the app to focus the global search bar.
  useEffect(() => {
    const focusSearch = () => {
      searchInputRef.current?.focus();
      setSearchOpen(true);
    };
    window.addEventListener("strumm:focus-search", focusSearch);
    return () => window.removeEventListener("strumm:focus-search", focusSearch);
  }, []);

  // Close search overlay on outside click
  useEffect(() => {
    if (!searchOpen) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      // Both the desktop and mobile search bars exist in the tree (one is
      // CSS-hidden per viewport); a tap inside EITHER must not close the
      // dropdown on mousedown — that unmounts it before the row's click fires.
      const inside =
        (searchContainerRef.current && searchContainerRef.current.contains(target)) ||
        (searchContainerMobileRef.current && searchContainerMobileRef.current.contains(target));
      if (!inside) {
        setSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [searchOpen]);

  const isTopSearchLoading = isSearching;

  // Circle activity sidebar collapse state
  const [isCircleCollapsed, setIsCircleCollapsed] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("strumm-circle-collapsed") === "true";
    }
    return false;
  });

  useEffect(() => {
    localStorage.setItem("strumm-circle-collapsed", String(isCircleCollapsed));
    window.dispatchEvent(new Event("strumm:circle-collapsed"));
  }, [isCircleCollapsed]);

  // Global keyboard shortcuts: `/` focuses top search, `Escape` closes user menu
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (document.activeElement?.tagName || "").toUpperCase();
        const isEditable = (document.activeElement as HTMLElement | null)?.isContentEditable;
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !isEditable) {
          if (searchInputRef.current) {
            e.preventDefault();
            searchInputRef.current.focus();
          }
        }
      } else if (e.key === "Escape") {
        if (userMenuOpen) setUserMenuOpen(false);
        if (searchOpen) setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [userMenuOpen, searchOpen]);

  // Close user menu on outside click
  useEffect(() => {
    if (!userMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inside =
        (userMenuRef.current && userMenuRef.current.contains(target)) ||
        (userMenuMobileRef.current && userMenuMobileRef.current.contains(target));
      if (!inside) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [userMenuOpen]);

  useEffect(() => {
    if (sessionStatus !== "loading") {
      setSessionResolved(true);
    }
  }, [sessionStatus]);

  // Local browser guests are isolated per browser profile and accepted only by
  // a backend explicitly started with STRUMM_DEV_AUTH=true.
  useEffect(() => {
    if (
      process.env.NODE_ENV !== "development" ||
      (window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1")
    ) return;
    let id = localStorage.getItem("strumm-dev-user-id");
    if (!id || !/^[0-9a-f]{24}$/i.test(id)) {
      const bytes = crypto.getRandomValues(new Uint8Array(12));
      id = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("strumm-dev-user-id", id);
    }
    login(`dev:${id}`, {
      id,
      username: `dev_${id.slice(-6)}`,
      displayName: `Local Guest ${id.slice(-4)}`,
      avatar: null,
    } as any);
    setLoading(false);
    setSessionResolved(true);
  }, [login]);

  useEffect(() => {
    if (sessionStatus === "unauthenticated") {
      sessionInvalidated.current = false;
    }
  }, [sessionStatus]);

  useEffect(() => {
    const handleSessionCleared = () => {
      sessionInvalidated.current = true;
      void signOut({ redirect: false });
    };
    window.addEventListener("strumm:auth-session-cleared", handleSessionCleared);
    return () => window.removeEventListener("strumm:auth-session-cleared", handleSessionCleared);
  }, []);

  useEffect(() => {
    if (sessionInvalidated.current || sessionStatus !== "authenticated") return;
    const s = session as any;
    if (!s?.accessToken || !s?.user) return;
    const store = useAuthStore.getState();
    if (store.token && store.user) return;
    login(s.accessToken, s.user, s.refreshToken);
    void useAuthStore.getState().silentRefresh();
  }, [session, sessionStatus, login]);

  useEffect(() => {
    const init = async () => {
      if (user && !useAuthStore.getState().token?.startsWith("dev:")) {
        await fetchProfile();
      }
      setLoading(false);
    };
    init();
  }, [user?.id]);

  useEffect(() => {
    if (loading) return;
    if (!sessionResolved) return;
    const isAuthenticated = !!user;
    const isPublic = isPublicRoute(pathname);
    if (!isAuthenticated && pathname !== "/login" && pathname !== "/" && !isPublic) {
      const currentSearch = window.location.search;
      router.replace(loginUrlFor(pathname + currentSearch));
    } else if (isAuthenticated && pathname === "/login") {
      const searchParams = new URLSearchParams(window.location.search);
      router.replace(safeRedirectPath(searchParams.get("redirect")));
    }
  }, [user?.id, loading, pathname, router, sessionStatus, session, sessionResolved]);

  if (loading || !sessionResolved) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center text-muted gap-3">
        <BrandLogo size="md" priority />
        <p className="text-xs font-mono text-muted">Loading Strumm...</p>
      </div>
    );
  }

  const isAuthenticated = !!user;

  if (!isAuthenticated) {
    if (pathname === "/login" || pathname === "/" || isPublicRoute(pathname)) {
      return <>{children}</>;
    }

    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center text-muted gap-3">
        <BrandLogo size="md" priority />
        <p className="text-xs font-mono text-muted">Redirecting to sign in...</p>
      </div>
    );
  }

  if (pathname === "/login") {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center text-muted gap-3">
        <BrandLogo size="md" priority />
        <p className="text-xs font-mono text-muted">Redirecting...</p>
      </div>
    );
  }

  const handleTopSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!topSearch.trim()) return;
    setSearchOpen(true);
    setSearchTrigger((n) => n + 1);
  };

  return (
    <div
      style={
        customImage
          ? { backgroundImage: `url(${customImage})`, backgroundSize: "cover", backgroundPosition: "center", backgroundAttachment: "fixed" }
          : undefined
      }
      className="min-h-screen bg-background text-text relative"
    >
      {customImage && (
        <div className="fixed inset-0 bg-background/85 pointer-events-none z-0" />
      )}

      {/* Left brutalist sidebar */}
      <Navigation />

      {/* Integrated sticky topbar (2 clean rows on mobile, single row on desktop) */}
      <header
        className={`sticky top-0 z-20 bg-background border-b border-border flex flex-col sm:flex-row sm:h-14 sm:items-stretch sm:justify-between md:ml-[220px] ${
          isCircleCollapsed ? "xl:mr-14" : "xl:mr-72"
        }`}
      >
        <div className="flex items-stretch justify-between h-12 sm:h-auto sm:flex-1 sm:min-w-0">
          <div className="hidden sm:flex items-stretch border-r border-border flex-shrink-0">
            <button
              type="button"
              onClick={() => router.back()}
              aria-label="Go back"
              className="w-12 flex items-center justify-center text-muted hover:text-text hover:bg-surface-hover border-r border-border cursor-pointer transition"
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.6} />
            </button>
            <button
              type="button"
              onClick={() => router.forward()}
              aria-label="Go forward"
              className="w-12 flex items-center justify-center text-muted hover:text-text hover:bg-surface-hover cursor-pointer transition"
            >
              <ChevronRight className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>

          <Link
            href="/"
            className="sm:hidden px-3.5 flex items-center font-editorial text-lg font-bold tracking-[-0.04em] text-text flex-shrink-0"
            aria-label="Strumm home"
          >
            strumm
          </Link>

          {/* Desktop search stays in the main row */}
          <div ref={searchContainerRef} className="hidden sm:flex relative flex-1 max-w-md items-stretch">
            <form onSubmit={handleTopSearchSubmit} aria-busy={isTopSearchLoading} className="relative flex-1 flex items-center">
              {isTopSearchLoading ? (
                <Loader2
                  className="w-4 h-4 text-primary animate-spin absolute left-3.5 pointer-events-none"
                  strokeWidth={1.8}
                  aria-label="Searching"
                />
              ) : (
                <Search
                  className="w-4 h-4 text-muted absolute left-3.5 pointer-events-none"
                  strokeWidth={1.6}
                  aria-hidden="true"
                />
              )}
              <label htmlFor="topbar-search" className="sr-only">Search tracks, artists, podcasts</label>
              <input
                ref={searchInputRef}
                id="topbar-search"
                type="search"
                value={topSearch}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setTopSearch(e.target.value);
                  setSearchOpen(true);
                }}
                placeholder="Search tracks, artists, podcasts"
                autoComplete="off"
                className="w-full h-full bg-transparent pl-10 pr-24 text-sm text-text placeholder:text-muted focus:outline-none focus:bg-surface-hover"
              />
              {topSearch && !isTopSearchLoading && (
                <button
                  type="button"
                  onClick={() => {
                    setTopSearch("");
                    setSearchResults([]);
                    setSearchOpen(false);
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute right-10 p-1 text-muted hover:text-text cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {isTopSearchLoading ? (
                <span className="inline-flex items-center absolute right-3 text-[10px] font-mono uppercase tracking-wider text-primary pointer-events-none">
                  Searching
                </span>
              ) : (
                <kbd className="inline-flex items-center justify-center absolute right-3 px-1.5 py-0.5 text-[10px] font-mono text-muted border border-border pointer-events-none">
                  /
                </kbd>
              )}
              {isTopSearchLoading && (
                <div
                  aria-hidden="true"
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-primary animate-pulse"
                />
              )}
            </form>

            {searchOpen && topSearch.trim() && (
              <div
                role="listbox"
                aria-label="Search results"
                className="absolute left-0 top-full mt-px w-full min-w-[340px] max-w-lg max-h-[70vh] overflow-y-auto bg-background border border-border-strong z-50"
              >
                {isTopSearchLoading ? (
                  <div className="px-4 py-6 flex items-center gap-2 text-xs font-mono text-muted">
                    <Loader2 className="w-4 h-4 text-primary animate-spin" />
                    Searching…
                  </div>
                ) : searchError ? (
                  <div className="px-4 py-5 text-xs text-muted">{searchError}</div>
                ) : searchResults.length === 0 ? (
                  <div className="px-4 py-5 text-xs text-muted">No tracks found for &ldquo;{topSearch.trim()}&rdquo;.</div>
                ) : (
                  <ul className="divide-y divide-border">
                    {searchResults.slice(0, 12).map((song) => (
                      <li key={song.videoId} className="flex items-center gap-3 px-3 py-2.5 hover:bg-surface-hover group">
                        <div className="w-9 h-9 border border-border overflow-hidden flex-shrink-0">
                          <SongArtwork song={song} quality={ARTWORK_QUALITY_THUMBNAIL} className="w-full h-full object-cover" />
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            playSongAndContinue(song);
                            setSearchOpen(false);
                          }}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="text-xs font-semibold text-text truncate group-hover:text-primary">{song.title}</div>
                          <div className="text-[11px] text-muted truncate">{song.artist}</div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => addToQueue(song, (e.currentTarget as HTMLElement).getBoundingClientRect())}
                          title="Add to queue"
                          aria-label={`Add ${song.title} to queue`}
                          className="p-1.5 text-muted hover:text-text hover:bg-surface cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            playSongAndContinue(song);
                            setSearchOpen(false);
                          }}
                          title="Play"
                          aria-label={`Play ${song.title}`}
                          className="p-1.5 text-text hover:text-primary cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>

          {/* Mobile right controls */}
          <div className="relative flex sm:hidden items-stretch flex-shrink-0">
            {showDownload && (
              <a
                href="https://github.com/Agnibha007/Strumm/releases"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Download APK"
                title="Download APK"
                className="flex items-center justify-center px-2.5 border-l border-border hover:bg-surface-hover text-muted hover:text-text"
              >
                <Download className="w-4 h-4" strokeWidth={1.6} />
              </a>
            )}
            <label className="flex items-center px-2 border-l border-border">
              <span className="sr-only">Theme</span>
              <select
                value={currentTheme}
                onChange={(e) => setTheme(e.target.value as ThemeType)}
                aria-label="Theme"
                className="bg-background text-text text-[11px] font-medium px-1.5 py-1 border border-border cursor-pointer focus:outline-none max-w-[82px]"
              >
                {QUICK_THEMES.map((t) => (
                  <option key={t.value} value={t.value} className="bg-background text-text">
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            <div ref={userMenuMobileRef} className="relative flex items-stretch">
              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-label="Account menu"
                className="flex items-center gap-1.5 px-2.5 border-l border-border hover:bg-surface-hover text-text cursor-pointer"
              >
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" className="w-6 h-6 object-cover border border-border flex-shrink-0" />
                ) : (
                  <span className="w-6 h-6 bg-surface border border-border flex items-center justify-center text-[10px] font-semibold uppercase flex-shrink-0">
                    {(user.displayName || user.username || "U").slice(0, 1)}
                  </span>
                )}
                <ChevronDown className="w-3 h-3 text-muted flex-shrink-0" strokeWidth={1.6} />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-1 w-44 bg-background border border-border-strong rounded-md shadow-lg z-50"
                >
                  <div className="border-t border-border" />
                  <button
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setUserMenuOpen(false);
                      logout();
                      void signOut();
                    }}
                    className="flex items-center gap-2 w-full text-left px-4 py-2.5 text-xs font-medium text-primary hover:bg-primary hover:text-[var(--text-on-primary)] cursor-pointer transition"
                  >
                    <LogOut className="w-4 h-4" strokeWidth={1.6} />
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile full-width search bar row */}
        <div ref={searchContainerMobileRef} className="sm:hidden relative border-t border-border h-11 flex items-stretch">
          <form onSubmit={handleTopSearchSubmit} aria-busy={isTopSearchLoading} className="relative flex-1 flex items-center">
            {isTopSearchLoading ? (
              <Loader2 className="w-4 h-4 text-primary animate-spin absolute left-3.5 pointer-events-none" strokeWidth={1.8} />
            ) : (
              <Search className="w-4 h-4 text-muted absolute left-3.5 pointer-events-none" strokeWidth={1.6} />
            )}
            <input
              type="search"
              value={topSearch}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setTopSearch(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search tracks, artists…"
              autoComplete="off"
              className="w-full h-full bg-transparent pl-10 pr-10 text-sm text-text placeholder:text-muted focus:outline-none focus:bg-surface-hover"
            />
            {topSearch && (
              <button
                type="button"
                onClick={() => {
                  setTopSearch("");
                  setSearchResults([]);
                  setSearchOpen(false);
                }}
                aria-label="Clear search"
                className="absolute right-2.5 p-1 text-muted hover:text-text cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            {isTopSearchLoading && (
              <div aria-hidden="true" className="absolute bottom-0 left-0 right-0 h-[2px] bg-primary animate-pulse" />
            )}
          </form>

          {searchOpen && topSearch.trim() && (
            <div
              role="listbox"
              aria-label="Search results"
              className="absolute left-0 right-0 top-full max-h-[60vh] overflow-y-auto bg-background border-b border-border-strong z-50"
            >
              {isTopSearchLoading ? (
                <div className="px-4 py-5 flex items-center gap-2 text-xs font-mono text-muted">
                  <Loader2 className="w-4 h-4 text-primary animate-spin" />
                  Searching…
                </div>
              ) : searchError ? (
                <div className="px-4 py-4 text-xs text-muted">{searchError}</div>
              ) : searchResults.length === 0 ? (
                <div className="px-4 py-4 text-xs text-muted">No tracks found.</div>
              ) : (
                <ul className="divide-y divide-border">
                  {searchResults.slice(0, 10).map((song) => (
                    <li key={song.videoId} className="flex items-center gap-3 px-3 py-2.5 active:bg-surface-hover">
                      <div className="w-9 h-9 border border-border overflow-hidden flex-shrink-0">
                        <SongArtwork song={song} quality={ARTWORK_QUALITY_THUMBNAIL} className="w-full h-full object-cover" />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          playSongAndContinue(song);
                          setSearchOpen(false);
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-xs font-semibold text-text truncate">{song.title}</div>
                        <div className="text-[11px] text-muted truncate">{song.artist}</div>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => addToQueue(song, (e.currentTarget as HTMLElement).getBoundingClientRect())}
                        aria-label={`Add ${song.title} to queue`}
                        className="p-2 text-muted hover:text-text"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Desktop right controls */}
        <div className="hidden sm:flex items-stretch flex-shrink-0">
          {showDownload && (
            <a
              href="https://github.com/Agnibha007/Strumm/releases"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Download APK"
              title="Download APK"
              className="flex items-center justify-center px-3 border-l border-border hover:bg-surface-hover text-muted hover:text-text transition"
            >
              <Download className="w-4 h-4" strokeWidth={1.6} />
            </a>
          )}
          <label className="flex items-center px-2 sm:px-3 border-l border-border">
            <span className="sr-only">Theme</span>
            <select
              value={currentTheme}
              onChange={(e) => setTheme(e.target.value as ThemeType)}
              aria-label="Theme"
              className="bg-background text-text text-xs font-medium px-2 py-1.5 border border-border cursor-pointer focus:outline-none focus:border-border-strong"
            >
              {QUICK_THEMES.map((t) => (
                <option key={t.value} value={t.value} className="bg-background text-text">
                  {t.label}
                </option>
              ))}
            </select>
          </label>

          <div ref={userMenuRef} className="relative flex items-stretch">
            <button
              type="button"
              onClick={() => setUserMenuOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              aria-label="Account menu"
              className="flex items-center gap-2 px-3 border-l border-border hover:bg-surface-hover text-text cursor-pointer transition"
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt="" className="w-6 h-6 object-cover border border-border flex-shrink-0" />
              ) : (
                <span className="w-6 h-6 bg-surface border border-border flex items-center justify-center text-[10px] font-semibold uppercase flex-shrink-0">
                  {(user.displayName || user.username || "U").slice(0, 1)}
                </span>
              )}
              <span className="hidden lg:inline text-xs font-medium max-w-[110px] truncate">
                {user.displayName}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-muted flex-shrink-0" strokeWidth={1.6} />
            </button>

            {userMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-px w-44 bg-background border border-border-strong rounded-md shadow-lg z-50"
              >
                <div className="border-t border-border" />
                <button
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    logout();
                    void signOut();
                  }}
                  className="flex items-center gap-2 w-full text-left px-4 py-2.5 text-xs font-medium text-primary hover:bg-primary hover:text-[var(--text-on-primary)] cursor-pointer transition"
                >
                  <LogOut className="w-4 h-4" strokeWidth={1.6} />
                  Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main route contents (single source of bottom clearance for fixed player + mobile nav) */}
      <main
        id="main-content"
        tabIndex={-1}
        className={`min-h-[calc(100vh-3.5rem)] md:ml-[220px] outline-none relative z-10 px-4 sm:px-6 md:px-8 pt-6 pb-12 ${
          isCircleCollapsed ? "xl:mr-14" : "xl:mr-72"
        }`}
      >
        <div className="max-w-[1440px] mx-auto">
          {children}
        </div>
      </main>

      {/* Right Circle activity rail */}
      <FriendActivitySidebar
        isCollapsed={isCircleCollapsed}
        onToggleCollapse={() => setIsCircleCollapsed(!isCircleCollapsed)}
      />
    </div>
  );
}
