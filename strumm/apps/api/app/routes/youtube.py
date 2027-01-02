"""YouTube Music / Piped proxy endpoints.

Moves all YouTube playlist/stream/search/related metadata resolution BEHIND the
FastAPI backend so the browser never calls public Piped instances directly
(which fail with CORS / 403 / 525 from arbitrary origins).

The browser talks to these endpoints via the same-origin `/proxy` rewrite, and
each response is shaped to match what the legacy browser-side Piped client
(``InvidiousProvider.ts`` / ``BrowserYouTubeMusicResolver.ts``) already parsed.
That keeps the frontend's existing mappers/pickers/pagination intact — only the
transport target changes, and no large media bytes are proxied (these are
metadata resolution endpoints only).

Provider chain (first provider that returns usable data wins):

    ytmusicapi (primary) -> Piped instances (keyless fallback) -> yt-dlp

The Piped instance set is read from ``PIPED_INSTANCES`` (see ``ytfallback.py``;
env-configurable, defaults to the maintained list). All metadata is cached by
the existing ytmusic / cache layers.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from app.services.piped import piped_fetch_json_async
from app.services.http_client import get_http_client
from app.services.security import sanitize_youtube_id
from app.services.cache import (
    cache_key,
    get_cached_search,
    cache_search,
    get_cached_artist,
    cache_artist,
    get_cached_album,
    cache_album,
    get_cached_stream,
    cache_stream,
)

logger = logging.getLogger("strumm-youtube-proxy")
router = APIRouter(prefix="/yt", tags=["youtube"])

# In-flight dedupe: concurrent identical requests share one upstream task.
_INFLIGHT: dict[str, asyncio.Future] = {}


async def _singleflight(key: str, fn):
    existing = _INFLIGHT.get(key)
    if existing is not None and not existing.done():
        return await asyncio.shield(existing)
    loop = asyncio.get_running_loop()
    fut: asyncio.Future = loop.create_future()
    _INFLIGHT[key] = fut
    try:
        result = await fn()
        fut.set_result(result)
        return result
    except Exception as exc:
        if not fut.done():
            fut.set_exception(exc)
        raise
    finally:
        if _INFLIGHT.get(key) is fut:
            _INFLIGHT.pop(key, None)


# ---------------------------------------------------------------------------
# Normalization helpers (provider responses -> Piped-compatible shapes)
# ---------------------------------------------------------------------------


def _piped_pick_thumb(thumbnails: Any, fallback_vid: Optional[str] = "") -> str:
    """Pick the largest thumbnail URL (mirrors yt-dlp/Piped conventions)."""
    url = ""
    if isinstance(thumbnails, list) and thumbnails:
        best = None
        for t in thumbnails:
            if not isinstance(t, dict):
                continue
            u = str(t.get("url") or "")
            if not u:
                continue
            size = int(t.get("width") or 0) * int(t.get("height") or 0)
            if best is None or size > best[0]:
                best = (size, u)
        url = best[1] if best else ""
    if not url and fallback_vid:
        url = f"https://img.youtube.com/vi/{fallback_vid}/hqdefault.jpg"
    return url


def _piped_artist(artists: Any) -> str:
    """Join a list of {'name': ...} (ytmusic) into a single uploader string."""
    if isinstance(artists, list):
        names = [
            str(a.get("name") or "").strip()
            for a in artists
            if isinstance(a, dict) and a.get("name")
        ]
        if names:
            return ", ".join(names)
    return "Unknown Artist"


# ---------------------------------------------------------------------------
# Search
# ---------------------------------------------------------------------------


async def _search_server(query: str, type_: str) -> dict:
    """Resolve a search server-side into a Piped ``items`` payload.

    Primary: ytmusicapi search. Fallback: ytfallback chain (YouTube Data API,
    then Piped, then yt-dlp). Anything unreachable/timeouts/5xx degrades to an
    empty search rather than erroring — the frontend treats an empty result as
    "no results" and moves on.
    """
    filter_map = {
        "song": "songs",
        "playlist": "playlists",
        "channel": "artists",
        "all": "",
        "videos": "songs",
    }
    items: list[dict] = []

    # 1. ytmusicapi (messages = playlists, filters = songs), index top hits.
    try:
        from app.services.ytmusic import search_ytmusic_safe

        if type_ in ("song", "videos", "all"):
            songs = await asyncio.to_thread(
                lambda: search_ytmusic_safe(query, filter="songs")
            )
            for s in songs or []:
                if not isinstance(s, dict):
                    continue
                vid = str(s.get("videoId") or "").strip()
                title = str(s.get("title") or "").strip()
                if not vid or not title:
                    continue
                items.append({
                    "url": f"/watch?v={vid}",
                    "type": "stream",
                    "title": title,
                    "thumbnail": _piped_pick_thumb(s.get("thumbnails"), vid),
                    "uploaderName": (f"{_piped_artist(s.get('artists'))} - Topic" if _piped_artist(s.get("artists")) not in ("", "Unknown Artist") else ""),
                    "artist": _piped_artist(s.get("artists")),
                    "artists": s.get("artists") or [],
                    "duration": int(s.get("duration") or 0),
                })

        if type_ in ("playlist", "all"):
            playlists = await asyncio.to_thread(
                lambda: search_ytmusic_safe(query, filter="playlists")
            )
            for p in playlists or []:
                if not isinstance(p, dict):
                    continue
                pid = str(p.get("browseId") or p.get("playlistId") or "").strip()
                title = str(p.get("title") or "").strip()
                if not pid or not title:
                    continue
                # Piped playlists key off the list=? value, not browseId.
                if pid.startswith("VL"):
                    pid = pid[2:]
                items.append({
                    "url": f"https://www.youtube.com/playlist?list={pid}",
                    "type": "playlist",
                    "name": title,
                    "thumbnail": _piped_pick_thumb(p.get("thumbnails")),
                    "uploaderName": (f"{_piped_artist(p.get('artists'))} - Topic" if _piped_artist(p.get("artists")) not in ("", "Unknown Artist") else ""),
                    "artist": _piped_artist(p.get("artists")),
                    "artists": p.get("artists") or [],
                    "videos": int(p.get("videoCount") or 0),
                })

        if type_ in ("channel", "all"):
            artists = await asyncio.to_thread(
                lambda: search_ytmusic_safe(query, filter="artists")
            )
            for a in artists or []:
                if not isinstance(a, dict):
                    continue
                cid = str(a.get("browseId") or "").strip()
                name = str(a.get("artist") or "").strip()
                if not cid or not name:
                    continue
                items.append({
                    "url": f"/channel/{cid}",
                    "type": "channel",
                    "name": name,
                    "thumbnail": _piped_pick_thumb(a.get("thumbnails")),
                    "subscribers": int(a.get("subscribers") or 0),
                })
    except Exception as exc:  # noqa: BLE001 — fall back below
        logger.warning(f"ytmusic search failed for q={query!r}: {exc!s:.120}")

    if items:
        return {"items": items, "nextpage": ""}

    # 1.5 Canonical iTunes metadata + playback matching (reliable on HF)
    unresolved_canonical: list[dict[str, Any]] = []
    if type_ in ("song", "videos", "all"):
        try:
            from app.services.music_resolver import search_music_with_playback
            resolved = await search_music_with_playback(query, limit=10, resolve_playback=True)
            for t in resolved or []:
                vid = str(t.get("videoId") or "").strip()
                title = str(t.get("title") or "").strip()
                if not title:
                    continue
                artist_name = str(t.get("artist") or "").strip()
                if vid:
                    items.append({
                        "url": f"/watch?v={vid}",
                        "type": "stream",
                        "title": title,
                        "thumbnail": t.get("artwork") or "",
                        "uploaderName": (f"{artist_name} - Topic" if artist_name else ""),
                        "artist": artist_name,
                        "artists": [{"name": a} for a in (t.get("artists") or []) if a],
                        "duration": int(t.get("duration") or 0),
                    })
                else:
                    unresolved_canonical.append(t)
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"canonical music resolver search failed for q={query!r}: {exc!s:.120}")

    if items:
        return {"items": items, "nextpage": ""}

    # 1.6 Salvage: iTunes metadata found but playback matching failed
    # (common when YTMusic is unreachable on HF and Piped/Data API are down).
    # Use a plain fallback text search per track to get a playable videoId.
    if unresolved_canonical:
        try:
            from app.services.ytfallback import search_fallback
            for t in unresolved_canonical[:3]:
                title = str(t.get("title") or "").strip()
                artist_name = str(t.get("artist") or (t.get("artists") or [None])[0] or "").strip()
                if not title:
                    continue
                q_track = f"{artist_name} {title}".strip()
                candidates = await asyncio.to_thread(search_fallback, q_track, limit=3)
                vid = ""
                for c in candidates or []:
                    vid = str((c or {}).get("videoId") or "").strip()
                    if vid:
                        break
                if not vid:
                    continue
                items.append({
                    "url": f"/watch?v={vid}",
                    "type": "stream",
                    "title": title,
                    "thumbnail": t.get("artwork") or ((candidates[0].get("thumbnails") or [{}])[0].get("url") if candidates else ""),
                    "uploaderName": (f"{artist_name} - Topic" if artist_name else ""),
                    "artist": artist_name,
                    "artists": [{"name": a} for a in (t.get("artists") or []) if a],
                    "duration": int(t.get("duration") or 0),
                })
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"canonical salvage search failed for q={query!r}: {exc!s:.120}")

    if items:
        return {"items": items, "nextpage": ""}

    # 2. Secondary chain (ytfallback): Data API -> Piped -> yt-dlp.
    try:
        from app.services.ytfallback import search_fallback

        fallback = await asyncio.to_thread(lambda: search_fallback(query, limit=10))
        for r in fallback or []:
            vid = str(r.get("videoId") or "").strip()
            title = str(r.get("title") or "").strip()
            if not vid or not title:
                continue
            artist_name = str(r.get("artist") or "").strip()
            items.append({
                "url": f"/watch?v={vid}",
                "type": "stream",
                "title": title,
                "thumbnail": _piped_pick_thumb(r.get("thumbnails"), vid),
                "uploaderName": (f"{artist_name} - Topic" if artist_name else str(r.get("uploaderName") or r.get("channelTitle") or "")),
                "artist": artist_name,
                "duration": int(r.get("duration_seconds") or 0),
            })
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"ytfallback search failed for q={query!r}: {exc!s:.120}")

    return {"items": items, "nextpage": ""}


@router.get("/search")
async def proxy_search(
    q: str = Query(..., max_length=500, description="Search query"),
    type: str = Query("all", description="song|playlist|channel|all"),
):
    """Search YouTube Music (Piped-compatible ``items`` payload)."""
    type_ = type if type in ("song", "playlist", "channel", "all", "videos") else "all"
    q_norm = " ".join(q.strip().lower().split())
    ck = cache_key("ytsearch", q_norm, type_)
    cached = get_cached_search(ck)
    if cached is not None:
        return {"success": True, "data": cached}

    async def _load():
        return await _search_server(q.strip(), type_)

    try:
        payload = await asyncio.wait_for(_singleflight(ck, _load), timeout=12.0)
    except asyncio.TimeoutError:
        logger.warning("yt search timed out for q=%r type=%s", q, type_)
        payload = {"items": [], "nextpage": ""}
        return {"success": True, "data": payload}

    # Cache even empty results briefly to avoid miss storms on bad upstreams.
    cache_search(ck, payload)
    return {"success": True, "data": payload}


# ---------------------------------------------------------------------------
# Playlist items
# ---------------------------------------------------------------------------


@router.get("/playlist/{playlist_id}")
async def proxy_playlist(playlist_id: str):
    """Return playlist tracks in Piped's ``relatedStreams`` shape.

    Primary: ytmusicapi ``get_playlist`` (full curated metadata). Fallback:
    server-side Piped ``/playlists/{id}``. Emits a single page with
    ``relatedStreams`` (map to the frontend's track mapper) and no ``nextpage``.
    """
    pid = playlist_id.strip()
    if not pid:
        return {"success": True, "data": {"name": "", "relatedStreams": [], "videos": 0, "nextpage": ""}}
    ck = cache_key("ytplaylist", pid)
    cached = get_cached_search(ck)
    if cached is not None:
        return {"success": True, "data": cached}

    # 1. ytmusicapi full playlist fetch.
    related: list[dict] = []
    try:
        from app.services.ytmusic import call_ytmusic_safe

        playlist = await asyncio.to_thread(
            lambda: call_ytmusic_safe("get_playlist", pid, limit=None)
        )
        if playlist and isinstance(playlist, dict):
            name = str(playlist.get("title") or "Playlist")
            for t in playlist.get("tracks") or []:
                if not isinstance(t, dict):
                    continue
                vid = str(t.get("videoId") or "").strip()
                title = str(t.get("title") or "").strip()
                if not vid or not title:
                    continue
                related.append({
                    "url": f"/watch?v={vid}",
                    "type": "stream",
                    "title": title,
                    "thumbnail": _piped_pick_thumb(t.get("thumbnails"), vid),
                    "uploaderName": (f"{_piped_artist(t.get('artists'))} - Topic" if _piped_artist(t.get("artists")) not in ("", "Unknown Artist") else ""),
                "artist": _piped_artist(t.get("artists")),
                "artists": t.get("artists") or [],
                    "artist": _piped_artist(t.get("artists")),
                    "artists": t.get("artists") or [],
                    "duration": int(t.get("duration_seconds") or 0),
                })
            if related:
                data = {"name": name, "relatedStreams": related, "videos": len(related), "nextpage": ""}
                cache_search(ck, data)
                return {"success": True, "data": data}
    except Exception as exc:  # noqa: BLE001 — fall back to Piped
        logger.warning(f"ytmusic get_playlist failed for {pid}: {exc!s:.120}")

    # 2. Server-side Piped fallback (healthy-instance rotation via piped.py).
    try:
        found = await piped_fetch_json_async(
            f"/playlists/{pid}",
            require_keys=("relatedStreams",),
        )
        if found:
            _base, payload = found
            related = []
            for v in payload.get("relatedStreams") or []:
                if not isinstance(v, dict):
                    continue
                vid = str(_extract_video_id(v.get("url") or "") or "").strip()
                if not vid:
                    continue
                related.append({
                    "url": f"/watch?v={vid}",
                    "type": "stream",
                    "title": str(v.get("title") or "").strip() or "Untitled",
                    "thumbnail": str(v.get("thumbnail") or ""),
                    "uploaderName": str(v.get("uploaderName") or "Unknown Artist"),
                    "duration": int(v.get("duration") or 0),
                })
            data = {
                "name": str(payload.get("name") or "Playlist"),
                "relatedStreams": related,
                "videos": len(related),
                "nextpage": "",
            }
            cache_search(ck, data)
            return {"success": True, "data": data}
        logger.debug(f"Piped playlist fallback failed for {pid}")
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"Piped playlist {pid} failed: {exc!s:.120}")

    data = {"name": "Playlist", "relatedStreams": [], "videos": 0, "nextpage": ""}
    cache_search(ck, data)
    return {"success": True, "data": data}


# ---------------------------------------------------------------------------
# Streams metadata (direct audio + related)
# ---------------------------------------------------------------------------


def _extract_video_id(url: str) -> Optional[str]:
    if "?v=" in url:
        return url.split("?v=", 1)[1].split("&", 1)[0]
    return None


# Overall budget for /yt/streams. The browser's ``proxyGet`` aborts at 12s, so
# this endpoint MUST resolve well under that even on a cold cache. The provider
# lookups run concurrently (not stacked) inside this deadline; on expiry we
# return whatever resolved so the audio/related pickers still get usable data
# instead of the browser timing out to a null.
STREAMS_BUDGET = 8.0


async def _resolve_watch_related(vid: str) -> list[dict]:
    """Related / radio tracks from the YTMusic watch playlist (primary)."""
    related: list[dict] = []
    try:
        from app.services.ytmusic import call_ytmusic_safe

        watch = await asyncio.to_thread(
            lambda: call_ytmusic_safe("get_watch_playlist", videoId=vid, limit=15)
        )
        for t in (watch or {}).get("tracks") or []:
            if not isinstance(t, dict):
                continue
            rvid = str(t.get("videoId") or "").strip()
            title = str(t.get("title") or "").strip()
            if not rvid or not title:
                continue
            related.append({
                "url": f"/watch?v={rvid}",
                "type": "stream",
                "title": title,
                "thumbnail": _piped_pick_thumb(t.get("thumbnail") or t.get("thumbnails"), rvid),
                "uploaderName": _piped_artist(t.get("artists")),
                "duration": int(t.get("length") or 0),
            })
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"ytmusic watch playlist failed for {vid}: {exc!s:.120}")
    return related


async def _resolve_piped_streams(vid: str) -> tuple[list[dict], list[dict], dict, str]:
    """Piped ``/streams/{vid}`` fallback: audio, video, metadata, winning base.

    Instance selection is delegated to the shared provider (``piped.py``): the
    healthy instance set is raced (up to two concurrently), a known-bad
    instance (403/429/5xx/526/timeout) is skipped into cooldown, and the
    most-recently-successful instance is preferred. Returns empty lists and
    ``""`` base when every attempt fails.
    """
    audio: list[dict] = []
    video: list[dict] = []
    meta: dict[str, Any] = {}
    base_used = ""
    try:
        found = await piped_fetch_json_async(
            f"/streams/{vid}",
            require_keys=("audioStreams", "videoStreams"),
        )
        if not found:
            return audio, video, meta, base_used
        base_used, p = found
        meta = p
        for s in p.get("audioStreams") or []:
            if s and isinstance(s, dict) and s.get("url"):
                audio.append({
                    "url": s["url"],
                    "mimeType": str(s.get("mimeType") or "audio/mp4"),
                    "bitrate": int(s.get("bitrate") or 0),
                })
        for s in p.get("videoStreams") or []:
            if s and isinstance(s, dict) and s.get("url"):
                video.append({
                    "url": s["url"],
                    "mimeType": str(s.get("mimeType") or "video/mp4"),
                    "bitrate": int(s.get("bitrate") or 0),
                    "videoOnly": bool(s.get("videoOnly")),
                })
    except Exception as exc:  # noqa: BLE001
        logger.debug(f"Piped streams {vid} failed: {exc!s:.120}")
    return audio, video, meta, base_used


def _piped_related_items(payload: dict) -> list[dict]:
    """Map a Piped ``/streams`` payload's ``relatedStreams`` to our shape."""
    out: list[dict] = []
    for r in payload.get("relatedStreams") or []:
        if not isinstance(r, dict):
            continue
        rvid = str(_extract_video_id(r.get("url") or "") or "").strip()
        if not rvid:
            continue
        out.append({
            "url": f"/watch?v={rvid}",
            "type": "stream",
            "title": str(r.get("title") or "Untitled"),
            "thumbnail": str(r.get("thumbnail") or ""),
            "uploaderName": str(r.get("uploaderName") or "Unknown Artist"),
            "duration": int(r.get("duration") or 0),
        })
    return out


def _stream_status(payload: dict) -> str:
    """Classify how usable a resolved ``/yt/streams`` payload is.

    * ``playable`` — at least one audio/video stream URL the player can use
    * ``metadata_only`` — title/related present but no direct stream URL (the
      UI can still render the song; playback falls back to the iframe)
    * ``unavailable`` — nothing resolved at all
    """
    if payload.get("audioStreams") or payload.get("videoStreams"):
        return "playable"
    if payload.get("title") or payload.get("relatedStreams"):
        return "metadata_only"
    return "unavailable"


@router.get("/streams/{video_id}")
async def proxy_streams(video_id: str):
    """Return song metadata + related tracks in Piped's ``/streams/{id}`` shape.

    The frontend's audio picker and related-track mapper consume this. We never
    proxy media bytes — this is metadata plus a resolved direct-audio URL.

    Latency: the watch-playlist (related) and direct-audio lookups run
    CONCURRENTLY with the Piped fallback, and the whole route is bounded by
    ``STREAMS_BUDGET`` (8s) so it stays well under the browser's 12s client
    timeout. Provider attempts are rotated/cooldowned by ``piped.py``.

    Response contract:
      * ``success: true`` + ``streamStatus: "playable"`` — has a stream URL
      * ``success: true`` + ``streamStatus: "metadata_only"`` — no stream URL,
        but usable metadata (iframe playback / related tracks)
      * ``success: false`` + ``streamStatus: "unavailable"`` — every provider
        failed or the budget ran out with nothing usable. The frontend treats
        this as a failure and falls back instead of attempting invalid data.

    Successful (playable/metadata) payloads are cached for a conservative TTL;
    signed stream URLs expire in ~6h, so 30 minutes is safely inside that.
    """
    vid = sanitize_youtube_id(video_id)

    from app.services.cache import get_cached_stream, cache_stream
    cache_key_str = f"ytstreams:{vid}"
    cached = get_cached_stream(cache_key_str)
    if cached and isinstance(cached, dict):
        cached["streamStatus"] = _stream_status(cached)
        return {"success": True, "data": cached}

    payload: dict[str, Any] = {
        "title": "",
        "uploader": "",
        "thumbnailUrl": f"https://img.youtube.com/vi/{vid}/hqdefault.jpg",
        "duration": 0,
        "audioStreams": [],
        "videoStreams": [],
        "relatedStreams": [],
    }

    # Compact per-provider outcome for the single end-of-request log line.
    outcomes: dict[str, str] = {"ytmusic": "skipped", "direct": "skipped", "piped": "skipped"}

    from app.routes.stream import get_direct_audio

    async def _task_direct() -> Optional[dict]:
        try:
            return await get_direct_audio(vid)
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"direct audio failed for {vid}: {exc!s:.120}")
            return None

    related: list[dict] = []
    direct: Optional[dict] = None
    piped_payload: dict = {}
    piped_base = ""

    async def _task_piped() -> dict:
        nonlocal piped_base
        try:
            audio, video, meta, base = await _resolve_piped_streams(vid)
            if meta:
                piped_base = base
                return {"audio": audio, "video": video, "meta": meta}
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"Piped streams fallback failed for {vid}: {exc!s:.120}")
        return {}

    async def _task_related() -> list[dict]:
        try:
            return await _resolve_watch_related(vid)
        except Exception as exc:  # noqa: BLE001
            logger.debug(f"ytmusic watch playlist failed for {vid}: {exc!s:.120}")
            return []

    # Concurrent + deadline-bounded resolve. From the HF host YouTube blocks
    # ytmusicapi and yt-dlp outright (they burn the whole budget timing out),
    # while a Piped instance often answers fast — so we run the Piped fallback
    # AT THE SAME TIME as the heavy providers and prefer whichever resolves
    # first, guaranteeing the browser never waits for blocked providers that
    # would push it past its 12s client timeout.
    async def _run():
        nonlocal related, direct, piped_payload
        related, direct, piped = await asyncio.gather(
            _task_related(),
            _task_direct(),
            _task_piped(),
        )
        piped_payload = piped.get("meta") or {}
        if not direct and piped.get("audio"):
            payload["audioStreams"] = piped["audio"]
        if not direct and piped.get("video"):
            payload["videoStreams"] = piped["video"]

    budget_exceeded = False
    try:
        await asyncio.wait_for(_run(), timeout=STREAMS_BUDGET)
    except asyncio.TimeoutError:
        budget_exceeded = True

    from app.services.piped import health
    import app.services.ytmusic as ytm

    if not related:
        outcomes["ytmusic"] = "unreachable" if ytm._manager._reachability_cached is False else "failed"
    else:
        outcomes["ytmusic"] = "ok"

    if direct and direct.get("audioUrl"):
        outcomes["direct"] = "ok"
    else:
        outcomes["direct"] = "unavailable"

    if piped_payload:
        host = piped_base.split("//", 1)[-1].split("/", 1)[0] if piped_base else ""
        outcomes["piped"] = f"ok({host})" if (piped_payload.get("audioStreams") or piped_payload.get("videoStreams")) else "metadata-only"
    else:
        failed_count = sum(1 for s in health.snapshot().values() if s.get("failures", 0) > 0)
        outcomes["piped"] = f"{failed_count} instances failed" if failed_count else "failed"

    if budget_exceeded:
        outcomes["budget"] = "exceeded"

    if direct and direct.get("audioUrl"):
        payload["videoStreams"].append({
            "url": direct["audioUrl"],
            "mimeType": direct.get("mimeType") or "audio/mp4",
            "bitrate": 0,
            "videoOnly": False,
        })
        payload["audioStreams"].append({
            "url": direct["audioUrl"],
            "mimeType": direct.get("mimeType") or "audio/mp4",
            "bitrate": 0,
        })
        payload["title"] = str(direct.get("title") or "")
        payload["duration"] = int(direct.get("duration") or 0)

    # Merge related (watch playlist wins; else Piped relatedStreams).
    if related:
        payload["relatedStreams"] = related
    elif piped_payload:
        payload["relatedStreams"] = _piped_related_items(piped_payload)

    # Metadata niceties from Piped if the direct descriptor didn't carry them.
    if piped_payload:
        payload["title"] = payload["title"] or str(piped_payload.get("title") or "")
        payload["uploader"] = payload["uploader"] or str(piped_payload.get("uploader") or "")
        payload["duration"] = payload["duration"] or int(piped_payload.get("duration") or 0)
        if piped_payload.get("thumbnailUrl"):
            payload["thumbnailUrl"] = str(piped_payload["thumbnailUrl"])

    status = _stream_status(payload)
    payload["streamStatus"] = status

    if status != "unavailable":
        # Cache usable resolutions (conservative TTL — stream URLs expire ~6h).
        cache_stream(cache_key_str, payload)
        logger.info(
            f"/yt/streams {vid}: status={status} "
            f"(ytmusic={outcomes['ytmusic']}, direct={outcomes['direct']}, "
            f"piped={outcomes['piped']})"
        )
        return {"success": True, "data": payload}

    # Nothing usable resolved (all providers failed or budget exhausted with
    # no stream/metadata). Log at ERROR only here (complete provider chain failed).
    summary = (
        f"stream resolution failed for {vid}: "
        f"ytmusic={outcomes['ytmusic']}, direct={outcomes['direct']}, "
        f"piped={outcomes['piped']}"
    )
    if "budget" in outcomes:
        summary += f", budget={outcomes['budget']}"
    logger.error(summary)
    return {
        "success": False,
        "error": "Stream providers could not resolve this track right now.",
        "data": payload,
    }


# ---------------------------------------------------------------------------
# Related / radio tracks
# ---------------------------------------------------------------------------


@router.get("/related/{video_id}")
async def proxy_related(
    video_id: str,
    exclude: str = Query("", description="Comma-separated videoIds to exclude"),
):
    """Return related/radio tracks for a seed videoId.

    Primary: ytmusicapi ``get_watch_playlist``. Fallback: server-side Piped
    ``/streams/{id}`` relatedStreams. This is the backend replacement for the
    browser's ``resolveRelatedOnBrowser``.
    """
    vid = sanitize_youtube_id(video_id)
    excluded = set([x for x in (exclude or "").split(",") if x])
    songs: list[dict] = []
    seen: set[str] = set()

    try:
        from app.services.ytmusic import call_ytmusic_safe

        watch = await asyncio.to_thread(
            lambda: call_ytmusic_safe("get_watch_playlist", videoId=vid, limit=20)
        )
        for t in (watch or {}).get("tracks") or []:
            if not isinstance(t, dict):
                continue
            rvid = str(t.get("videoId") or "").strip()
            title = str(t.get("title") or "").strip()
            if not rvid or rvid == vid or rvid in excluded or rvid in seen or not title:
                continue
            seen.add(rvid)
            songs.append({
                "videoId": rvid,
                "title": title,
                "artist": _piped_artist(t.get("artists")),
                "thumbnail": _piped_pick_thumb(t.get("thumbnail") or t.get("thumbnails"), rvid),
                "duration": int(t.get("length") or 0),
            })
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"ytmusic related failed for {vid}: {exc!s:.120}")

    if not songs:
        # Fallback: Piped relatedStreams (healthy-instance rotation).
        try:
            found = await piped_fetch_json_async(
                f"/streams/{vid}",
                require_keys=("relatedStreams", "audioStreams", "videoStreams"),
            )
            if found:
                _base, payload = found
                for r in (payload.get("relatedStreams") or []):
                    if not isinstance(r, dict):
                        continue
                    rvid = str(_extract_video_id(r.get("url") or "") or "").strip()
                    title = str(r.get("title") or "").strip()
                    if not rvid or rvid == vid or rvid in excluded or rvid in seen or not title:
                        continue
                    if r.get("type") and r["type"] != "stream":
                        continue
                    seen.add(rvid)
                    songs.append({
                        "videoId": rvid,
                        "title": title,
                        "artist": str(r.get("uploaderName") or "Unknown Artist"),
                        "thumbnail": str(r.get("thumbnail") or ""),
                        "duration": int(r.get("duration") or 0),
                    })
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"Piped related failed for {vid}: {exc!s:.120}")

    return {"success": True, "data": {"songs": songs}}


# ---------------------------------------------------------------------------
# YouTube extraction path diagnostics (Innertube vs watch-page HTML)
# ---------------------------------------------------------------------------


@router.get("/extractor-check/{video_id}")
async def proxy_extractor_check(video_id: str):
    """Compare YouTube Innertube and watch-page access without resolving media URLs."""
    import time
    from fastapi import HTTPException
    from app.services.security import sanitize_youtube_id_strict

    try:
        vid = sanitize_youtube_id_strict(video_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="A valid YouTube video ID is required.") from exc

    async def run_stage(name: str, fn, *args, **kwargs):
        started = time.monotonic()
        try:
            result = await asyncio.wait_for(asyncio.to_thread(fn, *args, **kwargs), timeout=9)
            return {"status": "ok", "seconds": round(time.monotonic() - started, 2), "result": result}
        except asyncio.TimeoutError:
            return {"status": "timeout", "seconds": round(time.monotonic() - started, 2)}
        except Exception as exc:  # noqa: BLE001
            return {
                "status": "error",
                "seconds": round(time.monotonic() - started, 2),
                "errorType": type(exc).__name__,
                "error": str(exc)[:180],
            }

    from aytube.innertube import fetch_player_response, CLIENT_PROFILES
    from aytube.utils import fetch_page, get_player_response

    innertube = {}
    for profile_name in ("ANDROID_VR", "WEB", "IOS"):
        stage = await run_stage(
            "innertube",
            fetch_player_response,
            vid,
            timeout=7,
            client=CLIENT_PROFILES[profile_name],
        )
        payload = stage.pop("result", None)
        if payload is not None:
            streaming = payload.get("streamingData") or {}
            formats = (streaming.get("formats") or []) + (streaming.get("adaptiveFormats") or [])
            playability = payload.get("playabilityStatus") or {}
            stage.update({
                "client": profile_name,
                "formatCount": len(formats),
                "directUrlCount": sum(1 for item in formats if item.get("url")),
                "playabilityStatus": playability.get("status"),
                "playabilityReason": str(playability.get("reason") or "")[:140],
            })
        else:
            stage["client"] = profile_name
        innertube[profile_name] = stage
        if stage.get("directUrlCount", 0):
            break

    html_stage = await run_stage("watch_page", fetch_page, vid, timeout=7)
    html_content = html_stage.pop("result", None)
    if isinstance(html_content, str):
        html_stage["htmlBytes"] = len(html_content.encode("utf-8"))
        parsed = await run_stage("player_response_parse", get_player_response, html_content)
        player = parsed.pop("result", None)
        if isinstance(player, dict):
            streaming = player.get("streamingData") or {}
            formats = (streaming.get("formats") or []) + (streaming.get("adaptiveFormats") or [])
            html_stage["playerResponse"] = {
                "status": parsed.get("status"),
                "formatCount": len(formats),
                "directUrlCount": sum(1 for item in formats if item.get("url")),
                "playabilityStatus": (player.get("playabilityStatus") or {}).get("status"),
            }
        else:
            html_stage["playerResponse"] = parsed

    return {"success": True, "videoId": vid, "innertube": innertube, "watchPageHtml": html_stage}


# ---------------------------------------------------------------------------
# AyTube isolated audio resolver (provider evaluation endpoint)
# ---------------------------------------------------------------------------


@router.get("/aytube/{video_id}")
async def proxy_aytube_audio(video_id: str):
    """Resolve a YouTube video's direct audio URL using AyTube only.

    This deliberately stays separate from ``/streams`` so AyTube can be
    evaluated against the existing yt-dlp/Piped provider chain without
    changing playback behavior. The returned CDN URL is temporary.
    """
    from fastapi import HTTPException
    from app.services.security import sanitize_youtube_id_strict

    try:
        vid = sanitize_youtube_id_strict(video_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="A valid YouTube video ID is required.") from exc

    try:
        from aytube import get_stream_url
    except ImportError as exc:
        logger.error("AyTube is not installed in this backend environment")
        raise HTTPException(status_code=503, detail="AyTube provider is not installed.") from exc

    try:
        result = await asyncio.wait_for(
            asyncio.to_thread(
                get_stream_url,
                f"https://www.youtube.com/watch?v={vid}",
                audio_only=True,
                quality="high",
                verify=False,
                timeout=12,
                method="innertube",
            ),
            timeout=30,
        )
    except asyncio.TimeoutError as exc:
        raise HTTPException(status_code=504, detail="AyTube audio resolution timed out.") from exc
    except Exception as exc:  # noqa: BLE001
        logger.warning("AyTube failed to resolve %s (%s): %s", vid, type(exc).__name__, str(exc)[:180])
        raise HTTPException(status_code=502, detail="AyTube could not resolve an audio stream.") from exc

    stream_url = str(getattr(result, "url", "") or "")
    if not stream_url.startswith("https://"):
        raise HTTPException(status_code=502, detail="AyTube returned an invalid audio stream URL.")

    return {
        "success": True,
        "provider": "aytube",
        "videoId": vid,
        "data": {
            "url": stream_url,
            "title": str(getattr(result, "title", "") or ""),
            "quality": str(getattr(result, "quality", "") or ""),
            "container": str(getattr(result, "container", "") or ""),
            "audioCodec": str(getattr(result, "audio_codec", "") or ""),
            "mimeType": str(getattr(result, "mime_type", "") or ""),
            "size": int(getattr(result, "size", 0) or 0),
            "itag": str(getattr(result, "itag", "") or ""),
        },
    }


# ---------------------------------------------------------------------------
# Canonical metadata + playback resolution (iTunes metadata, YouTube playback)
# ---------------------------------------------------------------------------

@router.get("/music-search")
async def music_search(
    q: str = Query(..., min_length=1, max_length=200),
    limit: int = Query(8, ge=1, le=20),
    resolve_playback: bool = Query(True),
    storefront: str = Query("IN", min_length=2, max_length=5),
):
    """Search canonical song metadata (iTunes) and optionally resolve playback.

    This endpoint separates canonical metadata from YouTube playback. Playback
    videoIds are only attached when a candidate passes confidence matching.
    """
    query = q.strip()
    if not query:
        return {"success": True, "data": {"items": [], "source": "itunes"}}

    try:
        from app.services.music_resolver import search_music_with_playback
        results = await asyncio.wait_for(
            search_music_with_playback(
                query,
                limit=limit,
                resolve_playback=resolve_playback,
                storefront=storefront.upper(),
            ),
            timeout=12.0,
        )
    except asyncio.TimeoutError:
        logger.warning("music-search timed out for %r", query)
        return {"success": True, "data": {"items": [], "nextpage": "", "source": "itunes"}}
    except Exception as e:
        logger.warning("music-search failed for %r: %s", query, e)
        return JSONResponse(
            status_code=503,
            content={"success": False, "error": "Metadata resolution unavailable", "data": {"items": []}},
        )

    items = []
    for t in results:
        artists = t.get("artists") or ([t.get("artist")] if t.get("artist") else [])
        artist_name = ", ".join([a for a in artists if a]) or "Unknown Artist"
        items.append({
            # Backward-compatible fields for existing clients.
            "type": "song",
            "videoId": t.get("videoId"),  # only when confidently matched
            "title": t.get("title") or "Untitled",
            "artist": artist_name,
            "artists": [{"name": a} for a in artists] if artists else [],
            "album": t.get("album"),
            "duration": int(t.get("duration") or 0),
            "thumbnail": t.get("artwork") or "",
            "thumbnails": [{"url": t.get("artwork")}] if t.get("artwork") else [],
            # Canonical metadata
            "canonical": {
                "title": t.get("title") or "",
                "artists": artists,
                "album": t.get("album"),
                "duration": int(t.get("duration") or 0),
                "artwork": t.get("artwork"),
                "metadataSource": t.get("metadataSource"),
                "metadataId": t.get("metadataId"),
                "metadataConfidence": t.get("metadataConfidence", 0.0),
            },
            # Playback metadata (separate)
            "playback": t.get("playback") or {
                "videoId": t.get("videoId"),
                "status": t.get("playbackStatus"),
                "playbackConfidence": t.get("playbackConfidence", 0.0),
            },
            "playbackStatus": t.get("playbackStatus"),
            "playbackConfidence": t.get("playbackConfidence", 0.0),
        })

    # Salvage unresolved playback IDs so search still returns playable results
    # when YTMusic is flaky/unreachable and strict matching couldn't confirm.
    if resolve_playback:
        unresolved = [it for it in items if not str(it.get("videoId") or "").strip()]
        if unresolved:
            try:
                from app.services.ytfallback import search_fallback
                for it in unresolved[:3]:
                    artist = str(it.get("artist") or "").strip()
                    title = str(it.get("title") or "").strip()
                    if not title:
                        continue
                    q_track = f"{artist} {title}".strip()
                    candidates = await asyncio.to_thread(search_fallback, q_track, limit=3)
                    vid = ""
                    picked = None
                    for c in candidates or []:
                        vid = str((c or {}).get("videoId") or "").strip()
                        if vid:
                            picked = c
                            break
                    if not vid:
                        continue
                    it["videoId"] = vid
                    it["playbackStatus"] = "fallback_search"
                    it["playbackConfidence"] = 0.5
                    it["playback"] = {
                        "videoId": vid,
                        "videoTitle": (picked or {}).get("title"),
                        "channelTitle": (picked or {}).get("uploaderName") or (picked or {}).get("channelTitle"),
                        "playbackSource": "fallback_search",
                        "playbackConfidence": 0.5,
                        "status": "fallback_search",
                        "match": None,
                    }
            except Exception as exc:  # noqa: BLE001
                logger.warning("music-search salvage failed for %r: %s", query, exc)

    return {"success": True, "data": {"items": items, "nextpage": "", "source": "itunes"}}


@router.get("/resolve-playback")
async def resolve_playback(
    title: str = Query(..., min_length=1, max_length=300),
    artist: str = Query("", max_length=300),
    duration: int = Query(0, ge=0, le=36000),
    album: str = Query("", max_length=300),
):
    """Resolve a YouTube playback videoId for canonical song metadata.

    Returns an unresolved result when no candidate passes confidence checks.
    Never fabricates a videoId.
    """
    canonical = {
        "title": title.strip(),
        "artist": artist.strip(),
        "artists": [artist.strip()] if artist.strip() else [],
        "album": album.strip() or None,
        "duration": duration,
    }
    try:
        from app.services.music_resolver import resolve_playback_for_canonical
        result = await resolve_playback_for_canonical(canonical)
    except Exception as e:
        logger.warning("resolve-playback failed for %r/%r: %s", title, artist, e)
        return JSONResponse(status_code=503, content={"success": False, "error": "Playback resolution unavailable"})

    return {"success": True, "data": {"canonical": canonical, "playback": result}}
