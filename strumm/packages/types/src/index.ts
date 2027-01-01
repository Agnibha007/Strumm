export type ThemeType = 'Obsidian' | 'Paper' | 'Black Cherry' | 'Vinyl Classic' | 'Ocean Drive' | 'Monochrome' | 'Aurora' | 'Sunset Blvd' | 'Cyberpunk' | 'Sage Forest' | 'Midnight Amethyst' | 'Custom';

// ---------------------------------------------------------------------------
// Object-storage (Backblaze B2) media types
// ---------------------------------------------------------------------------

/** Categories of user-uploaded media stored in B2. */
export type MediaCategory = 'avatar' | 'image' | 'audio';

/** Result of requesting a direct-upload URL from the backend. */
export interface UploadUrlResult {
  mediaId: string;
  objectKey: string;
  category: MediaCategory;
  uploadUrl: string;
  contentType?: string;
  expiresIn: number;
}

/** Result of requesting a private download URL from the backend. */
export interface DownloadUrlResult {
  url: string;
  objectKey: string;
  expiresIn: number;
}

/** Result of resolving the current user's avatar media to a GET URL. */
export interface AvatarUrlResult {
  url: string;
  mediaId: string;
  expiresIn: number;
}

/** A media record stored in the backend (object key, not a permanent URL). */
export interface MediaRecord {
  id: string;
  ownerId: string;
  category: MediaCategory;
  objectKey: string;
  mime?: string;
  filename?: string;
  size: number;
  status: 'pending' | 'ready' | 'deleted';
  createdAt?: string;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface SoundDNA {
  energy: number;
  discovery: number;
  nostalgia: number;
  variety: number;
  repeatRate: number;
}

export interface PublicProfile {
  id: string;
  username: string;
  displayName: string;
  avatar?: string;
  avatarMediaId?: string;
  avatarExpiresIn?: number;
  bio?: string;
  role?: string;
  badges?: User['badges'];
  statistics?: UserStatistics;
  createdAt?: string;
}

export interface UserSettings {
  audioQuality: 'data-saver' | 'balanced' | 'high';
  animations: boolean;
  privacy: 'public' | 'private';
  theme: ThemeType;
  customThemeImage?: string;
  showListeningActivity?: boolean;
  publicPassport?: boolean;
  showTopSongs?: boolean;
  allowRequests?: boolean;
  showDiscoveryMix?: boolean;
}

export interface UserStatistics {
  totalListeningTime: number; // in seconds
  monthlyListeningTime: number; // in seconds
  topSongs: Array<{ songId: string; playCount: number }>;
  topArtists: Array<{ name: string; playCount: number }>;
}

export interface User {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatar?: string;
  avatarMediaId?: string;
  avatarExpiresIn?: number;
  bio?: string;
  role?: string;
  providers: string[];
  theme: ThemeType;
  customThemeImage?: string;
  createdAt: string;
  settings: UserSettings;
  statistics: UserStatistics;
  soundDNA?: SoundDNA;
  badges?: Array<{
    id: string;
    title: string;
    description: string;
    icon?: string;
    earnedAt?: string;
  }>;
}

export interface SongMetadata {
  album?: string;
  genre?: string;
  year?: number;
  lyricsUrl?: string;
  syncedLyrics?: string;
  audioUrl?: string;
  downloadUrl?: string;
  offlineDownload?: boolean;
  audioVariants?: Partial<Record<'data-saver' | 'balanced' | 'high', string>>;
  videoAvailable?: boolean;
  videoUrl?: string | null;
  mediaType?: "audio" | "video";
  description?: string;
}

export interface CanonicalSongMetadata {
  title: string;
  artists: string[];
  album?: string | null;
  duration?: number;
  artwork?: string | null;
  metadataSource?: string;
  metadataId?: string | null;
  metadataConfidence?: number;
}

export interface PlaybackMetadata {
  videoId?: string | null;
  videoTitle?: string;
  channelTitle?: string;
  playbackSource?: string;
  availability?: string;
  playbackConfidence?: number;
  status?: string;
  match?: Record<string, unknown>;
}

export interface Song {
  videoId: string; // primary playback identifier (YouTube video ID)
  title: string;
  artist: string;
  artists?: string[];
  album?: string | null;
  artwork?: string | null;
  thumbnail: string;
  duration: number; // in seconds
  metadata?: SongMetadata;
  /** Canonical music identity metadata (source of truth for display). */
  canonical?: CanonicalSongMetadata;
  /** Playback resolution metadata (separate from canonical identity). */
  playback?: PlaybackMetadata;
  metadataSource?: string;
  metadataConfidence?: number;
}

export interface Playlist {
  id: string;
  userId: string;
  name: string;
  description?: string;
  songs: Song[];
  visibility: 'public' | 'private';
  followers: number;
  createdAt: string;
  special?: 'liked' | string;
}

export interface LikedSong {
  userId: string;
  song: Song;
  likedAt: string;
}

export interface PlaybackHistory {
  userId: string;
  song: Song;
  listenDuration: number; // in seconds
  playedAt: string;
}

export interface PlayerState {
  userId: string;
  deviceId: string;
  currentSong: Song | null;
  queue: Song[];
  volume: number; // 0 to 1
  currentTime: number; // in seconds
}

export interface Share {
  userId: string;
  contentType: 'song' | 'playlist';
  contentId: string;
  shareToken: string;
  views: number;
  expiry?: string;
}

export interface PodcastShow {
  id: string;
  title: string;
  author: string;
  description: string;
  image: string;
  rss: string;
  categories: string[];
}

export interface PodcastEpisode {
  id: string;
  showId: string;
  title: string;
  audioUrl: string;
  audioVariants?: Partial<Record<'data-saver' | 'balanced' | 'high', string>>;
  duration: number; // in seconds
  description: string;
  publishedAt?: string;
  videoAvailable?: boolean;
  videoUrl?: string | null;
  mediaType?: "audio" | "video";
}
