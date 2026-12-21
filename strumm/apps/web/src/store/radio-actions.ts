/**
 * Radio mode actions extracted from usePlayerStore.
 *
 * These helpers wrap the radio start/stop/fetch logic so the main store file
 * can stay lean.  Each factory receives `set` and `get` from the store.
 */
import { Song } from "@strumm/types";
import { resolveRelatedOnBrowser } from "web/services/search/BrowserYouTubeMusicResolver";
import { apiFetch } from "web/lib/api-client";
import { useAuthStore } from "web/store/useAuthStore";
import { useNotificationStore } from "web/store/useNotificationStore";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RadioState {
  isRadio: boolean;
  isRadioLoading: boolean;
  radioSeed: string | null;
  radioSession: string | null;
  radioHistory: string[];  // videoIds seen during current radio session
}

export interface RadioActions {
  startRadio: (seedVideoId: string, initialSongs: Song[]) => void;
  stopRadio: () => void;
  fetchMoreRadio: () => Promise<void>;
  setRadioSession: (session: string | null) => void;
  triggerRadio: (seedVideoId: string) => Promise<void>;
}

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

export const initialRadioState: RadioState = {
  isRadio: false,
  isRadioLoading: false,
  radioSeed: null,
  radioSession: null,
  radioHistory: [],
};

// ---------------------------------------------------------------------------
// Action factories (call from the store)
// ---------------------------------------------------------------------------

export function createRadioActions(
  set: (partial: Partial<Record<string, any>>) => void,
  get: () => any,
): RadioActions {
  return {
    startRadio: (seedVideoId, initialSongs) => {
      const { currentSong } = get();
      const historyVids = [
        seedVideoId,
        ...initialSongs.map((s) => s.videoId),
      ];

      // Keep the current song as the first queue item so playback doesn't stop.
      // If the current song matches the seed, don't duplicate it.
      let queue = initialSongs;
      if (currentSong && currentSong.videoId !== seedVideoId) {
        queue = [currentSong, ...initialSongs];
      }

      set({
        queue,
        currentIndex: 0,
        isRadio: true,
        isRadioLoading: false,
        radioSeed: seedVideoId,
        radioSession: `radio_${seedVideoId}_${Date.now()}`,
        radioHistory: historyVids.filter(Boolean) as string[],
        isShuffle: false,
        repeatMode: "none",
      });
      if (queue.length > 0) {
        const song = queue[0];
        set({ currentSong: song, isPlaying: true, currentTime: 0 });
        get().updateMediaSession(song);
      }
    },

    stopRadio: () => {
      set({ isRadio: false, isRadioLoading: false, radioSeed: null, radioSession: null, radioHistory: [] });
    },

    setRadioSession: (session) => {
      set({ radioSession: session });
    },

    triggerRadio: async (seedVideoId) => {
      const { isRadio, radioSeed, radioHistory, isRadioLoading } = get();
      if (isRadio && radioSeed === seedVideoId) return;
      if (isRadioLoading) return;

      set({ isRadioLoading: true });

      try {
        // Resolve related tracks from the BROWSER first (Piped, no server
        // egress to YouTube). Fall back to the server /radio endpoint only
        // when the browser path finds nothing.
        const seedSong = (get().queue || []).find((s: Song) => s.videoId === seedVideoId) || get().currentSong;
        const songs = await resolveRadioTracks(seedVideoId, radioHistory, seedSong);
        if (songs && songs.length > 0) {
          get().startRadio(seedVideoId, songs);
        } else if (songs === null) {
          // Server fallback errored — treat as a real failure.
          set({ isRadioLoading: false });
          useNotificationStore.getState().show(
            "Couldn't start radio — no related tracks found for this song.",
            "error",
          );
        } else {
          set({ isRadioLoading: false });
          useNotificationStore.getState().show(
            "Couldn't find related tracks for this song.",
            "warning",
          );
        }
      } catch (e) {
        set({ isRadioLoading: false });
        console.error("Failed to start radio:", e);
        useNotificationStore.getState().show(
          "Couldn't start radio — no related tracks found for this song.",
          "error",
        );
      }
    },

    fetchMoreRadio: async () => {
      const { radioSeed, queue, isRadio, radioHistory, currentSong } = get();
      if (!isRadio || !radioSeed) return;

      try {
        const seedSong = queue.find((s: Song) => s.videoId === radioSeed) || currentSong;
        const songs = await resolveRadioTracks(radioSeed, radioHistory, seedSong);
        if (songs && songs.length > 0) {
          const existingVids = new Set<string>(queue.map((s: Song) => s.videoId));
          const existingBaseKeys = new Set<string>(
            queue.map((s: Song) => baseSongKey(s.title, s.artist)).filter(Boolean),
          );
          const seedTitle = seedSong?.title || "";
          const newSongs = songs.filter((s: Song) => {
            if (!s.videoId || existingVids.has(s.videoId)) return false;
            if (seedTitle && isUnwantedDerivative(seedTitle, s.title || "")) return false;
            const bk = baseSongKey(s.title, s.artist);
            if (bk && existingBaseKeys.has(bk)) return false;
            existingVids.add(s.videoId);
            if (bk) existingBaseKeys.add(bk);
            return true;
          });
          if (newSongs.length > 0) {
            const newVids = newSongs.map((s: Song) => s.videoId).filter(Boolean) as string[];
            set({
              queue: [...queue, ...newSongs],
              radioHistory: [...radioHistory, ...newVids],
            });
          } else {
            console.warn("Radio: No new tracks available");
          }
        } else {
          console.warn("Radio: No new tracks available");
          useNotificationStore.getState().show(
            "Couldn't load more radio tracks.",
            "warning",
          );
        }
      } catch (e) {
        console.error("Failed to fetch more radio tracks:", e);
        useNotificationStore.getState().show(
          "Couldn't load more radio tracks.",
          "warning",
        );
      }
    },
  };
}

/**
 * Resolve radio-related tracks, preferring the browser (Piped relatedStreams)
 * and falling back to the server /radio endpoint.
 *
 * Returns the resolved songs, or null when the browser path is empty and the
 * server fallback also found nothing / threw — callers use null to surface a
 * "couldn't load" notification.
 */
const DERIVATIVE_TAGS = [
  "slowed", "reverb", "sped up", "speed up", "nightcore", "8d", "bass boosted",
  "karaoke", "ringtone", "teaser", "trailer", "reaction", "tutorial",
  "1 hour", "10 hour", "loop", "mashup", "chipmunk",
];

function baseTitle(title?: string): string {
  if (!title) return "";
  return title
    .toLowerCase()
    .replace(/\s*[\(\[\{][^)\]\}]*?\b(?:slowed|reverb|sped\s*up|nightcore|8d|karaoke|instrumental|lyrics?|lyrical|official|music\s*video|audio|visualizer|live|acoustic|remix|edit|extended|remaster(?:ed)?|cover|loop|1\s*hour|hd|hq|4k|feat\.?[^)\]\}]*|ft\.?[^)\]\}]*)[^)\]\}]*[\)\]\}]?/gi, "")
    .replace(/\s*[-–—|]\s*(?:slowed|reverb|sped\s*up|nightcore|8d|karaoke|lyrics?|official|live|acoustic|remix|cover|remaster(?:ed)?|loop|1\s*hour).*$/i, "")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function primaryArtist(artist?: string): string {
  if (!artist) return "";
  return artist
    .toLowerCase()
    .split(/\s*(?:,|&|\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|×|\bx\b)\s*/i)[0]
    .replace(/\b(?:official|vevo|topic|music|records|channel)\b/gi, "")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function baseSongKey(title?: string, artist?: string): string {
  const bt = baseTitle(title);
  const pa = primaryArtist(artist);
  if (!bt && !pa) return "";
  return `${bt}|${pa}`;
}

function isUnwantedDerivative(seedTitle: string, candTitle: string): boolean {
  const s = (seedTitle || "").toLowerCase();
  const c = (candTitle || "").toLowerCase();
  return DERIVATIVE_TAGS.some((tag) => c.includes(tag) && !s.includes(tag));
}

function filterVibeCandidates(songs: Song[], seed?: Song | null): Song[] {
  const seedTitle = seed?.title || "";
  const seedArtist = seed?.artist || "";
  const seedBase = baseTitle(seedTitle);
  const seedKey = baseSongKey(seedTitle, seedArtist);
  const seenKeys = new Set<string>(seedKey && seedKey !== "|" ? [seedKey] : []);

  return songs.filter((cand) => {
    if (!cand?.videoId) return false;
    if (seedTitle && isUnwantedDerivative(seedTitle, cand.title || "")) return false;
    const candBase = baseTitle(cand.title);
    const candKey = baseSongKey(cand.title, cand.artist);
    // Drop exact same core song as seed (different YouTube upload / lyric / live edit)
    if (seedBase && candBase && seedBase === candBase && (seedBase.split(" ").length >= 2 || seedBase.length >= 8 || primaryArtist(seedArtist) === primaryArtist(cand.artist))) {
      return false;
    }
    if (candKey && candKey !== "|" && seenKeys.has(candKey)) return false;
    if (candKey && candKey !== "|") seenKeys.add(candKey);
    return true;
  });
}

async function resolveRadioTracks(
  seedVideoId: string,
  history: string[],
  seedSong?: Song | null,
): Promise<Song[] | null> {
  // Prefer browser-side related tracks (filtered through our anti-clone and
  // derivative-version filter so clones/slowed/loops never leak in).
  const browser = await resolveRelatedOnBrowser(seedVideoId, history);
  const filteredBrowser = filterVibeCandidates(browser, seedSong);
  if (filteredBrowser.length > 0) return filteredBrowser;

  try {
    const token = useAuthStore.getState().token;
    const parts: string[] = ["limit=20"];
    if (history.length > 0) parts.push(`exclude=${history.join(",")}`);
    if (seedSong?.title) parts.push(`title=${encodeURIComponent(seedSong.title)}`);
    if (seedSong?.artist) parts.push(`artist=${encodeURIComponent(seedSong.artist)}`);
    if (seedSong?.duration) parts.push(`duration=${Math.round(seedSong.duration)}`);
    const data = await apiFetch<{ songs: Song[] }>(
      `/radio/${seedVideoId}?${parts.join("&")}`,
      { token },
    );
    return filterVibeCandidates(data?.songs ?? [], seedSong);
  } catch {
    return null;
  }
}
