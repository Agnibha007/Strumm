"""
Free music similarity, tagging, and anti-clone filtering service.

Uses ONLY free public APIs (zero paid services):
  1. ListenBrainz (no key required — similar tracks/artists via MBIDs)
  2. Last.fm (optional — enabled if LASTFM_API_KEY set; better coverage)
  3. MusicBrainz (no key required — real artist genres/tags, MBID lookups)
  4. iTunes Search API (no key required — fast primaryGenreName + releaseYear)
  5. YTMusic / Piped (called from recommendation/radio modules)

Everything is bounded with short timeouts and cached in RAM so free rate
limits are respected and repeat recommendations are fast.
"""

from __future__ import annotations

import asyncio
import logging
import math
import os
import re
import time
from datetime import datetime
from typing import Any, Optional

import httpx

from app.services.normalizer import canonical_artist, canonical_string

logger = logging.getLogger("strumm-similarity")

USER_AGENT = "StrummMusicApp/1.0 (https://strumm.me; hello@strumm.me)"
REQUEST_TIMEOUT = 4.5
CACHE_TTL_SECONDS = 6 * 3600  # 6 hours

# ---------------------------------------------------------------------------
# In-memory TTL cache for external metadata
# ---------------------------------------------------------------------------

_meta_cache: dict[str, tuple[float, Any]] = {}
_MAX_CACHE_ENTRIES = 600
_mb_lock = asyncio.Lock()
_mb_last_call = [0.0]


def _cache_get(key: str) -> Any:
    entry = _meta_cache.get(key)
    if entry is None:
        return None
    expires_at, value = entry
    if time.monotonic() > expires_at:
        _meta_cache.pop(key, None)
        return None
    return value


def _cache_set(key: str, value: Any, ttl: float = CACHE_TTL_SECONDS) -> None:
    if len(_meta_cache) >= _MAX_CACHE_ENTRIES:
        now = time.monotonic()
        stale = [k for k, (exp, _) in _meta_cache.items() if exp < now]
        for k in stale:
            _meta_cache.pop(k, None)
        if len(_meta_cache) >= _MAX_CACHE_ENTRIES:
            oldest = sorted(_meta_cache.items(), key=lambda kv: kv[1][0])[:100]
            for k, _ in oldest:
                _meta_cache.pop(k, None)
    _meta_cache[key] = (time.monotonic() + ttl, value)


# ---------------------------------------------------------------------------
# Anti-clone & derivative version detection
# ---------------------------------------------------------------------------

_DERIVATIVE_TOKENS = (
    "slowed",
    "reverb",
    "sped up",
    "speed up",
    "nightcore",
    "8d audio",
    "8d",
    "bass boosted",
    "karaoke",
    "instrumental",
    "ringtone",
    "teaser",
    "trailer",
    "reaction",
    "tutorial",
    "piano cover",
    "guitar cover",
    "drum cover",
    "violin cover",
    "1 hour",
    "10 hour",
    "hour loop",
    "loop",
    "mashup",
    "chipmunk",
    "pitch shifted",
)

_VERSION_STRIP_RE = re.compile(
    r"\s*[\(\[\{][^)\]\}]*?\b(?:"
    r"slowed|reverb|sped\s*up|speed\s*up|nightcore|8d|bass\s*boosted|"
    r"karaoke|instrumental|lyrics?|lyrical|official|music\s*video|audio|"
    r"visualizer|live|acoustic|unplugged|remix|edit|radio\s*edit|"
    r"extended|clean|explicit|remaster(?:ed)?|demo|version|ver\.?|mix|"
    r"cover|loop|1\s*hour|10\s*hours?|hd|hq|4k|full\s*song|video\s*song|"
    r"session|colors\s*show|tiny\s*desk|mono|stereo|deluxe|bonus|feat\.?[^)\]\}]*|ft\.?[^)\]\}]*"
    r")[^)\]\}]*[\)\]\}]",
    re.IGNORECASE,
)

_TRAILING_VERSION_RE = re.compile(
    r"\s*[-–—|:/]\s*(?:"
    r"slowed(?:\s*\+?\s*reverb)?|reverb|sped\s*up|nightcore|8d(?:\s*audio)?|"
    r"bass\s*boosted|karaoke|instrumental|lyrics?|lyrical|official(?:\s+(?:video|audio|music\s+video|lyric\s+video))?|"
    r"live(?:\s+(?:at|from|in|session)\b.*)?|acoustic|unplugged|remix|cover|"
    r"remaster(?:ed)?(?:\s+\d{4})?|radio\s*edit|extended(?:\s*mix)?|loop|1\s*hour"
    r").*$",
    re.IGNORECASE,
)

_PRIMARY_ARTIST_SPLIT_RE = re.compile(
    r"\s*(?:,|&|\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|×|\bx\b|\+)\s*",
    re.IGNORECASE,
)

_FEAT_IN_TITLE_RE = re.compile(r"\s*[\(\[]?\s*(?:feat\.?|ft\.?|featuring)\s+.*$", re.IGNORECASE)


def split_artists(raw_artist: str) -> list[str]:
    """Split a multi-artist credit into individual canonical artist keys."""
    if not raw_artist:
        return []
    parts = _PRIMARY_ARTIST_SPLIT_RE.split(str(raw_artist))
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        c = canonical_artist(p.strip())
        if c and c not in seen:
            seen.add(c)
            out.append(c)
    return out


def primary_artist_key(raw_artist: str) -> str:
    """Return the canonical primary artist key (or empty string)."""
    parts = split_artists(raw_artist)
    return parts[0] if parts else canonical_artist(raw_artist or "")


def base_title_key(raw_title: str) -> str:
    """Reduce a song title to its core identity (strips versions/noise)."""
    if not raw_title:
        return ""
    s = str(raw_title).strip()
    # Iteratively strip trailing/bracketed version descriptors
    for _ in range(3):
        next_s = _VERSION_STRIP_RE.sub("", s)
        next_s = _TRAILING_VERSION_RE.sub("", next_s)
        next_s = _FEAT_IN_TITLE_RE.sub("", next_s)
        if next_s == s:
            break
        s = next_s
    # Also remove stray pipes or leftover suffix after " | "
    s = re.sub(r"\s*\|\s*.*$", "", s)
    return canonical_string(s) or canonical_string(raw_title)


def canonical_base_song_key(title: str, artist: str) -> str:
    """Strict dedup key collapsing YouTube uploads & edits of the same song."""
    return f"{base_title_key(title)}|{primary_artist_key(artist)}"


def is_unwanted_derivative(seed_title: str, cand_title: str) -> bool:
    """True when candidate is a slowed/reverb/loop/cover/etc. not requested by seed."""
    seed_l = (seed_title or "").lower()
    cand_l = (cand_title or "").lower()
    for token in _DERIVATIVE_TOKENS:
        if re.search(rf"\b{re.escape(token)}\b", cand_l) and not re.search(
            rf"\b{re.escape(token)}\b", seed_l
        ):
            return True
    return False


def is_same_song_or_variant(
    seed_title: str,
    seed_artist: str,
    cand_title: str,
    cand_artist: str,
) -> bool:
    """True if candidate is fundamentally the same song as seed (cover, edit, reupload)."""
    bt_seed = base_title_key(seed_title)
    bt_cand = base_title_key(cand_title)
    if not bt_seed or not bt_cand:
        return False

    artists_seed = set(split_artists(seed_artist))
    artists_cand = set(split_artists(cand_artist))
    artist_overlap = bool(artists_seed and artists_cand and (artists_seed & artists_cand))

    if bt_seed == bt_cand:
        # Same core title + overlapping artist → definitely the same song.
        # Even without matching uploader name (e.g. cover/lyric channel reupload),
        # reject distinctive titles (>= 2 words or >= 8 chars).
        if artist_overlap or len(bt_seed.split()) >= 2 or len(bt_seed) >= 8:
            return True

    # Near-exact prefix match for the same artist (e.g. "Track" vs "Track Live")
    if artist_overlap and len(bt_seed) >= 5 and len(bt_cand) >= 5:
        shorter, longer = (bt_seed, bt_cand) if len(bt_seed) <= len(bt_cand) else (bt_cand, bt_seed)
        if longer.startswith(shorter) and (len(shorter) / len(longer) >= 0.65):
            return True

    return False


def recency_weight(played_at: Optional[datetime], half_life_days: float = 14.0) -> float:
    """Exponential decay weight in [0.15, 1.0] favoring recent listening."""
    if not isinstance(played_at, datetime):
        return 0.6
    age_days = max(0.0, (datetime.utcnow() - played_at).total_seconds() / 86400.0)
    decay = math.exp(-math.log(2) * (age_days / max(1.0, half_life_days)))
    return max(0.15, min(1.0, decay))


def is_skip_event(listen_duration: float, song_duration: float) -> bool:
    """True if a play event looks like a quick skip rather than real engagement."""
    ld = max(0.0, float(listen_duration or 0))
    sd = max(0.0, float(song_duration or 0))
    if ld <= 0:
        return False
    if sd <= 0:
        return ld < 20.0
    threshold = min(30.0, max(10.0, sd * 0.25))
    return ld < threshold


# ---------------------------------------------------------------------------
# Free external metadata & similarity APIs
# ---------------------------------------------------------------------------

def _lastfm_api_key() -> str:
    return (os.getenv("LASTFM_API_KEY") or "").strip()


# ListenBrainz API (free, no key required)
# Base: https://api.listenbrainz.org/1/
# Rate limit: ~1 req/sec per IP (cached, so we respect it)
LISTENBRAINZ_BASE = "https://api.listenbrainz.org/1"
_LB_LOCK = asyncio.Lock()
_LB_LAST_CALL = [0.0]


async def _fetch_listenbrainz_json(endpoint: str, params: dict[str, str]) -> Optional[dict]:
    """Fetch JSON from ListenBrainz with rate limiting."""
    async with _LB_LOCK:
        elapsed = time.monotonic() - _LB_LAST_CALL[0]
        if elapsed < 1.1:
            await asyncio.sleep(1.1 - elapsed)
        _LB_LAST_CALL[0] = time.monotonic()

    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            resp = await client.get(f"{LISTENBRAINZ_BASE}{endpoint}", params=params)
            if resp.status_code != 200:
                return None
            data = resp.json()
            if isinstance(data, dict) and data.get("error"):
                return None
            return data
    except Exception as exc:
        logger.debug("ListenBrainz request failed (%s): %s", endpoint, exc)
        return None


async def _musicbrainz_search_recording_mbid(title: str, artist: str) -> Optional[str]:
    """Search MusicBrainz for a recording MBID by title and artist."""
    try:
        async with _mb_lock:
            elapsed = time.monotonic() - _mb_last_call[0]
            if elapsed < 1.1:
                await asyncio.sleep(1.1 - elapsed)
            _mb_last_call[0] = time.monotonic()

        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            resp = await client.get(
                "https://musicbrainz.org/ws/2/recording",
                params={"query": f'recording:"{title}" AND artist:"{artist}"', "fmt": "json", "limit": "1"},
            )
            if resp.status_code != 200:
                return None
            recordings = (resp.json() or {}).get("recordings") or []
            if recordings and recordings[0].get("id"):
                return recordings[0]["id"]
    except Exception as exc:
        logger.debug("MusicBrainz recording search failed for %s - %s: %s", title, artist, exc)
    return None


async def _musicbrainz_search_artist_mbid(artist: str) -> Optional[str]:
    """Search MusicBrainz for an artist MBID by name."""
    try:
        async with _mb_lock:
            elapsed = time.monotonic() - _mb_last_call[0]
            if elapsed < 1.1:
                await asyncio.sleep(1.1 - elapsed)
            _mb_last_call[0] = time.monotonic()

        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            resp = await client.get(
                "https://musicbrainz.org/ws/2/artist/",
                params={"query": f'artist:"{artist}"', "fmt": "json", "limit": "1"},
            )
            if resp.status_code != 200:
                return None
            artists = (resp.json() or {}).get("artists") or []
            if artists and artists[0].get("id"):
                return artists[0]["id"]
    except Exception as exc:
        logger.debug("MusicBrainz artist search failed for %s: %s", artist, exc)
    return None


async def _fetch_lastfm_json(params: dict[str, str]) -> Optional[dict]:
    key = _lastfm_api_key()
    if not key:
        return None
    full_params = {**params, "api_key": key, "format": "json"}
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
            resp = await client.get("https://ws.audioscrobbler.com/2.0/", params=full_params)
            if resp.status_code != 200:
                return None
            data = resp.json()
            if isinstance(data, dict) and "error" in data:
                return None
            return data
    except Exception as exc:
        logger.debug("Last.fm request failed: %s", exc)
        return None


async def get_track_similar(title: str, artist: str, limit: int = 12) -> list[dict[str, str]]:
    """Return similar {title, artist, reason} tracks from free sources.

    Priority:
      1. Last.fm (if LASTFM_API_KEY set — best coverage)
      2. ListenBrainz (free, no key — uses recording MBID via MusicBrainz)
    """
    bt = base_title_key(title)
    pa = primary_artist_key(artist)
    if not bt or not pa:
        return []
    ck = f"sim_track:{bt}|{pa}"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    results: list[dict[str, str]] = []

    # 1. Last.fm (if configured)
    if _lastfm_api_key():
        data = await _fetch_lastfm_json({
            "method": "track.getSimilar",
            "track": title,
            "artist": artist.split(",")[0].strip(),
            "limit": str(limit),
            "autocorrect": "1",
        })
        raw = ((data or {}).get("similartracks") or {}).get("track") or []
        for item in raw:
            if not isinstance(item, dict):
                continue
            t = str(item.get("name") or "").strip()
            a_obj = item.get("artist")
            a = str(a_obj.get("name") if isinstance(a_obj, dict) else a_obj or "").strip()
            if t and a:
                results.append({"title": t, "artist": a, "source": "lastfm"})

    # 2. ListenBrainz (free fallback — no key needed)
    if not results:
        recording_mbid = await _musicbrainz_search_recording_mbid(title, artist)
        if recording_mbid:
            data = await _fetch_listenbrainz_json("/recording/get-similar", {
                "recording_mbid": recording_mbid,
                "count": str(limit),
            })
            raw = (data or {}).get("similar_recordings") or []
            for item in raw:
                if not isinstance(item, dict):
                    continue
                t = str(item.get("recording_name") or "").strip()
                a = str(item.get("artist_name") or "").strip()
                if t and a:
                    results.append({"title": t, "artist": a, "source": "listenbrainz"})

    _cache_set(ck, results)
    return results


async def get_similar_artists(artist: str, limit: int = 8) -> list[str]:
    """Return similar artist names from free sources.

    Priority:
      1. Last.fm (if LASTFM_API_KEY set)
      2. ListenBrainz (free, no key — uses artist MBID via MusicBrainz)
    """
    pa = primary_artist_key(artist)
    if not pa:
        return []
    ck = f"sim_artist:{pa}"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    names: list[str] = []

    # 1. Last.fm (if configured)
    if _lastfm_api_key():
        data = await _fetch_lastfm_json({
            "method": "artist.getSimilar",
            "artist": artist.split(",")[0].strip(),
            "limit": str(limit),
            "autocorrect": "1",
        })
        raw = ((data or {}).get("similarartists") or {}).get("artist") or []
        for item in raw:
            if isinstance(item, dict) and item.get("name"):
                names.append(str(item["name"]).strip())

    # 2. ListenBrainz (free fallback)
    if not names:
        artist_mbid = await _musicbrainz_search_artist_mbid(artist)
        if artist_mbid:
            data = await _fetch_listenbrainz_json("/artist/get-similar", {
                "artist_mbid": artist_mbid,
                "count": str(limit),
            })
            raw = (data or {}).get("similar_artists") or []
            for item in raw:
                if isinstance(item, dict) and item.get("artist_name"):
                    names.append(str(item["artist_name"]).strip())

    _cache_set(ck, names)
    return names


async def get_artist_tags(artist: str, limit: int = 6) -> list[str]:
    """
    Fetch real lowercase genre/mood tags for an artist from FREE sources:
      1. Last.fm (if key set)
      2. MusicBrainz (no key required)
      3. iTunes Search API (no key required)
    """
    clean_name = artist.split(",")[0].strip() if artist else ""
    pa = primary_artist_key(clean_name)
    if not pa or pa in {"unknown", "unknown artist"}:
        return []

    ck = f"tags_artist:{pa}"
    cached = _cache_get(ck)
    if cached is not None:
        return cached

    tags: list[str] = []

    def _add(tag: str) -> None:
        t = str(tag or "").strip().lower()
        if not t or len(t) > 32 or t in {"seen live", "favorite", "favourites", "under 2000 listeners"}:
            return
        if t not in tags:
            tags.append(t)

    # 1. Last.fm (best quality when configured)
    if _lastfm_api_key():
        data = await _fetch_lastfm_json({
            "method": "artist.getTopTags",
            "artist": clean_name,
            "autocorrect": "1",
        })
        raw = ((data or {}).get("toptags") or {}).get("tag") or []
        for item in raw[:limit]:
            if isinstance(item, dict) and item.get("name"):
                _add(item["name"])

    # 2. iTunes Search API (fast, reliable zero-key primary genre — no 503 throttling)
    if not tags:
        try:
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
                resp = await client.get(
                    "https://itunes.apple.com/search",
                    params={"term": clean_name, "entity": "musicArtist", "limit": "1"},
                )
                if resp.status_code == 200:
                    results = (resp.json() or {}).get("results") or []
                    if results and results[0].get("primaryGenreName"):
                        _add(results[0]["primaryGenreName"])
        except Exception as exc:
            logger.debug("iTunes genre lookup failed for %s: %s", clean_name, exc)

    # 3. MusicBrainz (optional richer tags only when still sparse, rate-limited)
    if not tags:
        try:
            async with _mb_lock:
                elapsed = time.monotonic() - _mb_last_call[0]
                if elapsed < 1.1:
                    await asyncio.sleep(1.1 - elapsed)
                _mb_last_call[0] = time.monotonic()
                async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
                    resp = await client.get(
                        "https://musicbrainz.org/ws/2/artist/",
                        params={"query": f'artist:"{clean_name}"', "fmt": "json", "limit": "1"},
                    )
                    if resp.status_code == 200:
                        artists = (resp.json() or {}).get("artists") or []
                        if artists:
                            raw_tags = artists[0].get("tags") or []
                            raw_tags.sort(key=lambda x: x.get("count", 0), reverse=True)
                            for item in raw_tags[:limit]:
                                if isinstance(item, dict) and item.get("name"):
                                    _add(item["name"])
        except Exception as exc:
            logger.debug("MusicBrainz artist tag lookup failed for %s: %s", clean_name, exc)

    final_tags = tags[:limit]
    _cache_set(ck, final_tags)
    return final_tags


async def fetch_tags_for_artists(artists: list[str], concurrency: int = 3) -> dict[str, list[str]]:
    """Fetch tags for a small batch of artists concurrently with a cap."""
    unique: list[str] = []
    seen: set[str] = set()
    for a in artists:
        pa = primary_artist_key(a)
        if pa and pa not in seen:
            seen.add(pa)
            unique.append(a)

    sem = asyncio.Semaphore(max(1, concurrency))
    out: dict[str, list[str]] = {}

    async def _one(name: str) -> None:
        async with sem:
            out[primary_artist_key(name)] = await get_artist_tags(name)

    await asyncio.gather(*(_one(n) for n in unique[:8]))
    return out


def tag_overlap_score(seed_tags: set[str], cand_tags: set[str]) -> float:
    """Jaccard-like overlap score in [0.0, 1.0]."""
    if not seed_tags or not cand_tags:
        return 0.0
    shared = len(seed_tags & cand_tags)
    if shared == 0:
        return 0.0
    return min(1.0, shared / min(len(seed_tags), len(cand_tags)))
