import { registerPlugin } from "@capacitor/core";
import { isNativeApp } from "./native-media-playback";

export interface YouTubeAudioStream {
  url: string;
  mimeType: string;
  title: string;
  duration: number;
  bitrate: number;
}

export interface YouTubeExtractorPlugin {
  extractAudio(options: { videoId: string }): Promise<YouTubeAudioStream>;
  clearCache(): Promise<void>;
  getCacheStatus(): Promise<any>;
}

/**
 * Capacitor plugin for on-device YouTube audio extraction using NewPipeExtractor.
 * Only available in the native Android app (APK).
 */
const YouTubeExtractor = registerPlugin<YouTubeExtractorPlugin>("YouTubeExtractor");

/**
 * Extract audio stream URL using on-device NewPipeExtractor.
 * Returns null if not in native app or extraction fails.
 */
export async function extractAudioOnDevice(videoId: string): Promise<YouTubeAudioStream | null> {
  if (!isNativeApp()) {
    console.log("[DEBUG] extractAudioOnDevice: not native app, videoId:", videoId);
    return null;
  }

  console.log("[DEBUG] extractAudioOnDevice: calling plugin, videoId:", videoId);
  try {
    const result = await YouTubeExtractor.extractAudio({ videoId });
    console.log("[DEBUG] extractAudioOnDevice: result:", result);
    return result;
  } catch (e) {
    console.warn("[YouTubeExtractor] On-device extraction failed:", e);
    return null;
  }
}

/**
 * Clear the on-device extraction cache.
 */
export async function clearExtractorCache(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await YouTubeExtractor.clearCache();
  } catch (e) {
    console.warn("[YouTubeExtractor] Clear cache failed:", e);
  }
}

/**
 * Get cache status for debugging.
 */
export async function getExtractorCacheStatus(): Promise<any> {
  if (!isNativeApp()) return null;
  try {
    return await YouTubeExtractor.getCacheStatus();
  } catch (e) {
    console.warn("[YouTubeExtractor] Get cache status failed:", e);
    return null;
  }
}