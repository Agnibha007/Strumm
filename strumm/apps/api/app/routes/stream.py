"""Stream resolution endpoints.

Primary playback is server-agnostic: the frontend uses YouTube's iframe API for
instant, zero-processing playback. The native Android app uses on-device
NewPipeExtractor for background audio. This server-side `/play/{id}` endpoint
serves as a fallback for web clients, using public Piped instances to extract
audio URLs server-side (no yt-dlp, no cookies). `/audio-proxy` streams that
URL through the backend as a CORS/network fallback.
"""

import logging
import os
from typing import Optional

from fastapi import APIRouter, HTTPException, Path, Query, BackgroundTasks, Request
from fastapi.responses import StreamingResponse
import asyncio

from app.database import mongodb as db
from app.services.security import sanitize_youtube_id

logger = logging.getLogger("strumm-stream")
router = APIRouter(tags=["stream"])


async def get_song_metadata(video_id: str) -> Optional[dict]:
    """Fetch song metadata from local cache (DB or in-memory), never YouTube."""
    # 0. Check in-memory TTL cache first
    from app.services.cache import get_cached_stream, cache_stream
    cache_key_str = f"stream:{video_id}"
    cached = get_cached_stream(cache_key_str)
    if cached:
        return cached

    # 1. Check local database cache first
    database = db.get_db()
    song_doc = await database[db.PLAYLISTS].find_one(
        {"songs.videoId": video_id},
        {"songs.$": 1}
    )
    if song_doc and "songs" in song_doc and len(song_doc["songs"]) > 0:
        res = song_doc["songs"][0]
        cache_stream(cache_key_str, res)
        return res

    liked_doc = await database[db.LIKED_SONGS].find_one({"song.videoId": video_id})
    if liked_doc:
        res = liked_doc["song"]
        cache_stream(cache_key_str, res)
        return res

    hist_doc = await database[db.PLAYBACK_HISTORIES].find_one({"song.videoId": video_id})
    if hist_doc:
        res = hist_doc["song"]
        cache_stream(cache_key_str, res)
        return res

    # 2. Fallback with basic info (no server->YouTube egress; the client can
    #    resolve richer metadata directly via Piped in the browser).
    res = {
        "videoId": video_id,
        "title": f"YouTube Track ({video_id})",
        "artist": "Various Artists",
        "thumbnail": f"https://img.youtube.com/vi/{video_id}/hqdefault.jpg",
        "duration": 200,
        "metadata": {},
    }
    cache_stream(cache_key_str, res)
    return res


@router.get("/resolve/{id}")
async def resolve_track(
    background_tasks: BackgroundTasks,
    id: str = Path(..., description="The YouTube videoId to resolve"),
):
    """Return song metadata. Frontend handles actual playback via YouTube iframe."""
    try:
        video_id = sanitize_youtube_id(id)
        song_data = await get_song_metadata(video_id)

        return {
            "success": True,
            "data": {
                "videoId": song_data.get("videoId"),
                "title": song_data.get("title"),
                "artist": song_data.get("artist"),
                "thumbnail": song_data.get("thumbnail"),
                "duration": song_data.get("duration"),
                "metadata": song_data.get("metadata", {}),
                # Frontend uses this URL directly in YouTube iframe for playback
                "streamUrl": f"https://www.youtube.com/watch?v={video_id}",
            },
        }
    except Exception as e:
        logger.error(f"Error resolving track {id}: {str(e)}")
        return {
            "success": False,
            "error": "An internal error occurred.",
        }


# ---------------------------------------------------------------------------
# Direct audio — background / lock-screen playback
# ---------------------------------------------------------------------------
# The native Android app uses on-device NewPipeExtractor for background audio.
# This server-side endpoint serves as a fallback for web clients, using public
# Piped instances to extract audio URLs server-side (no yt-dlp, no cookies).
# Extracted URLs are signed for ~6h, so the 2h TTL cache stays safely under
# the expiry.

AUDIO_FORMAT_ORDER = {"m4a": 3, "mp4": 2, "webm": 2, "opus": 1, "ogg": 1}


def _audio_mime(ext: str) -> str:
    if ext in ("m4a", "mp4"):
        return "audio/mp4"
    if ext in ("webm", "opus"):
        return "audio/webm"
    if ext in ("ogg", "mp3", "aac"):
        return f"audio/{ext}"
    return "audio/mp4"


# ---------------------------------------------------------------------------
# Piped audio extraction — server-side fallback for web clients
# ---------------------------------------------------------------------------
# Public Piped instances perform the YouTube fetch server-side, so their
# ``/streams/{id}`` endpoint yields playable audio URLs. This is the primary
# server-side extraction method since yt-dlp is bot-blocked on cloud IPs.


def _run_piped_extract(video_id: str) -> Optional[dict]:
    """Return a Piped audio descriptor for ``video_id``, or ``None`` on failure.

    Instance selection is delegated to the shared provider (``piped.py``):
    healthy instances first, cooldown for 403/429/5xx/526/timeouts, and the
    most-recently-successful instance preferred, so repeated playback does not
    hammer a known-bad instance.
    """
    from app.services.piped import piped_fetch_json_sync, PIPED_TIMEOUT

    found = piped_fetch_json_sync(
        f"/streams/{video_id}",
        params={"itag": "140"},
        timeout=PIPED_TIMEOUT,
        require_keys=("audioStreams", "videoStreams"),
    )
    if not found:
        return None
    _base, payload = found

    def _ext_from_mime(mime: str) -> str:
        ext = (mime or "").split("/")[-1].split(";")[0].lower()
        if ext == "m4a":
            return "m4a"
        if ext in ("mp4", "webm", "ogg", "opus", "aac", "mpeg"):
            return ext
        return "mp4"  # unknown sub-type — treat as MP4 container

    # 1. Prefer a dedicated audio-only stream.
    best_audio = None
    for s in payload.get("audioStreams") or []:
        if not isinstance(s, dict):
            continue
        u = (s.get("url") or "").strip()
        if not u:
            continue
        ext = _ext_from_mime(s.get("mimeType") or "")
        score = float(s.get("bitrate") or 0) + 100000.0
        if best_audio is None or score > best_audio[0]:
            best_audio = (score, u, ext)

    # 2. Otherwise use a combined stream (e.g. itag 18) — an ``<audio>``
    #    element plays just the audio track of an MP4, so this still works.
    #    The Odysee-mirrored ``player.odycdn.com`` LBRY streams 401 for
    #    browser/<audio> clients, so only the instance-proxied playback
    #    URLs (e.g. ``proxy.<instance>/videoplayback``) are usable.
    best_combined = None
    for s in payload.get("videoStreams") or []:
        if not isinstance(s, dict):
            continue
        if s.get("videoOnly"):
            continue  # no audio track — useless for playback
        u = (s.get("url") or "").strip()
        if not u:
            continue
        if "player.odycdn.com" in u:
            continue  # Odysee LBRY mirror returns 401 — not playable
        mime = (s.get("mimeType") or "").lower()
        # Prefer MP4 (widely playable); HLS needs the instance's aux stream
        # and libav params, so skip pure HLS manifests (handled elsewhere).
        if mime not in ("video/mp4", "audio/mp4", ""):
            continue
        ext = _ext_from_mime(s.get("mimeType") or "")
        # heuristically favor low-quality combined streams (audio-first use)
        score = 0.0
        if "/videoplayback" in u:
            score += 1000.0
        score += float(s.get("bitrate") or 0)
        if best_combined is None or score > best_combined[0]:
            best_combined = (score, u, ext)

    chosen = best_audio or best_combined
    if chosen:
        return {
            "videoId": video_id,
            "audioUrl": chosen[1],
            "mimeType": _audio_mime(chosen[2]),
            "title": payload.get("title") or "",
            "duration": payload.get("duration"),
        }
    return None


async def get_direct_audio(video_id: str) -> Optional[dict]:
    """Return a cached direct-audio descriptor, extracting via Piped on cache miss."""
    from app.services.cache import get_cached_stream, cache_stream, cache_key

    key = cache_key("audiostream", video_id)
    cached = get_cached_stream(key)
    if isinstance(cached, dict) and cached.get("audioUrl"):
        return cached

    # Use Piped as the sole server-side extraction method
    try:
        fallback = await asyncio.wait_for(
            asyncio.to_thread(_run_piped_extract, video_id), timeout=12
        )
    except (asyncio.TimeoutError, TimeoutError):
        fallback = None
    if fallback:
        cache_stream(key, fallback)
        return fallback

    return None


@router.get("/play/{id}")
async def play_track(id: str = Path(..., description="The YouTube videoId to play")):
    """Resolve a direct audio URL for background / lock-screen playback.

    Returns the extracted audio URL the host page can feed an ``<audio>``
    element without an iframe. Status 200 with ``success: false`` means no
    audio is available (e.g. sign-in required) — callers fall back to the
    iframe player, which is unaffected.

    Note: The native Android app uses on-device extraction (NewPipeExtractor)
    and does not call this endpoint. This endpoint is a fallback for web.
    """
    video_id = sanitize_youtube_id(id)
    audio = await get_direct_audio(video_id)
    if not audio:
        return {
            "success": False,
            "error": "Direct audio is not available for this track",
            "details": "No playable audio stream found via Piped fallback.",
        }
    return {"success": True, "data": audio}


@router.get("/audio-proxy")
async def proxy_audio(
    request: Request,
    url: str = Query(..., max_length=2000, description="Direct audio URL to proxy"),
):
    """Stream a resolved audio URL through the backend (CORS/network fallback).

    Forwards ``Range`` headers so the host ``<audio>`` element can seek. Used
    when playing the googlevideo URL directly fails from the client's network.
    """
    from app.services.security import create_pinned_client

    try:
        client = create_pinned_client(url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid audio URL.") from exc

    upstream_headers = {"Referer": "https://www.youtube.com/"}
    if request.headers.get("range"):
        upstream_headers["Range"] = request.headers["range"]

    try:
        req = client.build_request("GET", url, headers=upstream_headers)
        response = await client.send(req, stream=True)
    except Exception as exc:
        await client.aclose()
        logger.warning(f"Audio proxy upstream error: {exc!s:.160}")
        raise HTTPException(status_code=502, detail="Unable to reach audio source.")

    async def iter_bytes():
        try:
            async for chunk in response.aiter_raw():
                if chunk:
                    yield chunk
        finally:
            await response.aclose()
            await client.aclose()

    headers = {
        k: v
        for k, v in response.headers.items()
        if k.lower()
        in ("content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified")
    }
    headers["Access-Control-Allow-Origin"] = "*"
    return StreamingResponse(
        iter_bytes(),
        status_code=response.status_code,
        headers=headers,
        media_type=response.headers.get("content-type", "audio/mp4"),
    )


@router.get("/podcast-audio")
async def stream_podcast_audio(
    url: str = Query(..., max_length=1500),
    quality: str = Query("balanced", max_length=20),
):
    """Return the podcast audio URL for frontend to play directly."""
    try:
        from app.services.security import assert_public_http_url
        safe_url = assert_public_http_url(url)
        return {
            "success": True,
            "data": {
                "streamUrl": safe_url,
                "quality": quality,
                "note": "Frontend should stream this URL directly.",
            },
        }
    except Exception as e:
        logger.warning(f"Podcast audio stream failed: {str(e)}")
        raise HTTPException(status_code=502, detail="Unable to stream podcast audio.")


@router.get("/image-proxy")
async def proxy_image(
    url: str = Query(..., max_length=1500),
    w: int = Query(0, ge=0, le=1000, description="Desired width in pixels. 0 = original size."),
    quality: int = Query(80, ge=10, le=100, description="JPEG/WebP compression quality."),
):
    """Proxy and optionally optimize external images.

    Fetches an external image, optionally resizes it to the desired width,
    converts to WebP for modern browsers, and returns with aggressive caching.
    """
    try:
        from app.services.http_client import safe_http_get

        response = await safe_http_get(url, timeout=8.0)
        response.raise_for_status()

        raw_bytes = response.content
        content_type = response.headers.get("content-type", "image/jpeg").split(";")[0].lower()

        if not content_type.startswith("image/"):
            raise HTTPException(status_code=400, detail="URL did not return an image.")

        # Attempt server-side image optimization with Pillow (run in thread pool to avoid blocking)
        optimized = None
        output_mime = content_type

        try:
            import asyncio
            from PIL import Image
            import io

            def optimize_image(raw: bytes, target_w: int, q: int) -> tuple[bytes, str]:
                img = Image.open(io.BytesIO(raw))

                # Convert RGBA/P to RGB
                if img.mode not in ("RGB", "RGBA"):
                    img = img.convert("RGBA" if img.mode == "P" and img.info.get("transparency") else "RGB")

                orig_w, orig_h = img.size

                # Resize if requested width is smaller than original
                if 0 < target_w < orig_w:
                    ratio = target_w / orig_w
                    new_h = int(orig_h * ratio)
                    img = img.resize((target_w, new_h), Image.LANCZOS)

                buf = io.BytesIO()
                if img.mode == "RGBA":
                    img.save(buf, format="PNG", optimize=True)
                    return buf.getvalue(), "image/png"
                else:
                    if img.mode != "RGB":
                        img = img.convert("RGB")
                    img.save(buf, format="WEBP", quality=q, method=6)
                    return buf.getvalue(), "image/webp"

            optimized, output_mime = await asyncio.to_thread(optimize_image, raw_bytes, w, quality)
        except ImportError:
            # Pillow not installed — pass through raw bytes
            logger.warning("Pillow not installed; serving image unoptimized.")
        except Exception as e:
            logger.warning(f"Image optimization failed (serving original): {e}")

        if optimized is None:
            optimized = raw_bytes

        from fastapi.responses import Response
        return Response(
            content=optimized,
            media_type=output_mime,
            headers={
                "Cache-Control": "public, max-age=604800, immutable",
                "CDN-Cache-Control": "public, max-age=604800, immutable",
                "Access-Control-Allow-Origin": "*",
            },
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.warning(f"Image proxy failed: {str(e)}")
        raise HTTPException(status_code=502, detail="Unable to load image.")
