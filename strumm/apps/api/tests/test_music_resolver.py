import pytest

from app.services.playback_matcher import score_candidate, select_best_candidate
from app.services.music_resolver import resolve_playback_for_canonical
from app.services import normalizer


def test_channel_uploader_cannot_become_canonical_artist_backend():
    # No structured artist, uploader present, no confident title prefix.
    # Display may fall back to uploader name (UI requirement), but this is
    # not trusted canonical metadata from a title prefix / provider.
    item = {
        "title": "Blinding Lights (Official Audio)",
        "artist": "",
        "uploaderName": "RandomLyricsChannel",
        "channelTitle": "RandomLyricsChannel",
    }
    out = normalizer.normalize_song_display(item)
    assert out["artist"] == "RandomLyricsChannel"
    assert out["title"] == "Blinding Lights"


def test_uploader_known_artist_does_not_override_explicit_prefix():
    item = {
        "title": "The Weeknd - Blinding Lights (Official Video)",
        "artist": "TheWeekndVEVO",  # uploader supplied as artist
        "uploaderName": "TheWeekndVEVO",
        "channelTitle": "TheWeekndVEVO",
    }
    out = normalizer.normalize_song_display(item)
    assert out["artist"] == "The Weeknd"
    assert out["title"] == "Blinding Lights"


def test_matcher_rejects_low_confidence_first_result():
    canonical = {"title": "Blinding Lights", "artists": ["The Weeknd"], "duration": 200}
    candidates = [
        {"videoId": "aaaaaaaaaaa", "title": "Random Vlog", "uploaderName": "Random", "duration_seconds": 200},
        {"videoId": "bbbbbbbbbbb", "title": "Top 10 Lights", "uploaderName": "ListChannel", "duration_seconds": 600},
    ]
    best = select_best_candidate(canonical, candidates)
    assert best is None


def test_matcher_accepts_good_candidate():
    canonical = {"title": "Blinding Lights", "artists": ["The Weeknd"], "duration": 200}
    candidates = [
        {"videoId": "aaaaaaaaaaa", "title": "The Weeknd - Blinding Lights (Official Audio)", "uploaderName": "TheWeekndVEVO", "duration_seconds": 200},
    ]
    best = select_best_candidate(canonical, candidates)
    assert best is not None
    assert best["videoId"] == "aaaaaaaaaaa"
    assert best["playbackConfidence"] >= 0.62


def test_matcher_rejects_remix_for_original():
    canonical = {"title": "Blinding Lights", "artists": ["The Weeknd"], "duration": 200}
    candidates = [
        {"videoId": "remix123456", "title": "The Weeknd - Blinding Lights (Remix)", "uploaderName": "DJ Remix", "duration_seconds": 210},
    ]
    best = select_best_candidate(canonical, candidates)
    assert best is None


def test_matcher_rejects_live_for_original():
    canonical = {"title": "Blinding Lights", "artists": ["The Weeknd"], "duration": 200}
    candidates = [
        {"videoId": "live1234567", "title": "The Weeknd - Blinding Lights (Live)", "uploaderName": "TheWeekndVEVO", "duration_seconds": 240},
    ]
    best = select_best_candidate(canonical, candidates)
    assert best is None


def test_matcher_preserves_live_when_requested():
    canonical = {"title": "Blinding Lights Live", "artists": ["The Weeknd"], "duration": 240}
    candidates = [
        {"videoId": "live1234567", "title": "The Weeknd - Blinding Lights (Live)", "uploaderName": "TheWeekndVEVO", "duration_seconds": 240},
        {"videoId": "orig1234567", "title": "The Weeknd - Blinding Lights (Official Audio)", "uploaderName": "TheWeekndVEVO", "duration_seconds": 200},
    ]
    best = select_best_candidate(canonical, candidates)
    assert best is not None
    assert best["videoId"] == "live1234567"


@pytest.mark.asyncio
async def test_resolve_playback_does_not_attach_low_confidence(monkeypatch):
    # Fake all candidate sources to return bad/unusable candidates.
    from app.services import music_resolver
    from app.services import ytfallback

    monkeypatch.setattr(music_resolver, "ytdata_search", lambda q, limit=6: [
        {"videoId": "badbadbad11", "title": "completely unrelated", "uploaderName": "x", "duration_seconds": 10, "thumbnails": []}
    ])
    async def _no_ytmusic(*args, **kwargs):
        return [{"videoId": "badbadbad22", "title": "nope", "artists": [{"name": "nobody"}], "duration_seconds": 10, "thumbnails": []}]
    monkeypatch.setattr("app.services.ytmusic.search", lambda *a, **k: [{"videoId": "badbadbad22", "title": "nope", "artists": [{"name": "nobody"}], "duration_seconds": 10, "thumbnails": []}])
    monkeypatch.setattr(ytfallback, "search_fallback", lambda *a, **k: [])
    res = await resolve_playback_for_canonical({"title": "Blinding Lights", "artists": ["The Weeknd"], "duration": 200})
    assert res["videoId"] is None
    assert res["status"] == "unresolved"
