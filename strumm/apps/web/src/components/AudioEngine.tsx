"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import {
  evaluateCrossfadeTick,
  crossfadeWindowComplete,
  crossfadeFadeInRatio,
  crossfadeOverlapFadeInRatio,
  crossfadeVolumeRatio,
  CROSSFADE_FADE_IN_MS,
} from "web/lib/crossfade";
import { getCachedDirectAudioUrl, resolveDirectAudioUrl } from "web/lib/direct-audio";
import {
  isNativeApp,
  nativeLog,
  startNativeMediaService,
  stopNativeMediaService,
  updateNativeMediaService,
} from "web/lib/native-media-playback";
import { usePlayerStore } from "web/store/usePlayerStore";
import { resolveNextTrackIndex } from "web/store/queue-utils";
import {
  getPodcastEpisodeId,
  fetchPodcastProgress,
  savePodcastProgress,
  clearPodcastProgress,
} from "web/lib/podcast-progress";
import {
  getPodcastDownload,
  getSongDownload,
  prepareSongDownloadPlayback,
  takePreparedPodcastPlaybackUrl,
} from "web/lib/podcast-downloads";
import { registerHostAudioElement } from "web/lib/host-audio";

// A real (digitally silent) audio track. Unlike a muted, sub-second
// data: URI, an element playing this qualifies as a valid Media Session —
// Chrome only routes hardware media keys to elements with >=5s of audio
// that aren't muted, so this keeps play/pause/next on the host page instead
// of letting the cross-origin YouTube iframe hijack them.
const SILENT_AUDIO_SRC = "/silence.wav";

// Sub-audible position drift below this (seconds) doesn't trigger a seek when
// handing a backgrounded YouTube song back to the iframe — avoids visible
// jumps/stutter on tab return.
const AUDIBLE_DRIFT_THRESHOLD_S = 2;

// An embedded-player ENDED is only trusted when the reported position is this
// close to the reported duration. YouTube's iframe can fire a spurious (or
// early) `ended` while hidden/backgrounded; a mid-song "ended" must not skip
// the track. Genuine end-of-track events report the position right at the
// duration.
const END_EDGE_TOLERANCE_S = 2;

// How long to wait for the YouTube iframe to confirm it is actually playing
// before tearing down the background direct-audio stream anyway.
const BACKGROUND_RESUME_TIMEOUT_MS = 5000;

// After this many consecutive playback errors (onError → next → onError …),
// stop auto-advancing so the user sees a clear error instead of an endless
// silent skip cycle through a blocked queue.
const MAX_CONSECUTIVE_ERRORS = 3;

function isSilentAudio(audio: HTMLAudioElement | null | undefined): boolean {
  if (!audio) return false;
  const src = audio.src || "";
  return src.startsWith("data:audio") || src.endsWith(SILENT_AUDIO_SRC);
}

declare global {
  interface Window {
    onYouTubeIframeAPIReady?: () => void;
    YT?: {
      Player: new (
        elementId: string,
        config: {
          height: string | number;
          width: string | number;
          videoId: string;
          playerVars?: Record<string, any>;
          events?: Record<string, (event: any) => void>;
        },
      ) => any;
      PlayerState: {
        UNSTARTED: -1;
        ENDED: 0;
        PLAYING: 1;
        PAUSED: 2;
        BUFFERING: 3;
        CUED: 5;
      };
    };
  }
}

export default function AudioEngine() {
  const pathname = usePathname();
  const {
    currentSong,
    isPlaying,
    volume,
    setPlaying,
    handleTrackEnded,
    setCurrentTime,
    setDuration,
    setPlayerRef,
    podcastMode,
    audioQuality,
    isRadio,
    queue,
    currentIndex,
    fetchMoreRadio,
    sleepTimerEndTime,
    checkSleepTimer,
  } = usePlayerStore();

  const roomPlaybackCommand = usePlayerStore((state) => state.roomPlaybackCommand);
  const handledRoomPlaybackCommandRef = useRef<string | null>(null);
  const playerInstanceRef = useRef<any>(null);
  const progressTimerRef = useRef<any>(null);
  const currentVideoIdRef = useRef<string | null>(null);
  const htmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const offlinePodcastObjectUrlRef = useRef<{ episodeId: string; url: string } | null>(null);
  const podcastSourceGenerationRef = useRef(0);
  const restoredPodcastEpisodeRef = useRef<string | null>(null);
  const activePodcastAudioEpisodeRef = useRef<string | null>(null);
  // Second hidden <audio> element that pre-buffers the predicted next track's
  // stream ahead of the crossfade boundary. Never played while staged, so the
  // next song can not leak audio early; at the advance it is promoted into
  // htmlAudioRef so the transition starts instantly with no network fetch.
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const preloadedVideoIdRef = useRef<string | null>(null);
  const preloadedUrlRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Direct audio URLs resolved for background (lock-screen) playback.
  const directAudioUrlsRef = useRef<Record<string, string>>({});
  // True when the page is backgrounded (screen locked). The host <audio> element
  // may serve a YouTube song's direct stream in BOTH background and foreground
  // host-audio mode, so this flag only tracks page visibility, not which surface
  // is producing sound.
  const backgroundModeRef = useRef<boolean>(false);

  const fadeIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const isFadingRef = useRef<boolean>(false);
  const prevSongIdRef = useRef<string | null>(null);
  const prevIsPlayingRef = useRef<boolean>(false);
  const hasTriggeredCrossfadeRef = useRef<boolean>(false);
  const crossfadeAdvancedRef = useRef<boolean>(false);
  // One-shot marker set by finalizeCrossfadeAdvance() and consumed by the
  // track-change effect so manual skips can clear stale crossfade latches
  // without clobbering a real crossfade advance (switchToIframeSurface clears
  // crossfadeAdvancedRef before the track-change effect runs).
  const crossfadeTrackChangeRef = useRef<boolean>(false);
  const crossfadePendingFadeInRef = useRef<boolean>(false);
  // Wall-clock time the pending fade-in was armed. Used by the background
  // bailout so it can unstick a muted ramp even when playback events are
  // swallowed and media position never advances off-tab.
  const crossfadeFadeInStartedAtRef = useRef<number | null>(null);
  // True between the moment a new track is selected and the moment it actually
  // starts playing. The YouTube player can emit transient PAUSED/ENDED events
  // while swapping videos, which would otherwise stick playback in a paused
  // state right after auto-advance.
  const transitioningRef = useRef<boolean>(false);
  // True once the current backgrounded stream's end has been detected and the
  // queue advanced. Auto-advance while the page is hidden must NOT depend on
  // the timer-driven crossfade: browsers throttle background timers so hard the
  // fade-out completion (where next() fires) can get suspended entirely, leaving
  // the queue stuck on a finished track. The near-end `timeupdate` fires
  // regardless, so that's the timer-free advance path. This flag makes the
  // advance idempotent per track (near-end timeupdate + fired `ended`).
  const handledTrackEndRef = useRef<boolean>(false);
  // True while a background (host-audio) crossfade fade-out is running. Hidden
  // tabs throttle setInterval so badly that the timer-driven foreground fade
  // can't complete, but the <audio> element's timeupdate keeps firing ~4x/sec,
  // so the fade-out is stepped from those events instead.
  const bgCrossfadeRef = useRef<boolean>(false);
  // The direct-audio URL the host <audio> element is currently on (background
  // mode). Lets the background heartbeat re-hand the current track to <audio>
  // if it ever falls behind after an auto-advance while the page is hidden.
  const currentBackgroundUrlRef = useRef<string | null>(null);
  // Which videoId's stream currently owns the host <audio> element (background
  // mode). During a handoff the element can still be holding the PREVIOUS
  // track's finished stream while the next one's direct URL is being resolved;
  // auto-advance logic must not sample that stale stream as if it were the
  // current track (it would look "ended" instantly and skip the fresh song).
  const currentBackgroundVideoIdRef = useRef<string | null>(null);
  // Wall-clock auto-advance watchdog for hidden/locked tabs. Background timers
  // are throttled so a near-end crossfade or YouTube ended event can be
  // suspended entirely; this samples media progress on a (throttle-tolerant)
  // interval and advances when wall-clock says the track should already be over.
  const backgroundAdvanceRef = useRef<{ trackKey: string } | null>(null);
  // Last wall-clock time (and position) at which the watchdog saw the media
  // position actually change. The stall branch only advances when the stream
  // has been FROZEN for longer than its remaining duration — a healthy song
  // must never be cut just because the tab has been hidden for a while.
  const lastProgressAtRef = useRef<number | null>(null);
  const lastProgressCurrRef = useRef<number>(0);
  // Snapshot of playback position + wall-clock time captured when the tab is
  // hidden. Used on tab-return to detect whether the track should have ended
  // while the page was backgrounded (browsers suspend timers AND the <audio>
  // element in hidden tabs, so none of the normal advance paths fire).
  const backgroundEnterRef = useRef<{ videoId: string; positionMs: number; enterMs: number } | null>(null);
  // Consecutive playback-error counter. Prevents the onError → next() → onError
  const consecutiveErrorsRef = useRef<number>(0);
  // Target resume position (seconds) during a non-staged host-audio handoff.
  // Prevents an early `timeupdate` at 0:00 (fired before `loadedmetadata` seeks)
  // from overwriting store.currentTime and restarting the song from the top.
  const pendingResumeSeekRef = useRef<{ videoId: string; position: number } | null>(null);

  // True-overlap crossfade state: while the outgoing (iframe / host-audio) track
  // fades out over its final seconds, the PREDICTED next track's direct stream is
  // already live on the staging element at a ramping volume, so the two songs
  // actually overlap (no fade-to-silence gap). Holding the incoming track on the
  // preload element keeps it invisible to every shared handler (they gate on
  // htmlAudioRef), so it drives no progress/state until promoted at the boundary.
  const overlapVideoIdRef = useRef<string | null>(null);
  const overlapUrlRef = useRef<string | null>(null);
  const overlapRampTimerRef = useRef<NodeJS.Timeout | null>(null);
  // One-shot gate: a crossfade overlap has already promoted the new song onto the
  // audible element at full volume, so the track-change effect must not re-mute
  // and ramp it (that would dip the boundary back into silence).
  const skipTrackChangeVolumeResetRef = useRef<boolean>(false);

  // End-of-track handler that also clears/saves podcast resume position. Used
  // by the HTML audio `ended` handler (and the YouTube ENDED branch) so a
  // finished episode doesn't restart from an old position next time.
  const handlePodcastEnded = useCallback(() => {
    const state = usePlayerStore.getState();
    const episodeId = getPodcastEpisodeId(state.currentSong);
    if (episodeId) {
      const pos = state.currentTime;
      const dur = state.duration || state.currentSong?.duration || 0;
      // Finished (or within 10s of the end) → drop the saved position so the
      // next listen starts fresh. Stopped early → persist the position.
      if (dur > 0 && pos >= dur - 10) {
        clearPodcastProgress(episodeId);
      } else if (pos > 3) {
        savePodcastProgress(episodeId, pos, dur);
      }
    }
    state.handleTrackEnded();
  }, []);

  const setPlayerVolume = (volRatio: number) => {
    // Read volume fresh from the store so an in-flight fade (e.g. a track-change
    // autoplay ramp) tracks the LIVE slider value instead of the value captured
    // when the fade's closure was created. Otherwise a volume change made mid-fade
    // is silently stomped by the next fade tick and playback continues "autoplaying"
    // at the pre-change volume, ignoring the user's setting.
    const targetVal = volRatio * usePlayerStore.getState().volume;

    // Apply to the host audio element whenever it holds real audio (a podcast
    // episode, or a direct-audio stream in background mode).
    if (htmlAudioRef.current && (currentSong?.metadata?.audioUrl || !isSilentAudio(htmlAudioRef.current))) {
      htmlAudioRef.current.volume = targetVal;
    }

    if (playerInstanceRef.current && !currentSong?.metadata?.audioUrl && typeof playerInstanceRef.current.setVolume === "function") {
      try {
        playerInstanceRef.current.setVolume(Math.round(targetVal * 100));
      } catch (e) {}
    }
  };

  // Playback position + duration of whatever surface is CURRENTLY audible.
  // Volume decisions are always derived from the element's own media time (never
  // from a timer), so this is the sample every crossfade tick reads. Returns
  // NaN position when no surface can be sampled, which the ratio helpers treat
  // as "no ramp".
  const currentAudibleSample = (): { curr: number; dur: number } => {
    const audio = htmlAudioRef.current;
    if (audio && !isSilentAudio(audio) && audio.src) {
      return { curr: audio.currentTime, dur: audio.duration };
    }
    const yt = playerInstanceRef.current;
    if (yt && typeof yt.getCurrentTime === "function" && typeof yt.getDuration === "function") {
      try {
        return { curr: yt.getCurrentTime(), dur: yt.getDuration() };
      } catch (e) {}
    }
    return { curr: NaN, dur: NaN };
  };

  /**
   * THE single writer for the audible surface's crossfade volume.
   *
   * Every path that changes volume during playback must go through here. The
   * bug this replaces: the track-change effect activated a newly-promoted
   * stream at FULL volume, and the position-driven fade-in then computed ~0 for
   * a track that had only just started — two writers, same element, opposite
   * answers. Audible as: plays suddenly → fades out → fades back in.
   *
   * While a crossfade ramp is armed the ramp wins; otherwise `desired` is
   * honoured. A ramp converges to exactly 1 when the track reaches
   * CROSSFADE_FADE_IN_MS of media time, so this can never strand a track quiet.
   */
  const applyCrossfadeVolume = (desired: number) => {
    const { curr, dur } = currentAudibleSample();
    setPlayerVolume(
      crossfadeVolumeRatio({
        fadeInPending: crossfadePendingFadeInRef.current,
        fadeInTime: curr,
        fadingOut: bgCrossfadeRef.current,
        fadeOutTime: curr,
        duration: dur,
        desired,
      })
    );
  };

  /**
   * The volume ratio a freshly-activated stream should start at.
   *
   * Activating a stream used to hard-set it to FULL volume, because in
   * isolation "a track that is starting to play should be at full volume" is
   * right. It isn't right when the track arrived via a crossfade: the
   * position-driven fade-in is already armed for it, and it computes ~0 for a
   * track a fraction of a second old. The two disagreed on the same element,
   * which is precisely the "plays suddenly, then fades out, then fades back in"
   * report. While a ramp is armed the ramp decides, and it reaches 1 on its own
   * once the track has played CROSSFADE_FADE_IN_MS.
   */
  const activationRatio = (el?: HTMLAudioElement | null): number => {
    if (crossfadePendingFadeInRef.current) {
      return crossfadeFadeInRatio(el?.currentTime ?? 0);
    }
    return 1;
  };

  // Disarm every crossfade timer/latch. Called whenever playback is explicitly
  // paused: an armed fade-out would otherwise keep stepping (and, once it hit
  // silence, call next()/handleTrackEnded() — restarting playback seconds after
  // the user hit pause), and an armed fade-in would keep the volume pinned near
  // zero on the next resume.
  const disarmCrossfade = () => {
    bgCrossfadeRef.current = false;
    hasTriggeredCrossfadeRef.current = false;
    crossfadePendingFadeInRef.current = false;
    crossfadeFadeInStartedAtRef.current = null;
    if (fadeIntervalRef.current) {
      clearInterval(fadeIntervalRef.current);
      fadeIntervalRef.current = null;
    }
    isFadingRef.current = false;
    // Retire the committed next-track with the crossfade that made it. A
    // cancelled or abandoned crossfade must not leave the queue bound to a track
    // the listener never heard — that would make a later (unrelated) advance
    // land on the wrong song.
    usePlayerStore.getState().setPendingNextIndex(null);
  };

  /**
   * Stand down from a crossfade that is no longer going to happen: drop the
   * fade-out state, stop and forget the incoming track, and give back the
   * committed next-track pick.
   *
   * Separate from `disarmCrossfade`, which is about playback stopping — this is
   * about a transition being called off while playback continues (a seek back
   * out of the window, a queue advance that already moved on). Both have to
   * release the commitment, because the commitment is only meaningful while the
   * crossfade that made it is still the reason the next track was named.
   */
  const abandonCrossfade = () => {
    hasTriggeredCrossfadeRef.current = false;
    bgCrossfadeRef.current = false;
    stopCrossfadeOverlap();
    usePlayerStore.getState().setPendingNextIndex(null);
  };

  const fadeVolume = (fromRatio: number, toRatio: number, durationMs: number, onComplete?: () => void) => {
    if (fadeIntervalRef.current) {
      clearInterval(fadeIntervalRef.current);
      fadeIntervalRef.current = null;
    }

    isFadingRef.current = true;
    const steps = 15;
    const intervalTime = durationMs / steps;
    let currentStep = 0;

    fadeIntervalRef.current = setInterval(() => {
      currentStep++;
      const ratio = fromRatio + ((toRatio - fromRatio) * (currentStep / steps));
      setPlayerVolume(ratio);

      if (currentStep >= steps) {
        if (fadeIntervalRef.current) {
          clearInterval(fadeIntervalRef.current);
          fadeIntervalRef.current = null;
        }
        isFadingRef.current = false;
        if (onComplete) onComplete();
      }
    }, intervalTime);
  };

  // Crossfade fade-in, driven by the NEW track's playback POSITION rather than
  // a timer. The visible-tab fade-in uses fadeVolume() (a setInterval ramp),
  // but hidden tabs throttle timers — so when the page is hidden the pending
  // flag is deliberately left set (see onPlay / the YouTube state-1 handler)
  // and this function ramps the volume from currentTime each tick instead.
  // Convergence is timer-rate-independent: a background tab fades the new song
  // in over roughly the same media time as the foreground. Also repairs a
  // mid-ramp return to the foreground. Returns true while the ramp is active so
  // callers skip crossfade evaluation (fade-out) for that tick. Only applied
  // when the tick is for the CURRENT song (ownerMatches), so a stale surface
  // can't start (or finish) the ramp early.
  const stepCrossfadeFadeIn = (curr: number, ownerMatches: boolean): boolean => {
    if (!crossfadePendingFadeInRef.current || !ownerMatches) return false;
    const ratio = crossfadeFadeInRatio(curr);
    setPlayerVolume(ratio);
    if (ratio >= 1) {
      crossfadePendingFadeInRef.current = false;
      crossfadeFadeInStartedAtRef.current = null;
    }
    return true;
  };

  // Advance the queue from a completed crossfade fade-out. If the queue has no
  // *different* next track (end of queue, or single-song queue, with repeat
  // off), `next()` replays the same song under an identical videoId, so the
  // song-change effects never re-run and the fresh stream never loads — the
  // leaked advance guard would then swallow the natural ENDED and leave
  // playback silent and frozen (fade out, no next song). Detect that case and
  // bail out instead: restore the volume so the track plays out, and let the
  // natural ended handler stop playback cleanly.
  // Drop the finished stream the instant the queue advances, so no stray play()
  // (including the sync startPlayback in activateHostAudio) can resurrect the
  // song that just ended — a mounted ended <audio> re-plays from 0:00 on any
  // play() while the next track's URL is still loading. Pausing first keeps
  // the strip silent even before the load task runs. Never touches the silent
  // loop element (iframe-surface mode) — only real audio is ever stripped.
  const silenceFinishedStream = () => {
    const audio = htmlAudioRef.current;
    if (!audio || isSilentAudio(audio)) return;
    try {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    } catch (e) {}
  };

  const pauseStaleIframeSurface = () => {
    try {
      if (playerInstanceRef.current && typeof playerInstanceRef.current.pauseVideo === "function") {
        playerInstanceRef.current.pauseVideo();
      }
    } catch (e) {}
    currentVideoIdRef.current = null;
  };

  const finalizeCrossfadeAdvance = () => {
    // An explicit pause MUST be sticky. A crossfade fade-out that was already
    // running when the user hit pause used to reach silence a beat later and
    // call next() unconditionally — restarting playback seconds after the pause
    // (the reported "pause, then it autoplays a few seconds later"). A paused
    // player is never mid-crossfade, so disarm and stand down.
    if (!usePlayerStore.getState().isPlaying) {
      bgCrossfadeRef.current = false;
      hasTriggeredCrossfadeRef.current = false;
      stopCrossfadeOverlap();
      const restore = usePlayerStore.getState().volume;
      if (htmlAudioRef.current && !isSilentAudio(htmlAudioRef.current)) {
        try { htmlAudioRef.current.volume = restore; } catch (e) {}
      }
      return;
    }
    // The overlap stream was pre-buffered for the predicted next track. If the
    // queue changed mid-fade (edited / repeat-mode toggled / manual skip), that
    // prediction may no longer match what next() actually picks — drop the
    // stream so a wrong song can never bleed under the fade-out.
    if (overlapVideoIdRef.current && predictedNextVideoId() !== overlapVideoIdRef.current) {
      stopCrossfadeOverlap();
    }
    const before = usePlayerStore.getState().currentSong?.videoId ?? null;
    const beforeIndex = usePlayerStore.getState().currentIndex;
    usePlayerStore.getState().next();
    const afterIndex = usePlayerStore.getState().currentIndex;
    // Bail only when the QUEUE did not move (end of queue / single-song queue
    // with repeat off — "same videoId" must NOT be used here, because a queue
    // whose next item is a duplicate of the current track legitimately advances
    // to a fresh stream under an identical videoId).
    if (!before || beforeIndex < 0 || afterIndex === beforeIndex) {
      // The queue is not advancing — the overlap element (if any) is not going
      // to be promoted, so put the next-track stream out of its misery rather
      // than leave it playing silently in the background.
      stopCrossfadeOverlap();
      const targetVal = usePlayerStore.getState().volume;
      if (htmlAudioRef.current && !isSilentAudio(htmlAudioRef.current)) {
        htmlAudioRef.current.volume = targetVal;
      }
      if (
        playerInstanceRef.current &&
        !usePlayerStore.getState().currentSong?.metadata?.audioUrl &&
        typeof playerInstanceRef.current.setVolume === "function"
      ) {
        try {
          playerInstanceRef.current.setVolume(Math.round(targetVal * 100));
        } catch (e) {}
      }
      crossfadeAdvancedRef.current = false;
      hasTriggeredCrossfadeRef.current = false;
      return;
    }
    crossfadeAdvancedRef.current = true;
    crossfadeTrackChangeRef.current = true;
    crossfadePendingFadeInRef.current = true;
    crossfadeFadeInStartedAtRef.current = Date.now();
    // The queue moved — kill the finished stream (guaranteed). In the bail
    // branch above (queue at end, same index) we deliberately did NOT strip so
    // the current track keeps playing out instead of going silent.
    silenceFinishedStream();
  };

  /**
   * The crossfade, evaluated ONCE per playback tick and from a single place.
   *
   * This used to exist as four near-identical copies — a foreground and a
   * background branch on the host <audio> `timeupdate`, plus the same pair on
   * the YouTube iframe's progress timer. They had drifted apart, which is why
   * on-tab and off-tab behaved differently: the foreground copy faded out on a
   * `setInterval` (stretched to 15–300 real seconds by hidden-tab throttling →
   * the "huge delay between songs") and only the foreground copy ever started
   * the overlap (→ off-tab faded to silence instead of crossfading).
   *
   * Both surfaces now call this. It is driven purely by media POSITION, which
   * is the one signal that survives background throttling, so a crossfade looks
   * identical with the tab focused or hidden.
   *
   * @param curr - playback position of the audible surface, in seconds.
   * @param dur - duration of the audible surface, in seconds.
   * @param ownerMatches - whether that surface is actually holding the CURRENT
   *   song. A stale surface must never arm, step, or finish a crossfade.
   * @returns true when this tick was consumed by a crossfade ramp.
   */
  const runCrossfadeTick = (curr: number, dur: number, ownerMatches: boolean): boolean => {
    // The fade-IN deliberately runs even mid-swap: a hidden tab can take a while
    // to deliver the fresh `play` event, and the new track must still ramp in
    // rather than burst at full volume.
    if (stepCrossfadeFadeIn(curr, ownerMatches)) return true;

    // Don't evaluate the fade-out while tracks are being swapped, or a leaked
    // "fade triggered" flag from the previous track cancels the new one.
    if (transitioningRef.current) return false;

    if (bgCrossfadeRef.current) {
      if (!ownerMatches) {
        // The queue already moved on — drop the stale fade so it can neither
        // advance nor mute a fresh track.
        abandonCrossfade();
        return true;
      }
      // A backwards seek out of the window cancels the transition. This has to
      // be re-evaluated HERE, not left to `evaluateCrossfadeTick` below: once a
      // fade is armed this branch owns every subsequent tick, so the cancel
      // decision was unreachable — the fade-out stayed applied and the overlap
      // kept playing the incoming track for the rest of a track the listener had
      // just scrubbed back to the middle of.
      //
      // An unknown duration is treated the same way. A position-driven fade needs
      // a position range to be inside of; without one it can neither step nor
      // complete, so holding the fade open would mute the track indefinitely.
      if (!isFinite(dur) || dur <= 0) {
        abandonCrossfade();
        applyCrossfadeVolume(1);
        return true;
      }
      if (usePlayerStore.getState().repeatMode === "one") {
        abandonCrossfade();
        applyCrossfadeVolume(1);
        return true;
      }
      if (evaluateCrossfadeTick(curr, dur, true, usePlayerStore.getState().repeatMode) === "cancel-fade") {
        abandonCrossfade();
        applyCrossfadeVolume(1);
        return true;
      }
      if (crossfadeWindowComplete(curr, dur)) {
        // Outgoing track reached silence. Advance exactly once per track; the
        // flag neutralises the near-end advance, the natural `ended`, and the
        // background watchdog. Keep the outgoing surface SILENT rather than
        // calling applyCrossfadeVolume(1) after clearing bgCrossfadeRef (which
        // would burst the old track at 100% right before pauseVideo/silence).
        bgCrossfadeRef.current = false;
        hasTriggeredCrossfadeRef.current = false;
        handledTrackEndRef.current = true;
        setPlayerVolume(0);
        pauseStaleIframeSurface();
        finalizeCrossfadeAdvance();
      } else {
        applyCrossfadeVolume(1);
      }
      return true;
    }

    const action = evaluateCrossfadeTick(
      curr,
      dur,
      hasTriggeredCrossfadeRef.current,
      usePlayerStore.getState().repeatMode,
    );
    if (action === "start-fade") {
      if (!ownerMatches) return false;
      hasTriggeredCrossfadeRef.current = true;
      bgCrossfadeRef.current = true;
      // Start the predicted next track now so the two genuinely overlap. The
      // outgoing track keeps its full volume until its own position enters the
      // fade window, so there is no audible dip at the boundary.
      startCrossfadeOverlap();
      return true;
    }
    if (action === "cancel-fade") {
      // Seeked backwards out of the window — restore volume and drop the
      // incoming track rather than letting it play under the wrong song.
      // The committed next-track goes with it: it was named for a transition
      // that is no longer happening, and carrying it forward would make some
      // later, unrelated advance land on a track the listener never heard.
      abandonCrossfade();
      applyCrossfadeVolume(1);
      return true;
    }
    return false;
  };

  const triggerPlay = () => {
    if (currentSong?.metadata?.audioUrl) {
      if (htmlAudioRef.current) {
        htmlAudioRef.current.play().catch(() => {});
      }
    } else if (htmlAudioRef.current && !isSilentAudio(htmlAudioRef.current)) {
      // The host <audio> element is serving this YouTube song's direct stream
      // (host-audio mode — foreground or background); the iframe is idle. Drive
      // the element directly.
      htmlAudioRef.current.play().catch(() => {});
    } else {
      if (htmlAudioRef.current && isSilentAudio(htmlAudioRef.current)) {
        htmlAudioRef.current.play().catch(() => {});
      }
      if (
        playerInstanceRef.current &&
        typeof playerInstanceRef.current.playVideo === "function" &&
        currentVideoIdRef.current === currentSong?.videoId
      ) {
        try {
          playerInstanceRef.current.playVideo();
        } catch (e) {}
      }
    }
  };

  const triggerPause = () => {
    if (currentSong?.metadata?.audioUrl) {
      if (htmlAudioRef.current) {
        htmlAudioRef.current.pause();
      }
    } else if (htmlAudioRef.current && !isSilentAudio(htmlAudioRef.current)) {
      // Host-audio mode (foreground or background) — pause the direct stream.
      htmlAudioRef.current.pause();
    } else {
      if (htmlAudioRef.current && isSilentAudio(htmlAudioRef.current)) {
        htmlAudioRef.current.pause();
      }
      if (playerInstanceRef.current && typeof playerInstanceRef.current.pauseVideo === "function") {
        try {
          playerInstanceRef.current.pauseVideo();
        } catch (e) {}
      }
    }
  };

  // Predict the videoId that will play when the current song ends, and COMMIT to
  // it.
  //
  // The prediction used to be a fresh `resolveNextTrackIndex(...)` call on every
  // question, which is only safe while the answer is deterministic. Under
  // shuffle every call draws a NEW random track, so the pre-buffer effect staged
  // one song, `startCrossfadeOverlap` asked for a different one and bailed (its
  // staged check failed), and the actual advance picked a third. That is why the
  // crossfade used to be switched off entirely whenever shuffle was on — and
  // shuffle is persisted, so one tap of the shuffle button disabled crossfading
  // for good.
  //
  // Now the index is decided ONCE per track and written to the store, which both
  // makes the prediction stable for every reader AND makes the queue's own
  // advance land on the very track that is fading in (see setPendingNextIndex).
  const predictedNextVideoId = useCallback((): string | null => {
    const state = usePlayerStore.getState();
    const song = state.currentSong;
    const queue = state.queue;
    const idx = state.currentIndex;
    if (!song || !queue.length || idx < 0 || idx >= queue.length) return null;
    if (song.metadata?.audioUrl) return null; // podcasts are not pre-fetched
    if (!state.isPlaying) return null; // never pre-buffer while paused
    if (state.repeatMode === "one") return song.videoId;

    // Reuse the commitment already made for this track; only draw a new one when
    // there isn't one. `pendingNextIndex` is cleared by every track change, queue
    // edit and mode toggle, so it can never outlive the track it was made for.
    let nextIdx = state.pendingNextIndex;
    if (nextIdx === null || nextIdx < 0 || nextIdx >= queue.length) {
      let playedIds = state.shufflePlayedIds;
      if (state.isShuffle && song.videoId) {
        playedIds = [...state.shufflePlayedIds, song.videoId];
      }
      nextIdx = resolveNextTrackIndex(queue, idx, state.repeatMode, state.isShuffle, true, playedIds);
      if (nextIdx === null || nextIdx < 0 || nextIdx >= queue.length) return null;
      state.setPendingNextIndex(nextIdx);
    }
    const next = queue[nextIdx];
    if (!next?.videoId || next.metadata?.audioUrl) return null;
    // (repeatMode is known to be "none" | "all" here — the "one" case returned
    // the current song above, which is always already resolved.)
    return next.videoId;
  }, []);

  // Point the staging element at a direct stream and start buffering. The
  // element is never played while staged, so this can not leak audio early.
  const stagePreloadUrl = useCallback((videoId: string, url: string) => {
    const el = preloadAudioRef.current;
    if (!el) return;
    if (preloadedVideoIdRef.current === videoId && preloadedUrlRef.current === url) return;
    try {
      el.preload = "auto";
      el.loop = false;
      el.volume = 0;
      el.src = url;
      el.load();
      preloadedVideoIdRef.current = videoId;
      preloadedUrlRef.current = url;
    } catch (e) {}
  }, []);

  // Tear down an in-flight crossfade overlap: stop the incoming track that was
  // playing on the staging element and forget that it was ever staged. Idempotent
  // and safe to call from every path where the overlap's boundary promotion can
  // no longer happen (cancel-fade, backgrounding, iframe handoff, manual skip,
  // queue advance bail, unmount).
  const stopCrossfadeOverlap = useCallback(() => {
    if (overlapRampTimerRef.current) {
      clearInterval(overlapRampTimerRef.current);
      overlapRampTimerRef.current = null;
    }
    if (overlapVideoIdRef.current) {
      const el = preloadAudioRef.current;
      if (el) {
        try {
          el.pause();
          el.removeAttribute("src");
          el.load();
        } catch (e) {}
      }
      preloadedVideoIdRef.current = null;
      preloadedUrlRef.current = null;
    }
    overlapVideoIdRef.current = null;
    overlapUrlRef.current = null;
  }, []);

  // Start the incoming track (the pre-resolved, pre-buffered prediction) on the
  // staging element as the outgoing track enters its crossfade window. The two
  // songs genuinely overlap: the incoming ramps 0→1 across the fade window
  // while the outgoing fades 1→0, so the boundary is a blend followed by a
  // continuous, already-audible next track. Skipped (fade-through-silence
  // fallback) when repeat-one means there is no different next track, when
  // data-saver forbids pre-buffering, or when the stream isn't staged and
  // buffered.
  //
  // Shuffle is NOT a reason to skip: the next-track pick is committed to the
  // store (see predictedNextVideoId), so the pre-buffered stream, the audible
  // overlap and the queue's own advance all name the same track. It used to bail
  // on `isShuffle` because the prediction was re-drawn at random on every read,
  // which meant the staged song and the playing song were never the same one.
  //
  // Runs for backgrounded playback too. It only touches <audio> elements — the
  // YouTube iframe is irrelevant here — and those keep playing (and keep firing
  // `timeupdate`) in a hidden tab, which is exactly why the overlap used to be
  // gated on foreground and left off-tab playback fading to silence.
  const startCrossfadeOverlap = useCallback(() => {
    const state = usePlayerStore.getState();
    if (state.repeatMode === "one" || audioQuality === "data-saver") return;
    const videoId = predictedNextVideoId();
    if (!videoId) return;
    const url = getCachedDirectAudioUrl(videoId) || directAudioUrlsRef.current[videoId];
    if (!url) return; // no direct stream → classic fade-to-silence
    const el = preloadAudioRef.current;
    const staged =
      !!el &&
      el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      preloadedVideoIdRef.current === videoId &&
      preloadedUrlRef.current === url;
    if (!staged || !el) return;
    try {
      directAudioUrlsRef.current[videoId] = url;
      el.volume = 0;
      el.loop = false;
      overlapVideoIdRef.current = videoId;
      overlapUrlRef.current = url;
      el.play().catch(() => {});
    } catch (e) {}
  }, [predictedNextVideoId, audioQuality]);

  // Step the incoming track's overlap ramp from ITS OWN playback position.
  // Called from the staging element's `timeupdate`, which keeps firing in a
  // hidden tab — so the ramp is throttle-proof. A timer-driven ramp (the
  // previous implementation) was pinned near zero off-tab for tens of seconds
  // before snapping to full volume, which is the "plays suddenly" part of the
  // reported off-tab behaviour.
  const stepOverlapRamp = (el: HTMLAudioElement) => {
    if (!overlapVideoIdRef.current) return;
    const ratio = crossfadeOverlapFadeInRatio(el.currentTime);
    try {
      el.volume = ratio * usePlayerStore.getState().volume;
    } catch (e) {}
    if (ratio >= 1 && overlapRampTimerRef.current) {
      clearInterval(overlapRampTimerRef.current);
      overlapRampTimerRef.current = null;
    }
  };

  // Hand a YouTube song to the host <audio> element, either because the page
  // is backgrounded (lock-screen) or because a resolved direct stream lets the
  // foreground skip the (slower, less reliable) YouTube iframe. Returns false
  // when there is no resolved direct URL (callers fall back to the iframe,
  // which is the status quo behavior). Memoized with stable deps so its
  // identity never changes between renders — it is a dependency of the
  // pre-resolve effect keyed on the current song.
  const activateHostAudio = useCallback((videoId: string): boolean => {
    const state = usePlayerStore.getState();
    const song = state.currentSong;
    if (!song || song.metadata?.audioUrl || state.isListeningRoomActive) {
      nativeLog("[BGDBG] activateHostAudio early-false", { hasSong: !!song, audioUrl: !!song?.metadata?.audioUrl, room: state.isListeningRoomActive }); // BGDBG-TEMP
      return false; // Keep one playback surface for room sync.
    }

    const url = getCachedDirectAudioUrl(videoId) || directAudioUrlsRef.current[videoId];
    nativeLog("[BGDBG] activateHostAudio", videoId, "url=", !!url, "isPlaying=", state.isPlaying, "bgMode=", backgroundModeRef.current); // BGDBG-TEMP
    if (!url) return false;
    if (overlapVideoIdRef.current && overlapVideoIdRef.current !== videoId) {
      // A song change landed mid-overlap: the staging element may still be
      // playing a track that is no longer the active prediction. Kill it so a
      // wrong song can't stay audible, then fall through to the normal
      // activation for the new song.
      stopCrossfadeOverlap();
    }
    if (playerInstanceRef.current && typeof playerInstanceRef.current.pauseVideo === "function") {
      try {
        playerInstanceRef.current.pauseVideo();
      } catch (e) {}
    }

    // Preloaded handoff: if the staging element already buffered this exact
    // stream, swap it straight in and start playing immediately — the transition
    // costs zero network latency. The staged element was never played, so the
    // next song can not be heard before the crossfade boundary.
    const stagedEl = preloadAudioRef.current;
    const stagedReady =
      !!stagedEl &&
      stagedEl.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      preloadedVideoIdRef.current === videoId &&
      preloadedUrlRef.current === url;
    if (stagedReady) {
      // ── Overlap promotion ─────────────────────────────────────────────
      // The staging element is ALREADY playing the target song at (near) full
      // volume — startCrossfadeOverlap kicked it off during the outgoing
      // track's fade. Promote it as the audible surface without seek/restart:
      // the song continues seamlessly across the boundary.
      if (
        overlapVideoIdRef.current === videoId &&
        overlapUrlRef.current === url &&
        stagedEl &&
        !stagedEl.paused
      ) {
        overlapVideoIdRef.current = null;
        overlapUrlRef.current = null;
        if (overlapRampTimerRef.current) {
          clearInterval(overlapRampTimerRef.current);
          overlapRampTimerRef.current = null;
        }
        transitioningRef.current = true;
        const prevEl = htmlAudioRef.current;
        if (prevEl && prevEl !== stagedEl) {
          try {
            prevEl.pause();
          } catch (e) {}
          try {
            prevEl.removeAttribute("src");
            prevEl.load();
          } catch (e) {}
        }
        preloadAudioRef.current = prevEl;
        htmlAudioRef.current = stagedEl;
        preloadedVideoIdRef.current = null;
        preloadedUrlRef.current = null;
        currentBackgroundUrlRef.current = url;
        currentBackgroundVideoIdRef.current = videoId;
        // The iframe is idle now; force a future iframe handoff to fresh-load.
        currentVideoIdRef.current = null;
        // The overlap ramp already blended this song in — finish any remaining
        // fraction smoothly instead of snapping straight to 100% (which caused
        // an audible jump when the outgoing track ended before the incoming
        // track's 8s ramp finished, e.g. after buffering or seeking late).
        crossfadePendingFadeInRef.current = false;
        crossfadeFadeInStartedAtRef.current = null;
        let overlapStartRatio = 1;
        try {
          stagedEl.preload = "auto";
          stagedEl.loop = false;
          const livePos = stagedEl.currentTime;
          overlapStartRatio = crossfadeOverlapFadeInRatio(livePos);
          stagedEl.volume = overlapStartRatio * usePlayerStore.getState().volume;
          // Preserve the live position instead of the 0:00 the store reset to
          // at the boundary — the stream has been playing for ~5 seconds.
          if (isFinite(livePos)) setCurrentTime(livePos);
          if (isFinite(stagedEl.duration) && stagedEl.duration > 0) setDuration(stagedEl.duration);
        } catch (e) {}
        // The promoted element gives no fresh `play` event (it was already
        // playing), so reset the flags onPlay would normally own — otherwise a
        // leaked crossfade latch would swallow THIS track's natural end (hard
        // cut, no fade) or a stale handledTrackEnd precedes it.
        hasTriggeredCrossfadeRef.current = false;
        crossfadeAdvancedRef.current = false;
        bgCrossfadeRef.current = false;
        handledTrackEndRef.current = false;
        consecutiveErrorsRef.current = 0;
        isFadingRef.current = false;
        transitioningRef.current = false;
        // Promoting an overlap must never RESUME a paused player. An overlap that
        // was in flight when the user hit pause used to be promoted here, and
        // this unconditional setPlaying(true) restarted playback a beat after the
        // pause — the other half of the "pause, then it autoplays" report. The
        // overlap is already torn down by onPause, so this only guards a pause
        // that raced the boundary.
        if (usePlayerStore.getState().isPlaying) {
          usePlayerStore.getState().setPlaying(true);
        } else {
          try { stagedEl.pause(); } catch (e) {}
        }
        // Re-register controls against the promoted element so seek/pause act
        // on the (now audible) stream.
        setPlayerRef({
          playVideo: () => {
            if (htmlAudioRef.current) htmlAudioRef.current.play();
          },
          pauseVideo: () => {
            if (htmlAudioRef.current) htmlAudioRef.current.pause();
          },
          seekTo: (sec: number) => {
            if (htmlAudioRef.current) htmlAudioRef.current.currentTime = sec;
          },
          getCurrentTime: () => htmlAudioRef.current?.currentTime || 0,
          setVolume: (vol: number) => {
            if (htmlAudioRef.current) htmlAudioRef.current.volume = vol / 100;
          },
          setPlaybackRate: (rate: number) => {
            if (htmlAudioRef.current) htmlAudioRef.current.playbackRate = rate;
          },
        }, { preserveVolume: true });
        // The track-change effect would re-mute and ramp the fresh song — but
        // this song is already audible; skip that reset and smoothly finish
        // any remaining overlap ramp if the outgoing track ended early.
        skipTrackChangeVolumeResetRef.current = true;
        if (overlapStartRatio < 0.99 && usePlayerStore.getState().isPlaying) {
          const remainingMs = Math.max(150, Math.round((1 - overlapStartRatio) * 1200));
          fadeVolume(overlapStartRatio, 1, remainingMs);
        }
        // Restage the demoted element for the NEXT predicted track so the
        // following handoff is pre-buffered too.
        if (audioQuality !== "data-saver" && prevEl) {
          const nextId = predictedNextVideoId();
          if (nextId) {
            const cachedNext = getCachedDirectAudioUrl(nextId) || directAudioUrlsRef.current[nextId];
            if (cachedNext) {
              stagePreloadUrl(nextId, cachedNext);
            } else {
              resolveDirectAudioUrl(nextId)
                .then((u) => {
                  if (u) stagePreloadUrl(nextId, u);
                })
                .catch(() => {});
            }
          }
        }
        return true;
      }

      // Flag the switch BEFORE touching the old stream so its transient pause
      // event isn't misread as a user pause.
      transitioningRef.current = true;
      const prevEl = htmlAudioRef.current;
      if (prevEl) {
        try {
          prevEl.pause();
        } catch (e) {}
        // Free the outgoing stream and demote this element to staging duty so it
        // can buffer the NEXT track (stagePreloadUrl targets preloadAudioRef).
        try {
          prevEl.removeAttribute("src");
          prevEl.load();
        } catch (e) {}
      }
      preloadAudioRef.current = prevEl;
      htmlAudioRef.current = stagedEl;
      preloadedVideoIdRef.current = null;
      preloadedUrlRef.current = null;
      currentBackgroundUrlRef.current = url;
      currentBackgroundVideoIdRef.current = videoId;
      // The iframe is idle now; force a future iframe handoff to fresh-load.
      currentVideoIdRef.current = null;
      // The pending crossfade fade-in is position-driven (stepCrossfadeFadeIn)
      // and picks the promoted element's media time up from the transition.
      try {
        stagedEl.preload = "auto";
        stagedEl.loop = false;
        // Never slam a crossfading track to full volume here — see
        // activationRatio. A track promoted mid-fade-in must continue the ramp.
        stagedEl.volume = activationRatio(stagedEl) * usePlayerStore.getState().volume;
        const resumeAt = Math.max(0, state.currentTime);
        if (stagedEl.readyState >= HTMLMediaElement.HAVE_METADATA) {
          stagedEl.currentTime = resumeAt;
        }
      } catch (e) {}
      // If this handoff IS a crossfade advance, the pending fade-in must be
      // re-armed here even when the heartbeat already unstuck (cleared) it
      // during a slow URL resolve — otherwise the promoted stream would start
      // at FULL volume, the exact "too aggressive" burst we removed.
      if (crossfadeAdvancedRef.current) {
        crossfadePendingFadeInRef.current = true;
        crossfadeFadeInStartedAtRef.current = Date.now();
        setPlayerVolume(0);
      }
      // Start playback. The first play() right after promotion can be rejected
      // (hidden tab / stale autoplay), so re-assert once the stream is ready —
      // mirroring the non-staged path's loadedmetadata/canplay safety net.
      const startStaged = () => {
        try {
          // Only play while this element is the promoted/audible one — the
          // once-listeners can survive a swap and would otherwise start the
          // (demoted) staging element during a later preload.
          if (stagedEl !== htmlAudioRef.current) return;
          // A paused player stays paused. These once-listeners fire on
          // loadedmetadata/canplay, which can land well after the user paused
          // (especially off-tab) and would otherwise resume playback on their
          // own.
          const liveState = usePlayerStore.getState();
          if (!liveState.isPlaying || liveState.roomPlaybackCommand?.videoId === videoId) return;
          stagedEl.play().catch((e) => nativeLog("[BGDBG] staged play() rejected:", String(e))); // BGDBG-TEMP
        } catch (e) {}
      };
      stagedEl.addEventListener("loadedmetadata", startStaged, { once: true });
      stagedEl.addEventListener("canplay", startStaged, { once: true });
      startStaged();
      // The host element is the audible surface now — re-register controls
      // against the fresh element so seek/pause act on the promoted stream.
      setPlayerRef({
        playVideo: () => {
          if (htmlAudioRef.current) htmlAudioRef.current.play();
        },
        pauseVideo: () => {
          if (htmlAudioRef.current) htmlAudioRef.current.pause();
        },
        seekTo: (sec: number) => {
          if (htmlAudioRef.current) htmlAudioRef.current.currentTime = sec;
        },
        setVolume: (vol: number) => {
          if (htmlAudioRef.current) htmlAudioRef.current.volume = vol / 100;
        },
        setPlaybackRate: (rate: number) => {
          if (htmlAudioRef.current) htmlAudioRef.current.playbackRate = rate;
        },
      }, { preserveVolume: true });
      // The staged stream was consumed by this promotion. Restage the demoted
      // element for the NEXT predicted track so the following handoff is
      // pre-buffered too (the staging effect skips this commit — its guard
      // sees the promoted stream still matching the current song).
      if (audioQuality !== "data-saver" && prevEl) {
        const nextId = predictedNextVideoId();
        if (nextId) {
          const cachedNext = getCachedDirectAudioUrl(nextId) || directAudioUrlsRef.current[nextId];
          if (cachedNext) {
            stagePreloadUrl(nextId, cachedNext);
          } else {
            resolveDirectAudioUrl(nextId)
              .then((u) => {
                if (u) stagePreloadUrl(nextId, u);
              })
              .catch(() => {});
          }
        }
      }
      return true;
    }

    const audio = htmlAudioRef.current;
    if (!audio) return false;
    // Mark as transitioning so the transient pause from the src swap isn't
    // misinterpreted as a user pause (which would set isPlaying = false).
    transitioningRef.current = true;
    try {
      audio.preload = "auto";
      // Read volume fresh from the store so the callback stays stable, but let an
      // armed crossfade ramp win — activating a stream must never burst a
      // crossfading track in at full volume (see activationRatio).
      audio.volume = activationRatio(audio) * usePlayerStore.getState().volume;
      // The host <audio> element normally runs the silent loop track to keep
      // media keys alive. Before handing it the real direct stream, make sure
      // loop is OFF — otherwise the track wraps to 0 at its end (instead of
      // firing `ended`, which auto-advance and the watchdog rely on). In a
      // hidden tab only ~1s buffers before stalling, so a leaked loop flag
      // makes the opening second replay endlessly.
      audio.loop = false;
      audio.src = url;
      currentBackgroundUrlRef.current = url;
      currentBackgroundVideoIdRef.current = videoId;
      // The iframe is now idle while this song streams on the host <audio>
      // element. Forget its last video: a later iframe handoff must ALWAYS
      // force-load instead of trusting `currentVideoIdRef` (which would resume
      // this stale video over the new song).
      currentVideoIdRef.current = null;
    } catch (e) {
      transitioningRef.current = false;
      return false;
    }

    // Crossfade advances must stay muted until the position-driven fade-in
    // (stepCrossfadeFadeIn) ramps them up — even if the heartbeat already
    // unstuck the pending flag during a slow URL resolve, re-arm it here so the
    // fresh stream can not start at full volume.
    if (crossfadeAdvancedRef.current) {
      crossfadePendingFadeInRef.current = true;
      crossfadeFadeInStartedAtRef.current = Date.now();
      setPlayerVolume(0);
    }

    // Snapshot the live resume position BEFORE swapping audio.src (which resets
    // audio.currentTime to 0). Prefer the active iframe clock if it is ahead so
    // a throttled background timer never causes the song to restart from 0:00.
    let initialResumeAt = Math.max(0, state.currentTime || 0);
    if (
      playerInstanceRef.current &&
      typeof playerInstanceRef.current.getCurrentTime === "function" &&
      currentVideoIdRef.current === videoId
    ) {
      try {
        const ytNow = playerInstanceRef.current.getCurrentTime();
        if (isFinite(ytNow) && ytNow > initialResumeAt) initialResumeAt = ytNow;
      } catch (e) {}
    }
    if (initialResumeAt > 0.5 && !crossfadeAdvancedRef.current) {
      pendingResumeSeekRef.current = { videoId, position: initialResumeAt };
    } else {
      pendingResumeSeekRef.current = null;
    }

    let appliedSeek = false;
    const applySeek = () => {
      if (appliedSeek) return;
      // Don't touch an element that was swapped away while the load was
      // in-flight — a demoted element must never act on the store's state.
      if (audio !== htmlAudioRef.current) return;
      // Do NOT mark the seek as applied while the media has no metadata —
      // currentTime can't be honored yet, so a premature "applied" would drop
      // the resume position and restart the song from 0. Only commit once the
      // stream is ready (HAVE_METADATA), where the assignment actually sticks.
      try {
        if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
          const pending =
            pendingResumeSeekRef.current?.videoId === videoId
              ? pendingResumeSeekRef.current.position
              : 0;
          const latestSeek = Math.max(pending, usePlayerStore.getState().currentTime || 0);
          audio.currentTime = latestSeek;
          pendingResumeSeekRef.current = null;
          appliedSeek = true;
        }
      } catch (e) {}
    };

    // Start playback. The first play() right after setting a new src can be
    // rejected on Android (media not loaded yet), and a pause leaves the tab
    // inaudible — which makes Chrome pause its background timers, so the
    // heartbeat below never runs. Re-assert play() once the stream is ready.
    // play() on an already-playing element is a no-op, so re-asserting on
    // loadedmetadata/canplay is harmless.
    const startPlayback = () => {
      const liveState = usePlayerStore.getState();
      if (audio !== htmlAudioRef.current || !liveState.isPlaying || liveState.roomPlaybackCommand?.videoId === videoId) {
        nativeLog("[BGDBG] startPlayback bailed", { sameEl: audio === htmlAudioRef.current, isPlaying: liveState.isPlaying }); // BGDBG-TEMP
        return;
      }
      try {
        audio
          .play()
          .then(() => nativeLog("[BGDBG] host play() resolved")) // BGDBG-TEMP
          .catch((e) => nativeLog("[BGDBG] host play() rejected:", String(e))); // BGDBG-TEMP
      } catch (e) {
        nativeLog("[BGDBG] host play() threw:", String(e)); // BGDBG-TEMP
      }
    };

    // Safe to seek/play synchronously here even right after the src assignment:
    // the advance already stripped the finished stream (silenceFinishedStream),
    // so this element is empty — a play() cannot resurrect the previous song,
    // and starting it immediately gets the fresh stream rolling as soon as it is
    // loadable (fast handoff when the URL is cached). The ready-event re-asserts
    // below cover Android's picky-first-play.
    applySeek();
    audio.addEventListener("loadedmetadata", () => {
      applySeek();
      startPlayback();
    }, { once: true });
    audio.addEventListener("canplay", startPlayback, { once: true });
    startPlayback();

    // Delegate player controls to the host <audio> until we leave background mode.
    setPlayerRef({
      playVideo: () => {
        if (htmlAudioRef.current) htmlAudioRef.current.play();
      },
      pauseVideo: () => {
        if (htmlAudioRef.current) htmlAudioRef.current.pause();
      },
      seekTo: (sec: number) => {
        if (htmlAudioRef.current) htmlAudioRef.current.currentTime = sec;
      },
      getCurrentTime: () => htmlAudioRef.current?.currentTime || 0,
      setVolume: (vol: number) => {
        if (htmlAudioRef.current) htmlAudioRef.current.volume = vol / 100;
      },
      setPlaybackRate: (rate: number) => {
        if (htmlAudioRef.current) htmlAudioRef.current.playbackRate = rate;
      },
    }, { preserveVolume: true });
    return true;
  }, [setPlayerRef, audioQuality, predictedNextVideoId, stagePreloadUrl]);

  // Serve a YouTube song from the YouTube iframe (the fallback surface). Used
  // by the foreground handoff AND as the failure fallback for background /
  // host-audio: when no direct stream can be resolved, handing the song to the
  // iframe is strictly better than leaving the previous song airborne on the
  // stale surface while the playbar shows the new one.
  const switchToIframeSurface = useCallback((videoId: string) => {
    const state = usePlayerStore.getState();
    const roomCommandPending = state.roomPlaybackCommand?.videoId === videoId;
    const shouldPlay = state.isPlaying && !roomCommandPending;
    // Serving this song from the iframe means the host <audio> element must not
    // be treated as holding a live direct stream anymore — clear any stale refs
    // left by a previous host-audio song, or the near-end/ended gates would
    // swallow this track's natural end.
    currentBackgroundUrlRef.current = null;
    currentBackgroundVideoIdRef.current = null;
    bgCrossfadeRef.current = false;
    hasTriggeredCrossfadeRef.current = false;
    crossfadeAdvancedRef.current = false;
    // A manual song switch to the iframe mid-overlap must not leave the
    // incoming (preload) stream playing — it is no longer the next song.
    stopCrossfadeOverlap();

    // Play a silent audio track so the host page retains the OS MediaSession
    // keys (prevents the YouTube iframe from hijacking media hardware buttons).
    const audio = htmlAudioRef.current;
    if (audio) {
      if (!isSilentAudio(audio)) {
        audio.src = SILENT_AUDIO_SRC;
        audio.loop = true;
        // Normal volume (the file is digitally silent) so the element counts
        // as an active Media Session for hardware key routing.
        audio.volume = 1.0;
      }
      if (shouldPlay) {
        audio.play().catch(() => {});
      } else {
        audio.pause();
      }
    }

    const yt = playerInstanceRef.current;
    if (!yt || !videoId) return;
    const startSeconds = roomCommandPending
      ? state.roomPlaybackCommand?.timestamp || 0
      : state.currentTime || 0;
    // Only treat the iframe as holding this song once its load/cue command ran
    // without throwing (see the stale-ref "prev song plays again" fix).
    if (currentVideoIdRef.current !== videoId) {
      const loadMethod = roomCommandPending && typeof yt.cueVideoById === "function"
        ? yt.cueVideoById
        : yt.loadVideoById;
      if (typeof loadMethod === "function") {
        try {
          loadMethod.call(yt, { videoId, startSeconds });
          currentVideoIdRef.current = videoId;
        } catch (e) {
          // Leave the ref stale so the next sync retries the load instead of
          // trusting the iframe to be on the right video.
        }
      }
    } else if (shouldPlay) {
      if (typeof yt.playVideo === "function") {
        try {
          yt.playVideo();
        } catch (e) {}
      }
    } else if (typeof yt.pauseVideo === "function") {
      try {
        yt.pauseVideo();
      } catch (e) {}
    }

    // Re-register the YouTube controller.
    if (typeof yt.playVideo === "function") {
      setPlayerRef({
        playVideo: () => {
          if (typeof yt.playVideo === "function") yt.playVideo();
        },
        pauseVideo: () => {
          if (typeof yt.pauseVideo === "function") yt.pauseVideo();
        },
        seekTo: (sec: number) => {
          if (typeof yt.seekTo === "function") yt.seekTo(sec, true);
        },
        getCurrentTime: () => typeof yt.getCurrentTime === "function" ? yt.getCurrentTime() : 0,
        setVolume: (vol: number) => {
          if (typeof yt.setVolume === "function") yt.setVolume(vol);
        },
        setPlaybackRate: (rate: number) => {
          if (typeof yt.setPlaybackRate === "function") yt.setPlaybackRate(rate);
        },
        setPlaybackQuality: (quality: string) => {
          if (typeof yt.setPlaybackQuality === "function") yt.setPlaybackQuality(quality);
        },
      }, { preserveVolume: true });
    }
  }, [setPlayerRef]);

  // Enter background mode for the given video and make sure the host <audio>
  // element takes over the direct stream. Commits the background flag UP-FRONT,
  // before any URL is resolved, so a URL that completes while the page is
  // hidden (async yt-dlp extraction, seconds after lock-screen) hands straight
  // over here — previously enterBackground bailed early on a missing URL and
  // the pre-resolve completion path could never fire.
  const ensureBackgroundAudio = useCallback((videoId: string) => {
    if (usePlayerStore.getState().isListeningRoomActive) return;
    if (!backgroundModeRef.current) backgroundModeRef.current = true;

    if (getCachedDirectAudioUrl(videoId) || directAudioUrlsRef.current[videoId]) {
      activateHostAudio(videoId);
      return;
    }

    resolveDirectAudioUrl(videoId).then((url) => {
      nativeLog("[BGDBG] ensureBackground resolved", videoId, "url=", !!url, "bgMode=", backgroundModeRef.current); // BGDBG-TEMP
      if (!backgroundModeRef.current) return;
      const state = usePlayerStore.getState();
      if (state.currentSong?.videoId !== videoId) return; // queue moved on
      if (!url) {
        nativeLog("[BGDBG] ensureBackground: no url, switchToIframeSurface"); // BGDBG-TEMP
        // Direct audio can't be resolved on ANY source (e.g. Piped blocked and
        // the server /play route down). Do NOT strand the queue on an empty
        // surface while the stale iframe keeps the previous song airborne —
        // hand the song to the YouTube iframe instead. yt-dlp via the server
        // may come back later (auth fixed, instance up); the negative cache
        // expires in 5 minutes so a later track re-probes.
        if (state.isPlaying) {
          switchToIframeSurface(videoId);
        }
        return;
      }
      directAudioUrlsRef.current[videoId] = url;
      if (state.isPlaying && state.currentSong?.videoId === videoId) {
        activateHostAudio(videoId);
      }
    });
  }, [activateHostAudio, switchToIframeSurface]);

  useEffect(() => {
    return () => {
      if (fadeIntervalRef.current) {
        clearInterval(fadeIntervalRef.current);
      }
      if (overlapRampTimerRef.current) {
        clearInterval(overlapRampTimerRef.current);
      }
    };
  }, []);

  // Auto-fetch more radio tracks when near end of queue
  useEffect(() => {
    if (!isRadio || queue.length === 0) return;
    const remaining = queue.length - currentIndex - 1;
    if (remaining <= 3) {
      fetchMoreRadio();
    }
  }, [currentIndex, isRadio, queue.length, fetchMoreRadio]);

  // Sleep Timer Check
  useEffect(() => {
    if (!sleepTimerEndTime || !isPlaying) return;

    const sleepTimerInterval = setInterval(() => {
      checkSleepTimer();
    }, 1000); // Check every second

    return () => clearInterval(sleepTimerInterval);
  }, [sleepTimerEndTime, isPlaying, checkSleepTimer]);

  // 1. Setup HTML Audio elements and events
  useEffect(() => {
    const activeAudio = new Audio();
    htmlAudioRef.current = activeAudio;
    preloadAudioRef.current = new Audio();
    const releaseHostAudio = registerHostAudioElement(activeAudio);

    const handleAudioError = (e: Event) => {
      const audio = e.currentTarget as HTMLAudioElement;
      if (!audio) return;
      // Only the audible element owns the crossfade state — a staging/preload
      // element's error must not clear the pending fade-in the active track
      // still needs (or the next song would burst in at full volume).
      if (audio !== htmlAudioRef.current) return;
      crossfadePendingFadeInRef.current = false;
      const mediaError = audio.error;
      if (mediaError) {
        console.warn(
          `AudioEngine: Media error — code=${mediaError.code}, message="${mediaError.message}"`,
        );
      }
      // Reset src so the element isn't stuck in an error state
      if (audio.src && !isSilentAudio(audio)) {
        audio.removeAttribute("src");
        audio.load();
      }
    };

    const updatePositionState = (audio: HTMLAudioElement) => {
      // Only the audible element reports media-session position — the staging
      // element must not reset the lock-screen scrubber to the next track.
      if (audio !== htmlAudioRef.current) return;
      if ("mediaSession" in navigator && typeof navigator.mediaSession.setPositionState === "function") {
        try {
          // Only sync position state from HTML audio if it's not the silent track
          if (audio.src && isSilentAudio(audio)) return;
          const duration = audio.duration;
          const position = audio.currentTime;
          if (isFinite(duration) && isFinite(position) && duration > 0) {
            navigator.mediaSession.setPositionState({
              duration: duration,
              position: Math.min(Math.max(0, position), duration),
              playbackRate: audio.playbackRate || 1.0
            });
          }
        } catch (e) {}
      }
    };

    const onPlay = (e: Event) => {
      const audio = e.currentTarget as HTMLAudioElement;
      if (!audio) return;
      // Only the audible element owns playback state — the staging element must
      // not toggle isPlaying / media-session playing, or clear crossfade flags.
      if (audio !== htmlAudioRef.current) return;
      if (audio.src && isSilentAudio(audio)) return;
      if (!usePlayerStore.getState().isPlaying) {
        audio.pause();
        return;
      }
      // A crossfade advanced the queue while the outgoing song was muted — the
      // new track must fade in right AT the transition. The fade-in is
      // position-driven (stepCrossfadeFadeIn ramps 0→1 over the track's first
      // CROSSFADE_FADE_IN_MS of media time), so a hidden tab that throttles
      // timers still ramps smoothly once this element's time updates. Kick it
      // with a silence re-assert so a fresh network fetch can't burst the new
      // track in; the heartbeat softly unsticks a missed ramp.
      if (crossfadePendingFadeInRef.current || crossfadeAdvancedRef.current) {
        // Re-arm the pending fade even when the heartbeat unstuck it during a
        // slow start — this stream just became audible and must ramp, not burst.
        // Use applyCrossfadeVolume(1) instead of hard-forcing 0 so a brief
        // mid-fade buffer blip preserves the current ramp position.
        crossfadePendingFadeInRef.current = true;
        crossfadeFadeInStartedAtRef.current = Date.now();
        applyCrossfadeVolume(1);
      }
      // New track has taken over playback — clear the crossfade guard that was
      // set for the previous track. If it leaked, the next natural `ended`
      // would be swallowed and auto-advance would pause instead of continuing.
      crossfadeAdvancedRef.current = false;
      hasTriggeredCrossfadeRef.current = false;
      bgCrossfadeRef.current = false;
      transitioningRef.current = false;
      handledTrackEndRef.current = false;
      consecutiveErrorsRef.current = 0;
      setPlaying(true);
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "playing";
      }
    };
    const onPause = (e: Event) => {
      const audio = e.currentTarget as HTMLAudioElement;
      if (!audio) return;
      if (audio !== htmlAudioRef.current) return;
      if (audio.src && isSilentAudio(audio)) return;
      if (audio.ended) return;
      // On mobile browsers a hidden tab may auto-suspend the <audio> element
      // and fire a spurious pause event. On desktop browsers (Linux/macOS/Win),
      // hidden tabs do not auto-pause active audio — a pause event while hidden
      // means the user pressed pause via OS media controls / MPRIS / headset.
      const isMobileUa =
        typeof navigator !== "undefined" &&
        /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      if (document.hidden && isMobileUa && navigator.mediaSession?.playbackState !== "paused") {
        return;
      }
      // Ignore pause events fired while the engine is swapping tracks — the
      // element for the old track is being torn down and the new one is loading.
      // BUT: a real user pause (e.g. spacebar, media key) during a transition
      // must still disarm crossfade flags so an unpause doesn't re-trigger fade-in.
      const storeIsPaused = !usePlayerStore.getState().isPlaying;
      const isUserPause = !transitioningRef.current || storeIsPaused;
      setPlaying(false);
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = "paused";
      }
      // A REAL pause must tear the crossfade down completely. Two things went
      // wrong without this, both reported as "pause, then it autoplays a few
      // seconds later":
      //   1. a fade-out that was already in flight kept stepping, reached
      //      silence, and called next() — restarting playback;
      //   2. an in-flight OVERLAP kept the incoming track playing on the staging
      //      element, and promoting it force-set isPlaying = true.
      // Always disarm on user pause; during transition, only disarm if it's a
      // genuine user pause (not a transient track-swap pause).
      if (isUserPause) {
        disarmCrossfade();
        stopCrossfadeOverlap();
      }
    };
    const onTimeUpdate = (e: Event) => {
      const audio = e.currentTarget as HTMLAudioElement;
      if (!audio) return;
      // The staging element is normally just a silent pre-buffer, but during a
      // crossfade it is the INCOMING track and is audible. Its own playback
      // position drives its fade-in — driven by timeupdate, not a timer, so the
      // ramp behaves the same in a foreground tab and a hidden one. Handled
      // before the owner bail below because the staging element must still not
      // drive shared playback state.
      if (audio === preloadAudioRef.current) {
        stepOverlapRamp(audio);
        return;
      }
      // The staging element pre-buffers the next track and must not drive the
      // progress bar, media-session position, crossfade ramp, or fade-out.
      if (audio !== htmlAudioRef.current) return;
      if (audio.src && isSilentAudio(audio)) return;
      const curr = audio.currentTime;
      const dur = audio.duration;
      // Guard against overwriting store.currentTime with 0 before a pending
      // host-audio resume seek finishes after loadedmetadata.
      const pendingSeek = pendingResumeSeekRef.current;
      if (
        pendingSeek &&
        pendingSeek.videoId === usePlayerStore.getState().currentSong?.videoId &&
        curr < 1 &&
        pendingSeek.position > 1
      ) {
        return;
      }
      setCurrentTime(curr);
      updatePositionState(audio);

      // The crossfade fade-IN must run even while a swap is in progress
      // (transitioningRef stays true until the fresh play event lands): a
      // hidden tab can be slow to deliver that event, but the new track must
      // still ramp in or the queue would sit muted until the user returns. The
      // owner check below already stops a stale stream (previous track, or the
      // still-loading swipe target) from starting or finishing the ramp early.
      const bgOwnerIsCurrent =
        !currentBackgroundVideoIdRef.current ||
        currentBackgroundVideoIdRef.current ===
          usePlayerStore.getState().currentSong?.videoId;

      // A crossfaded-in track ramps from silence via playback position (see
      // stepCrossfadeFadeIn) — works in hidden tabs where timers are
      // throttled. While the ramp is active, skip the fade-out evaluation.
      // (runCrossfadeTick owns the fade-in itself — see below.)

      // Skip crossfade evaluation while swapping tracks so the leaked
      // "fade triggered" flag from the previous track can't cancel the fade-in.
      if (transitioningRef.current) return;

      // Podcasts should play out completely and clear resume progress via
      // handlePodcastEnded — never crossfade out the end of an episode or fade
      // in the start of the next one.
      const isPodcastTrack = Boolean(usePlayerStore.getState().currentSong?.metadata?.audioUrl);

      // The crossfade, evaluated once, identically in the foreground and the
      // background (see runCrossfadeTick). It consumes the tick while a ramp is
      // active so the fade-out is never evaluated mid-fade-in.
      if (!isPodcastTrack && runCrossfadeTick(curr, dur, bgOwnerIsCurrent)) return;

      // Only sample this element when it is actually serving the CURRENT song —
      // after an advance its stream can still be firing timeupdate for the
      // previous (ended) track while the next URL resolves. A null owner means
      // podcasts/host audio, which is always "current".
      //
      // Last-resort advance for short tracks (too short to have a crossfade
      // window) and for a live stream that reached its very end before the fade
      // completed. Idempotent per track via handledTrackEndRef, and skipped
      // while a fade is in flight so it never races the fade's own advance.
      if (
        dur > 1 &&
        curr >= dur - 1 &&
        !handledTrackEndRef.current &&
        !hasTriggeredCrossfadeRef.current &&
        !crossfadePendingFadeInRef.current &&
        bgOwnerIsCurrent
      ) {
        handledTrackEndRef.current = true;
        disarmCrossfade();
        silenceFinishedStream();
        handlePodcastEnded();
      }
    };
    const onDurationChange = (e: Event) => {
      const audio = e.currentTarget as HTMLAudioElement;
      if (!audio) return;
      if (audio !== htmlAudioRef.current) return;
      if (audio.src && isSilentAudio(audio)) return;
      setDuration(audio.duration || 0);
      updatePositionState(audio);
    };
    const onEnded = (e: Event) => {
      const audio = e.currentTarget as HTMLAudioElement;
      if (!audio) return;
      if (audio !== htmlAudioRef.current) return;
      if (audio.src && isSilentAudio(audio)) return;
      // The near-end advance already ran (and the queue moved on) — the natural
      // `ended` that follows is just the tail of the old stream. Don't advance
      // a second time (that would skip the freshly started song).
      if (handledTrackEndRef.current) return;
      // Guard against double-advance: if the crossfade mechanism already called
      // next() before this track naturally ended, skip handleTrackEnded.
      if (crossfadeAdvancedRef.current) {
        crossfadeAdvancedRef.current = false;
        return;
      }
      // A late `ended` from the PREVIOUS track's stream (after an auto-advance
      // already moved the queue on but before this element was handed the new
      // track's URL) must not advance a second time — that would skip the
      // freshly started song. Null owner = podcasts/host audio, always current.
      if (
        currentBackgroundVideoIdRef.current &&
        currentBackgroundVideoIdRef.current !==
          usePlayerStore.getState().currentSong?.videoId
      ) {
        return;
      }
      if (backgroundModeRef.current) {
        // Timer-free fallback for hidden-tab playback: if the near-end timeupdate
        // advance never ran (element throttled mid-stream), advance now so the
        // queue never sits on a finished, silent track.
        bgCrossfadeRef.current = false;
        hasTriggeredCrossfadeRef.current = false;
        handledTrackEndRef.current = true;
        silenceFinishedStream();
        usePlayerStore.getState().handleTrackEnded();
        return;
      }
      silenceFinishedStream();
      handlePodcastEnded();
    };

    // Both elements get the same handlers; each reads the emitting element via
    // e.currentTarget so the staging (preload) element can never drive shared
    // playback state, and the audible element owns the crossfade flags.
    const attach = (el: HTMLAudioElement | null) => {
      if (!el) return;
      el.addEventListener("play", onPlay);
      el.addEventListener("pause", onPause);
      el.addEventListener("timeupdate", onTimeUpdate);
      el.addEventListener("durationchange", onDurationChange);
      el.addEventListener("ended", onEnded);
      el.addEventListener("error", handleAudioError);
    };
    attach(htmlAudioRef.current);
    attach(preloadAudioRef.current);

    return () => {
      const detach = (el: HTMLAudioElement | null) => {
        if (!el) return;
        el.removeEventListener("play", onPlay);
        el.removeEventListener("pause", onPause);
        el.removeEventListener("timeupdate", onTimeUpdate);
        el.removeEventListener("durationchange", onDurationChange);
        el.removeEventListener("ended", onEnded);
        el.removeEventListener("error", handleAudioError);
        el.pause();
      };
      detach(htmlAudioRef.current);
      detach(preloadAudioRef.current);
      releaseHostAudio();
      htmlAudioRef.current = null;
      preloadAudioRef.current = null;
    };
  }, [handlePodcastEnded, handleTrackEnded, setCurrentTime, setDuration, setPlaying]);

  // Global keyboard shortcuts (Spacebar + hardware media keys while focused)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
      ) {
        return;
      }
      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        usePlayerStore.getState().togglePlay();
      } else if (e.key === "MediaTrackNext" || e.code === "MediaTrackNext") {
        e.preventDefault();
        usePlayerStore.getState().next();
      } else if (e.key === "MediaTrackPrevious" || e.code === "MediaTrackPrevious") {
        e.preventDefault();
        usePlayerStore.getState().prev();
      } else if (e.key === "MediaPlayPause" || e.code === "MediaPlayPause") {
        e.preventDefault();
        usePlayerStore.getState().togglePlay();
      } else if (e.key === "MediaPlay" || e.code === "MediaPlay") {
        e.preventDefault();
        if (!usePlayerStore.getState().isPlaying) usePlayerStore.getState().togglePlay();
      } else if (e.key === "MediaPause" || e.code === "MediaPause") {
        e.preventDefault();
        if (usePlayerStore.getState().isPlaying) usePlayerStore.getState().togglePlay();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Register playback triggers with the store so togglePlay, media keys, etc.
  // all go through the same path (HTML audio element or iframe as appropriate).
  // Use refs to avoid re-registering on every render (triggerPlay/triggerPause
  // are new function references each render, which would cause an infinite loop
  // if the effect depended on them).
  const triggerPlayRef = useRef(triggerPlay);
  const triggerPauseRef = useRef(triggerPause);
  triggerPlayRef.current = triggerPlay;
  triggerPauseRef.current = triggerPause;

  useEffect(() => {
    const { setTriggerPlay, setTriggerPause } = usePlayerStore.getState();
    setTriggerPlay(() => triggerPlayRef.current);
    setTriggerPause(() => triggerPauseRef.current);
    return () => {
      setTriggerPlay(null);
      setTriggerPause(null);
    };
  }, []);

  // Media Session API for Lock-Screen Controls and Media Keys.
  // Registered per action so one unsupported action (e.g. "skipad") can never
  // abort registration of the rest, and re-asserted when currentSong changes
  // so usePlayerStore.updateMediaSession never overwrites our crossfade-safe
  // pause/play handlers.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;

    const ms = navigator.mediaSession;
    const safeSet = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch (e) {
        // Unsupported action on this browser/platform — ignore safely.
      }
    };

    safeSet("play", () => {
      const state = usePlayerStore.getState();
      if (!state.isPlaying) {
        state.setPlaying(true);
        triggerPlayRef.current();
        ms.playbackState = "playing";
      }
    });

    safeSet("pause", () => {
      const state = usePlayerStore.getState();
      disarmCrossfade();
      stopCrossfadeOverlap();
      triggerPauseRef.current();
      if (state.isPlaying) {
        state.setPlaying(false);
      }
      ms.playbackState = "paused";
    });

    safeSet("previoustrack", () => {
      const state = usePlayerStore.getState();
      if (state.currentTime > 5) {
        state.playerRef?.seekTo(0);
        state.setCurrentTime(0);
      } else {
        state.prev();
      }
    });

    safeSet("nexttrack", () => {
      usePlayerStore.getState().next();
    });

    safeSet("seekto", (details) => {
      if (details.seekTime !== undefined) {
        const state = usePlayerStore.getState();
        state.playerRef?.seekTo(details.seekTime);
        state.setCurrentTime(details.seekTime);
      }
    });

    safeSet("seekbackward", (details) => {
      const offset = details.seekOffset || 10;
      const state = usePlayerStore.getState();
      const targetTime = Math.max(0, state.currentTime - offset);
      state.playerRef?.seekTo(targetTime);
      state.setCurrentTime(targetTime);
    });

    safeSet("seekforward", (details) => {
      const offset = details.seekOffset || 10;
      const state = usePlayerStore.getState();
      const targetTime = Math.min(state.duration || targetTimeFallback(state.currentTime + offset), state.currentTime + offset);
      state.playerRef?.seekTo(targetTime);
      state.setCurrentTime(targetTime);
    });

    safeSet("stop", () => {
      disarmCrossfade();
      stopCrossfadeOverlap();
      triggerPause();
      usePlayerStore.getState().setPlaying(false);
      ms.playbackState = "paused";
    });

    function targetTimeFallback(v: number) {
      return v;
    }

    if (currentSong) {
      let secureArtwork = currentSong.thumbnail;
      if (secureArtwork && secureArtwork.startsWith("http://")) {
        secureArtwork = secureArtwork.replace("http://", "https://");
      }

      const artwork = secureArtwork
        ? [
            { src: secureArtwork, sizes: "96x96", type: "image/jpeg" },
            { src: secureArtwork, sizes: "256x256", type: "image/jpeg" },
            { src: secureArtwork, sizes: "512x512", type: "image/jpeg" },
          ]
        : [];

      ms.metadata = new MediaMetadata({
        title: currentSong.title,
        artist: currentSong.artist,
        album: currentSong.metadata?.album || "Strumm",
        artwork,
      });
    } else {
      ms.metadata = null;
    }

    ms.playbackState = isPlaying ? "playing" : "paused";
  }, [currentSong?.videoId, currentSong?.title, currentSong?.artist, isPlaying]);

  // Embedded YouTube players can auto-pause when the tab is hidden. Since that
  // pause isn't user intent (we ignore it in onStateChange), resume the player
  // the moment the user comes back to the tab.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const state = usePlayerStore.getState();
      if (!state.isPlaying) return;
      // Podcasts source audio from the host <audio> element, not the iframe —
      // poke it back into life instead of driving the (idle) YouTube player.
      if (state.currentSong?.metadata?.audioUrl) {
        const audio = htmlAudioRef.current;
        if (audio && audio.paused && audio.readyState >= 2) {
          try {
            audio.play().catch(() => {});
          } catch (e) {}
        }
        return;
      }
      // While background mode is handing playback back to the iframe, the
      // leaveBackground flow owns resume — don't double-drive it here.
      if (backgroundModeRef.current) return;
      const yt = playerInstanceRef.current;
      if (!yt || typeof yt.getPlayerState !== "function") return;
      try {
        if (yt.getPlayerState() === 2) yt.playVideo();
      } catch (e) {
        // Ignore transient errors while the player is (re)initializing
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  // Ensure media key routing is always active by keeping audio context alive
  useEffect(() => {
    if (!htmlAudioRef.current) return;

    const silentAudioSrc = SILENT_AUDIO_SRC;

    // If no song is playing, use silent audio to keep media keys responsive
    if (!currentSong) {
      if (!isSilentAudio(htmlAudioRef.current)) {
        htmlAudioRef.current.src = silentAudioSrc;
        htmlAudioRef.current.loop = true;
        // The file itself is digitally silent, so normal volume stays inaudible —
        // but keeps the element eligible as a Media Session (muted/volume-0
        // elements are ignored for hardware key routing).
        htmlAudioRef.current.volume = 1.0;
      }

      // Keep silent audio playing so media keys are routed to us
      if (htmlAudioRef.current.paused) {
        htmlAudioRef.current.play().catch(() => {
          // Autoplay policy restrictions
        });
      }
    }
  }, [currentSong]);

  // Keep the screen (and the tab's CPU budget) awake while playback is active.
  // Prevents the device locking early while the user is listening and stops
  // background throttling of the player. Re-acquired automatically whenever
  // the tab regains focus / visibility.
  useEffect(() => {
    let wakeLock: any = null;
    const isSupported = typeof navigator !== "undefined" && "wakeLock" in navigator;

    if (!isSupported) return;

    const acquire = async () => {
      const state = usePlayerStore.getState();
      if (!state.isPlaying) return;
      try {
        wakeLock = await (navigator as any).wakeLock.request("screen");
      } catch (e) {
        // Wake Lock may be denied (no user gesture, battery saver) — ignore.
        wakeLock = null;
      }
    };

    const release = () => {
      if (wakeLock) {
        try {
          wakeLock.release().catch(() => {});
        } catch (e) {}
        wakeLock = null;
      }
    };

    if (isPlaying) {
      acquire();
    } else {
      release();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        acquire();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      release();
    };
  }, [isPlaying]);

  // Pre-resolve a direct audio URL for the current YouTube song so switching
  // to background (lock-screen) playback is instant. On web this never affects
  // foreground playback — the iframe keeps playing until the screen locks.
  // In the native app (APK) it DOES take over in the foreground as soon as the
  // stream resolves: the Android WebView suspends the YouTube iframe the
  // moment the app is minimised, and a fresh play() issued in the hidden page
  // never produces audio — but a stream that is ALREADY playing on the host
  // <audio> element survives backgrounding untouched.
  useEffect(() => {
    const videoId = currentSong?.videoId;
    nativeLog("[BGDBG] preResolve effect", videoId, "audioUrl=", !!currentSong?.metadata?.audioUrl, "cached=", !!(getCachedDirectAudioUrl(videoId || "") || (videoId && directAudioUrlsRef.current[videoId]))); // BGDBG-TEMP
    if (!videoId || currentSong?.metadata?.audioUrl) return;
    if (getCachedDirectAudioUrl(videoId) || directAudioUrlsRef.current[videoId]) return;

    let cancelled = false;
    resolveDirectAudioUrl(videoId).then((url) => {
      nativeLog("[BGDBG] preResolve resolved", videoId, "url=", !!url, "cancelled=", cancelled); // BGDBG-TEMP
      if (cancelled || !url) return;
      directAudioUrlsRef.current[videoId] = url;
      const state = usePlayerStore.getState();
      nativeLog("[BGDBG] preResolve state isPlaying=", state.isPlaying, "bgMode=", backgroundModeRef.current, "native=", isNativeApp()); // BGDBG-TEMP
      if (state.currentSong?.videoId !== videoId || !state.isPlaying) return;
      // The screen locked while extraction was in flight — take over now. In
      // the native app, take over in the foreground too (see above).
      if (backgroundModeRef.current || isNativeApp()) {
        activateHostAudio(videoId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentSong?.videoId, currentSong?.metadata?.audioUrl, activateHostAudio]);

  // Native (APK) keep-alive: start the media-playback foreground service when
  // playback begins — while the app is still in the foreground, where starting
  // a foreground service is always allowed — and stop it when the queue empties.
  // Starting it only at minimise time raced the OS process freeze and crashed
  // the app (ForegroundServiceDidNotStartInTimeException).
  useEffect(() => {
    const song = usePlayerStore.getState().currentSong;
    if (song) {
      const meta = {
        title: song.title || "Strumm",
        artist: song.artist || (Array.isArray((song as any).artists) ? (song as any).artists.join(", ") : "") || "",
        artwork: song.thumbnail || (song as any).artwork || "",
        isPlaying,
      };
      void startNativeMediaService(meta);
      void updateNativeMediaService(meta);
    } else {
      void stopNativeMediaService();
    }
  }, [isPlaying, currentSong?.videoId, currentSong?.title, currentSong?.artist, currentSong?.thumbnail]);

  // Native (APK): when playback starts (or resumes) and the direct stream is
  // already resolved, hand the song to the host <audio> element immediately.
  // The pre-resolve effect above only activates on resolve-completion while
  // playing — if the URL landed during a pause (e.g. while the now-playing
  // sheet was open), this catches the later play press. Without it the
  // foreground stays on the iframe, which the WebView suspends on minimise.
  useEffect(() => {
    nativeLog("[BGDBG] playStart effect fired isPlaying=", isPlaying, "native=", isNativeApp()); // BGDBG-TEMP
    if (!isPlaying || !isNativeApp()) return;
    const state = usePlayerStore.getState();
    const videoId = state.currentSong?.videoId;
    if (!videoId || state.currentSong?.metadata?.audioUrl) return;
    if (backgroundModeRef.current) return; // background handover owns it
    if (currentBackgroundVideoIdRef.current === videoId) return; // already host-served
    const ok = activateHostAudio(videoId);
    nativeLog("[BGDBG] playStart activateHostAudio ->", ok, "videoId=", videoId); // BGDBG-TEMP
  }, [isPlaying, currentSong?.videoId, activateHostAudio]);

  // Pre-warm direct audio URLs for the next few queue tracks so a lock-screen
  // handover is already resolved by the time a song starts (extraction via the
  // API can take seconds). Cheap — results are cached, requests are deduped.
  useEffect(() => {
    const upcoming: string[] = [];
    const seen = new Set<string>();
    for (let k = currentIndex + 1; k < queue.length && upcoming.length < 2; k++) {
      const v = queue[k]?.videoId;
      if (!v || seen.has(v) || getCachedDirectAudioUrl(v)) continue;
      seen.add(v);
      upcoming.push(v);
    }
    if (upcoming.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const v of upcoming) {
        if (cancelled) return;
        try {
          const url = await resolveDirectAudioUrl(v);
          if (url && !cancelled) directAudioUrlsRef.current[v] = url;
        } catch (e) {
          // Extraction failed for this track — skip and try the next.
        }
        await new Promise((r) => setTimeout(r, 400));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentIndex, queue, currentSong?.videoId]);

  // Pre-buffer the predicted next track's stream ahead of the crossfade
  // boundary so the explicit handoff in activateHostAudio starts instantly with
  // no network fetch. Because a fresh network fetch from a hidden tab can take
  // seconds, this is what removes the delay between "next song appears" and
  // "next song is audible" during background crossfades.
  useEffect(() => {
    if (audioQuality === "data-saver") return; // respect data-saver: no pre-buffer
    if (!isPlaying) return;
    if (usePlayerStore.getState().repeatMode === "one") return;
    // On the commit that advances the queue, the staged element holds the
    // stream about to be PROMOTED by the surface effect (which runs AFTER this
    // effect). Don't retarget it away from the current song, or the swap would
    // miss and the transition would hit the network again. The swap itself
    // restages the NEXT predicted track on the demoted element.
    if (preloadedVideoIdRef.current === currentSong?.videoId) return;
    const videoId = predictedNextVideoId();
    if (!videoId) return;
    const cached = getCachedDirectAudioUrl(videoId) || directAudioUrlsRef.current[videoId];
    if (cached) {
      stagePreloadUrl(videoId, cached);
      return;
    }
    // Not resolved yet — the pre-warm effect may already be extracting it
    // (resolveDirectAudioUrl dedupes in-flight work per videoId), so just wait
    // on that promise and stage the URL when it lands.
    let cancelled = false;
    resolveDirectAudioUrl(videoId)
      .then((url) => {
        if (cancelled || !url) return;
        stagePreloadUrl(videoId, url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    currentIndex,
    currentSong?.videoId,
    queue,
    isPlaying,
    audioQuality,
    predictedNextVideoId,
    stagePreloadUrl,
  ]);

  // Hybrid background mode: mobile browsers suspend YouTube iframes (and the
  // whole tab's audio) when the screen locks, but keep a host <audio> element
  // alive. When the page is backgrounded, hand the current YouTube song to the
  // <audio> element (direct audio URL); on return to the foreground, stop the
  // audio and resume the iframe where it left off.
  useEffect(() => {
    const enterBackground = () => {
      if (backgroundModeRef.current) return;
      const state = usePlayerStore.getState();
      const song = state.currentSong;
      if (!state.isPlaying || !song || song.metadata?.audioUrl) return;
      const videoId = song.videoId;
      if (!videoId) return;
      // Backgrounding must NOT disturb an in-flight crossfade.
      //
      // This used to cancel and tear down any crossfade that was running when the
      // tab was hidden, on the theory that a throttled timer fade could not
      // finish. That is two bugs stacked on one stale assumption:
      //
      //  1. the crossfade is driven by MEDIA POSITION, not a timer, and the host
      //     <audio> element keeps playing (and keeps firing `timeupdate`) in a
      //     hidden tab — so the fade completes fine off-tab, and cancelling it
      //     produced a hard cut at the boundary with a song already audible
      //     underneath;
      //  2. the teardown was gated on `fadeIntervalRef` — the OLD timer fade.
      //     That timer is also used by the one-off track-change fade-in, so any
      //     song that was a second into playback when the screen locked cancelled
      //     a crossfade that had not even started yet.
      //
      // So: nothing to do. Only the timer-based autoplay ramp needs stopping, and
      // it is torn down by the play/pause effect on the way in and out anyway.
      // Already streaming this song on the host <audio> element (foreground
      // host-audio mode) — nothing to hand over; just mark the page backgrounded
      // so the heartbeat/watchdog keep the stream alive while hidden.
      if (
        htmlAudioRef.current &&
        !isSilentAudio(htmlAudioRef.current) &&
        currentBackgroundVideoIdRef.current === videoId
      ) {
        backgroundModeRef.current = true;
        return;
      }
      nativeLog("[BGDBG] enterBackground", videoId, "cached=", !!(getCachedDirectAudioUrl(videoId) || directAudioUrlsRef.current[videoId]), "isPlaying=", state.isPlaying); // BGDBG-TEMP
      // Snapshot position + wall-clock so leaveBackground() can detect whether
      // the track finished while the page was hidden (timers are throttled and
      // the <audio> element may be suspended, so normal advance paths fail).
      backgroundEnterRef.current = {
        videoId,
        positionMs: (state.currentTime || 0) * 1000,
        enterMs: Date.now(),
      };
      // Reset so the watchdog and leaveBackground catch-up can fire for this
      // track if it ends while hidden.
      handledTrackEndRef.current = false;
      ensureBackgroundAudio(videoId);
    };

    const leaveBackground = () => {
      if (!backgroundModeRef.current) return;
      backgroundModeRef.current = false;

      const state = usePlayerStore.getState();
      const audio = htmlAudioRef.current;
      const song = state.currentSong;
      const backgroundEnter = backgroundEnterRef.current;
      backgroundEnterRef.current = null;

      // Foreground host-audio mode: keep the direct stream as the active surface
      // when the page comes back — do NOT hand audio back to the iframe.
      if (
        audio &&
        !isSilentAudio(audio) &&
        song &&
        currentBackgroundVideoIdRef.current === song.videoId
      ) {
        // ONLY resume if the player is actually supposed to be playing.
        if (state.isPlaying) {
          try {
            audio.play().catch(() => {});
          } catch (e) {}
        }
        return;
      }

      // Catch-up: only when actively playing (never tear down or advance a
      // paused track when returning to the tab).
      if (state.isPlaying && backgroundEnter && song) {
        // If the song already advanced while hidden (via watchdog or audio ended),
        // the queue is on a new track — don't double-advance.
        if (song.videoId === backgroundEnter.videoId) {
          const dur = state.duration || song.duration || 0;
          if (dur > 1) {
            const elapsedMs = Date.now() - backgroundEnter.enterMs;
            const remainingMs = Math.max(0, dur * 1000 - backgroundEnter.positionMs);
            if (elapsedMs >= remainingMs + 1500 && !handledTrackEndRef.current) {
              handledTrackEndRef.current = true;
              bgCrossfadeRef.current = false;
              hasTriggeredCrossfadeRef.current = false;
              // Tear down the direct stream and restore iframe controls so the
              // next track starts in the foreground player.
              if (audio) {
                try { audio.pause(); } catch (e) {}
                try { audio.removeAttribute("src"); audio.load(); } catch (e) {}
                currentBackgroundUrlRef.current = null;
                currentBackgroundVideoIdRef.current = null;
                try {
                  audio.src = SILENT_AUDIO_SRC;
                  audio.loop = true;
                  audio.volume = 1.0;
                  if (state.isPlaying) audio.play().catch(() => {});
                } catch (e) {}
              }
              const yt = playerInstanceRef.current;
              if (yt && typeof yt.playVideo === "function") {
                setPlayerRef({
                  playVideo: () => { if (typeof yt.playVideo === "function") yt.playVideo(); },
                  pauseVideo: () => { if (typeof yt.pauseVideo === "function") yt.pauseVideo(); },
                  seekTo: (sec: number) => { if (typeof yt.seekTo === "function") yt.seekTo(sec, true); },
                  setVolume: (vol: number) => { if (typeof yt.setVolume === "function") yt.setVolume(vol); },
                  setPlaybackRate: (rate: number) => { if (typeof yt.setPlaybackRate === "function") yt.setPlaybackRate(rate); },
                  setPlaybackQuality: (quality: string) => { if (typeof yt.setPlaybackQuality === "function") yt.setPlaybackQuality(quality); },
                });
              }
              state.handleTrackEnded();
              return;
            }
          }
        }
        // Song already advanced while hidden — the normal leaveBackground path
        // will detect the stale iframe and load the new video.
      }

      const restoreIframePlayerRef = () => {
        const yt = playerInstanceRef.current;
        if (!yt || typeof yt.playVideo !== "function") return;
        setPlayerRef({
          playVideo: () => {
            if (typeof yt.playVideo === "function") yt.playVideo();
          },
          pauseVideo: () => {
            if (typeof yt.pauseVideo === "function") yt.pauseVideo();
          },
          seekTo: (sec: number) => {
            if (typeof yt.seekTo === "function") yt.seekTo(sec, true);
          },
          setVolume: (vol: number) => {
            if (typeof yt.setVolume === "function") yt.setVolume(vol);
          },
          setPlaybackRate: (rate: number) => {
            if (typeof yt.setPlaybackRate === "function") yt.setPlaybackRate(rate);
          },
          setPlaybackQuality: (quality: string) => {
            if (typeof yt.setPlaybackQuality === "function") yt.setPlaybackQuality(quality);
          },
        });
      };

      const teardownDirectAudio = () => {
        transitioningRef.current = true;
        if (audio) {
          try {
            audio.pause();
          } catch (e) {}
try {
        audio.removeAttribute("src");
        audio.load();
      } catch (e) {}
      currentBackgroundUrlRef.current = null;
      currentBackgroundVideoIdRef.current = null;
          // Restore the silent loop track so the host page stays the OS media
          // session owner now that the audible source is the YouTube iframe.
          try {
            audio.src = SILENT_AUDIO_SRC;
            audio.loop = true;
            audio.volume = 1.0;
            if (usePlayerStore.getState().isPlaying) audio.play().catch(() => {});
          } catch (e) {}
        }
        restoreIframePlayerRef();
        transitioningRef.current = false;
      };

      // Not active / paused in the background: just stop the direct stream
      // quietly and restore iframe controls so the next play() isn't routed to
      // a stale <audio>. Podcasts never took background mode — the iframe never
      // sourced their audio, so only restore controls and leave the <audio>
      // element untouched (its src is the live podcast stream).
      if (!song) {
        teardownDirectAudio();
        return;
      }
      if (song.metadata?.audioUrl || !state.isPlaying) {
        if (song.metadata?.audioUrl) {
          restoreIframePlayerRef();
        } else {
          teardownDirectAudio();
        }
        return;
      }

      // The iframe may be stale: if the queue auto-advanced (or the user
      // skipped a track) while this page was hidden, the current song was
      // streamed only on the host <audio> element — the iframe still holds the
      // PREVIOUS video (currentVideoIdRef tracks it, and the song-change effect
      // bailed early on background mode). Bring the iframe up to date BEFORE
      // hand-back, otherwise we'd resume the old song over the new one and the
      // playbar would stay stuck on the previous track.
      if (song.videoId && currentVideoIdRef.current !== song.videoId) {
        const yt = playerInstanceRef.current;
        if (yt && typeof yt.loadVideoById === "function") {
          try {
            yt.loadVideoById({
              videoId: song.videoId,
              startSeconds: usePlayerStore.getState().currentTime || 0,
            });
            currentVideoIdRef.current = song.videoId;
          } catch (e) {}
        }
      }

      // Resume the iframe first: the browser suspended it while hidden, so it
      // needs a play() (and possibly a small correctional seek) before it makes
      // sound again. Only seek when the drift is audible — a sub-second seek on
      // return is exactly the stutter we're removing here.
      const resumeIframe = (): boolean => {
        const yt = playerInstanceRef.current;
        if (!yt || typeof yt.getPlayerState !== "function") return false;
        try {
          const ytState = yt.getPlayerState();
          if (ytState === 2 && typeof yt.playVideo === "function") yt.playVideo();
          const ct = state.currentTime;
          if (ct > 0 && typeof yt.seekTo === "function" && typeof yt.getCurrentTime === "function") {
            const drift = Math.abs(yt.getCurrentTime() - ct);
            if (drift > AUDIBLE_DRIFT_THRESHOLD_S) yt.seekTo(ct, true);
          }
          return ytState === 1 || ytState === 3;
        } catch (e) {
          return false;
        }
      };

      // Mark the swap so the transient pause the teardown triggers on the host
      // <audio> isn't misinterpreted as real user/driver intent.
      transitioningRef.current = true;

      const started = resumeIframe();
      if (started) {
        // Iframe is already audible — cut the direct stream immediately so we
        // never overlap two sources of the same song.
        teardownDirectAudio();
        return;
      }

      // Keep the direct stream alive (no dead air) while the iframe warms up;
      // tear it down the moment it reports playing, or after a hard timeout so
      // we never strand a background stream under a restored foreground player.
      const deadline = Date.now() + BACKGROUND_RESUME_TIMEOUT_MS;
      const pollResume = () => {
        if (resumeIframe()) {
          teardownDirectAudio();
          return;
        }
        if (Date.now() >= deadline) {
          teardownDirectAudio();
          return;
        }
        window.setTimeout(pollResume, 250);
      };
      pollResume();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") enterBackground();
      else leaveBackground();
    };
    // Safari fires pagehide (rather than visibilitychange) when the tab is
    // backgrounded on some iOS versions — same handling.
    const onPageHide = () => enterBackground();

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      leaveBackground();
    };
  }, [ensureBackgroundAudio, setPlayerRef]);

  // Resilience net: while the page is backgrounded some OSes suspend the host
  // <audio> element. Re-asserting play() every few seconds brings it back
  // without user input whenever throttling allows a timer tick.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!backgroundModeRef.current) return;
      const state = usePlayerStore.getState();
      if (!state.isPlaying) return;
      const song = state.currentSong;
      if (!song || song.metadata?.audioUrl) return;
      const audio = htmlAudioRef.current;
      if (!audio) return;

      // If the position-driven fade-in (stepCrossfadeFadeIn) was gated or its
      // playback events were swallowed in a hidden tab, the new track would
      // sit at 0 volume forever. Once it's clearly past its fade-in window,
      // unstick it so the queue stays audible instead of playing mute until
      // the user returns to the tab.
      if (crossfadePendingFadeInRef.current) {
        // Wall-clock fallback: if the ramp was armed long ago and is still
        // pending (surface not yet reporting position), unstick it anyway so
        // the queue never plays mute indefinitely.
        const startedAt = crossfadeFadeInStartedAtRef.current;
        const staleByWallClock =
          startedAt !== null && Date.now() - startedAt > CROSSFADE_FADE_IN_MS + 2500;
        const fadeInRaw =
          currentBackgroundVideoIdRef.current === song.videoId && !isSilentAudio(audio)
            ? audio.currentTime
            : state.currentTime;
        const fadeInCurr = isFinite(fadeInRaw) ? fadeInRaw : state.currentTime;
        if (staleByWallClock || fadeInCurr > (CROSSFADE_FADE_IN_MS / 1000) + 1) {
          crossfadeFadeInStartedAtRef.current = null;
          crossfadePendingFadeInRef.current = false;
          // Soft unstick — a short ramp, not a volume snap: the fade-in is
          // position-driven on the audible element, so a late media tick here
          // must not burst the track in at full volume.
          fadeVolume(0, 1, 400);
        }
      }

      // The queue may have auto-advanced (or the user skipped via media keys)
      // while the page was hidden. If a direct URL is now available for the
      // current track but the host element is still on a stale src (previous
      // track's stream), re-hand the current track over so the next song
      // actually starts playing instead of sitting silent.
      const resolvedUrl =
        getCachedDirectAudioUrl(song.videoId) || directAudioUrlsRef.current[song.videoId];
      if (resolvedUrl && currentBackgroundUrlRef.current !== resolvedUrl) {
        activateHostAudio(song.videoId);
        return;
      }

      if (!audio.src || isSilentAudio(audio) || audio.error) return;
      // Only re-assert play() while this element is serving the CURRENT track.
      // After an auto-advance the element can still hold the PREVIOUS (ended)
      // stream while the next song's URL resolves — play() on an ended element
      // RESTARTS it from 0:00 ("the current song plays again"), so leave it
      // paused until the new track is actually handed over.
      const ownsCurrent = song.metadata?.audioUrl
        ? !isSilentAudio(audio)
        : currentBackgroundVideoIdRef.current === song.videoId;
      if (ownsCurrent && audio.paused && audio.readyState >= 2) {
        try {
          audio.play().catch(() => {});
        } catch (e) {}
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [activateHostAudio]);

  // Wall-clock auto-advance watchdog for hidden/locked tabs. When the page is
  // hidden the YouTube iframe can be suspended (its `ended` event never fires)
  // and timers are throttled, so neither the near-end crossfade nor the
  // iframe's state-0 handler reliably advances the queue. This samples media
  // progress on a (throttle-tolerant) interval and advances when the wall clock
  // says the track should already have finished — even if the engine froze.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) return;
      const state = usePlayerStore.getState();
      if (!state.isPlaying) return;
      const song = state.currentSong;
      if (!song || song.metadata?.audioUrl) return; // podcasts stay on host audio
      const videoId = song.videoId || "";

      const dur = state.duration || song.duration || 0;
      if (!(dur > 1)) return;

      // Prefer a live engine sample (host <audio> or iframe) — but ONLY from
      // the engine that is actually serving the CURRENT track. While the next
      // song's direct URL is still being resolved, the <audio> element can be
      // holding the previous (finished) stream; sampling its near-end position
      // would make the fresh track look instantly-over and skip it.
      let curr = state.currentTime;
      const audio = htmlAudioRef.current;
      const audioIsOnCurrentTrack =
        audio &&
        !isSilentAudio(audio) &&
        audio.src &&
        currentBackgroundVideoIdRef.current === videoId;
      if (audioIsOnCurrentTrack) {
        curr = audio.currentTime || curr;
      } else if (
        playerInstanceRef.current &&
        typeof playerInstanceRef.current.getCurrentTime === "function" &&
        currentVideoIdRef.current === videoId
      ) {
        try {
          const ytCurr = playerInstanceRef.current.getCurrentTime();
          if (isFinite(ytCurr)) curr = ytCurr;
        } catch (e) {}
      }

      const watch = backgroundAdvanceRef.current;
      const now = Date.now();
      if (!watch || watch.trackKey !== videoId) {
        backgroundAdvanceRef.current = { trackKey: videoId };
        handledTrackEndRef.current = false;
        lastProgressAtRef.current = now;
        lastProgressCurrRef.current = curr;
        return;
      }

      // Media already at/past the end -> auto-advance (idempotent per track).
      //
      // An armed crossfade owns the boundary: it completes from its own media
      // position (see crossfadeWindowComplete) and promotes the incoming track
      // that is already ramping in. Advancing here first would cut that off with
      // a second of the outgoing track left to play — audible as a crossfade
      // that stops halfway and jumps.
      if (curr >= dur - 1 && !handledTrackEndRef.current && !hasTriggeredCrossfadeRef.current) {
        handledTrackEndRef.current = true;
        bgCrossfadeRef.current = false;
        hasTriggeredCrossfadeRef.current = false;
        silenceFinishedStream();
        state.handleTrackEnded();
        return;
      }

      // A healthy stream advances position every tick (or jumps ahead between
      // throttled ticks), so fold that into the "last progress" wall-clock.
      // Any change counts — this is what distinguishes "still playing" from
      // "frozen", regardless of how long the tab has been hidden.
      if (curr !== lastProgressCurrRef.current) {
        lastProgressAtRef.current = now;
        lastProgressCurrRef.current = curr;
      }

      // If the engine is stalled (iframe suspended by the OS lock) at a
      // position with `dur - curr` seconds left, force the advance only once
      // the stream has been frozen for longer than that remaining duration.
      // Measured from the LAST PROGRESS, NOT from when this track first became
      // current — using total wall-clock elapsed would cut a normally-playing
      // song off the moment a hidden tab outlived half of its remaining time.
      // Works even when background timers are throttled to 1 tick/minute.
      if (lastProgressAtRef.current !== null) {
        const stuckForMs = now - lastProgressAtRef.current;
        if (stuckForMs >= (dur - curr) * 1000 + 1500 && !handledTrackEndRef.current) {
          handledTrackEndRef.current = true;
          bgCrossfadeRef.current = false;
          hasTriggeredCrossfadeRef.current = false;
          state.handleTrackEnded();
          return;
        }
      }
    }, 1000);
    return () => {
      clearInterval(timer);
      backgroundAdvanceRef.current = null;
    };
  }, []);

  // Synchronize Media Session position state with actual playback position
  useEffect(() => {
    if (!("mediaSession" in navigator) || !currentSong) return;

    const syncPositionState = () => {
      try {
        const state = usePlayerStore.getState();
        if (
          typeof navigator.mediaSession.setPositionState === "function" &&
          isFinite(state.duration) &&
          state.duration > 0
        ) {
          navigator.mediaSession.setPositionState({
            duration: state.duration,
            position: Math.min(Math.max(0, state.currentTime), state.duration),
            playbackRate: 1.0,
          });
        }
      } catch (e) {
        // Position state update not supported
      }
    };

    syncPositionState();
    const interval = setInterval(syncPositionState, 500);

    return () => clearInterval(interval);
  }, [currentSong]);

  // Dynamically update document title based on active track and playback state
  useEffect(() => {
    if (typeof window !== "undefined") {
      if (currentSong) {
        const prefix = isPlaying ? "▶ " : "";
        document.title = `${prefix}${currentSong.title} - ${currentSong.artist} | Strumm`;
      } else {
        document.title = "Strumm - Where your music lives.";
      }
    }
  }, [currentSong, isPlaying, pathname]);

  // 2. Lazy Load YouTube API
  useEffect(() => {
    const isYTSong = currentSong && !currentSong.metadata?.audioUrl;
    const hasRoomCommand = roomPlaybackCommand?.videoId === currentSong?.videoId;
    if (!isYTSong || (!isPlaying && !hasRoomCommand)) return;

    usePlayerStore.getState().setPlayerLoading(true);
    usePlayerStore.getState().setPlayerError(null);

    // Manually create the player target element
    if (containerRef.current && !document.getElementById("strumm-player-iframe")) {
      const playerDiv = document.createElement("div");
      playerDiv.id = "strumm-player-iframe";
      containerRef.current.appendChild(playerDiv);
    }

    // Try immediately if API is already loaded — but only if player doesn't already exist.
    // Calling initPlayer() again without destroying the old player orphans the first player
    // and the second won't be ready in time for loadVideoById.
    if (window.YT && window.YT.Player) {
      if (!playerInstanceRef.current) {
        initPlayer();
      } else {
        // Player already exists — clear the loading state we set above.
        // Otherwise, subsequent songs will show "Loading..." forever.
        usePlayerStore.getState().setPlayerLoading(false);
      }
      return;
    }

    const existingCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof existingCallback === "function") {
        existingCallback();
      }
      if (!playerInstanceRef.current) {
        initPlayer();
      }
    };

    // Only load the script if not already loading
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.onerror = () => {
        usePlayerStore.getState().setPlayerLoading(false);
        usePlayerStore.getState().setPlayerError("Failed to load player engine. Retrying...");
        setTimeout(() => {
          if (!window.YT) {
            const retryTag = document.createElement("script");
            retryTag.src = "https://www.youtube.com/iframe_api";
            document.head.appendChild(retryTag);
          }
        }, 3000);
      };
      document.head.appendChild(tag);
    } else {
      // Script already loading — poll for API
      const pollInterval = setInterval(() => {
        if (window.YT && window.YT.Player) {
          clearInterval(pollInterval);
          if (!playerInstanceRef.current) {
            initPlayer();
          }
        }
      }, 200);
      setTimeout(() => clearInterval(pollInterval), 10_000);
    }
  }, [currentSong?.videoId, isPlaying, roomPlaybackCommand?.id]);

  useEffect(() => {
    return () => {
      stopProgressTimer();
      if (offlinePodcastObjectUrlRef.current) {
        URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
        offlinePodcastObjectUrlRef.current = null;
      }
      if (playerInstanceRef.current && typeof playerInstanceRef.current.destroy === "function") {
        try {
          playerInstanceRef.current.destroy();
        } catch (e) {
          // Silently ignore cleanup errors
        }
      }
      // No need to manually remove children — the container div has no React children
      // and React removes it from the DOM on unmount. The browser GC handles all
      // descendants (including the YouTube iframe and any script tags).
    };
  }, []);

  // 3. Watch for changes in active song and mode
  useEffect(() => {
    if (!htmlAudioRef.current) return;

    podcastSourceGenerationRef.current += 1;
    const sourceGeneration = podcastSourceGenerationRef.current;
    if (offlinePodcastObjectUrlRef.current && offlinePodcastObjectUrlRef.current.episodeId !== currentSong?.videoId) {
      URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
      offlinePodcastObjectUrlRef.current = null;
    }

    const isPodcastVideo = podcastMode === "video" && currentSong?.metadata?.videoAvailable;
    if (isPodcastVideo) {
      restoredPodcastEpisodeRef.current = null;
      activePodcastAudioEpisodeRef.current = null;
      if (offlinePodcastObjectUrlRef.current) {
        URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
        offlinePodcastObjectUrlRef.current = null;
      }
      // Pause YouTube player
      if (playerInstanceRef.current && typeof playerInstanceRef.current.pauseVideo === "function") {
        try {
          playerInstanceRef.current.pauseVideo();
        } catch (e) {}
      }
      stopProgressTimer();

      // Pause HTML Audio player
      try {
        htmlAudioRef.current.pause();
      } catch (e) {}

      return;
    }

    if (currentSong?.metadata?.audioUrl || currentSong?.videoId?.startsWith("podcast-")) {
      if (playerInstanceRef.current && typeof playerInstanceRef.current.pauseVideo === "function") {
        try {
          playerInstanceRef.current.pauseVideo();
        } catch (e) {}
      }
      stopProgressTimer();

      const audioElement = htmlAudioRef.current;
      const remoteAudioUrl =
        currentSong.metadata?.audioVariants?.[audioQuality] ||
        currentSong.metadata?.audioVariants?.high ||
        currentSong.metadata?.audioUrl ||
        "";
      const activeSourceGeneration = sourceGeneration;
      let effectCancelled = false;

      const loadPodcastAudio = async () => {
        let playbackUrl = remoteAudioUrl;
        let fromOfflineDownload = false;
        const episodeId = currentSong.videoId;

        if (currentSong.metadata?.offlineDownload) {
          const preparedUrl = takePreparedPodcastPlaybackUrl(episodeId);
          if (preparedUrl) {
            if (offlinePodcastObjectUrlRef.current && offlinePodcastObjectUrlRef.current.url !== preparedUrl) {
              URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
            }
            playbackUrl = preparedUrl;
            offlinePodcastObjectUrlRef.current = { episodeId, url: preparedUrl };
            fromOfflineDownload = true;
          } else {
            // Play locally downloaded podcast episode (offline)
            if (episodeId.startsWith("podcast-")) {
              try {
                const savedDownload = await getPodcastDownload(episodeId);
                if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) return;
                if (savedDownload?.blob) {
                  if (offlinePodcastObjectUrlRef.current?.episodeId === episodeId) {
                    playbackUrl = offlinePodcastObjectUrlRef.current.url;
                  } else {
                    if (offlinePodcastObjectUrlRef.current) {
                      URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
                    }
                    playbackUrl = URL.createObjectURL(savedDownload.blob);
                    offlinePodcastObjectUrlRef.current = { episodeId, url: playbackUrl };
                  }
                  fromOfflineDownload = true;
                } else {
                  usePlayerStore.getState().setPlayerError("This episode is not downloaded on this device. Download it while online first.");
                  usePlayerStore.getState().setPlaying(false);
                  return;
                }
              } catch (error) {
                console.warn("AudioEngine: Unable to read the offline podcast library.", error);
                usePlayerStore.getState().setPlayerError("Unable to read this downloaded episode from device storage.");
                usePlayerStore.getState().setPlaying(false);
                return;
              }
            } else {
              try {
                const savedDownload = await getSongDownload(episodeId);
                if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) return;
                if (savedDownload?.blob) {
                  if (offlinePodcastObjectUrlRef.current?.episodeId === episodeId) {
                    playbackUrl = offlinePodcastObjectUrlRef.current.url;
                  } else {
                    if (offlinePodcastObjectUrlRef.current) {
                      URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
                    }
                    playbackUrl = URL.createObjectURL(savedDownload.blob);
                    offlinePodcastObjectUrlRef.current = { episodeId, url: playbackUrl };
                  }
                  fromOfflineDownload = true;
                } else {
                  usePlayerStore.getState().setPlayerError("This song is not downloaded on this device. Download it while online first.");
                  usePlayerStore.getState().setPlaying(false);
                  return;
                }
              } catch (error) {
                console.warn("AudioEngine: Unable to read the offline song library.", error);
                usePlayerStore.getState().setPlayerError("Unable to read this downloaded song from device storage.");
                usePlayerStore.getState().setPlaying(false);
                return;
              }
            }
          }
        } else if (episodeId.startsWith("podcast-")) {
          const preparedUrl = takePreparedPodcastPlaybackUrl(episodeId);
          if (preparedUrl) {
            if (offlinePodcastObjectUrlRef.current && offlinePodcastObjectUrlRef.current.url !== preparedUrl) {
              URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
            }
            playbackUrl = preparedUrl;
            offlinePodcastObjectUrlRef.current = { episodeId, url: preparedUrl };
            fromOfflineDownload = true;
          } else {
            try {
              const savedDownload = await getPodcastDownload(episodeId);
              if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) return;
              if (savedDownload?.blob) {
                if (offlinePodcastObjectUrlRef.current?.episodeId === episodeId) {
                  playbackUrl = offlinePodcastObjectUrlRef.current.url;
                } else {
                  if (offlinePodcastObjectUrlRef.current) {
                    URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
                  }
                  playbackUrl = URL.createObjectURL(savedDownload.blob);
                  offlinePodcastObjectUrlRef.current = { episodeId, url: playbackUrl };
                }
                fromOfflineDownload = true;
              }
            } catch (error) {
              console.warn("AudioEngine: Unable to read the offline podcast library.", error);
            }
          }
        }

        if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current || audioElement !== htmlAudioRef.current) {
          return;
        }

        const isOnline = typeof navigator === "undefined" || navigator.onLine;

        // If the song was downloaded for offline playback, use the local blob
        // regardless of network state. This is the primary offline path: the
        // downloaded record already carries a prepared playback URL and blob,
        // so no backend call is required.
        if (fromOfflineDownload) {
          // Nothing to do — the preparedPlaybackUrl already points at the
          // locally cached blob and we skip all network-dependent resolution
          // below.
        } else if (currentSong?.metadata?.offlineDownload) {
          // The song carries the offlineDownload flag (set by the downloads
          // flow) but no prepared local URL yet. Try the IndexedDB offline
          // library first; this must succeed offline since the blob is
          // stored locally.
          try {
            const savedDownload = await getSongDownload(episodeId);
            if (savedDownload?.blob) {
              const preparedOfflineUrl = prepareSongDownloadPlayback(episodeId, savedDownload.blob);
              if (offlinePodcastObjectUrlRef.current?.episodeId === episodeId) {
                URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
              }
              offlinePodcastObjectUrlRef.current = { episodeId, url: preparedOfflineUrl };
              playbackUrl = preparedOfflineUrl;
              fromOfflineDownload = true;
            }
          } catch (error) {
            console.warn("AudioEngine: Unable to read the offline song library.", error);
            // Storage may be unavailable (private mode etc.). Proceed with the
            // normal online path below; it will fail gracefully.
          }
        }

        // The subsequent URL resolution (direct audio URL via /play, podcast
        // index, etc.) is skipped entirely when offline — there is nothing to
        // fetch. We only fall through to online resolution if the song is not
        // an offline download.
        if (fromOfflineDownload) {
          // Already resolved a local URL. Skip the rest of the online resolution
          // and jump straight to applying the audio source.
          const audioElement = htmlAudioRef.current;
          if (!audioElement) return;

          usePlayerStore.getState().setPlayerError(null);
          audioElement.preload = audioQuality === "data-saver" ? "none" : audioQuality === "balanced" ? "metadata" : "auto";
          audioElement.loop = false;

          if (audioElement.src !== playbackUrl) {
            try {
              audioElement.src = playbackUrl;
              audioElement.load();
            } catch (error) {
              console.warn("AudioEngine: Failed to load offline audio source:", error);
              usePlayerStore.getState().setPlayerError("Unable to load this downloaded track.");
              return;
            }
          }

          applyCrossfadeVolume(1);
          activePodcastAudioEpisodeRef.current = episodeId;

          // Restore the last position if one exists for downloaded songs.
          // Songs are stored with episodeId = "song-{videoId}" and podcast
          // episodes with episodeId = "podcast-{episodeId}". The saved
          // position is looked up in the podcast progress store, which is
          // shared by both download types.
          const hasPendingRoomCommand = () =>
            usePlayerStore.getState().roomPlaybackCommand?.videoId === currentSong.videoId;
          const roomCommandPending = hasPendingRoomCommand();
          let targetTime = roomCommandPending ? 0 : usePlayerStore.getState().currentTime;
          if (!roomCommandPending) {
            try {
              const progress = await fetchPodcastProgress(episodeId, { localOnly: true });
              if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current || hasPendingRoomCommand()) return;
              if (progress.positionSeconds >= 0) targetTime = progress.positionSeconds;
            } catch {
              targetTime = 0;
            }
            usePlayerStore.getState().setCurrentTime(targetTime);
          }

          if (targetTime > 0 && isFinite(targetTime) && !hasPendingRoomCommand()) {
            await new Promise<void>((resolve) => {
              let finished = false;
              let timeout: ReturnType<typeof setTimeout> | null = null;
              const finish = () => {
                if (finished) return;
                finished = true;
                if (timeout) clearTimeout(timeout);
                audioElement.removeEventListener("loadedmetadata", trySeek);
                audioElement.removeEventListener("canplay", trySeek);
                resolve();
              };
              const trySeek = () => {
                if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) {
                  finish();
                  return;
                }
                if (audioElement.readyState < HTMLMediaElement.HAVE_METADATA) return;
                try {
                  const safeTime =
                    Number.isFinite(audioElement.duration) && audioElement.duration > 0
                      ? Math.min(targetTime, Math.max(0, audioElement.duration - 1))
                      : targetTime;
                  audioElement.currentTime = safeTime;
                  usePlayerStore.getState().setCurrentTime(safeTime);
                } catch {}
                finish();
              };
              audioElement.addEventListener("loadedmetadata", trySeek);
              audioElement.addEventListener("canplay", trySeek);
              timeout = setTimeout(() => {
                trySeek();
                finish();
              }, 5000);
              trySeek();
            });
            if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) return;
          }

          // Room synchronization owns the audible play/pause edge. Source loading
          // can finish after prepare, so it must not change playback before startAt.
          if (!hasPendingRoomCommand()) {
            if (usePlayerStore.getState().isPlaying) {
              audioElement.play().catch(() => {
                usePlayerStore.getState().setPlayerError("Unable to start this track. Tap Play to try again.");
                usePlayerStore.getState().setPlaying(false);
              });
            } else {
              audioElement.pause();
            }
          }

          setPlayerRef({
            playVideo: () => htmlAudioRef.current?.play(),
            pauseVideo: () => htmlAudioRef.current?.pause(),
            seekTo: (sec: number) => {
              if (htmlAudioRef.current) htmlAudioRef.current.currentTime = sec;
            },
            setVolume: (vol: number) => {
              if (htmlAudioRef.current) htmlAudioRef.current.volume = vol / 100;
            },
            setPlaybackRate: (rate: number) => {
              if (htmlAudioRef.current) htmlAudioRef.current.playbackRate = rate;
            },
          });
          return;
        }

        if (!fromOfflineDownload && !isOnline) {
          audioElement.pause();
          audioElement.removeAttribute("src");
          audioElement.load();
          usePlayerStore.getState().setPlayerError("You are offline. Download this song or episode to play it without an internet connection.");
          usePlayerStore.getState().setPlaying(false);
          setPlayerRef({
            playVideo: () => {},
            pauseVideo: () => {},
            seekTo: () => {},
            setVolume: () => {},
            setPlaybackRate: () => {},
          });
          return;
        }

        if (!fromOfflineDownload && !playbackUrl) {
          usePlayerStore.getState().setPlayerError("This song has no playable audio source.");
          usePlayerStore.getState().setPlaying(false);
          setPlayerRef({
            playVideo: () => {},
            pauseVideo: () => {},
            seekTo: () => {},
            setVolume: () => {},
            setPlaybackRate: () => {},
          });
          return;
        }

        if (!fromOfflineDownload && offlinePodcastObjectUrlRef.current?.episodeId === episodeId) {
          URL.revokeObjectURL(offlinePodcastObjectUrlRef.current.url);
          offlinePodcastObjectUrlRef.current = null;
        }

        usePlayerStore.getState().setPlayerError(null);
        audioElement.preload = audioQuality === "data-saver" ? "none" : audioQuality === "balanced" ? "metadata" : "auto";
        audioElement.loop = false;

        if (audioElement.src !== playbackUrl) {
          try {
            audioElement.src = playbackUrl;
            audioElement.load();
          } catch (error) {
            console.warn("AudioEngine: Failed to load audio source:", error);
            usePlayerStore.getState().setPlayerError("Unable to load this podcast episode.");
            return;
          }
        }

        applyCrossfadeVolume(1);
        activePodcastAudioEpisodeRef.current = episodeId;

        const hasPendingRoomCommand = () =>
          usePlayerStore.getState().roomPlaybackCommand?.videoId === currentSong.videoId;
        const roomCommandPending = hasPendingRoomCommand();
        let targetTime = roomCommandPending ? 0 : usePlayerStore.getState().currentTime;
        const shouldRestoreProgress =
          !roomCommandPending &&
          episodeId.startsWith("podcast-") &&
          restoredPodcastEpisodeRef.current !== episodeId;
        if (shouldRestoreProgress) {
          try {
            const progress = await fetchPodcastProgress(episodeId.slice("podcast-".length), {
              localOnly: fromOfflineDownload,
            });
            if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) return;
            targetTime = progress.positionSeconds || 0;
          } catch {
            targetTime = 0;
          }
          usePlayerStore.getState().setCurrentTime(targetTime);
        }

        if (targetTime > 0 && isFinite(targetTime)) {
          await new Promise<void>((resolve) => {
            let finished = false;
            let timeout: ReturnType<typeof setTimeout> | null = null;
            const finish = () => {
              if (finished) return;
              finished = true;
              if (timeout) clearTimeout(timeout);
              audioElement.removeEventListener("loadedmetadata", trySeek);
              audioElement.removeEventListener("canplay", trySeek);
              resolve();
            };
            const trySeek = () => {
              if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) {
                finish();
                return;
              }
              if (audioElement.readyState < HTMLMediaElement.HAVE_METADATA) return;
              try {
                const safeTime =
                  Number.isFinite(audioElement.duration) && audioElement.duration > 0
                    ? Math.min(targetTime, Math.max(0, audioElement.duration - 1))
                    : targetTime;
                audioElement.currentTime = safeTime;
                usePlayerStore.getState().setCurrentTime(safeTime);
              } catch {}
              finish();
            };
            audioElement.addEventListener("loadedmetadata", trySeek);
            audioElement.addEventListener("canplay", trySeek);
            timeout = setTimeout(() => {
              trySeek();
              finish();
            }, 5000);
            trySeek();
          });
          if (effectCancelled || activeSourceGeneration !== podcastSourceGenerationRef.current) return;
        }

        if (shouldRestoreProgress) restoredPodcastEpisodeRef.current = episodeId;

        // Room synchronization owns the audible play/pause edge. Source loading
        // can finish after prepare, so it must not change playback before startAt.
        if (!hasPendingRoomCommand()) {
          if (usePlayerStore.getState().isPlaying) {
            audioElement.play().catch(() => {
              usePlayerStore.getState().setPlayerError("Unable to start this episode. Tap Play to try again.");
              usePlayerStore.getState().setPlaying(false);
            });
          } else {
            audioElement.pause();
          }
        }

        setPlayerRef({
          playVideo: () => htmlAudioRef.current?.play(),
          pauseVideo: () => htmlAudioRef.current?.pause(),
          seekTo: (sec: number) => {
            if (htmlAudioRef.current) htmlAudioRef.current.currentTime = sec;
          },
          getCurrentTime: () => htmlAudioRef.current?.currentTime || 0,
          setVolume: (vol: number) => {
            if (htmlAudioRef.current) htmlAudioRef.current.volume = vol / 100;
          },
          setPlaybackRate: (rate: number) => {
            if (htmlAudioRef.current) htmlAudioRef.current.playbackRate = rate;
          },
        }, { preserveVolume: true });
      };

      void loadPodcastAudio();
      return () => {
        effectCancelled = true;
      };
    } else {
      restoredPodcastEpisodeRef.current = null;
      activePodcastAudioEpisodeRef.current = null;
      // B. YouTube song
      // If the page is backgrounded (screen locked), keep playing through the
      // host <audio> element on its resolved direct stream instead of the
      // iframe, which mobile OSes suspend while backgrounded. When the direct
      // URL isn't ready yet (fresh extraction) ensureBackgroundAudio commits
      // the takeover request and fires the moment the URL lands.
      if (backgroundModeRef.current && currentSong?.videoId) {
        if (
          playerInstanceRef.current &&
          typeof playerInstanceRef.current.pauseVideo === "function" &&
          currentVideoIdRef.current !== null &&
          currentVideoIdRef.current !== currentSong.videoId
        ) {
          try {
            playerInstanceRef.current.pauseVideo();
          } catch (e) {}
          currentVideoIdRef.current = null;
        }
        ensureBackgroundAudio(currentSong.videoId);
        return;
      }
      // Foreground host-audio: when the direct stream for this YouTube song is
      // already resolved (the pre-warm effect resolves the next tracks ahead of
      // time), play it on the host <audio> element instead of loading the song
      // into the iframe — loadVideoById on the embedded player is slower and
      // less reliable. Falls through to the iframe below when no URL exists.
      if (
        !usePlayerStore.getState().isListeningRoomActive &&
        currentSong?.videoId &&
        (getCachedDirectAudioUrl(currentSong.videoId) || directAudioUrlsRef.current[currentSong.videoId])
      ) {
        stopProgressTimer();
        // `return` only when the host element actually took the stream. Bailing
        // out on a false return left the audible surface on the silent loop with
        // no iframe loaded behind it — dead air with a "playing" UI.
        if (activateHostAudio(currentSong.videoId)) return;
      }
      // No resolved direct stream — serve this song from the YouTube iframe
      // (and make sure the host <audio> element stops pretending it holds a
      // live stream, so near-end/ended gates don't swallow this track's end).
      if (currentSong?.videoId) {
        switchToIframeSurface(currentSong.videoId);
      }
    }
    // Deps are keyed on the currentSong OBJECT (not just videoId): advancing to
    // a queue item that shares the previous track's videoId is still a fresh
    // playback — a videoId-only dep would skip the surface swap, leaving the
    // old finished stream mounted while the playbar shows the "new" song at
    // 0:00 (observed as "the same song repeats"). Queue edits and crossplay
    // syncs keep the same currentSong object, so they don't re-trigger.
  }, [currentSong, currentSong?.videoId, currentSong?.metadata?.audioUrl, podcastMode, audioQuality, switchToIframeSurface]);

  // Persist podcast progress locally first, then sync it to the server when online.
  // Resume is applied by the audio-source effect so it cannot seek the previous
  // episode before a newly selected source is ready.
  useEffect(() => {
    const episodeId = getPodcastEpisodeId(currentSong);
    if (!episodeId) return;

    let saveTimer: ReturnType<typeof setInterval> | null = null;

    const saveNow = () => {
      const state = usePlayerStore.getState();
      const audio = htmlAudioRef.current;
      const ownsAudio = activePodcastAudioEpisodeRef.current === currentSong?.videoId;
      const pos =
        ownsAudio && audio && Number.isFinite(audio.currentTime)
          ? Math.max(0, audio.currentTime)
          : state.currentTime;
      const dur =
        ownsAudio && audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : state.duration || currentSong?.duration || 0;

      if (dur > 0 && pos >= dur - 10) {
        void clearPodcastProgress(episodeId);
      } else if (pos > 3) {
        void savePodcastProgress(episodeId, pos, dur);
      }
    };

    saveTimer = setInterval(saveNow, 12000);

    const saveOnHidden = () => {
      if (document.visibilityState === "hidden") saveNow();
    };
    const audio = htmlAudioRef.current;
    const saveOnPause = () => saveNow();
    audio?.addEventListener("pause", saveOnPause);
    document.addEventListener("visibilitychange", saveOnHidden);
    window.addEventListener("pagehide", saveNow);

    return () => {
      if (saveTimer) clearInterval(saveTimer);
      audio?.removeEventListener("pause", saveOnPause);
      document.removeEventListener("visibilitychange", saveOnHidden);
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, [currentSong?.videoId, setCurrentTime]);

  // Listening-room commands use a server barrier. During prepare, each device
  // loads/seeks while paused and acknowledges readiness. The committed command
  // then executes once at the shared server deadline. No periodic seek/restart
  // loop runs while the song is playing.
  useEffect(() => {
    const command = roomPlaybackCommand;
    if (!command) return;
    const phaseKey = `${command.id}:${command.phase}`;
    if (handledRoomPlaybackCommandRef.current === phaseKey) return;
    const wasPrepared = handledRoomPlaybackCommandRef.current === `${command.id}:preparing`;
    handledRoomPlaybackCommandRef.current = phaseKey;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const wait = (ms: number) => new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    });
    const waitUntil = (deadline: number) => new Promise<void>((resolve) => {
      const tick = () => {
        if (cancelled || Date.now() >= deadline) {
          resolve();
          return;
        }
        if (document.visibilityState === "visible" && typeof requestAnimationFrame === "function") {
          requestAnimationFrame(tick);
        } else {
          timer = setTimeout(tick, Math.min(50, Math.max(1, deadline - Date.now())));
        }
      };
      tick();
    });
    const reportReady = () => {
      if (cancelled) return;
      window.dispatchEvent(new CustomEvent("strumm:room-playback-ready", {
        detail: { sequence: command.sequence, videoId: command.videoId },
      }));
    };

    const execute = async () => {
      const deadline = Date.now() + 20000;
      const preparingPlay = command.phase === "preparing" && command.playing;
      const localStartAt = (command.startAt ?? (Date.now() + command.clockOffsetMs)) - command.clockOffsetMs;

      if (command.phase === "preparing" && !command.playing) {
        // A pause barrier does not interrupt current audio while peers prepare.
        reportReady();
        return;
      }

      while (!cancelled && Date.now() < deadline) {
        const live = usePlayerStore.getState();
        if (live.currentSong?.videoId !== command.videoId) {
          await wait(50);
          continue;
        }

        const audio = htmlAudioRef.current;
        let usesHtmlAudio = !!audio && !isSilentAudio(audio) && (
          !!live.currentSong?.metadata?.audioUrl ||
          currentBackgroundVideoIdRef.current === command.videoId
        );

        // Listening rooms prepare every device on the same direct media
        // surface whenever a YouTube audio URL can be resolved. The iframe
        // remains the fallback, but its readiness events are not dependable
        // across backgrounded/headless/mobile browsers. Loading the direct URL
        // while paused lets each device acknowledge only after it has buffered
        // enough media for the shared start deadline.
        if (
          audio &&
          !usesHtmlAudio &&
          command.phase === "preparing" &&
          !live.currentSong?.metadata?.audioUrl
        ) {
          const directUrl =
            getCachedDirectAudioUrl(command.videoId) ||
            directAudioUrlsRef.current[command.videoId] ||
            await resolveDirectAudioUrl(command.videoId);
          if (cancelled) return;
          const latest = usePlayerStore.getState();
          if (latest.currentSong?.videoId !== command.videoId) return;
          if (directUrl) {
            directAudioUrlsRef.current[command.videoId] = directUrl;
            try {
              if (playerInstanceRef.current && typeof playerInstanceRef.current.pauseVideo === "function") {
                playerInstanceRef.current.pauseVideo();
              }
              audio.pause();
              if (audio.src !== directUrl) {
                audio.src = directUrl;
                audio.load();
              }
              audio.loop = false;
              currentBackgroundUrlRef.current = directUrl;
              currentBackgroundVideoIdRef.current = command.videoId;
              currentVideoIdRef.current = null;
              usesHtmlAudio = true;
            } catch {
              usesHtmlAudio = false;
            }
          }
        }
        if (usesHtmlAudio && audio) {
          setPlayerRef({
            playVideo: () => { void htmlAudioRef.current?.play().catch(() => undefined); },
            pauseVideo: () => htmlAudioRef.current?.pause(),
            seekTo: (seconds: number) => {
              const activeAudio = htmlAudioRef.current;
              if (activeAudio && Number.isFinite(seconds)) activeAudio.currentTime = Math.max(0, seconds);
            },
            getCurrentTime: () => {
              const activeAudio = htmlAudioRef.current;
              return activeAudio?.currentTime || 0;
            },
            setVolume: (value: number) => {
              if (htmlAudioRef.current) htmlAudioRef.current.volume = Math.max(0, Math.min(1, value / 100));
            },
            setPlaybackRate: (rate: number) => {
              if (htmlAudioRef.current) htmlAudioRef.current.playbackRate = rate;
            },
          });
          if (preparingPlay || (command.phase === "committed" && command.playing && !wasPrepared)) {
            try { audio.pause(); } catch {}
            const metadataDeadline = Date.now() + 15000;
            while (!cancelled && audio.readyState < HTMLMediaElement.HAVE_METADATA && Date.now() < metadataDeadline) {
              await wait(50);
            }
            if (cancelled || audio.readyState < HTMLMediaElement.HAVE_METADATA) return;
            const target = command.timestamp + (
              command.phase === "committed" && command.playing
                ? Math.max(0, (Date.now() - localStartAt) / 1000)
                : 0
            );
            try { audio.currentTime = Math.max(0, target); } catch {}
            const seekDeadline = Date.now() + 15000;
            while (!cancelled && Date.now() < seekDeadline) {
              if (!audio.seeking && Math.abs(audio.currentTime - target) < 0.75) break;
              await wait(50);
            }
            if (cancelled || audio.seeking || Math.abs(audio.currentTime - target) >= 0.75) return;
            // HAVE_METADATA is not enough to guarantee a gap-free start. Wait
            // until the browser has future media data (canplay) before telling
            // the server this device is ready for the shared start edge.
            const bufferDeadline = Date.now() + 15000;
            while (!cancelled && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && Date.now() < bufferDeadline) {
              await wait(40);
            }
            if (cancelled || audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return;
          }

          if (command.phase === "preparing") {
            reportReady();
            return;
          }

          const startAt = localStartAt;
          await waitUntil(startAt);
          if (cancelled) return;
          if (command.playing) {
            const target = command.timestamp + Math.max(0, (Date.now() - startAt) / 1000);
            if (Math.abs(audio.currentTime - target) > 0.75) {
              try { audio.currentTime = target; } catch {}
            }
            await audio.play().catch(() => undefined);
          } else {
            audio.pause();
            try { audio.currentTime = Math.max(0, command.timestamp); } catch {}
          }
          return;
        }

        const yt = playerInstanceRef.current;
        if (!yt || typeof yt.getPlayerState !== "function") {
          await wait(50);
          continue;
        }

        try {
          if (preparingPlay && typeof yt.pauseVideo === "function") yt.pauseVideo();
          const videoUrl = typeof yt.getVideoUrl === "function" ? yt.getVideoUrl() : "";
          if (!videoUrl.includes(command.videoId)) {
            if (typeof yt.cueVideoById !== "function") return;
            yt.cueVideoById({ videoId: command.videoId, startSeconds: command.timestamp });
            currentVideoIdRef.current = command.videoId;
          }

          const readyDeadline = Date.now() + 12000;
          while (!cancelled && Date.now() < readyDeadline) {
            const url = typeof yt.getVideoUrl === "function" ? yt.getVideoUrl() : "";
            const state = yt.getPlayerState();
            const loadedFraction = typeof yt.getVideoLoadedFraction === "function" ? yt.getVideoLoadedFraction() : 0;
            const mediaReady = state === 5 || state === 2 || loadedFraction > 0.01;
            if (url.includes(command.videoId) && state !== -1 && state !== 3 && mediaReady) break;
            await wait(80);
          }
          if (cancelled) return;

          if (preparingPlay || (command.phase === "committed" && command.playing && !wasPrepared)) {
            if (typeof yt.pauseVideo === "function") yt.pauseVideo();
            const target = command.timestamp + (
              command.phase === "committed" && command.playing
                ? Math.max(0, (Date.now() - localStartAt) / 1000)
                : 0
            );
            yt.seekTo(Math.max(0, target), true);
            const seekDeadline = Date.now() + 15000;
            while (!cancelled && Date.now() < seekDeadline) {
              const stateAfterSeek = yt.getPlayerState();
              const positionAfterSeek = typeof yt.getCurrentTime === "function" ? yt.getCurrentTime() : target;
              if (stateAfterSeek !== 3 && Math.abs(positionAfterSeek - target) < 1.25) break;
              await wait(80);
            }
            const settledPosition = typeof yt.getCurrentTime === "function" ? yt.getCurrentTime() : target;
            if (cancelled || yt.getPlayerState() === 3 || Math.abs(settledPosition - target) >= 1.25) return;
          }

          if (command.phase === "preparing") {
            reportReady();
            return;
          }

          const startAt = localStartAt;
          await waitUntil(startAt);
          if (cancelled) return;
          if (command.playing) {
            const target = command.timestamp + Math.max(0, (Date.now() - startAt) / 1000);
            const actual = typeof yt.getCurrentTime === "function" ? yt.getCurrentTime() : target;
            if (Math.abs(actual - target) > 0.75) yt.seekTo(Math.max(0, target), true);
            yt.playVideo();
          } else {
            yt.pauseVideo();
            yt.seekTo(Math.max(0, command.timestamp), true);
          }
        } catch {
          // Keep the command pending; a later state snapshot can retry it.
          return;
        }
        return;
      }
    };

    void execute().finally(() => {
      if (command.phase !== "preparing") {
        const activeCommand = usePlayerStore.getState().roomPlaybackCommand;
        if (activeCommand?.id === command.id && activeCommand.phase === command.phase) {
          usePlayerStore.setState({ roomPlaybackCommand: null });
        }
      }
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [roomPlaybackCommand?.id, roomPlaybackCommand?.phase, roomPlaybackCommand?.startAt, currentSong?.videoId, setPlayerRef]);

  // 4. Watch for play/pause and track transitions from UI (with smooth fade-in/fade-out transitions)
  useEffect(() => {
    const isPodcastVideo = podcastMode === "video" && currentSong?.metadata?.videoAvailable;
    if (isPodcastVideo) return;

    const currentSongId = currentSong?.videoId || null;
    const roomCommandPending = roomPlaybackCommand?.videoId === currentSongId;

    if (roomCommandPending && currentSongId === prevSongIdRef.current) {
      prevIsPlayingRef.current = isPlaying;
      return;
    }

    if (currentSongId !== prevSongIdRef.current) {
      prevSongIdRef.current = currentSongId;
      prevIsPlayingRef.current = isPlaying;

      // A crossfade overlap just promoted the new song onto the audible host
      // element — the normal mute-and-fade-in below would dip the boundary
      // back into silence. Consume both gates and leave it alone.
      if (skipTrackChangeVolumeResetRef.current) {
        skipTrackChangeVolumeResetRef.current = false;
        crossfadeTrackChangeRef.current = false;
        return;
      }
      // No live overlap (or it was torn down) — clear any lingering overlap
      // bookkeeping so a stale stream can't be promoted into a later song.
      stopCrossfadeOverlap();

      // If this track change was a manual skip (not driven by a crossfade
      // advance), clear any stale crossfade latches left over from the outgoing
      // track so the new song gets a clean 800ms fade-in instead of carrying
      // over a fade-out or 5s crossfade ramp.
      const isCrossfadeTransition = crossfadeTrackChangeRef.current;
      crossfadeTrackChangeRef.current = false;
      if (!isCrossfadeTransition) {
        bgCrossfadeRef.current = false;
        hasTriggeredCrossfadeRef.current = false;
        crossfadePendingFadeInRef.current = false;
        crossfadeFadeInStartedAtRef.current = null;
      }

      // Mark the swap in progress so transient player events (PAUSED/ENDED)
      // fired while the new video loads don't get misread as user intent.
      transitioningRef.current = true;

      setPlayerVolume(0);
      if (isPlaying && !roomCommandPending) {
        triggerPlay();
        // When the swap was driven by a crossfade, the outgoing song is already
        // faded to silence — ramping up now would blast the OLD stream back in
        // while the next song buffers. Fade the new track in when it actually
        // starts (YouTube state 1 / HTML5 onPlay).
        if (!crossfadePendingFadeInRef.current) {
          fadeVolume(0, 1, 800); // Smooth track change fade-in
        }
      } else {
        triggerPause();
      }
    } else if (isPlaying !== prevIsPlayingRef.current) {
      prevIsPlayingRef.current = isPlaying;

      if (isPlaying && roomCommandPending) {
        // The room command owns seek + start ordering; don't race it here.
      } else if (isPlaying) {
        // Resume immediately at the user's selected volume (no fade-in).
        setPlayerVolume(1);
        // A remote room resume can arrive with the same timestamp already in
        // the store (the listener paused at that position). In that case the
        // store's drift check intentionally skips a seek, but the media surface
        // may have reloaded at 0 while paused. Re-assert the authoritative
        // position before play so resuming never starts the iframe at the head.
        const resumeAt = usePlayerStore.getState().currentTime;
        const activePlayer = usePlayerStore.getState().playerRef;
        if (resumeAt > 0 && typeof activePlayer?.seekTo === "function") {
          try {
            activePlayer.seekTo(resumeAt);
          } catch (e) {}
        }
        triggerPlay();
      } else {
        // PAUSE MUST BE IMMEDIATE AND COMPLETE.
        //
        // This used to be `fadeVolume(1, 0, 500, triggerPause)` — a setInterval
        // ramp. Two things broke off-tab, where timers are throttled to ~1
        // tick/second: the 500ms fade took many seconds, so playback kept
        // running long after the store said paused; and the completion callback
        // that actually paused the element fired even later. Meanwhile the
        // in-flight crossfade was never torn down, so an overlap kept playing
        // the INCOMING track and promoted it a beat later — which is the
        // reported "pause, then it autoplays a few seconds later".
        //
        // Pause synchronously, and kill the crossfade and any overlap now. A
        // short cosmetic fade-out is not worth a pause that doesn't take.
        disarmCrossfade();
        stopCrossfadeOverlap();
        triggerPause();
      }
    }
  }, [isPlaying, currentSong?.videoId, podcastMode, currentSong?.metadata?.videoAvailable, roomPlaybackCommand?.id]);

  // 5. Watch for volume changes from UI
  useEffect(() => {
    const isPodcastVideo = podcastMode === "video" && currentSong?.metadata?.videoAvailable;
    if (isPodcastVideo) return;

    if (!isFadingRef.current) {
      // Ramp-aware: dragging the volume slider mid-crossfade used to write a
      // hard 1.0 over the top of an active fade, bursting the track in (or
      // snapping the fade-out back to full). The crossfade ratio wins here for
      // the same reason it wins everywhere else.
      applyCrossfadeVolume(1);
    }
    // Also update an active overlap staging element immediately so muting or
    // lowering the slider affects BOTH tracks right away without waiting for
    // the next timeupdate tick.
    if (overlapVideoIdRef.current && preloadAudioRef.current) {
      stepOverlapRamp(preloadAudioRef.current);
    }
  }, [volume, podcastMode, currentSong?.metadata?.videoAvailable]);

  useEffect(() => {
    const qualityMap = {
      "data-saver": "small",
      balanced: "medium",
      high: "hd720",
    } as const;

    if (playerInstanceRef.current && typeof playerInstanceRef.current.setPlaybackQuality === "function") {
      try {
        playerInstanceRef.current.setPlaybackQuality(qualityMap[audioQuality]);
      } catch (e) {}
    }

    if (htmlAudioRef.current) {
      htmlAudioRef.current.preload = audioQuality === "data-saver" ? "none" : audioQuality === "balanced" ? "metadata" : "auto";
    }
  }, [audioQuality]);

  const initPlayer = () => {
    if (!window.YT || !window.YT.Player) {
      return;
    }

    usePlayerStore.getState().setPlayerLoading(true);
    usePlayerStore.getState().setPlayerError(null);

    try {
      playerInstanceRef.current = new window.YT.Player("strumm-player-iframe", {
        height: "250",
        width: "250",
        videoId: currentSong?.metadata?.audioUrl ? "" : (currentSong?.videoId || ""),
        playerVars: {
          autoplay: isPlaying && !currentSong?.metadata?.audioUrl && !roomPlaybackCommand ? 1 : 0,
          controls: 0,
          disablekb: 1,
          fs: 0,
          rel: 0,
          showinfo: 0,
          iv_load_policy: 3,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (event: any) => {
            usePlayerStore.getState().setPlayerLoading(false);
            const ytPlayer = event.target;
            if (!currentSong?.metadata?.audioUrl) {
              setPlayerRef({
                playVideo: () => ytPlayer.playVideo(),
                pauseVideo: () => ytPlayer.pauseVideo(),
                seekTo: (sec: number) => ytPlayer.seekTo(sec, true),
                getCurrentTime: () => ytPlayer.getCurrentTime(),
                setVolume: (vol: number) => ytPlayer.setVolume(vol),
                setPlaybackRate: (rate: number) => ytPlayer.setPlaybackRate(rate),
                setPlaybackQuality: (quality: string) => {
                  if (typeof ytPlayer.setPlaybackQuality === "function") ytPlayer.setPlaybackQuality(quality);
                },
              }, { preserveVolume: true });
              if (typeof ytPlayer.setPlaybackQuality === "function") {
                const qualityMap = {
                  "data-saver": "small",
                  balanced: "medium",
                  high: "hd720",
                } as const;
                ytPlayer.setPlaybackQuality(qualityMap[audioQuality]);
              }
              // Respect an armed crossfade fade-in even on initial iframe ready
              // (e.g. host-audio song crossfading into the first iframe track).
              const readyRatio = crossfadeVolumeRatio({
                fadeInPending: crossfadePendingFadeInRef.current,
                fadeInTime: 0,
                fadingOut: bgCrossfadeRef.current,
                fadeOutTime: 0,
                duration: 0,
                desired: 1,
              });
              ytPlayer.setVolume(Math.round(readyRatio * usePlayerStore.getState().volume * 100));
              if (currentSong?.videoId) {
                const targetStart = usePlayerStore.getState().currentTime || 0;
                // The player that just became ready may not hold this song (a
                // remount, or a song swap while the player (re)built). Never
                // trust it blindly — play the already-loaded video only when
                // the ref proves it, otherwise load the current song.
                const roomCommand = usePlayerStore.getState().roomPlaybackCommand;
                if (roomCommand?.videoId === currentSong.videoId) {
                  currentVideoIdRef.current = currentSong.videoId;
                  ytPlayer.cueVideoById({
                    videoId: currentSong.videoId,
                    startSeconds: roomCommand.timestamp,
                  });
                } else if (isPlaying) {
                  if (currentVideoIdRef.current === currentSong.videoId) {
                    currentVideoIdRef.current = currentSong.videoId;
                    ytPlayer.playVideo();
                    if (targetStart > 0) {
                      ytPlayer.seekTo(targetStart, true);
                    }
                  } else {
                    currentVideoIdRef.current = currentSong.videoId;
                    ytPlayer.loadVideoById({
                      videoId: currentSong.videoId,
                      startSeconds: targetStart,
                    });
                  }
                } else {
                  currentVideoIdRef.current = currentSong.videoId;
                  ytPlayer.cueVideoById({
                    videoId: currentSong.videoId,
                    startSeconds: targetStart,
                  });
                }
              }
            }
          },
          onStateChange: (event: any) => {
            if (currentSong?.metadata?.audioUrl) return; // skip if playing podcast

            const state = event.data;
            if (state === 1) {
              // The current song is served by the host <audio> element (host-audio
              // mode) — a PLAYING event from the idle iframe is stale; don't
              // resurrect the progress timer or touch track flags for it.
              const liveSong = usePlayerStore.getState().currentSong;
              if (
                htmlAudioRef.current &&
                !isSilentAudio(htmlAudioRef.current) &&
                currentBackgroundVideoIdRef.current === liveSong?.videoId
              ) {
                return;
              }
              // Fade the NEW song in now that it is the audible stream (the
              // fade-in suppressed during the track swap applies here). The
              // ramp is position-driven — stepCrossfadeFadeIn steps it from
              // the playing position (via onTimeUpdate on host audio and the
              // progress timer on the iframe), so a throttling hidden tab still
              // ramps smoothly instead of sitting mute or bursting in. Kick it
              // with a silence re-assert; the heartbeat softly unsticks a
              // missed ramp. The pending flag is left set on purpose until the
              // ramp reaches full volume.
              if (crossfadePendingFadeInRef.current || crossfadeAdvancedRef.current) {
                // Re-arm even if the heartbeat unstuck the pending fade during
                // a slow load — the freshly started stream must ramp, not burst.
                // Use applyCrossfadeVolume(1) so a mid-fade buffer blip does
                // not drop volume all the way back to zero.
                crossfadePendingFadeInRef.current = true;
                crossfadeFadeInStartedAtRef.current = Date.now();
                applyCrossfadeVolume(1);
              }
              // The new song has taken over — the crossfade guard for the
              // *previous* track is no longer needed. If we kept it, the leaked
              // flag would suppress handleTrackEnded() when THIS track finishes,
              // causing auto-advance to pause instead of continuing.
              crossfadeAdvancedRef.current = false;
              hasTriggeredCrossfadeRef.current = false;
              bgCrossfadeRef.current = false;
              transitioningRef.current = false;
              // Clear the end-of-track latch set by a background mechanism
              // (watchdog, near-end timeupdate, leaveBackground catch-up) for the
              // *previous* track. The <audio> onPlay handler clears it for direct
              // audio, but for YouTube songs the host <audio> is the silent loop,
              // whose onPlay early-returns — so we must clear it here. Otherwise a
              // leaked latch would swallow THIS track's ENDED and stall the queue.
              handledTrackEndRef.current = false;
              consecutiveErrorsRef.current = 0;
              setPlaying(true);
              usePlayerStore.getState().setPlayerLoading(false);
              setDuration(playerInstanceRef.current.getDuration() || currentSong?.duration || 0);
              startProgressTimer();
            } else if (state === 2) {
              // Ignore transient PAUSED events fired while the player is swapping
              // to the next track — otherwise the new song would stick paused
              // right after auto-advance.
              if (transitioningRef.current) return;
              // On mobile browsers the iframe may auto-pause when hidden. On
              // desktop browsers a pause while hidden means OS/MPRIS/headset pause.
              const isMobileUa =
                typeof navigator !== "undefined" &&
                /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
              if (document.hidden && isMobileUa && navigator.mediaSession?.playbackState !== "paused") {
                return;
              }
              setPlaying(false);
              stopProgressTimer();
              disarmCrossfade();
              stopCrossfadeOverlap();
            } else if (state === 0) {
              stopProgressTimer();
              // The current song is served by the host <audio> element (host-audio
              // mode: foreground direct stream, or background lock-screen) — an
              // ENDED from the idle YouTube iframe is stale. The iframe is still
              // holding the PREVIOUS track's video, which can reach its end (or be
              // reported ended by hidden-tab heuristics) while THIS song is still
              // mid-track; advancing on it skips a song that is still audible. The
              // host <audio> element reports this song's real end (near-end
              // timeupdate / `ended` / watchdog). Mirrors the host-audio guard on
              // the PLAYING state above.
              const ytLiveSong = usePlayerStore.getState().currentSong;
              if (
                htmlAudioRef.current &&
                !isSilentAudio(htmlAudioRef.current) &&
                currentBackgroundVideoIdRef.current === ytLiveSong?.videoId
              ) {
                return;
              }
              // Ignore ENDED events fired while the player is swapping videos —
              // loadVideoById triggers a transitional state=0 for the outgoing
              // video before the incoming one starts. Without this guard the
              // transitional ENDED double-fires handleTrackEnded(), causing a
              // cascading skip that lands on the wrong song.
              if (transitioningRef.current) return;
              // Guard against double-advance: if any other mechanism (crossfade,
              // background audio, watchdog) already advanced the queue, skip.
              if (crossfadeAdvancedRef.current) {
                crossfadeAdvancedRef.current = false;
                return;
              }
              if (handledTrackEndRef.current) {
                handledTrackEndRef.current = false;
                return;
              }
              // Hidden-tab safety: the embedded YouTube player can report ENDED
              // spuriously (or early) while its iframe is backgrounded. Only trust
              // the event when the media position backs it up — the track is
              // at/near its end (or the duration is unknown, so there is nothing
              // to compare against). A mid-song "ended" must not advance the
              // queue; the wall-clock watchdog covers the genuinely-stuck case.
              const ytEnd = playerInstanceRef.current;
              if (ytEnd && typeof ytEnd.getDuration === "function") {
                try {
                  const ytDur = ytEnd.getDuration();
                  if (isFinite(ytDur) && ytDur > 1) {
                    const ytCurr =
                      typeof ytEnd.getCurrentTime === "function"
                        ? ytEnd.getCurrentTime()
                        : usePlayerStore.getState().currentTime;
                    if (!(isFinite(ytCurr) && ytCurr >= ytDur - END_EDGE_TOLERANCE_S)) {
                      return;
                    }
                  }
                } catch (e) {
                  // A throwing getDuration/getCurrentTime means the iframe is
                  // mid-refresh — don't trust this event either.
                  return;
                }
              }
              usePlayerStore.getState().handleTrackEnded();
            }
          },
onError: () => {
            if (currentSong?.metadata?.audioUrl) return; // skip if playing podcast
            // The host <audio> element is audibly serving the current song
            // (host-audio mode); an error from the idle YouTube iframe (it still
            // holds the previous track's video behind a stale surface) must not
            // skip this song — the audible stream is still playing.
            const ytErrSong = usePlayerStore.getState().currentSong;
            if (
              htmlAudioRef.current &&
              !isSilentAudio(htmlAudioRef.current) &&
              currentBackgroundVideoIdRef.current === ytErrSong?.videoId
            ) {
              return;
            }
            crossfadePendingFadeInRef.current = false;
            usePlayerStore.getState().setPlayerLoading(false);
            stopProgressTimer();
            consecutiveErrorsRef.current += 1;
            if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_ERRORS) {
              usePlayerStore.getState().setPlayerError(
                "Multiple songs failed to play. Check your connection or try a different track.",
              );
              usePlayerStore.getState().setPlaying(false);
              return;
            }
            usePlayerStore.getState().setPlayerError("Playback failed or restricted. Skipping...");
            setTimeout(() => {
              usePlayerStore.getState().next();
            }, 2000);
          },
        },
      });
    } catch (e) {
      usePlayerStore.getState().setPlayerLoading(false);
      usePlayerStore.getState().setPlayerError("Failed to initialize player.");
    }
  };

  const startProgressTimer = () => {
    stopProgressTimer();
    progressTimerRef.current = setInterval(() => {
      if (
        playerInstanceRef.current &&
        typeof playerInstanceRef.current.getCurrentTime === "function" &&
        typeof playerInstanceRef.current.getDuration === "function"
      ) {
        try {
          const curr = playerInstanceRef.current.getCurrentTime();
          const dur = playerInstanceRef.current.getDuration();
          setCurrentTime(curr);
          if (dur !== undefined && dur !== null && !isNaN(dur)) setDuration(dur);

          // The crossfade fade-IN runs even while a swap is in progress
          // (transitioningRef stays true until the fresh play state lands) so
          // a slow hidden tab can't leave the new track muted. The owner check
          // stops a stale iframe from ramping (or finishing the ramp) early.
          const state = usePlayerStore.getState();
          const song = state.currentSong;
          const ownerMatches = !!song && currentVideoIdRef.current === song.videoId;

          // The crossfade, evaluated once, identically in the foreground and the
          // background (see runCrossfadeTick). It also owns the fade-in, so it
          // replaces the previous four near-identical copies of this logic.
          if (!transitioningRef.current) {
            if (runCrossfadeTick(curr, dur, ownerMatches)) {
              // consumed by a crossfade ramp
            } else if (
              // Last-resort advance for short tracks (no crossfade window) and
              // videos that reach their end before the fade completes.
              // Idempotent per track via handledTrackEndRef; skipped while a
              // fade is in flight.
              dur > 1 &&
              curr >= dur - 1 &&
              !handledTrackEndRef.current &&
              !hasTriggeredCrossfadeRef.current &&
              !crossfadePendingFadeInRef.current &&
              ownerMatches
            ) {
              handledTrackEndRef.current = true;
              disarmCrossfade();
              pauseStaleIframeSurface();
              state.handleTrackEnded();
            }
          }
          
          // Sync MediaSession position state for YT Player
          if ("mediaSession" in navigator && typeof navigator.mediaSession.setPositionState === "function") {
            if (isFinite(dur) && isFinite(curr) && dur > 0) {
              const playbackRate = typeof playerInstanceRef.current.getPlaybackRate === "function"
                ? playerInstanceRef.current.getPlaybackRate()
                : 1.0;
              navigator.mediaSession.setPositionState({
                duration: dur,
                position: Math.min(Math.max(0, curr), dur),
                playbackRate: playbackRate || 1.0
              });
            }
          }
        } catch (e) {}
      }
    }, 250);
  };

  const stopProgressTimer = () => {
    if (progressTimerRef.current) {
      clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  };

  return (
    <div 
      ref={containerRef} 
      className="fixed pointer-events-none w-[300px] h-[300px] top-0 left-0 -z-50" 
    />
  );
}
