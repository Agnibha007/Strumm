import { NextRequest, NextResponse } from "next/server";

const apiOrigin = "https://agnibha07-strumm.hf.space";
export function buildCspHeader(nonce: string): string {
  return [
    `default-src 'self'`,
    // No 'unsafe-inline' / 'unsafe-eval' here. Inline scripts are allowed only
    // when they carry this request's nonce; Next.js automatically applies the
    // nonce to the bootstrap scripts it injects, and our own inline script in
    // <head> receives it explicitly (see layout.tsx).
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval' https://www.youtube.com https://www.youtube-nocookie.com https://s.ytimg.com https://static.cloudflareinsights.com`,
    `frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com`,
    `img-src 'self' data: https: blob:`,
    `media-src 'self' https: data: blob:`,
    `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
    `font-src 'self' https://fonts.gstatic.com`,
    `connect-src 'self' ${apiOrigin} ${apiOrigin
      .replace(/^https:/, "wss:")
      .replace(/^http:/, "ws:")} https://www.youtube.com https://www.youtube-nocookie.com https://music.youtube.com https://www.googleapis.com https://i.ytimg.com https://img.youtube.com https://s.ytimg.com https://lh3.googleusercontent.com https://*.sentry.io`,
    // CSP-01: connect-src is an explicit allowlist — no `https:` catch-all so
    // connection-based exfiltration is actually constrained. Origin groups:
    //  - YouTube media/web/metadata: youtube.com + nocookie + music + s.ytimg
    //    + i.ytimg + img.youtube + lh3 (album art/resolver).
    //  - YouTube Data API (YouTubeProvider search): www.googleapis.com.
    //  - Error telemetry: *.sentry.io extends to your DSN host directly.
    `worker-src 'self' blob:`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `frame-ancestors 'none'`,
    `form-action 'self'`,
  ].join("; ");
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Only HTML documents need a CSP. Everything else (fonts, images, JS
  // bundles, API routes, Sentry tunnel) is excluded to keep headers light.
  if (pathname.startsWith("/_next/")) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.next();
  if (pathname.startsWith("/proxy")) return NextResponse.next();
  if (pathname === "/monitoring") return NextResponse.next();
  if (/\.(?:png|jpe?g|gif|svg|webp|avif|ico|css|js|json|txt|woff2?|mp3|mp4)$/.test(pathname)) {
    return NextResponse.next();
  }

  const nonce = crypto.randomUUID().replace(/-/g, "");
  const cspHeader = buildCspHeader(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Next.js reads the nonce from the Content-Security-Policy request header
  // and applies it to the bootstrap inline scripts it renders during SSR.
  if (process.env.NODE_ENV === "production") {
    requestHeaders.set("Content-Security-Policy", cspHeader);
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  // Dev mode relies on eval (fast-refresh source maps) and dev-only inline
  // scripts, so only enforce the strict nonce-based CSP in production.
  if (process.env.NODE_ENV === "production") {
    response.headers.set("Content-Security-Policy", cspHeader);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
