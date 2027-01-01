"""
Match canonical music metadata to YouTube playback candidates.

This module is the ONLY place that decides whether a YouTube video is a safe
playback source for a canonically-identified song. It produces an explicit,
transparent confidence score and never silently accepts the first result.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Any, Iterable, Optional

from app.services.normalizer import normalize_artist_for_match, normalize_title_for_match

# ---------------------------------------------------------------------------
# Configurable thresholds (env-tunable, no scattered magic numbers)
# ---------------------------------------------------------------------------

MIN_PLAYBACK_CONFIDENCE = float(os.getenv("PLAYBACK_MATCH_MIN_CONFIDENCE", "0.62"))
MIN_TITLE_SIMILARITY = float(os.getenv("PLAYBACK_MATCH_MIN_TITLE_SIMILARITY", "0.45"))
DURATION_TOLERANCE_SECONDS = int(os.getenv("PLAYBACK_MATCH_DURATION_TOLERANCE_SECONDS", "12"))
STRONG_DURATION_TOLERANCE_SECONDS = int(os.getenv("PLAYBACK_MATCH_STRONG_DURATION_TOLERANCE_SECONDS", "4"))

VERSION_TOKENS = {
    "remix": "remix",
    "live": "live",
    "acoustic": "acoustic",
    "cover": "cover",
    "instrumental": "instrumental",
    "sped up": "sped_up",
    "spedup": "sped_up",
    "slowed": "slowed",
    "extended": "extended",
    "karaoke": "karaoke",
    "nightcore": "nightcore",
}

NOISE_PHRASES = [
    "official music video",
    "official video",
    "official audio",
    "official lyric video",
    "lyric video",
    "lyrics",
    "visualizer",
    "full song",
    "music video",
    "video song",
    "hd",
    "4k",
    "hq",
]


def _clean_text(value: str) -> str:
    s = (value or "").lower()
    s = re.sub(r"https?://\S+", " ", s)
    for phrase in NOISE_PHRASES:
        s = s.replace(phrase, " ")
    s = re.sub(r"[\(\)\[\]\{\}]", " ", s)
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _tokens(value: str) -> set[str]:
    cleaned = _clean_text(value)
    return {t for t in cleaned.split() if len(t) > 1}


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _title_similarity(a: str, b: str) -> float:
    na = normalize_title_for_match(a)
    nb = normalize_title_for_match(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    if na in nb or nb in na:
        shorter = min(len(na), len(nb))
        longer = max(len(na), len(nb))
        return max(0.75, shorter / max(1, longer))
    ta = set(na.split())
    tb = set(nb.split())
    j = _jaccard(ta, tb)
    # containment bonus
    if ta and tb:
        containment = len(ta & tb) / max(1, min(len(ta), len(tb)))
        return max(j, containment * 0.9)
    return j


def detect_version(text: str) -> set[str]:
    s = f" { (text or '').lower() } "
    found: set[str] = set()
    for token, label in VERSION_TOKENS.items():
        if re.search(rf"(?<![a-z0-9]){re.escape(token)}(?![a-z0-9])", s):
            found.add(label)
    return found


def _artist_match_score(canonical_artists: list[str], video_title: str, channel_title: str = "") -> tuple[float, list[str]]:
    reasons: list[str] = []
    title_norm = f" {normalize_title_for_match(video_title)} "
    channel_norm = normalize_artist_for_match(channel_title)
    if not canonical_artists:
        return 0.0, reasons

    matched = 0
    partial = 0
    for artist in canonical_artists:
        an = normalize_artist_for_match(artist)
        if not an:
            continue
        a_tokens = [t for t in an.split() if len(t) > 1]
        if not a_tokens:
            continue
        # Strong: full normalized artist appears in normalized video title.
        if f" {an} " in title_norm:
            matched += 1
            reasons.append(f"artist_in_title:{artist}")
            continue
        # Partial: most tokens appear.
        token_hits = sum(1 for t in a_tokens if f" {t} " in title_norm)
        if token_hits == len(a_tokens) and len(a_tokens) >= 2:
            matched += 1
            reasons.append(f"artist_tokens_in_title:{artist}")
        elif token_hits > 0:
            partial += 1
            reasons.append(f"artist_partial_in_title:{artist}")
        # Weak supporting signal only: channel name matches artist.
        if channel_norm and (channel_norm == an or an in channel_norm or channel_norm in an):
            partial += 0.25
            reasons.append(f"channel_supports_artist:{artist}")

    total = max(1, len([a for a in canonical_artists if normalize_artist_for_match(a)]))
    score = min(1.0, (matched + (partial * 0.35)) / total)
    return score, reasons


def _duration_score(canonical_duration: int, candidate_duration: int) -> tuple[float, str]:
    if not canonical_duration or not candidate_duration:
        return 0.5, "duration_unknown"
    delta = abs(int(canonical_duration) - int(candidate_duration))
    if delta <= STRONG_DURATION_TOLERANCE_SECONDS:
        return 1.0, f"duration_close:{delta}s"
    if delta <= DURATION_TOLERANCE_SECONDS:
        return 0.75, f"duration_ok:{delta}s"
    if delta <= 25:
        return 0.35, f"duration_off:{delta}s"
    return 0.0, f"duration_mismatch:{delta}s"


@dataclass
class MatchResult:
    accepted: bool
    confidence: float
    title_similarity: float
    artist_score: float
    duration_score: float
    reasons: list[str]
    candidate: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "accepted": self.accepted,
            "confidence": round(self.confidence, 4),
            "titleSimilarity": round(self.title_similarity, 4),
            "artistScore": round(self.artist_score, 4),
            "durationScore": round(self.duration_score, 4),
            "reasons": self.reasons,
        }


def score_candidate(
    canonical: dict[str, Any],
    candidate: dict[str, Any],
) -> MatchResult:
    """Score a single YouTube candidate against canonical song metadata."""
    canonical_title = str(canonical.get("title") or "")
    canonical_artists = canonical.get("artists") or []
    if isinstance(canonical_artists, str):
        canonical_artists = [canonical_artists]
    canonical_artists = [str(a).strip() for a in canonical_artists if str(a).strip()]
    if not canonical_artists and canonical.get("artist"):
        canonical_artists = [str(canonical.get("artist")).strip()]
    canonical_duration = int(canonical.get("duration") or 0)

    video_title = str(candidate.get("title") or candidate.get("videoTitle") or "")
    channel_title = str(candidate.get("channelTitle") or candidate.get("uploaderName") or candidate.get("uploader") or "")
    candidate_duration = int(candidate.get("duration_seconds") or candidate.get("duration") or 0)

    reasons: list[str] = []
    title_sim = _title_similarity(canonical_title, video_title)
    reasons.append(f"title_similarity:{title_sim:.2f}")

    artist_score, artist_reasons = _artist_match_score(canonical_artists, video_title, channel_title)
    reasons.extend(artist_reasons)
    if artist_score == 0:
        reasons.append("artist_not_found")

    duration_score, duration_reason = _duration_score(canonical_duration, candidate_duration)
    reasons.append(duration_reason)

    # Version compatibility: do not match remix/live/cover/acoustic/etc to original.
    canonical_version = detect_version(canonical_title)
    candidate_version = detect_version(video_title)
    version_penalty = 0.0
    if canonical_version != candidate_version:
        # If candidate introduces a version not requested, penalize heavily.
        extra = candidate_version - canonical_version
        missing = canonical_version - candidate_version
        if extra:
            version_penalty = 0.35
            reasons.append(f"version_mismatch_extra:{','.join(sorted(extra))}")
        if missing:
            version_penalty = max(version_penalty, 0.30)
            reasons.append(f"version_mismatch_missing:{','.join(sorted(missing))}")
    else:
        if canonical_version:
            reasons.append(f"version_match:{','.join(sorted(canonical_version))}")

    # Weak positive signal: official/artist-like channel (only as a small boost).
    channel_boost = 0.0
    channel_norm = normalize_artist_for_match(channel_title)
    for artist in canonical_artists:
        an = normalize_artist_for_match(artist)
        if an and channel_norm and (channel_norm == an or channel_norm == f"{an} topic" or channel_norm.startswith(an)):
            channel_boost = 0.05
            reasons.append("official_channel_boost")
            break

    # Weighted confidence score (transparent).
    confidence = (
        (title_sim * 0.55) +
        (artist_score * 0.30) +
        (duration_score * 0.15) +
        channel_boost -
        version_penalty
    )
    confidence = max(0.0, min(1.0, confidence))

    accepted = (
        title_sim >= MIN_TITLE_SIMILARITY
        and artist_score >= 0.35
        and confidence >= MIN_PLAYBACK_CONFIDENCE
        and version_penalty < 0.30
    )
    if not accepted:
        reasons.append("below_threshold")

    return MatchResult(
        accepted=accepted,
        confidence=confidence,
        title_similarity=title_sim,
        artist_score=artist_score,
        duration_score=duration_score,
        reasons=reasons,
        candidate=candidate,
    )


def select_best_candidate(
    canonical: dict[str, Any],
    candidates: Iterable[dict[str, Any]],
) -> dict[str, Any] | None:
    """Return the best accepted candidate, or None when no candidate is safe."""
    best: MatchResult | None = None
    for candidate in candidates:
        if not isinstance(candidate, dict):
            continue
        result = score_candidate(canonical, candidate)
        if best is None or result.confidence > best.confidence:
            best = result
    if not best or not best.accepted:
        return None
    selected = dict(best.candidate)
    selected["playbackConfidence"] = round(best.confidence, 4)
    selected["playbackMatch"] = best.to_dict()
    return selected
