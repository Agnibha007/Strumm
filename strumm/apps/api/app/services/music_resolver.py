"""
Orchestrates canonical music metadata resolution and YouTube playback matching.

Responsibilities:
- canonical metadata: iTunes Search API (primary)
- playback candidates: existing YouTube providers (Data API / Piped) as candidate sources
- matching: playback_matcher (explicit confidence)

This module keeps the two concerns separate and returns structured results.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Optional

from app.services.itunes import search_tracks_async
from app.services.playback_matcher import MIN_PLAYBACK_CONFIDENCE, score_candidate, select_best_candidate
from app.services.ytfallback import ytdata_search

logger = logging.getLogger("strumm-music-resolver")

_RESOLVE_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_RESOLVE_TTL = 60 * 30
_RESOLVE_MISS_TTL = 60 * 2
_RESOLVE_MAX = 1500


def _cache_get(key: str) -> dict[str, Any] | None:
    item = _RESOLVE_CACHE.get(key)
    if not item:
        return None
    exp, value = item
    if exp < time.time():
        _RESOLVE_CACHE.pop(key, None)
        return None
    return value


def _cache_set(key: str, value: dict[str, Any], *, ttl: int = _RESOLVE_TTL) -> None:
    if len(_RESOLVE_CACHE) > _RESOLVE_MAX:
        _RESOLVE_CACHE.clear()
    _RESOLVE_CACHE[key] = (time.time() + ttl, value)


def _norm_key(text: str) -> str:
    return " ".join((text or "").lower().split())


def canonical_from_itunes(track: dict[str, Any]) -> dict[str, Any]:
    return {
        "title": track.get("title") or "",
        "artists": track.get("artists") or ([track.get("artist")] if track.get("artist") else []),
        "artist": track.get("artist") or "",
        "album": track.get("album"),
        "duration": int(track.get("duration") or 0),
        "artwork": track.get("artwork"),
        "metadataSource": "itunes",
        "metadataId": track.get("metadataId"),
        "metadataConfidence": 1.0 if track.get("metadataId") else 0.8,
    }


async def resolve_playback_for_canonical(
    canonical: dict[str, Any],
    *,
    limit: int = 6,
) -> dict[str, Any]:
    """Resolve a YouTube playback candidate for a canonical track.

    Uses YouTube Data API search (quota-costing) as primary candidate source.
    Never accepts a low-confidence candidate.
    """
    title = str(canonical.get("title") or "").strip()
    artists = canonical.get("artists") or []
    if isinstance(artists, str):
        artists = [artists]
    artist = str((artists[0] if artists else canonical.get("artist")) or "").strip()
    if not title:
        return {"videoId": None, "playbackConfidence": 0.0, "playbackSource": "none", "candidates": [], "status": "unresolved"}

    cache_key = f"playback:{_norm_key(artist)}:{_norm_key(title)}:{int(canonical.get('duration') or 0)}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    query = f"{artist} {title}".strip() if artist else title
    # YouTube Data API search (1 quota unit) — primary playback candidate source.
    candidates = await asyncio.to_thread(ytdata_search, query, limit=limit)
    playback_source = "youtube_data_api"

    # Quota/network fallback: try Piped/YT fallback (no YouTube Data API key) when Data API is unavailable.
    if not candidates:
        try:
            from app.services.ytfallback import search_fallback
            candidates = await asyncio.to_thread(search_fallback, query, limit=limit)
            if candidates:
                playback_source = "fallback"
        except Exception as e:
            logger.warning("Fallback candidate search failed for %r: %s", query, e)

    # Last-resort candidate source: YTMusic search (playback candidate only, not canonical metadata).
    if not candidates:
        try:
            from app.services.ytmusic import search as ytmusic_search
            raw = await asyncio.to_thread(ytmusic_search, query, "songs", limit)
            mapped = []
            for item in (raw or []):
                if not isinstance(item, dict):
                    continue
                vid = str(item.get("videoId") or "").strip()
                if not vid:
                    continue
                artists = item.get("artists") or []
                artist_name = ""
                if isinstance(artists, list) and artists:
                    a0 = artists[0]
                    artist_name = str((a0.get("name") if isinstance(a0, dict) else a0) or "").strip()
                dur = item.get("duration_seconds")
                if dur is None:
                    # ytmusic sometimes gives "3:45"
                    d = str(item.get("duration") or "")
                    if ":" in d:
                        parts = d.split(":")
                        try:
                            dur = int(parts[0]) * 60 + int(parts[1]) if len(parts) == 2 else int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
                        except Exception:
                            dur = 0
                    else:
                        dur = 0
                thumbs = item.get("thumbnails") or []
                thumb = thumbs[-1].get("url") if thumbs and isinstance(thumbs[-1], dict) else ""
                mapped.append({
                    "videoId": vid,
                    "title": str(item.get("title") or "").strip(),
                    "uploaderName": artist_name,
                    "channelTitle": artist_name,
                    "duration_seconds": int(dur or 0),
                    "thumbnails": [{"url": thumb}] if thumb else [],
                })
            if mapped:
                candidates = mapped
                playback_source = "ytmusic_search"
        except Exception as e:
            logger.warning("YTMusic fallback candidate search failed for %r: %s", query, e)

    best = select_best_candidate(canonical, candidates)
    if not best:
        # Do not silently attach unreliable videoId.
        result = {
            "videoId": None,
            "playbackConfidence": 0.0,
            "playbackSource": playback_source,
            "status": "unresolved",
            "match": None,
            "candidates": [
                {
                    "videoId": c.get("videoId"),
                    "title": c.get("title"),
                    "channelTitle": c.get("uploaderName") or c.get("channelTitle") or "",
                    "duration": c.get("duration_seconds") or 0,
                    "thumbnail": ((c.get("thumbnails") or [{}])[0] or {}).get("url", ""),
                    "score": score_candidate(canonical, c).to_dict(),
                }
                for c in (candidates or [])[:5]
                if isinstance(c, dict) and c.get("videoId")
            ],
        }
        _cache_set(cache_key, result, ttl=_RESOLVE_MISS_TTL)
        return result

    result = {
        "videoId": best.get("videoId"),
        "videoTitle": best.get("title") or "",
        "channelTitle": best.get("uploaderName") or best.get("channelTitle") or "",
        "playbackSource": playback_source,
        "playbackConfidence": best.get("playbackConfidence", 0.0),
        "status": "matched",
        "match": best.get("playbackMatch"),
        "thumbnail": ((best.get("thumbnails") or [{}])[0] or {}).get("url", ""),
        "duration": int(best.get("duration_seconds") or 0),
    }
    _cache_set(cache_key, result, ttl=_RESOLVE_TTL)
    return result


async def search_canonical_tracks(
    query: str,
    *,
    limit: int = 10,
    storefront: str | None = None,
) -> list[dict[str, Any]]:
    tracks = await search_tracks_async(query, limit=limit, storefront=storefront)
    return [canonical_from_itunes(t) for t in tracks]


async def search_music_with_playback(
    query: str,
    *,
    limit: int = 8,
    resolve_playback: bool = True,
    storefront: str | None = None,
) -> list[dict[str, Any]]:
    """Search canonical metadata and optionally attach confidently-matched playback."""
    canonical_tracks = await search_canonical_tracks(query, limit=limit, storefront=storefront)
    if not resolve_playback:
        for t in canonical_tracks:
            t.update({"videoId": None, "playbackStatus": "unresolved", "playbackConfidence": 0.0})
        return canonical_tracks

    # Resolve playback for top N to limit quota usage (in parallel).
    max_playback = min(len(canonical_tracks), int(os.getenv("PLAYBACK_RESOLVE_MAX_RESULTS", "3")))
    sem = asyncio.Semaphore(int(os.getenv("PLAYBACK_RESOLVE_CONCURRENCY", "4")))

    async def _resolve_one(track: dict[str, Any]) -> dict[str, Any]:
        async with sem:
            try:
                return await resolve_playback_for_canonical(track)
            except Exception as e:
                logger.warning("Playback resolution failed for %r: %s", track.get("title"), e)
                return {"videoId": None, "playbackConfidence": 0.0, "playbackSource": "error", "status": "error"}

    to_resolve = canonical_tracks[:max_playback]
    resolved_playbacks = await asyncio.gather(*[_resolve_one(t) for t in to_resolve]) if to_resolve else []

    results: list[dict[str, Any]] = []
    for idx, track in enumerate(canonical_tracks):
        item = dict(track)
        if idx < max_playback:
            playback = resolved_playbacks[idx]
            item["playback"] = {
                "videoId": playback.get("videoId"),
                "videoTitle": playback.get("videoTitle"),
                "channelTitle": playback.get("channelTitle"),
                "playbackSource": playback.get("playbackSource"),
                "playbackConfidence": playback.get("playbackConfidence", 0.0),
                "status": playback.get("status"),
                "match": playback.get("match"),
            }
            # Backward-compatible top-level videoId (only when confidently matched).
            item["videoId"] = playback.get("videoId")
            item["playbackStatus"] = playback.get("status")
            item["playbackConfidence"] = playback.get("playbackConfidence", 0.0)
        else:
            item["videoId"] = None
            item["playbackStatus"] = "deferred"
            item["playbackConfidence"] = 0.0
            item["playback"] = {"videoId": None, "status": "deferred", "playbackConfidence": 0.0}
        results.append(item)
    return results
