# Changelog

All notable changes to Strumm will be documented in this file.

## [1.2.0] — 2027-01-01

### Fixed
- **Android APK: MediaPlayback plugin registration** - Fixed "MediaPlayback plugin is not implemented on android" error by properly registering the plugin in `capacitor.plugins.json`
- **On-device YouTube audio extraction** - Implemented NewPipeExtractor-based on-device extraction using anonymous InnerTube clients (ANDROID_MUSIC, TV_EMBEDDED), eliminating cloud IP blocking issues from server-side yt-dlp extraction
- **Direct audio resolution** - Updated to prioritize on-device extraction in native apps, falling back to Piped/server for web playback

### Changed
- Removed server-side yt-dlp cookie infrastructure due to YouTube's IP-based bot blocking
- Simplified backend `stream.py` to use Piped only as web fallback

## [2.4.0] — 2026-09-07

### Added
- "Jump Back In" shortcut on the home page linking to the most recently played playlist.
- Custom theme: pick any primary, hover, accent, and text color via RGB sliders (Custom theme option in Settings → Appearance).
- Background playback watchdog: when the browser tab is hidden or the device is locked, a wall-clock watchdog now advances the track automatically so autoplay timers don't stall.
- In-room invite: room hosts can now invite Circle friends directly from within the room via an Invite button; invitees see a real-time Join banner in the Friend Activity sidebar.

### Fixed
- Playlist sharing silently failed for all users: `create_playlist` stored `userId` as a BSON ObjectId while the share route compared it as a string — every share was rejected with "Playlist not found or not owned." The comparison is now normalized with `str()`, and the returned playlist doc encodes cleanly to JSON.
- Room leave event: frontend now listens for the canonical `room:left` constant (was `room:leave`), so member counts update in real time after someone disconnects.
- Auto "Liked Songs" playlist now syncs reliably on every like/unlike and is flagged `special: "liked"` so it cannot be renamed or deleted.
- "Jump Back In" playlist is now rendered independently of the Discovery Mix toggle; disabling Discovery Mix no longer also hides the recently-played shortcut.
- Global Listening Champions leaderboard now shows the same listening minutes as a user's own Replay card — it aggregates `listenDuration` from real playback histories instead of the stale stored `statistics.totalListeningTime` counter.
- Lyrics no longer cause horizontal scroll: long lines wrap instead of overflowing, in both the lyrics theatre and the fullscreen player's lyrics panel.

### Changed
- Strumm Rooms access control: invited Circle friends can now enter a circle-only room via the room's persistent `invited` grant, even if they are not yet room members.

## [1.0.2] — 2026-12-25

### Fixed
- **Android APK: Screen-off playback now works correctly** via foreground MediaPlaybackService started in onPause()
- **Mobile navigation buttons**: Profile, Settings, and Feedback now only accessible via bottom navigation "More" button dropdown (removed from top avatar dropdown)
- **Mobile dropdown styling**: Added rounded-md, shadow-lg, and z-50 for proper z-index visibility in Capacitor WebView
- **Added icons**: User, Settings, MessageSquareText icons to mobile secondary nav items
- **CI workflow fix**: Removed master branch trigger from android-release.yml to prevent signing failures (secrets only available on tag releases)

## [2.3.0] — 2026-08-15

### Added
- Podcast resume: episodes pick up where the user left off with persisted playback position.
- Queue-advance and crossfade logic extracted into testable modules, wired into CI.

### Fixed
- Repeat One now replays the current song instead of advancing to the next track.
- Shuffle and Repeat One are now mutually exclusive — enabling one turns the other off.
- Google OAuth logouts mid-session after deploys, via serialized token refresh.
- Listening stats sync made reliable; stats aggregated from embedded history instead of unpopulated song collections.
- HTML entities in song titles/metadata now decoded at both the API and player boundaries.
- Service worker no longer intercepts RSC and API requests; stale shell cache purged.
- Crossfade auto-advance no longer leaves the next song paused; transient YouTube PAUSED events during track swaps are ignored.
- Micro-Animations toggle now actually disables animations.
- Fullscreen overlay controls unblocked and native fullscreen engaged.

### Changed
- Access tokens extended to 1 hour with hardened refresh against API cold starts.
- Stats dashboard routed through same-origin `/proxy` rewrite.
- Removed floating feedback button, keeping the feedback link in the sidebar.
- Polished Strumm Flow curator UX.

## [2.2.0] — 2026-07-12

### Added
- 3 new dynamic themes: Sage Forest, Midnight Amethyst, and Glacial Blue.
- transparent caching for YTMusic search/playlist calls, podcast details, and user auth context.
- Local storage caching for frontend recommendations with staggered fade/scale transition animations.

### Changed
- Unified multiple Starlette/FastAPI BaseHTTPMiddlewares into a single Consolidated Backend Middleware (reducing ASGI base latency by 66%).

### Fixed
- GDPR profile data export JSON serialization failure for MongoDB ObjectIds and Datetimes.

## [2.1.0] — 2026-07-04

### Added
- Legal pages: Privacy Policy, Terms of Service, Cookie Policy, DMCA Policy, Content Removal Policy
- Trust pages: About, Contact, FAQ, Changelog, Roadmap, Status, Credits, Security, OSS Licenses, Report Bug, Feature Request
- 404, 401, 403, 429, 503, Offline, and Maintenance error pages
- Password reset page with strength meter (4-bar validation)
- Password strength validation on backend (min 8 chars, upper + lower + number)
- Per-endpoint rate limiting (login: 5/min, signup: 3/min, forgot-password: 3/min, search: 30/min, general: 100/10s)
- Skip-to-content accessibility link and semantic `<main>` landmark
- Professional HTML email templates with dark mode support (6 email types)
- JSON-LD schemas: SoftwareApplication + enhanced Organization
- PWA: Offline fallback page with network-first service worker strategy
- Footer with legal/trust links across all pages
- `LICENSE` (MIT), `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `INFRASTRUCTURE.md`

### Changed
- Replaced 24h background stats refresher with live recalculation on each play event
- Upgraded rate limiter from single-threshold to per-endpoint configuration
- Fixed error page CSS tokens for correct dark theme styling
- Enhanced service worker to v4 with offline page support and update messaging

### Fixed
- Sound DNA metrics no longer diluted by simulated playback histories
- SEO canonical meta tag no longer incorrectly points all pages to "/"
- Fullscreen video text cutoff — removed truncation on title/artist
- Footer now responsive and visible on all screen sizes via ConditionalFooter component
- Login page no longer offset by sidebar width via conditional sidebarOffset

## [2.0.0] — 2026-06-15

### Added
- Per-page SEO metadata for song, playlist, public profile, podcast, and podcast episode pages
- Audio quality selector (Data Saver / Balanced / High)
- ConditionalFooter component with dynamic sidebar offset
- `recalculate_user_stats_and_save` function for live stats updates

### Changed
- Replay page now computes stats live from raw playback histories
- Migration from `daily_stats_refresher` (24h) to live event-driven stats recalculation
- Store refactoring: separated radio actions, sleep timer utils, media session utils
- Search service refactored into SearchProvider/YouTubeProvider architecture

### Fixed
- Responsive fullscreen overlay layout (square artwork, better height constraints)
- Player loading state not cleared when player already existed
- 99 lint issues resolved across web app
- Duplicate function calls in backend API

## [1.0.0] — 2026-05-01

### Added
- Initial release of Strumm music ecosystem
- Music streaming via YouTube iframe integration
- Custom theme engine (Obsidian, Black Cherry, Vinyl Classic, Ocean Drive, Monochrome, Aurora, Sunset Blvd, Rose Garden, Cyberpunk)
- User authentication: Email/Password, Google OAuth, OTP verification
- Playlist creation, editing, sharing
- Saved songs / Like system
- Strumm Circle (friend activity, connections, real-time activity via WebSocket)
- Strumm Replay (listening statistics, Sound DNA chart, top songs, top artists)
- Strumm Flow (AI-powered playlist curation via Groq)
- Lyrics display (synced via LRCLIB / YouTube)
- Podcast support (RSS import, episode management)
- Search (YouTube + local)
- Room/co-listening feature
- User profiles (public passport)
- Email system (Resend + SMTP)
- PWA support (manifest, service worker shell cache)
- Responsive design with dark theme
