import { registerPlugin } from "@capacitor/core";

interface MediaPlaybackPlugin {
  start(options?: { title?: string; artist?: string; artwork?: string; isPlaying?: boolean }): Promise<void>;
  update(options?: { title?: string; artist?: string; artwork?: string; isPlaying?: boolean }): Promise<void>;
  stop(): Promise<void>;
  debugLog(options: { message: string }): Promise<void>;
}

export interface NativeMediaMetadata {
  title?: string;
  artist?: string;
  artwork?: string;
  isPlaying?: boolean;
}

/**
 * TEMP: send a breadcrumb to logcat (tag BGDBG) via the native plugin.
 * Capacitor's console Logger is gated off in release builds, so plain
 * console.log never reaches `adb logcat`. Remove after diagnosis.
 */
export function nativeLog(...args: unknown[]): void {
  if (!isNativeApp()) return;
  const message = args
    .map((a) => {
      if (typeof a === "string") return a;
      try {
        return JSON.stringify(a) ?? String(a);
      } catch {
        return String(a);
      }
    })
    .join(" ");
  try {
    void getPlugin()?.debugLog({ message });
  } catch {
    // Ignore.
  }
}

// Native (APK) foreground-service bridge. On web the plugin proxy rejects on
// call, which the wrappers below swallow — safe to import everywhere.
let plugin: MediaPlaybackPlugin | null = null;

function getPlugin(): MediaPlaybackPlugin | null {
  try {
    plugin ??= registerPlugin<MediaPlaybackPlugin>("MediaPlayback");
    return plugin;
  } catch {
    return null;
  }
}

/** True inside the Capacitor native shell (the Android APK), false on web. */
export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  try {
    return !!cap?.isNativePlatform?.();
  } catch {
    return false;
  }
}

/**
 * Start the native media-playback foreground service. Called when playback
 * begins — while the app is still in the foreground, where starting a
 * foreground service is always allowed — so backgrounding later never has to
 * race the OS process freeze (which crashed the app with
 * ForegroundServiceDidNotStartInTimeException).
 */
export async function startNativeMediaService(meta?: NativeMediaMetadata): Promise<void> {
  nativeLog("[BGDBG] startNativeMediaService isNative=", isNativeApp()); // BGDBG-TEMP
  if (!isNativeApp()) return;
  try {
    await getPlugin()?.start(meta);
    nativeLog("[BGDBG] native service start OK"); // BGDBG-TEMP
  } catch (e) {
    nativeLog("[BGDBG] native service start FAILED:", String(e)); // BGDBG-TEMP
    // Ignore — playback continues without the keep-alive service.
  }
}

export async function updateNativeMediaService(meta: NativeMediaMetadata): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await getPlugin()?.update(meta);
  } catch {
    // Ignore.
  }
}

export async function stopNativeMediaService(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    await getPlugin()?.stop();
  } catch {
    // Ignore.
  }
}
