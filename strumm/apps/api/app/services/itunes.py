"""
Apple iTunes Search API metadata resolver.

Provides canonical music metadata (title, artist, album, duration, artwork)
without requiring Apple Music developer tokens. This is used as the primary
source for *canonical song identity* — never for playback resolution.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from typing import Any, Optional
from urllib.parse import quote_plus

import requests

from app.services.normalizer import normalize_artist_for_match, normalize_title_for_match

logger = logging.getLogger("strumm-itunes")

ITUNES_SEARCH_URL = "https://itunes.apple.com/search"
ITUNES_LOOKUP_URL = "https://itunes.apple.com/lookup"
DEFAULT_STOREFRONT = (os.getenv("ITUNES_STOREFRONT") or "IN").strip().upper() or "IN"
TIMEOUT = (3.0, 8.0)
MAX_RETRIES = 2
RETRY_BACKOFF = 0.4

# Simple in-memory TTL cache (process-local). Good enough for HF single-process.
_CACHE: dict[str, tuple[float, Any]] = {}
_CACHE_TTL_SECONDS = 60 * 30  # 30 minutes
_CACHE_MISS_TTL_SECONDS = 60 * 5  # 5 minutes


def _cache_get(key: str) -> Any | None:
    entry = _CACHE.get(key)
    if not entry:
        return None
    expires_at, value = entry
    if expires_at < time.time():
        _CACHE.pop(key, None)
        return None
    return value


def _cache_set(key: str, value: Any, *, ttl: int = _CACHE_TTL_SECONDS) -> None:
    # bounded size: drop oldest-ish by clearing when too big
    if len(_CACHE) > 2000:
        _CACHE.clear()
    _CACHE[key] = (time.time() + ttl, value)


def _request_json(url: str, params: dict[str, str]) -> dict[str, Any] | None:
    last_exc: Exception | None = None
    for attempt in range(MAX_RETRIES + 1):
        try:
            resp = requests.get(url, params=params, timeout=TIMEOUT, headers={"Accept": "application/json"})
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict):
                    return data
                return None
            if resp.status_code in (429, 500, 502, 503, 504):
                last_exc = RuntimeError(f"HTTP {resp.status_code}")
            else:
                logger.warning("iTunes API HTTP %s for %s", resp.status_code, url)
                return None
        except Exception as exc:
            last_exc = exc
        if attempt < MAX_RETRIES:
            time.sleep(RETRY_BACKOFF * (2 ** attempt))
    if last_exc:
        logger.warning("iTunes API request failed: %s", last_exc)
    return None


def _artwork_url(url: str, size: int = 600) -> str:
    # iTunes artwork URLs often end with /100x100bb.jpg; upscale deterministically.
    if not url:
        return ""
    return re_sub(r"/\d+x\d+bb\.", f"/{size}x{size}bb.", url)


def re_sub(pattern: str, repl: str, text: str) -> str:
    import re
    return re.sub(pattern, repl, text)


def _normalize_track(item: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    if item.get("wrapperType") != "track" or item.get("kind") != "song":
        return None
    track_name = str(item.get("trackName") or "").strip()
    artist_name = str(item.get("artistName") or "").strip()
    if not track_name or not artist_name:
        return None
    track_id = item.get("trackId")
    duration_ms = item.get("trackTimeMillis")
    duration = int(round(int(duration_ms) / 1000)) if isinstance(duration_ms, (int, float)) and duration_ms > 0 else 0
    artwork = _artwork_url(str(item.get("artworkUrl100") or item.get("artworkUrl60") or ""), 600)
    return {
        "metadataSource": "itunes",
        "metadataId": str(track_id) if track_id is not None else None,
        "title": track_name,
        "artist": artist_name,
        "artists": [artist_name],
        "album": str(item.get("collectionName") or "").strip() or None,
        "duration": duration,
        "artwork": artwork or None,
        "releaseDate": str(item.get("releaseDate") or "").strip() or None,
        "collectionId": item.get("collectionId"),
        "artistId": item.get("artistId"),
        "trackViewUrl": str(item.get("trackViewUrl") or "").strip() or None,
        "previewUrl": str(item.get("previewUrl") or "").strip() or None,
        "primaryGenreName": str(item.get("primaryGenreName") or "").strip() or None,
        "country": str(item.get("country") or "").strip() or None,
    }


def _score_candidate(query: str, item: dict[str, Any], *, artist_hint: str = "", duration_hint: int = 0) -> float:
    qn = normalize_title_for_match(query)
    title = str(item.get("title") or "")
    artist = str(item.get("artist") or "")
    tn = normalize_title_for_match(title)
    an = normalize_artist_for_match(artist)
    q_artist = normalize_artist_for_match(artist_hint)

    score = 0.0
    if not tn:
        return -1.0
    if tn == qn:
        score += 5.0
    elif qn and (qn in tn or tn in qn):
        score += 3.0
    else:
        # token overlap
        q_tokens = set(qn.split())
        t_tokens = set(tn.split())
        if q_tokens and t_tokens:
            overlap = len(q_tokens & t_tokens) / max(1, len(q_tokens | t_tokens))
            score += overlap * 3.0

    if q_artist:
        if an == q_artist:
            score += 4.0
        elif q_artist in an or an in q_artist:
            score += 2.0
        else:
            q_tokens = set(q_artist.split())
            a_tokens = set(an.split())
            if q_tokens and a_tokens:
                overlap = len(q_tokens & a_tokens) / max(1, len(q_tokens | a_tokens))
                score += overlap * 2.0
    elif an and an in qn:
        score += 1.5

    if duration_hint and item.get("duration"):
        delta = abs(int(item["duration"]) - int(duration_hint))
        if delta <= 2:
            score += 1.5
        elif delta <= 5:
            score += 1.0
        elif delta <= 10:
            score += 0.5
        elif delta > 30:
            score -= 1.0

    return score


def search_tracks(
    query: str,
    *,
    limit: int = 10,
    storefront: str | None = None,
    artist_hint: str = "",
    duration_hint: int = 0,
) -> list[dict[str, Any]]:
    """Search iTunes for song tracks and return normalized canonical metadata."""
    q = (query or "").strip()
    if not q:
        return []
    country = (storefront or DEFAULT_STOREFRONT or "IN").upper()
    cache_key = f"search:{country}:{limit}:{q.lower()}:{artist_hint.lower()}:{duration_hint}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    params = {
        "term": q,
        "entity": "song",
        "limit": str(max(1, min(limit, 25))),
        "country": country,
    }
    payload = _request_json(ITUNES_SEARCH_URL, params)
    if not payload:
        _cache_set(cache_key, [], ttl=_CACHE_MISS_TTL_SECONDS)
        return []

    results = []
    for raw in payload.get("results") or []:
        normalized = _normalize_track(raw)
        if normalized:
            results.append(normalized)

    # Rank by relevance to query/hints.
    for item in results:
        item["_score"] = _score_candidate(q, item, artist_hint=artist_hint, duration_hint=duration_hint)
    results.sort(key=lambda x: x.get("_score", 0.0), reverse=True)
    for item in results:
        item.pop("_score", None)

    _cache_set(cache_key, results)
    return results


def lookup_track(track_id: str | int, *, storefront: str | None = None) -> dict[str, Any] | None:
    country = (storefront or DEFAULT_STOREFRONT or "IN").upper()
    cache_key = f"lookup:{country}:{track_id}"
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached or None
    payload = _request_json(ITUNES_LOOKUP_URL, {"id": str(track_id), "country": country, "entity": "song"})
    if not payload:
        _cache_set(cache_key, None, ttl=_CACHE_MISS_TTL_SECONDS)
        return None
    for raw in payload.get("results") or []:
        normalized = _normalize_track(raw)
        if normalized and str(normalized.get("metadataId")) == str(track_id):
            _cache_set(cache_key, normalized)
            return normalized
    _cache_set(cache_key, None, ttl=_CACHE_MISS_TTL_SECONDS)
    return None


async def search_tracks_async(
    query: str,
    *,
    limit: int = 10,
    storefront: str | None = None,
    artist_hint: str = "",
    duration_hint: int = 0,
) -> list[dict[str, Any]]:
    return await asyncio.to_thread(
        search_tracks,
        query,
        limit=limit,
        storefront=storefront,
        artist_hint=artist_hint,
        duration_hint=duration_hint,
    )
