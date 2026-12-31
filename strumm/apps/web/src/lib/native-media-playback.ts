import { registerPlugin } from "@capacitor/core";

interface MediaPlaybackPlugin {
  start(): Promise<void>;
  stop(): Promise<void>;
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
export async function startNativeMediaService(): Promise<void> {
  console.log("[BGDBG] startNativeMediaService isNative=", isNativeApp()); // BGDBG-TEMP
  if (!isNativeApp()) return;
  try {
    await getPlugin()?.start();
    console.log("[BGDBG] native service start OK"); // BGDBG-TEMP
  } catch (e) {
    console.log("[BGDBG] native service start FAILED:", String(e)); // BGDBG-TEMP
    // Ignore — playback continues without the keep-alive service.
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
