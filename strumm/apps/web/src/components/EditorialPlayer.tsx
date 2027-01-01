"use client";

import { useEffect, useRef, useState } from "react";
import { usePlayerStore } from "web/store/usePlayerStore";
import { useThemeStore } from "web/store/useThemeStore";
import { useAuthStore } from "web/store/useAuthStore";
import {
  Play,
  Pause,
  SkipForward,
  SkipBack,
  Shuffle,
  Repeat,
  Volume2,
  ListMusic,
  Maximize2,
  Heart,
  Trash2,
  ChevronUp,
  ChevronDown,
  Loader2,
  Clock,
  RotateCcw,
  RotateCw,
  X,
} from "lucide-react";
import { Reorder } from "framer-motion";
import dynamic from "next/dynamic";
import { authFetch } from "web/lib/auth-client";
import { apiUrl, cleanText } from "web/lib/api";
import { ListeningEvent, ListeningTracker, QUEUE_STORAGE_KEY } from "web/lib/listening-time";
import { formatTime } from "web/lib/format";
import { useLikeSong } from "web/hooks/useLikeSong";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_LOW, ARTWORK_QUALITY_THUMBNAIL } from "web/lib/media";
import AddToPlaylistMenu from "./AddToPlaylistMenu";
import SeekBar from "./player/SeekBar";

const FullscreenPlayerOverlay = dynamic(() => import("./FullscreenPlayerOverlay"), {
  loading: () => (
    <div className="fixed inset-0 bg-background z-[90] flex flex-col items-center justify-center gap-2">
      <Loader2 className="w-6 h-6 animate-spin text-primary" />
    </div>
  ),
  ssr: false,
});

const PODCAST_SPEEDS = [1, 1.25, 1.5, 2];

export default function EditorialPlayer() {
  const currentTime = usePlayerStore((s) => s.currentTime);
  const setCurrentTime = usePlayerStore((s) => s.setCurrentTime);
  const duration = usePlayerStore((s) => s.duration);

  const currentSong = usePlayerStore((s) => s.currentSong);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const repeatMode = usePlayerStore((s) => s.repeatMode);
  const isShuffle = usePlayerStore((s) => s.isShuffle);
  const podcastMode = usePlayerStore((s) => s.podcastMode);
  const playbackRate = usePlayerStore((s) => s.playbackRate);
  const playerError = usePlayerStore((s) => s.playerError);
  const isPlayerLoading = usePlayerStore((s) => s.isPlayerLoading);

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);

  const playerRef = usePlayerStore((s) => s.playerRef);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const next = usePlayerStore((s) => s.next);
  const prev = usePlayerStore((s) => s.prev);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const setShuffle = usePlayerStore((s) => s.setShuffle);
  const setRepeatMode = usePlayerStore((s) => s.setRepeatMode);
  const setPlaybackRate = usePlayerStore((s) => s.setPlaybackRate);

  const { token } = useAuthStore();
  const { isAnimated } = useThemeStore();

  const [showQueue, setShowQueue] = useState(false);
  const [, setIsFullscreen] = useState(false);
  const [showFullscreenMenu, setShowFullscreenMenu] = useState(false);
  const showFullscreenMenuRef = useRef(false);
  const pendingFullscreenExitRef = useRef(false);
  const { isLiked, toggleLike } = useLikeSong(currentSong?.videoId, token);
  const sleepTimerDuration = usePlayerStore((s) => s.sleepTimerDuration);
  const sleepTimerEndTime = usePlayerStore((s) => s.sleepTimerEndTime);
  const lastAutoOpenedVideoId = useRef<string | null>(null);
  const queueAddEvent = usePlayerStore((s) => s.queueAddEvent);
  const clearQueueAddEvent = usePlayerStore((s) => s.clearQueueAddEvent);
  const queueListRef = useRef<HTMLDivElement | null>(null);
  const queuePanelRef = useRef<HTMLElement | null>(null);
  const [queueFlyer, setQueueFlyer] = useState<{
    id: number;
    songTitle: string;
    songArtist: string;
    thumbnail: string;
    from: { top: number; left: number; width: number; height: number };
    to: { top: number; left: number; width: number; height: number };
  } | null>(null);

  useEffect(() => {
    const shouldOpenPodcastVideo =
      currentSong?.videoId?.startsWith("podcast-") &&
      currentSong.metadata?.videoAvailable &&
      podcastMode === "video";

    if (shouldOpenPodcastVideo && currentSong && lastAutoOpenedVideoId.current !== currentSong.videoId) {
      lastAutoOpenedVideoId.current = currentSong.videoId;
      openFullscreenPlayer();
    }
  }, [currentSong?.videoId, currentSong?.metadata?.videoAvailable, podcastMode]);

  useEffect(() => {
    showFullscreenMenuRef.current = showFullscreenMenu;
  }, [showFullscreenMenu]);

  // Global keyboard shortcuts: Space toggles playback outside inputs, Escape closes queue
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      const isEditable = (document.activeElement as HTMLElement | null)?.isContentEditable;
      if (e.code === "Space" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && tag !== "BUTTON" && tag !== "A" && !isEditable) {
        if (usePlayerStore.getState().currentSong) {
          e.preventDefault();
          usePlayerStore.getState().togglePlay();
        }
      } else if (e.key === "Escape" && showQueue) {
        setShowQueue(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showQueue]);

  useEffect(() => {
    if (!queueAddEvent) return;
    setShowQueue(true);
    const ev = queueAddEvent;
    // Let the queue panel render, then scroll and animate a replica into it.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const list = queueListRef.current;
        if (list) list.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
        const panel = queuePanelRef.current;
        const listRect = list?.getBoundingClientRect();
        const panelRect = panel?.getBoundingClientRect();
        const anchorRect = listRect || panelRect;
        if (ev.rect && anchorRect) {
          const to = {
            top: anchorRect.top + anchorRect.height - 64,
            left: anchorRect.left + 12,
            width: Math.max(180, Math.min(320, anchorRect.width - 24)),
            height: 52,
          };
          setQueueFlyer({
            id: ev.id,
            songTitle: ev.song.title,
            songArtist: ev.song.artist || "",
            thumbnail: ev.song.thumbnail || "",
            from: ev.rect,
            to,
          });
          window.setTimeout(() => {
            setQueueFlyer((cur) => (cur?.id === ev.id ? { ...cur, to } : cur));
          }, 20);
          window.setTimeout(() => {
            setQueueFlyer((cur) => (cur?.id === ev.id ? null : cur));
            clearQueueAddEvent(ev.id);
          }, 900);
        } else {
          window.setTimeout(() => clearQueueAddEvent(ev.id), 300);
        }
      });
    });
  }, [queueAddEvent, clearQueueAddEvent]);

  const openFullscreenPlayer = async () => {
    setShowFullscreenMenu(true);
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Fullscreen API unavailable; in-page overlay still opens.
    }
  };

  const closeFullscreenPlayer = async () => {
    pendingFullscreenExitRef.current = true;
    setShowFullscreenMenu(false);
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      pendingFullscreenExitRef.current = false;
    }, 150);
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      const isFs = !!document.fullscreenElement;
      setIsFullscreen(isFs);
      if (!isFs && !pendingFullscreenExitRef.current && showFullscreenMenuRef.current) {
        setShowFullscreenMenu(false);
      }
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  // Listening-time tracking
  useEffect(() => {
    let tracker: ListeningTracker | null = null;

    const flushOnHidden = () => {
      if (document.visibilityState === "hidden") {
        tracker?.flushPartial();
      }
    };

    const sendEvent = async (event: ListeningEvent): Promise<boolean> => {
      const { token, fetchProfile } = useAuthStore.getState();
      try {
        const response = await authFetch(apiUrl("/play-event"), {
          method: "POST",
          credentials: "include",
          keepalive: true,
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            eventId: event.eventId,
            song: {
              videoId: event.song.videoId,
              title: cleanText(event.song.title || "", 160) || "Unknown Title",
              artist: cleanText(event.song.artist || "", 160) || "Unknown Artist",
              thumbnail: cleanText(event.song.thumbnail || "", 500),
              duration: Math.round(event.song.duration) || 180,
            },
            listenDuration: event.seconds,
          }),
        });
        if (response.status === 422 || response.status === 400) {
          const detail = await response.json().catch(() => null);
          console.warn("[play-event] rejected by server:", detail?.detail ?? detail ?? response.status);
          return true;
        }
        const json = await response.json().catch(() => null);
        if (json?.success) {
          if (typeof json.data?.totalListeningTime === "number") {
            const currentUser = useAuthStore.getState().user;
            if (currentUser) {
              useAuthStore.setState({
                user: {
                  ...currentUser,
                  statistics: {
                    ...(currentUser.statistics || { monthlyListeningTime: 0, topSongs: [], topArtists: [] }),
                    totalListeningTime: json.data.totalListeningTime,
                  },
                },
              });
            }
          }
          fetchProfile();
          return true;
        }
        return false;
      } catch {
        return false;
      }
    };

    tracker = new ListeningTracker({
      subscribe: (listener) => usePlayerStore.subscribe(listener),
      getSnapshot: () => {
        const state = usePlayerStore.getState();
        return {
          isPlaying: state.isPlaying,
          currentSong: state.currentSong
            ? {
                videoId: state.currentSong.videoId,
                title: state.currentSong.title,
                artist: state.currentSong.artist,
                thumbnail: state.currentSong.thumbnail,
                duration: state.currentSong.duration,
              }
            : null,
          currentTime: state.currentTime,
          seekCount: state.seekCount,
        };
      },
      send: sendEvent,
      storageGet: () => {
        if (typeof window === "undefined") return null;
        try {
          const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? (parsed as ListeningEvent[]) : null;
        } catch {
          return null;
        }
      },
      storageSet: (events) => {
        if (typeof window === "undefined") return;
        try {
          window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(events));
        } catch {
          // ignore
        }
      },
    });

    tracker.start();
    document.addEventListener("visibilitychange", flushOnHidden);
    window.addEventListener("pagehide", flushOnHidden);

    return () => {
      document.removeEventListener("visibilitychange", flushOnHidden);
      window.removeEventListener("pagehide", flushOnHidden);
      tracker?.stop();
    };
  }, []);

  if (!currentSong) return null;

  const isPodcast = currentSong.videoId.startsWith("podcast-");

  const removeSong = (idxToRemove: number) => {
    const newQueue = queue.filter((_, idx) => idx !== idxToRemove);
    let newIndex = currentIndex;
    if (idxToRemove === currentIndex) {
      if (newQueue.length > 0) {
        newIndex = idxToRemove >= newQueue.length ? newQueue.length - 1 : idxToRemove;
        usePlayerStore.getState().playSong(newQueue[newIndex], newQueue, { preserveRadio: true });
      } else {
        usePlayerStore.setState({ currentSong: null, currentIndex: -1, isPlaying: false, queue: [] });
      }
    } else {
      if (idxToRemove < currentIndex) {
        newIndex = currentIndex - 1;
      }
      usePlayerStore.setState({ queue: newQueue, currentIndex: newIndex });
    }
  };

  const moveSong = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= queue.length) return;
    const newQueue = [...queue];
    const [removed] = newQueue.splice(fromIdx, 1);
    newQueue.splice(toIdx, 0, removed);

    let newIndex = currentIndex;
    if (currentIndex === fromIdx) {
      newIndex = toIdx;
    } else if (currentIndex === toIdx) {
      newIndex = fromIdx;
    } else if (fromIdx < currentIndex && toIdx >= currentIndex) {
      newIndex = currentIndex - 1;
    } else if (fromIdx > currentIndex && toIdx <= currentIndex) {
      newIndex = currentIndex + 1;
    }
    usePlayerStore.setState({ queue: newQueue, currentIndex: newIndex });
  };

  const handleSeek = (seconds: number) => {
    if (!playerRef) return;
    playerRef.seekTo(seconds);
    setCurrentTime(seconds);
  };

  const handleSkipSeconds = (delta: number) => {
    const target = Math.min(Math.max(0, currentTime + delta), duration || currentTime + Math.max(0, delta));
    handleSeek(target);
  };

  const cyclePodcastSpeed = () => {
    const idx = PODCAST_SPEEDS.indexOf(playbackRate);
    const nextSpeed = PODCAST_SPEEDS[(idx + 1) % PODCAST_SPEEDS.length];
    setPlaybackRate(nextSpeed);
  };

  const speedLabel = `${String(playbackRate).replace(/\.0$/, "")}×`;

  return (
    <>
      <footer
        aria-label="Now playing controls"
        className="fixed bottom-16 md:bottom-0 left-0 right-0 z-40 bg-background border-t-2 border-border-strong md:h-[78px]"
      >
        {/* Mobile thin top progress bar */}
        <div className="absolute top-0 left-0 right-0 h-[3px] md:hidden bg-border">
          <SeekBar
            currentTime={currentTime}
            duration={duration}
            onSeek={handleSeek}
            label="Playback position"
            className="h-full w-full bg-transparent"
            fillClassName="bg-primary"
          />
        </div>

        <div className="flex md:grid md:grid-cols-[minmax(220px,1fr)_minmax(300px,1.4fr)_minmax(240px,1fr)] items-stretch h-full">
          {/* Left: Track info */}
          <div
            className="flex items-center min-w-0 flex-1 md:border-r border-border cursor-pointer md:cursor-auto"
            onClick={() => {
              if (window.innerWidth < 768) {
                openFullscreenPlayer();
              }
            }}
          >
            <div className="w-16 h-16 md:w-[76px] md:h-[76px] border-r border-border flex-shrink-0 bg-surface flex items-center justify-center p-2 relative overflow-hidden">
              <div
                className={`w-12 h-12 md:w-14 md:h-14 rounded-full overflow-hidden border border-border-strong relative bg-surface-elevated ${
                  isAnimated ? "animate-[spin_12s_linear_infinite]" : ""
                }`}
                style={{ animationPlayState: isAnimated && isPlaying ? "running" : "paused" }}
              >
                <SongArtwork song={currentSong} className="w-full h-full object-cover" quality={ARTWORK_QUALITY_LOW} />
                <div
                  className="absolute inset-0 m-auto w-3.5 h-3.5 rounded-full bg-background border border-border-strong"
                  aria-hidden="true"
                />
              </div>

              {/* Retro turntable tonearm — swings onto the disc when playing */}
              <svg
                viewBox="0 0 76 76"
                aria-hidden="true"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                <g
                  style={{
                    transformOrigin: "64px 12px",
                    transform: isPlaying ? "rotate(10deg)" : "rotate(-12deg)",
                    transition: isAnimated ? "transform 280ms cubic-bezier(0.2, 0.8, 0.2, 1)" : "none",
                  }}
                >
                  {/* Tonearm shaft */}
                  <line
                    x1="64"
                    y1="12"
                    x2="58"
                    y2="46"
                    stroke="var(--text)"
                    strokeWidth="2.2"
                    strokeLinecap="square"
                  />
                  {/* Angled headshell & stylus cartridge */}
                  <line
                    x1="58"
                    y1="46"
                    x2="52"
                    y2="52"
                    stroke="var(--primary)"
                    strokeWidth="3.2"
                    strokeLinecap="square"
                  />
                  {/* Counterweight tail */}
                  <line
                    x1="64"
                    y1="12"
                    x2="66"
                    y2="5"
                    stroke="var(--muted)"
                    strokeWidth="3"
                    strokeLinecap="square"
                  />
                </g>
                {/* Pivot mount (stationary) */}
                <rect
                  x="59"
                  y="7"
                  width="10"
                  height="10"
                  fill="var(--background)"
                  stroke="var(--text)"
                  strokeWidth="1.5"
                />
                <rect x="62.5" y="10.5" width="3" height="3" fill="var(--primary)" />
              </svg>
            </div>

            <div className="min-w-0 flex-1 px-3 md:px-4">
              <div className="text-sm font-semibold text-text leading-tight truncate">
                {cleanText(currentSong.title || "", 180)}
              </div>
              {playerError ? (
                <p className="text-xs text-[var(--danger)] font-medium leading-tight truncate mt-0.5">
                  {playerError}
                </p>
              ) : isPlayerLoading ? (
                <p className="text-xs text-primary leading-tight truncate mt-0.5 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> Loading...
                </p>
              ) : (
                <p className="text-xs text-muted leading-tight truncate mt-0.5">
                  {cleanText(currentSong.artist || "", 140)}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (currentSong) toggleLike(currentSong).catch(console.error);
              }}
              className={`hidden md:flex w-10 h-10 mr-2 items-center justify-center flex-shrink-0 cursor-pointer transition ${
                isLiked ? "text-primary" : "text-muted hover:text-text"
              }`}
              aria-label={isLiked ? "Unlike this track" : "Like this track"}
              aria-pressed={isLiked}
              title={isLiked ? "Unlike" : "Like"}
            >
              <Heart className={`w-4 h-4 ${isLiked ? "fill-current" : ""}`} strokeWidth={1.6} />
            </button>
          </div>

          {/* Center: Transport & scrubber */}
          <div className="flex flex-col justify-center gap-1.5 px-3 md:px-5 py-2 md:py-0 md:border-r border-border flex-shrink-0 md:flex-1">
            <div className="flex items-center justify-center gap-2 sm:gap-3">
              {!isPodcast && (
                <button
                  type="button"
                  onClick={() => setShuffle(!isShuffle)}
                  disabled={repeatMode === "one"}
                  aria-label={isShuffle ? "Disable shuffle" : "Enable shuffle"}
                  aria-pressed={isShuffle}
                  title={repeatMode === "one" ? "Turn off Repeat One to use Shuffle" : "Shuffle"}
                  className={`hidden md:flex w-8 h-8 items-center justify-center cursor-pointer transition ${
                    repeatMode === "one"
                      ? "opacity-40 cursor-not-allowed text-muted"
                      : isShuffle
                      ? "text-primary"
                      : "text-muted hover:text-text"
                  }`}
                >
                  <Shuffle className="w-3.5 h-3.5" strokeWidth={1.6} />
                </button>
              )}

              <button
                type="button"
                onClick={() => (isPodcast ? handleSkipSeconds(-15) : prev())}
                aria-label={isPodcast ? "Back 15 seconds" : "Previous track"}
                title={isPodcast ? "Back 15s" : "Previous"}
                className="hidden md:flex items-center gap-1 h-8 px-1.5 text-muted hover:text-text cursor-pointer transition"
              >
                {isPodcast ? (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.6} />
                    <span className="text-[11px] font-mono tabular-nums">15s</span>
                  </>
                ) : (
                  <SkipBack className="w-4 h-4 fill-current" />
                )}
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? "Pause" : "Play"}
                title={isPlaying ? "Pause" : "Play"}
                className="w-10 h-10 bg-text hover:bg-primary text-background hover:text-[var(--text-on-primary)] flex items-center justify-center cursor-pointer transition"
              >
                {isPlaying ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current translate-x-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowQueue(!showQueue);
                }}
                className="md:hidden w-9 h-9 flex items-center justify-center text-muted hover:text-text cursor-pointer transition"
                aria-label="Open queue"
                title="Queue"
              >
                <ListMusic className="w-4 h-4" strokeWidth={1.6} />
              </button>

              <button
                type="button"
                onClick={() => (isPodcast ? handleSkipSeconds(30) : next())}
                aria-label={isPodcast ? "Forward 30 seconds" : "Next track"}
                title={isPodcast ? "Forward 30s" : "Next"}
                className="hidden md:flex items-center gap-1 h-8 px-1.5 text-muted hover:text-text cursor-pointer transition"
              >
                {isPodcast ? (
                  <>
                    <span className="text-[11px] font-mono tabular-nums">30s</span>
                    <RotateCw className="w-3.5 h-3.5" strokeWidth={1.6} />
                  </>
                ) : (
                  <SkipForward className="w-4 h-4 fill-current" />
                )}
              </button>

              {isPodcast ? (
                <button
                  type="button"
                  onClick={cyclePodcastSpeed}
                  aria-label={`Playback speed ${speedLabel}`}
                  title="Playback speed"
                  className="hidden md:flex h-8 px-2 items-center justify-center border border-border text-[11px] font-mono tabular-nums text-text hover:border-border-strong cursor-pointer transition"
                >
                  {speedLabel}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setRepeatMode(repeatMode === "none" ? "all" : repeatMode === "all" ? "one" : "none")}
                  title={`Repeat: ${repeatMode}`}
                  aria-label={`Repeat mode: ${repeatMode}`}
                  aria-pressed={repeatMode !== "none"}
                  className={`hidden md:flex w-8 h-8 items-center justify-center cursor-pointer transition relative ${
                    repeatMode !== "none" ? "text-primary" : "text-muted hover:text-text"
                  }`}
                >
                  <Repeat className="w-3.5 h-3.5" strokeWidth={1.6} />
                  {repeatMode === "one" && (
                    <span className="absolute -top-0.5 right-0 text-[9px] font-mono font-bold text-primary">1</span>
                  )}
                </button>
              )}
            </div>

            <div className="hidden md:flex items-center gap-2.5 w-full text-[11px] text-muted font-mono tabular-nums">
              <span className="w-10 text-right flex-shrink-0">{formatTime(currentTime)}</span>
              <SeekBar
                currentTime={currentTime}
                duration={duration}
                onSeek={handleSeek}
                label="Playback position"
                className="flex-1 h-1.5 bg-surface border border-border"
                fillClassName="bg-primary"
              />
              <span className="w-10 flex-shrink-0">{formatTime(duration)}</span>
            </div>
          </div>

          {/* Right: Utility controls */}
          <div className="hidden md:flex items-center justify-end gap-1.5 px-4">
            <AddToPlaylistMenu song={currentSong} />

            {sleepTimerDuration && sleepTimerEndTime && (
              <button
                type="button"
                onClick={() => openFullscreenPlayer()}
                className="px-2 h-8 flex items-center gap-1 border border-primary text-primary text-[11px] font-mono cursor-pointer transition"
                title={`Sleep timer: ${sleepTimerDuration === "end-of-track" ? "End of track" : `${sleepTimerDuration} min`}`}
                aria-label="Sleep timer active"
              >
                <Clock className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{sleepTimerDuration === "end-of-track" ? "End" : `${sleepTimerDuration}m`}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowQueue(!showQueue)}
              title={showQueue ? "Hide queue" : "Show queue"}
              aria-label={showQueue ? "Hide queue" : "Show queue"}
              aria-expanded={showQueue}
              className={`h-8 px-2.5 border text-xs font-medium flex items-center gap-1.5 cursor-pointer transition ${
                showQueue
                  ? "bg-text text-background border-text"
                  : "border-border text-muted hover:text-text hover:border-border-strong"
              }`}
            >
              <ListMusic className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span className="hidden lg:inline">Queue</span>
            </button>

            <div className="hidden lg:flex items-center gap-2 pl-2">
              <Volume2 className="w-3.5 h-3.5 text-muted flex-shrink-0" strokeWidth={1.6} />
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={volume}
                onChange={(e) => setVolume(parseFloat(e.target.value))}
                aria-label="Volume"
                className="w-20 h-1 bg-border appearance-none cursor-pointer accent-primary focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => openFullscreenPlayer()}
              className="w-8 h-8 flex items-center justify-center text-muted hover:text-text border border-transparent hover:border-border cursor-pointer transition ml-1"
              aria-label="Expand player"
              title="Fullscreen player"
            >
              <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.6} />
            </button>
          </div>
        </div>

        {/* Docked right queue panel */}
        {showQueue && (
          <aside
            ref={queuePanelRef}
            aria-label="Play queue"
            className="fixed bottom-[128px] md:bottom-[78px] right-0 left-0 md:left-auto md:w-[360px] max-h-[60vh] md:max-h-[calc(100vh-134px)] bg-background border-t md:border-l border-border-strong flex flex-col z-50"
          >
            <div className="px-4 h-12 border-b border-border flex justify-between items-center flex-shrink-0">
              <div className="flex items-baseline gap-2">
                <h5 className="font-editorial text-text font-semibold text-sm">Up next</h5>
                <span className="text-xs font-mono text-muted tabular-nums">{queue.length}</span>
              </div>
              <div className="flex items-center gap-3">
                {queue.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      usePlayerStore.getState().stopRadio();
                      if (currentSong) {
                        usePlayerStore.setState({
                          queue: [currentSong],
                          currentIndex: 0,
                          isRadio: false,
                          isRadioLoading: false,
                          radioSeed: null,
                          radioSession: null,
                          radioHistory: [],
                          pendingNextIndex: null,
                        });
                      } else {
                        usePlayerStore.setState({
                          queue: [],
                          currentIndex: -1,
                          isPlaying: false,
                          isRadio: false,
                          isRadioLoading: false,
                          radioSeed: null,
                          radioSession: null,
                          radioHistory: [],
                          pendingNextIndex: null,
                        });
                      }
                    }}
                    className="text-xs font-medium text-muted hover:text-primary transition cursor-pointer"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowQueue(false)}
                  aria-label="Close queue"
                  className="p-1 text-muted hover:text-text cursor-pointer transition"
                >
                  <X className="w-4 h-4" strokeWidth={1.6} />
                </button>
              </div>
            </div>

            {queue.length === 0 ? (
              <p className="text-xs text-muted text-center py-8 px-4">Queue is empty.</p>
            ) : (
              <div ref={queueListRef} className="overflow-y-auto flex-1">
              <Reorder.Group
                axis="y"
                values={queue}
                onReorder={(newQueue) => {
                  if (currentSong) {
                    const newIndex = newQueue.findIndex((s) => s.videoId === currentSong.videoId);
                    usePlayerStore.setState({ queue: newQueue, currentIndex: newIndex });
                  } else {
                    usePlayerStore.setState({ queue: newQueue });
                  }
                }}
                className="flex flex-col divide-y divide-border"
              >
                {queue.map((s, idx) => {
                  const isCurrent = currentSong.videoId === s.videoId;
                  return (
                    <Reorder.Item
                      key={s.videoId}
                      value={s}
                      className={`flex items-center justify-between px-3 py-2 w-full cursor-grab active:cursor-grabbing select-none ${
                        isCurrent ? "bg-surface border-l-2 border-primary" : "hover:bg-surface-hover"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => usePlayerStore.getState().playSong(s, queue, { preserveRadio: true })}
                        className="flex items-center gap-2.5 text-left cursor-pointer flex-1 min-w-0"
                      >
                        <SongArtwork song={s} className="w-8 h-8 border border-border flex-shrink-0" quality={ARTWORK_QUALITY_THUMBNAIL} />
                        <div className="min-w-0 flex-1">
                          <div className={`text-xs font-medium truncate ${isCurrent ? "text-primary" : "text-text"}`}>
                            {cleanText(s.title || "", 120)}
                          </div>
                          <div className="text-[11px] text-muted truncate">{cleanText(s.artist || "", 100)}</div>
                        </div>
                      </button>
                      <div className="flex items-center gap-0.5 flex-shrink-0 ml-2">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            moveSong(idx, idx - 1);
                          }}
                          className="p-1 hover:bg-surface disabled:opacity-25 cursor-pointer transition text-muted hover:text-text"
                          aria-label={`Move ${s.title} up`}
                          title="Move up"
                        >
                          <ChevronUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === queue.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            moveSong(idx, idx + 1);
                          }}
                          className="p-1 hover:bg-surface disabled:opacity-25 cursor-pointer transition text-muted hover:text-text"
                          aria-label={`Move ${s.title} down`}
                          title="Move down"
                        >
                          <ChevronDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSong(idx);
                          }}
                          className="p-1 hover:bg-surface cursor-pointer transition text-muted hover:text-primary"
                          aria-label={`Remove ${s.title} from queue`}
                          title="Remove"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </Reorder.Item>
                  );
                })}
              </Reorder.Group>
              <div data-queue-end className="h-px" />
              </div>
            )}
          </aside>
        )}

        {queueFlyer && (
          <div
            key={queueFlyer.id}
            className="fixed z-[80] pointer-events-none"
            style={{
              top: queueFlyer.from.top,
              left: queueFlyer.from.left,
              width: queueFlyer.from.width,
              height: queueFlyer.from.height,
              transform: "translate(0px, 0px) scale(1)",
              transition: "transform 700ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 700ms ease",
              opacity: 1,
              animation: "queue-fly 700ms cubic-bezier(0.2,0.8,0.2,1) forwards",
            }}
          >
            <div className="h-full w-full bg-surface/95 border border-primary/60 shadow-lg flex items-center gap-2 px-2">
              {queueFlyer.thumbnail ? (
                <img src={queueFlyer.thumbnail} alt="" className="w-9 h-9 object-cover border border-border" />
              ) : null}
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-text truncate">{queueFlyer.songTitle}</div>
                <div className="text-[10px] text-muted truncate">{queueFlyer.songArtist}</div>
              </div>
            </div>
            <style>{`@keyframes queue-fly { to { transform: translate(${Math.round(queueFlyer.to.left - queueFlyer.from.left)}px, ${Math.round(queueFlyer.to.top - queueFlyer.from.top)}px) scale(0.96); opacity: 0.2; } }`}</style>
          </div>
        )}
      </footer>

      {showFullscreenMenu && (
        <div className="fixed inset-0 z-[9999]">
          <FullscreenPlayerOverlay onClose={closeFullscreenPlayer} />
        </div>
      )}
    </>
  );
}
