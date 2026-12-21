"use client";

import { useEffect, useState, useCallback } from "react";
import { useAuthStore } from "web/store/useAuthStore";
import { useNotificationStore } from "web/store/useNotificationStore";
import { authFetch } from "web/lib/auth-client";
import { apiUrl } from "web/lib/api";
import SongArtwork from "web/components/SongArtwork";
import { ARTWORK_QUALITY_THUMBNAIL, ARTWORK_QUALITY_LOW } from "web/lib/media";
import { Users, Play, Loader2, ChevronLeft, ChevronRight, Send, X } from "lucide-react";
import Link from "next/link";
import { usePlayerStore } from "web/store/usePlayerStore";
import { EventDispatcher, USER_ONLINE, USER_OFFLINE, USER_LISTENING, USER_NOT_LISTENING, WS_CONNECTED } from "web/services/realtime";

interface FriendActivity {
  id: string;
  displayName: string;
  username: string;
  avatar?: string;
  isOnline?: boolean;
  currentActivity?: {
    song: {
      videoId: string;
      title: string;
      artist: string;
      thumbnail: string;
    };
    timestamp?: string;
  } | null;
}

interface FriendActivitySidebarProps {
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onActiveChange?: (active: boolean) => void;
}

export default function FriendActivitySidebar({
  isCollapsed,
  onToggleCollapse,
  onActiveChange,
}: FriendActivitySidebarProps) {
  const { token, user } = useAuthStore();
  const { playSong, currentSong } = usePlayerStore();
  const notify = useNotificationStore((s) => s.show);
  const [friends, setFriends] = useState<FriendActivity[]>([]);
  const [loading, setLoading] = useState(true);

  const [sharingTarget, setSharingTarget] = useState<FriendActivity | null>(null);
  const [shareMessage, setShareMessage] = useState("");
  const [includeSong, setIncludeSong] = useState(true);
  const [sendingShare, setSendingShare] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  const fetchActivity = useCallback(async () => {
    if (!user) return;
    try {
      const fResp = await authFetch(apiUrl("/social/circle"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const fJson = await fResp.json();
      if (fJson.success) {
        setFriends(fJson.data || []);
      }
    } catch {
      console.warn("Offline or failed to fetch circle activity.");
    } finally {
      setLoading(false);
    }
  }, [user, token]);

  useEffect(() => {
    if (!user) return;

    fetchActivity();

    const dispatch = EventDispatcher.getInstance();

    const unsubOnline = dispatch.on(USER_ONLINE, (data) => {
      setFriends((prev) =>
        prev.map((f) => (f.id === data.id ? { ...f, isOnline: true } : f)),
      );
    });

    const unsubOffline = dispatch.on(USER_OFFLINE, (data) => {
      setFriends((prev) =>
        prev.map((f) => (f.id === data.id ? { ...f, isOnline: false, currentActivity: null } : f)),
      );
    });

    const unsubListening = dispatch.on(USER_LISTENING, (data) => {
      setFriends((prev) =>
        prev.map((f) =>
          f.id === data.id
            ? {
                ...f,
                isOnline: true,
                currentActivity: data.song
                  ? { song: data.song, timestamp: data.timestamp }
                  : f.currentActivity,
              }
            : f,
        ),
      );
    });

    const unsubNotListening = dispatch.on(USER_NOT_LISTENING, (data) => {
      setFriends((prev) =>
        prev.map((f) => (f.id === data.id ? { ...f, currentActivity: null } : f)),
      );
    });

    const unsubConnected = dispatch.on(WS_CONNECTED, () => {
      fetchActivity();
    });

    return () => {
      unsubOnline();
      unsubOffline();
      unsubListening();
      unsubNotListening();
      unsubConnected();
    };
  }, [user, token, fetchActivity]);

  useEffect(() => {
    if (onActiveChange) {
      onActiveChange(!!user);
    }
  }, [user, onActiveChange]);

  const closeShareModal = () => {
    setSharingTarget(null);
    setShareMessage("");
    setIncludeSong(true);
    setSendingShare(false);
    setShareError(null);
  };

  const handleSendShare = async () => {
    if (!user || !sharingTarget) return;
    setSendingShare(true);
    setShareError(null);
    try {
      const response = await authFetch(apiUrl("/social/message"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          receiverId: sharingTarget.id,
          message: shareMessage.trim() || undefined,
          song: includeSong ? currentSong : undefined,
        }),
      });
      const json = await response.json();
      if (json.success) {
        const name = sharingTarget.displayName;
        closeShareModal();
        notify(`Sent to ${name}`, "success");
      } else {
        setShareError(json.error || "Failed to send message.");
      }
    } catch {
      setShareError("Unable to reach server.");
    } finally {
      setSendingShare(false);
    }
  };

  if (!user) return null;

  function renderShareModal() {
    if (!sharingTarget) return null;
    return (
      <div className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-black/75">
        <div className="w-full max-w-sm bg-background border border-border-strong p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="min-w-0">
              <span className="text-xs text-muted block">Send to</span>
              <h3 className="font-editorial text-lg text-text font-bold truncate leading-tight">
                {sharingTarget.displayName}
              </h3>
            </div>
            <button
              type="button"
              onClick={closeShareModal}
              className="p-1.5 hover:bg-surface-hover text-muted hover:text-text transition cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="circle-wave-note" className="block text-xs font-medium text-muted">
                Message (optional)
              </label>
              <textarea
                id="circle-wave-note"
                value={shareMessage}
                onChange={(e) => setShareMessage(e.target.value)}
                placeholder="Write a short note..."
                className="w-full bg-background border border-border focus:border-border-strong px-3 py-2 text-sm text-text focus:outline-none transition resize-none"
                rows={3}
              />
            </div>

            {currentSong ? (
              <div className="p-3 bg-surface border border-border space-y-2">
                <label className="flex items-center gap-2 text-xs text-text font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeSong}
                    onChange={(e) => setIncludeSong(e.target.checked)}
                    className="w-4 h-4 accent-primary cursor-pointer"
                  />
                  Attach current track
                </label>
                {includeSong && (
                  <div className="p-2 bg-background border border-border flex items-center gap-2.5 min-w-0">
                    <SongArtwork song={currentSong} className="w-8 h-8 flex-shrink-0" quality={ARTWORK_QUALITY_LOW} />
                    <div className="min-w-0 flex-1">
                      <span className="text-xs text-text font-semibold block truncate">{currentSong.title}</span>
                      <span className="text-[11px] text-muted block truncate">{currentSong.artist}</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted">No track is currently playing to attach.</p>
            )}
          </div>

          {shareError && (
            <div className="text-xs text-primary bg-surface border border-primary p-2.5">
              {shareError}
            </div>
          )}

          <div className="flex gap-2 justify-end border-t border-border pt-4">
            <button
              type="button"
              onClick={closeShareModal}
              className="px-4 py-2 border border-border text-text text-xs font-medium hover:bg-surface-hover transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={sendingShare}
              onClick={handleSendShare}
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-[var(--text-on-primary)] text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
            >
              {sendingShare ? "Sending..." : "Send"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (isCollapsed) {
    return (
      <>
        <aside className="w-14 border-l border-border bg-background hidden xl:flex flex-col h-screen fixed right-0 top-0 pb-[78px] z-20 items-center">
          <div className="w-full h-14 flex items-center justify-center border-b border-border flex-shrink-0">
            <button
              type="button"
              onClick={onToggleCollapse}
              className="p-2 hover:bg-surface-hover text-muted hover:text-text transition cursor-pointer"
              title="Expand Circle"
              aria-label="Expand Circle sidebar"
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.6} />
            </button>
          </div>
          <div className="w-full flex flex-col items-center gap-3 py-4 overflow-y-auto scrollbar-none">
            {friends.map((friend) => {
              const hasSong = !!friend.currentActivity?.song;
              const isOnline = friend.isOnline;
              return (
                <div key={friend.id} className="relative group cursor-pointer">
                  {friend.avatar ? (
                    <img
                      src={friend.avatar}
                      alt={friend.displayName}
                      loading="lazy"
                      decoding="async"
                      className={`w-8 h-8 object-cover border ${
                        hasSong ? "border-primary" : isOnline ? "border-text" : "border-border"
                      }`}
                    />
                  ) : (
                    <div
                      className={`w-8 h-8 bg-surface flex items-center justify-center border text-xs font-semibold uppercase text-text ${
                        hasSong ? "border-primary" : isOnline ? "border-text" : "border-border"
                      }`}
                    >
                      {(friend.displayName || friend.username || "U").slice(0, 1)}
                    </div>
                  )}
                  {(hasSong || isOnline) && (
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 w-2 h-2 border border-background ${
                        hasSong ? "bg-primary" : "bg-[var(--success)]"
                      }`}
                    />
                  )}

                  <div className="absolute right-11 top-1/2 -translate-y-1/2 bg-background border border-border-strong p-3 opacity-0 group-hover:opacity-100 group-hover:pointer-events-auto pointer-events-none transition whitespace-nowrap z-50 text-left min-w-[190px]">
                    <div className="flex items-start justify-between gap-3 border-b border-border pb-2 mb-2">
                      <div>
                        <div className="text-xs font-semibold text-text">{friend.displayName}</div>
                        <div className="text-[11px] font-mono text-muted">@{friend.username}</div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSharingTarget(friend);
                        }}
                        className="p-1 text-muted hover:text-primary border border-border cursor-pointer"
                        title="Send message or song"
                        aria-label={`Send message to ${friend.displayName}`}
                      >
                        <Send className="w-3 h-3" strokeWidth={1.6} />
                      </button>
                    </div>
                    {hasSong ? (
                      <div className="flex items-center gap-2">
                        <SongArtwork song={friend.currentActivity!.song} className="w-7 h-7" quality={ARTWORK_QUALITY_THUMBNAIL} />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-text truncate">{friend.currentActivity!.song.title}</div>
                          <div className="text-[11px] text-muted truncate">{friend.currentActivity!.song.artist}</div>
                        </div>
                      </div>
                    ) : isOnline ? (
                      <div className="text-xs text-[var(--success)] font-medium">Online</div>
                    ) : (
                      <div className="text-xs text-muted">Offline</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>

        {sharingTarget && renderShareModal()}
      </>
    );
  }

  return (
    <>
      <aside className="w-72 border-l border-border bg-background hidden xl:flex flex-col h-screen fixed right-0 top-0 pb-[78px] z-20 overflow-y-auto">
        <div className="flex items-center justify-between border-b border-border px-4 h-14 flex-shrink-0">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-muted" strokeWidth={1.6} />
            <h3 className="font-editorial text-sm font-semibold text-text">Circle</h3>
          </div>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="p-1.5 hover:bg-surface-hover text-muted hover:text-text transition cursor-pointer"
            title="Collapse Circle"
            aria-label="Collapse Circle sidebar"
          >
            <ChevronRight className="w-4 h-4" strokeWidth={1.6} />
          </button>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 px-4 py-6 text-xs text-muted">
            <Loader2 className="w-4 h-4 animate-spin text-primary" />
            <span>Loading activity...</span>
          </div>
        ) : friends.length === 0 ? (
          <div className="px-4 py-6 space-y-2">
            <p className="text-xs text-muted leading-relaxed">No friend activity yet.</p>
            <Link
              href="/circle"
              className="inline-block text-xs font-medium text-text underline underline-offset-4 hover:text-primary transition"
            >
              Open Circle
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {friends.map((friend) => {
              const hasSongActivity = !!friend.currentActivity?.song;
              return (
                <div key={friend.id} className="px-4 py-3 space-y-2.5 min-w-0 hover:bg-surface-hover transition">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {friend.avatar ? (
                        <img
                          src={friend.avatar}
                          alt={friend.displayName}
                          loading="lazy"
                          decoding="async"
                          className="w-7 h-7 object-cover flex-shrink-0 border border-border"
                        />
                      ) : (
                        <div className="w-7 h-7 bg-surface flex items-center justify-center flex-shrink-0 border border-border text-[11px] font-semibold uppercase text-text">
                          {(friend.displayName || friend.username || "U").slice(0, 1)}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <Link href={`/@${friend.username}`} className="text-xs font-semibold text-text truncate hover:underline block">
                          {friend.displayName}
                        </Link>
                        <span className="text-[11px] font-mono text-muted truncate block">@{friend.username}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => setSharingTarget(friend)}
                        className="p-1 text-muted hover:text-primary transition cursor-pointer"
                        title="Send message or song"
                        aria-label={`Send message to ${friend.displayName}`}
                      >
                        <Send className="w-3.5 h-3.5" strokeWidth={1.6} />
                      </button>
                      {(hasSongActivity || friend.isOnline) && (
                        <span
                          className={`w-1.5 h-1.5 flex-shrink-0 ${
                            hasSongActivity ? "bg-primary" : "bg-[var(--success)]"
                          }`}
                          aria-label={hasSongActivity ? "Listening" : "Online"}
                        />
                      )}
                    </div>
                  </div>

                  {hasSongActivity ? (
                    <div className="flex items-center gap-2.5 min-w-0">
                      <SongArtwork song={friend.currentActivity!.song} className="w-9 h-9 border border-border flex-shrink-0" quality={ARTWORK_QUALITY_LOW} />
                      <div className="min-w-0 flex-1">
                        <span className="text-xs text-text font-medium block truncate">
                          {friend.currentActivity!.song.title}
                        </span>
                        <span className="text-[11px] text-muted block truncate">
                          {friend.currentActivity!.song.artist}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => playSong(friend.currentActivity!.song as any, [friend.currentActivity!.song as any])}
                        className="w-7 h-7 bg-primary text-[var(--text-on-primary)] flex items-center justify-center flex-shrink-0 cursor-pointer hover:bg-primary-hover transition"
                        title="Play this track"
                        aria-label={`Play ${friend.currentActivity!.song.title}`}
                      >
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      </button>
                    </div>
                  ) : friend.isOnline ? (
                    <span className="text-[11px] text-[var(--success)] font-medium block">Online</span>
                  ) : (
                    <span className="text-[11px] text-muted block">Offline</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </aside>

      {sharingTarget && renderShareModal()}
    </>
  );
}
