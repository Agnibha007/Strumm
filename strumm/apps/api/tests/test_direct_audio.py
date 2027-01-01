"""Tests for the direct-audio / background-playback resolver."""

from unittest.mock import AsyncMock, patch

import pytest

from app.routes.stream import (
    _audio_mime,
    get_direct_audio,
    _run_piped_extract,
)


@pytest.fixture(autouse=True)
def _reset_piped_health():
    """Each test starts with a clean Piped circuit-breaker state (tests that
    fail an instance into cooldown must not leak into later tests)."""
    from app.services.piped import reset_health
    reset_health()
    yield
    reset_health()


def _info_with_formats(*formats):
    return {"title": "Test", "formats": list(formats)}


def _fmt(url, *, audio_only=True, ext="m4a", tbr=128):
    return {
        "url": url,
        "ext": ext,
        "vcodec": "none" if audio_only else "avc1.64001f",
        "acodec": "mp4a.40.2",
        "tbr": tbr,
    }


@pytest.mark.parametrize(
    ("ext", "expected"),
    [
        ("m4a", "audio/mp4"),
        ("mp4", "audio/mp4"),
        ("webm", "audio/webm"),
        ("opus", "audio/webm"),
        ("ogg", "audio/ogg"),
        ("aac", "audio/aac"),
        ("", "audio/mp4"),
    ],
)
def test_audio_mime(ext, expected):
    assert _audio_mime(ext) == expected


async def test_get_direct_audio_returns_none_when_piped_fails():
    with patch("app.routes.stream._run_piped_extract", return_value=None):
        assert await get_direct_audio("videofail01") is None


async def test_get_direct_audio_returns_piped_result():
    fallback = {
        "videoId": "videofb01",
        "audioUrl": "https://piped.example/audio.m4a",
        "mimeType": "audio/mp4",
        "title": "Fallback",
        "duration": 200,
    }
    with patch("app.routes.stream._run_piped_extract", return_value=fallback):
        result = await get_direct_audio("videofb01")
    assert result is not None
    assert result["audioUrl"] == "https://piped.example/audio.m4a"
    assert result["mimeType"] == "audio/mp4"


async def test_get_direct_audio_extracts_and_caches():
    from app.services.cache import _stream_cache

    _stream_cache.clear()

    # Note: the new implementation uses Piped, not yt-dlp
    with patch("app.routes.stream._run_piped_extract", return_value={
        "videoId": "videocache01",
        "audioUrl": "https://googlevideo.example/stream.m4a",
        "mimeType": "audio/mp4",
        "title": "Song",
        "duration": 247,
    }) as mock_extract:
        first = await get_direct_audio("videocache01")
        assert first is not None
        assert first["audioUrl"] == "https://googlevideo.example/stream.m4a"
        assert first["mimeType"] == "audio/mp4"
        mock_extract.assert_called_once()

    # Second call must come from the cache — extractor should not run again.
    with patch("app.routes.stream._run_piped_extract", side_effect=AssertionError("should not be called")):
        second = await get_direct_audio("videocache01")
    assert second == first


def test_run_piped_extract_skips_odycdn_and_prefers_videoplayback():
    payload = {
        "title": "T",
        "duration": 100,
        "audioStreams": [],
        "videoStreams": [
            {"url": "https://player.odycdn.com/v6/streams/abc.mp4", "mimeType": "video/mp4", "videoOnly": False, "bitrate": 0},
            {"url": "https://proxy.piped.example/videoplayback?itag=18", "mimeType": "video/mp4", "videoOnly": False, "bitrate": 0},
            {"url": "https://proxy.piped.example/videoplayback?itag=22", "mimeType": "video/mp4", "videoOnly": True, "bitrate": 0},
            {"url": "https://example/hls.m3u8", "mimeType": "application/x-mpegurl", "videoOnly": False, "bitrate": 0},
        ],
    }
    import requests

    with patch("requests.get") as mock_get:
        mock_get.return_value.status_code = 200
        mock_get.return_value.json.return_value = payload
        from app.services.ytfallback import PIPED_INSTANCES

        result = _run_piped_extract("videopath01")

    assert result is not None
    assert result["audioUrl"] == "https://proxy.piped.example/videoplayback?itag=18"
    assert result["mimeType"] == "audio/mp4"
    mock_get.assert_called_once()
    # First call targets the first Piped instance.
    assert PIPED_INSTANCES[0] in mock_get.call_args.args[0]