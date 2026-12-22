# Environment Variables Reference

This document lists all environment variables required for deploying Strumm to production. Variables are grouped by **Frontend (Vercel)** and **Backend (API server)**.

---

## Frontend (Vercel)

All frontend variables must be prefixed with `NEXT_PUBLIC_` to be embedded in the client bundle. Configure these in **Vercel Project Settings → Environment Variables**.

### Required

| Variable | Description | Example |
|----------|-------------|---------|
| `NEXT_PUBLIC_API_ORIGIN` | Backend API base URL (no trailing slash). All browser API calls go through the same-origin `/proxy` rewrite to this origin. | `https://api.strumm.me` |
| `NEXT_PUBLIC_APP_URL` | Public frontend URL (no trailing slash). Used for sitemap, robots.txt, canonical URLs, SEO metadata, share links, and structured data. | `https://www.strumm.me` |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry DSN for **client-side** error tracking. Found at Sentry → Settings → Projects → Client Keys (DSN). | `https://abc@sentry.io/123` |

### Auth (Google OAuth)

| Variable | Description | Example |
|----------|-------------|---------|
| `GOOGLE_CLIENT_ID` | OAuth 2.0 Client ID from Google Cloud Console. Authorized redirect URI: `https://<your-frontend>/api/auth/callback/google` | `123456789-abc.apps.googleusercontent.com` |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 Client Secret from Google Cloud Console. | `GOCSPX-abcdefghijklmnop` |
| `NEXTAUTH_SECRET` | Random 32+ character string for signing NextAuth session tokens. Generate with `openssl rand -base64 32`. | `abcdefghijklmnopqrstuvwxyz123456` |

### Sentry (Build-time)

These are used during the Vercel build to upload source maps. **Do not prefix with `NEXT_PUBLIC_`** — they stay server-side.

| Variable | Description | Example |
|----------|-------------|---------|
| `SENTRY_ORG` | Sentry organization slug. | `strumm` |
| `SENTRY_PROJECT` | Sentry project slug (frontend). | `strumm-web` |
| `SENTRY_AUTH_TOKEN` | Sentry auth token with `project:releases` and `org:read` scopes. Create at Sentry → Settings → Developer Settings → Auth Tokens. | `sntryu_abcdefghijklmnopqrstuvwxyz` |

### Optional / CI

| Variable | Description | Default |
|----------|-------------|---------|
| `CI` | Set to `true` in CI environments (Vercel sets this automatically). Controls Sentry build upload verbosity. | `true` (on Vercel) |

---

## Backend (API Server)

Configure these on your API host (Render, Fly.io, Railway, Hetzner, VPS, etc.). **Never expose these to the browser.**

### Required

| Variable | Description | Example |
|----------|-------------|---------|
| `MONGODB_URI` | MongoDB connection string (SRV or standard). Must include database name. | `mongodb+srv://user:pass@cluster.mongodb.net/strumm` |
| `JWT_SECRET` | Secret for signing access/refresh tokens. **Must be identical** across all API replicas. Generate with `openssl rand -base64 64`. | `super-long-random-base64-string...` |
| `HF_API_KEY` | Hugging Face Inference API token (for AI recommendations, chat, smart playlists). Get at https://huggingface.co/settings/tokens | `hf_abcdefghijklmnopqrstuvwxyz` |

### Server Configuration

| Variable | Description | Default |
|----------|-------------|---------|
| `ENVIRONMENT` | `production` \| `development`. Controls CORS, cookie security, dev auth, and log level. | `production` |
| `PORT` | HTTP port. | `8000` |
| `HOST` | Bind address. Use `0.0.0.0` for containers. | `0.0.0.0` |

### SMTP (Email OTP / Notifications)

| Variable | Description | Example |
|----------|-------------|---------|
| `SMTP_SERVER` | SMTP host. | `smtp.gmail.com` |
| `SMTP_PORT` | SMTP port (587 for STARTTLS, 465 for SSL). | `587` |
| `SENDER_EMAIL` | From address for outgoing mail. | `noreply@strumm.me` |
| `SENDER_PASSWORD` | App password / SMTP password. For Gmail, use an [App Password](https://support.google.com/accounts/answer/185833). | `abcd efgh ijkl mnop` |

### Sentry (Runtime)

| Variable | Description | Example |
|----------|-------------|---------|
| `SENTRY_DSN` | Backend Sentry DSN (server-side). | `https://abc@sentry.io/456` |
| `SENTRY_ENVIRONMENT` | Release environment label. | `production` |
| `SENTRY_RELEASE` | Release version/tag (e.g., `v1.2.3` or git SHA). | `v1.2.3` |

### Backblaze B2 (Media Storage)

Used for user avatars, playlist covers, podcast artwork. The frontend receives **short-lived presigned URLs** only; the bucket is private.

| Variable | Description | Example |
|----------|-------------|---------|
| `B2_ENDPOINT` | S3-compatible endpoint. | `https://s3.eu-central-003.backblazeb2.com` |
| `B2_REGION` | B2 region. | `eu-central-003` |
| `B2_BUCKET_NAME` | Bucket name (must exist). | `strumm-media-prod` |
| `B2_KEY_ID` | Application Key ID (from B2 App Keys). | `0023abc...` |
| `B2_APPLICATION_KEY` | Application Key secret. | `K002...` |

### Media Cleanup (Optional)

| Variable | Description | Default |
|----------|-------------|---------|
| `MEDIA_UNUSED_RETENTION_DAYS` | Days after which unreferenced media is eligible for deletion. | `5` |
| `MEDIA_CLEANUP_INTERVAL_SECONDS` | How often the in-process cleanup loop runs (min 300). | `3600` |
| `MEDIA_CLEANUP_ENABLED` | Set to `0` to disable in-process loop (use external cron instead). | `1` |

### Optional: YouTube API Key

| Variable | Description | Example |
|----------|-------------|---------|
| `YOUTUBE_API_KEY` | YouTube Data API v3 key (for server-side search fallback). Get at Google Cloud Console → APIs & Services → Credentials. | `AIzaSyAbcdefghijklmnopqrstuvwxyz` |

### Optional: Last.fm

| Variable | Description | Example |
|----------|-------------|---------|
| `LASTFM_API_KEY` | Last.fm API key for `track.getSimilar` fallback in radio. | `abcdefghijklmnopqrstuvwxyz` |

### Optional: Cloudflare Realtime (TURN for WebRTC Rooms)

| Variable | Description | Example |
|----------|-------------|---------|
| `CLOUDFLARE_TURN_KEY_ID` | TURN key ID from Cloudflare Realtime dashboard. | `abc123` |
| `CLOUDFLARE_TURN_API_TOKEN` | TURN API token (secret). | `tok_abcdefghijklmnop` |

---

## Local Development Overrides

These are **only for local development**. Never set them in production.

| Variable | Description | Values |
|----------|-------------|--------|
| `ENVIRONMENT=development` | Enables dev-only features (guest auth, relaxed CORS). | `development` |
| `STRUMM_DEV_AUTH=true` | Allows `X-Strumm-Dev-User` header to impersonate a local user (24-char hex). Requires `ENVIRONMENT=development`. | `true` |

---

## Quick Setup Checklist

### Vercel (Frontend)
1. Add all `NEXT_PUBLIC_*` variables
2. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXTAUTH_SECRET`
3. Add `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` (non-public)
4. Redeploy

### Backend (API)
1. Set `MONGODB_URI`, `JWT_SECRET`, `HF_API_KEY`
2. Set `ENVIRONMENT=production`, `PORT=8000`
3. Configure SMTP for email OTP
4. Set `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE`
5. Configure B2 credentials for media storage
6. (Optional) Add `YOUTUBE_API_KEY`, `LASTFM_API_KEY`
7. (Optional) Add Cloudflare TURN credentials for rooms
8. Restart API service

---

## Security Notes

- **`JWT_SECRET`**: Rotate annually. All API replicas must share the same value.
- **`NEXTAUTH_SECRET`**: Rotate if compromised. Invalidates all user sessions.
- **`SENDER_PASSWORD`**: Use App Passwords, not account passwords.
- **`B2_APPLICATION_KEY`**: Grant minimal permissions (single bucket, read/write).
- **`HF_API_KEY`**: Use a token with `Inference` scope only.
- **`GOOGLE_CLIENT_SECRET`**: Restrict to authorized redirect URIs in Google Cloud Console.

---

## Verification

After deployment, verify:

1. **Frontend loads**: Visit `NEXT_PUBLIC_APP_URL` — no console errors.
2. **Auth works**: Sign in with Google → session cookie set → `/api/auth/me` returns user.
3. **API reachable**: `NEXT_PUBLIC_API_ORIGIN/health` returns `{"status":"ok"}`.
4. **Media upload**: Upload an avatar → B2 presigned URL works → image loads.
5. **Sentry**: Trigger a test error → appears in both frontend and backend Sentry projects.
6. **Radio**: Play a song → click Radio button → related tracks load.
7. **Playback**: Spacebar toggles play/pause; no fade-in on unpause.