export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
  };
  const cap = w.Capacitor;
  if (typeof cap?.isNativePlatform === "function" && cap.isNativePlatform()) return true;
  if (typeof cap?.getPlatform === "function" && cap.getPlatform() !== "web") return true;
  return false;
}
