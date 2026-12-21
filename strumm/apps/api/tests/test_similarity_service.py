"""Tests for free similarity, anti-clone filtering, skip detection, and recency decay."""

from __future__ import annotations

from datetime import datetime, timedelta

from app.services.similarity_service import (
    base_title_key,
    canonical_base_song_key,
    is_same_song_or_variant,
    is_skip_event,
    is_unwanted_derivative,
    primary_artist_key,
    recency_weight,
    split_artists,
    tag_overlap_score,
)


def test_base_title_key_collapses_youtube_variants():
    assert base_title_key("Let It Happen (Official Video)") == "let it happen"
    assert base_title_key("Let It Happen (Slowed + Reverb)") == "let it happen"
    assert base_title_key("Let It Happen - Live at Wembley") == "let it happen"
    assert base_title_key("Let It Happen [Lyrics]") == "let it happen"


def test_split_and_primary_artist():
    assert split_artists("Daft Punk, Julian Casablancas") == ["daft punk", "julian casablancas"]
    assert primary_artist_key("Arijit Singh feat. Shreya Ghoshal") == "arijit singh"


def test_same_song_or_variant_blocks_clones():
    assert is_same_song_or_variant(
        "Let It Happen", "Tame Impala",
        "Let It Happen (Slowed + Reverb)", "Chill Edits",
    )
    assert is_same_song_or_variant(
        "Within", "Daft Punk",
        "Within (Official Audio)", "Daft PunkVEVO",
    )
    assert not is_same_song_or_variant(
        "Let It Happen", "Tame Impala",
        "Borderline", "Tame Impala",
    )


def test_unwanted_derivative_respects_seed_intent():
    assert is_unwanted_derivative("Let It Happen", "Let It Happen (Slowed + Reverb)")
    assert is_unwanted_derivative("Borderline", "Borderline (1 Hour Loop)")
    assert is_unwanted_derivative("Kill Bill", "Kill Bill (Karaoke)")
    # Allowed if the user explicitly searched/played a slowed track
    assert not is_unwanted_derivative("Let It Happen (Slowed)", "Borderline (Slowed)")


def test_skip_detection_and_recency_decay():
    assert is_skip_event(5, 200) is True
    assert is_skip_event(25, 200) is True
    assert is_skip_event(120, 200) is False
    assert is_skip_event(0, 200) is False

    fresh = recency_weight(datetime.utcnow() - timedelta(hours=2))
    old = recency_weight(datetime.utcnow() - timedelta(days=60))
    assert fresh > old
    assert 0.15 <= old <= 1.0


def test_tag_overlap_score():
    assert tag_overlap_score({"electronic", "house"}, {"electronic", "indie"}) == 0.5
    assert tag_overlap_score({"rock"}, {"ambient"}) == 0.0
    assert tag_overlap_score(set(), {"ambient"}) == 0.0


def test_canonical_base_song_key_matches_reuploads():
    k1 = canonical_base_song_key("Instant Crush (Official Video)", "Daft Punk ft. Julian Casablancas")
    k2 = canonical_base_song_key("Instant Crush (Lyrics)", "Daft Punk")
    assert k1 == k2
