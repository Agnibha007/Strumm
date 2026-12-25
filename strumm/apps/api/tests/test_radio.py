"""
Tests for the /radio/{video_id} endpoint.

Tests the full fallback chain, exclude param filtering, and radio_logs persistence.
Dependencies (YTMusic, MongoDB) are mocked so tests run without external services.
Uses httpx.AsyncClient with ASGITransport directly to avoid starlette TestClient
compatibility issues with httpx 0.28+.
"""

from __future__ import annotations

import pytest
from unittest.mock import AsyncMock, MagicMock, patch

# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture
def mock_db():
    """Mock the MongoDB database."""
    db = MagicMock()
    db.PLAYLISTS = "playlists"
    db.LIKED_SONGS = "likedSongs"
    db.PLAYBACK_HISTORIES = "playbackHistories"
    db.USERS = "users"

    # Default: no radio_logs for the user
    db.__getitem__.return_value.find_one = AsyncMock(return_value=None)
    db.__getitem__.return_value.update_one = AsyncMock()
    db.__getitem__.return_value.delete_many = AsyncMock()

    # Playlist aggregation: default empty
    playlist_cursor = AsyncMock()
    playlist_cursor.__aiter__.return_value = iter([])
    db[db.PLAYLISTS].aggregate = MagicMock(return_value=playlist_cursor)

    return db


@pytest.fixture
def mock_ytmusic():
    """Mock YTMusic call_ytmusic_safe."""
    with patch("app.services.ytmusic.call_ytmusic_safe") as mock:
        yield mock


@pytest.fixture
def mock_find_song():
    """Mock find_song_in_db."""
    with patch("app.services.song_lookup.find_song_in_db") as mock:
        yield mock


@pytest.fixture
def client(mock_db):
    """Create a httpx AsyncClient pointed at the FastAPI app."""
    from app.database import mongodb
    mongodb.get_db = MagicMock(return_value=mock_db)

    from app.main import app as _app
    from app.routes.dependencies import get_current_user, get_optional_user

    # Override auth dependency to return a test user for both regular and optional auth
    async def mock_get_current_user():
        return {
            "id": "test_user_123",
            "username": "testuser",
            "email": "test@example.com",
            "createdAt": "2025-01-01T00:00:00",
        }

    async def mock_get_optional_user():
        return {
            "id": "test_user_123",
            "username": "testuser",
            "email": "test@example.com",
            "createdAt": "2025-01-01T00:00:00",
        }

    _app.dependency_overrides[get_current_user] = mock_get_current_user
    _app.dependency_overrides[get_optional_user] = mock_get_optional_user

    from httpx import ASGITransport, AsyncClient
    transport = ASGITransport(app=_app)
    return AsyncClient(transport=transport, base_url="http://test")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

SAMPLE_TRACKS = [
    {
        "videoId": "related1",
        "title": "Related Track 1",
        "artists": [{"name": "Artist A"}],
        "length": 210,
        "thumbnail": [{"url": "https://img.youtube.com/vi/related1/hqdefault.jpg"}],
    },
    {
        "videoId": "related2",
        "title": "Related Track 2",
        "artists": [{"name": "Artist B"}],
        "length": 195,
        "thumbnail": [{"url": "https://img.youtube.com/vi/related2/hqdefault.jpg"}],
    },
]


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


class TestRadioPrimarySource:
    """Radio uses YTMusic watch playlist as primary source."""

    @pytest.mark.asyncio
    async def test_returns_tracks_from_watch_playlist(self, client, mock_ytmusic):
        """Happy path: YTMusic returns tracks, they are mapped correctly."""
        mock_ytmusic.return_value = {"tracks": SAMPLE_TRACKS}

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert resp.status_code == 200
        assert data["success"] is True
        assert len(data["data"]["songs"]) == 2
        assert data["data"]["seed"] == "testSeed"
        assert data["data"]["total"] == 2

        song = data["data"]["songs"][0]
        assert song["videoId"] == "related1"
        assert song["title"] == "Related Track 1"
        assert song["artist"] == "Artist A"
        assert song["duration"] == 210

    @pytest.mark.asyncio
    async def test_excludes_seed_video_id(self, client, mock_ytmusic):
        """The seed videoId is always excluded from results."""
        tracks = SAMPLE_TRACKS + [{
            "videoId": "testSeed",
            "title": "Seed Track",
            "artists": [{"name": "Artist S"}],
            "length": 200,
        }]
        mock_ytmusic.return_value = {"tracks": tracks}

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        video_ids = [s["videoId"] for s in data["data"]["songs"]]
        assert "testSeed" not in video_ids
        assert len(data["data"]["songs"]) == 2

    @pytest.mark.asyncio
    async def test_handles_missing_artists_gracefully(self, client, mock_ytmusic):
        """Tracks without artists are handled gracefully."""
        mock_ytmusic.return_value = {
            "tracks": [
                {
                    "videoId": "vid1",
                    "title": "No Artist Track",
                    "length": 200,
                },
            ]
        }

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        assert data["data"]["songs"][0]["artist"] == "Unknown Artist"

    @pytest.mark.asyncio
    async def test_handles_missing_thumbnail(self, client, mock_ytmusic):
        """Tracks without thumbnails fall back to YouTube default."""
        mock_ytmusic.return_value = {
            "tracks": [
                {
                    "videoId": "vid1",
                    "title": "Track",
                    "artists": [{"name": "Artist"}],
                    "length": 200,
                },
            ]
        }

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        assert data["data"]["songs"][0]["thumbnail"] == \
            "https://img.youtube.com/vi/vid1/hqdefault.jpg"


class TestRadioFallbackChain:
    """Radio falls back through multiple sources when primary fails."""

    @pytest.mark.asyncio
    async def test_fallback_to_db_artist_lookup(
        self, client, mock_ytmusic, mock_find_song, mock_db
    ):
        """When YTMusic fails, falls back to DB songs by same artist."""
        mock_ytmusic.return_value = None
        mock_find_song.return_value = {
            "videoId": "testSeed",
            "title": "Seed Song",
            "artist": "Test Artist",
            "thumbnail": "",
            "duration": 200,
        }

        # Mock playlist aggregation to return some songs
        db_songs = [
            {"videoId": "db1", "title": "DB Song 1", "artist": "Test Artist",
             "thumbnail": "", "duration": 180},
            {"videoId": "db2", "title": "DB Song 2", "artist": "Test Artist",
             "thumbnail": "", "duration": 200},
        ]
        playlist_cursor = AsyncMock()
        playlist_cursor.__aiter__.return_value = iter(db_songs)
        mock_db[mock_db.PLAYLISTS].aggregate = MagicMock(return_value=playlist_cursor)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        assert len(data["data"]["songs"]) == 2
        assert data["data"]["songs"][0]["videoId"] == "db1"

    @pytest.mark.asyncio
    async def test_fallback_to_ytmusic_search(
        self, client, mock_ytmusic, mock_find_song, mock_db
    ):
        """When DB artist lookup fails, falls back to YTMusic search."""
        mock_ytmusic.return_value = None
        mock_find_song.return_value = {
            "videoId": "testSeed",
            "title": "Seed Song",
            "artist": "Unique Artist",
            "thumbnail": "",
            "duration": 200,
        }

        # DB artist lookup returns nothing
        empty_cursor = AsyncMock()
        empty_cursor.__aiter__.return_value = iter([])
        mock_db[mock_db.PLAYLISTS].aggregate = MagicMock(return_value=empty_cursor)

        # Mock search_yt_music_songs at its source module
        with patch("app.routes.search.search_yt_music_songs",
                   new_callable=AsyncMock) as mock_search:
            mock_search.return_value = [
                {"videoId": "search1", "title": "Search Result 1",
                 "artist": "Found Artist", "thumbnail": "",
                 "duration": 190},
            ]

            async with client:
                resp = await client.get("/radio/testSeed?limit=10")
                data = resp.json()

            assert data["success"] is True, f"Expected success but got: {data}"
            assert len(data["data"]["songs"]) == 1
            assert data["data"]["songs"][0]["videoId"] == "search1"

    @pytest.mark.asyncio
    async def test_does_not_return_random_db_tracks_when_no_related_exist(
        self, client, mock_ytmusic, mock_find_song, mock_db
    ):
        """Blind random DB sampling is disabled so unrelated tracks are never injected."""
        mock_ytmusic.return_value = None
        mock_find_song.return_value = None

        db_cursor = AsyncMock()
        db_cursor.__aiter__.return_value = iter([
            {"videoId": "rand1", "title": "Random Song 1",
             "artist": "Random Artist", "thumbnail": "", "duration": 200},
        ])
        mock_db[mock_db.PLAYLISTS].aggregate = MagicMock(return_value=db_cursor)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is False
        assert "No related tracks found" in data["error"]

    @pytest.mark.asyncio
    async def test_filters_same_song_clones_and_derivatives(
        self, client, mock_ytmusic
    ):
        """Radio drops slowed/reverb/loop edits and reuploads of the seed track."""
        mock_ytmusic.return_value = {
            "tracks": [
                {"videoId": "clone1", "title": "Let It Happen (Official Video)", "artists": [{"name": "Tame Impala"}], "length": 467},
                {"videoId": "clone2", "title": "Let It Happen (Slowed + Reverb)", "artists": [{"name": "Chill Edits"}], "length": 540},
                {"videoId": "deriv1", "title": "Borderline (1 Hour Loop)", "artists": [{"name": "Loop Channel"}], "length": 3600},
                {"videoId": "good1", "title": "The Less I Know The Better", "artists": [{"name": "Tame Impala"}], "length": 216},
                {"videoId": "good2", "title": "Apocalypse", "artists": [{"name": "Cigarettes After Sex"}], "length": 290},
            ]
        }

        async with client:
            resp = await client.get("/radio/seed123?limit=10&title=Let+It+Happen&artist=Tame+Impala")
            data = resp.json()

        assert data["success"] is True
        vids = [s["videoId"] for s in data["data"]["songs"]]
        assert vids == ["good1", "good2"]

    @pytest.mark.asyncio
    async def test_returns_error_when_all_sources_exhausted(
        self, client, mock_ytmusic, mock_find_song, mock_db
    ):
        """When all sources fail, returns a clear error."""
        mock_ytmusic.return_value = None
        mock_find_song.return_value = None

        empty_cursor = AsyncMock()
        empty_cursor.__aiter__.return_value = iter([])
        mock_db[mock_db.PLAYLISTS].aggregate = MagicMock(return_value=empty_cursor)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is False
        assert "No related tracks found" in data["error"]


class TestRadioExcludeParam:
    """The exclude query param filters out specified videoIds."""

    @pytest.mark.asyncio
    async def test_excludes_provided_video_ids(self, client, mock_ytmusic):
        """videoIds passed in exclude param are filtered out."""
        mock_ytmusic.return_value = {"tracks": SAMPLE_TRACKS}

        async with client:
            resp = await client.get("/radio/testSeed?limit=10&exclude=related1")
            data = resp.json()

        assert data["success"] is True
        assert len(data["data"]["songs"]) == 1
        assert data["data"]["songs"][0]["videoId"] == "related2"

    @pytest.mark.asyncio
    async def test_excludes_multiple_ids(self, client, mock_ytmusic):
        """Multiple comma-separated videoIds are all excluded."""
        tracks = SAMPLE_TRACKS + [
            {
                "videoId": "related3",
                "title": "Related Track 3",
                "artists": [{"name": "Artist C"}],
                "length": 200,
            },
        ]
        mock_ytmusic.return_value = {"tracks": tracks}

        async with client:
            resp = await client.get("/radio/testSeed?limit=10&exclude=related1,related2")
            data = resp.json()

        assert data["success"] is True
        assert len(data["data"]["songs"]) == 1
        assert data["data"]["songs"][0]["videoId"] == "related3"

    @pytest.mark.asyncio
    async def test_empty_exclude_param_is_ignored(self, client, mock_ytmusic):
        """Empty exclude param does not affect results."""
        mock_ytmusic.return_value = {"tracks": SAMPLE_TRACKS}

        async with client:
            resp = await client.get("/radio/testSeed?limit=10&exclude=")
            data = resp.json()

        assert data["success"] is True
        assert len(data["data"]["songs"]) == 2


class TestRadioLogsPersistence:
    """Radio recommendations are persisted for cross-session freshness."""

    @pytest.mark.asyncio
    async def test_persists_recommended_tracks(self, client, mock_ytmusic, mock_db):
        """Recommended track videoIds are saved to radio_logs."""
        mock_ytmusic.return_value = {"tracks": SAMPLE_TRACKS}

        # Create a shared mock collection for radio_logs to track calls across multiple accesses
        # (The endpoint calls find_one, update_one, delete_many on database["radio_logs"])
        radio_logs_mock = MagicMock()
        radio_logs_mock.find_one = AsyncMock(return_value=None)
        radio_logs_mock.update_one = AsyncMock()
        radio_logs_mock.delete_many = AsyncMock()

        def getitem_side_effect(collection_name):
            if collection_name == "radio_logs":
                return radio_logs_mock
            else:
                mock_collection = MagicMock()
                mock_collection.find_one = AsyncMock(return_value=None)
                mock_collection.update_one = AsyncMock()
                mock_collection.delete_many = AsyncMock()
                return mock_collection

        mock_db.__getitem__ = MagicMock(side_effect=getitem_side_effect)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            assert resp.status_code == 200
            data = resp.json()

        assert data["success"] is True

        # Verify update_one was called on radio_logs
        assert radio_logs_mock.update_one.called

        # update_one is called with positional args: (filter, update, upsert=True)
        call_args, call_kwargs = radio_logs_mock.update_one.call_args
        # The second positional arg is the update document
        update = call_args[1] if len(call_args) > 1 else call_kwargs.get("update", {})

        push_op = update.get("$push", {})
        video_ids_op = push_op.get("videoIds", {})
        assert "related1" in video_ids_op.get("$each", [])
        assert "related2" in video_ids_op.get("$each", [])
        assert video_ids_op.get("$slice") == -300

    @pytest.mark.asyncio
    async def test_excludes_from_radio_logs(self, client, mock_ytmusic, mock_db):
        """Previously recommended tracks from radio_logs are excluded."""
        mock_ytmusic.return_value = {"tracks": SAMPLE_TRACKS}

        # Create a shared mock collection for radio_logs
        radio_logs_mock = MagicMock()

        async def mock_find_one_radio_logs(filter_doc, projection=None):
            if filter_doc and "userId" in filter_doc:
                return {"videoIds": ["related1"]}
            return None

        radio_logs_mock.find_one = mock_find_one_radio_logs
        radio_logs_mock.update_one = AsyncMock()
        radio_logs_mock.delete_many = AsyncMock()

        def getitem_side_effect(collection_name):
            if collection_name == "radio_logs":
                return radio_logs_mock
            else:
                mock_collection = MagicMock()
                mock_collection.find_one = AsyncMock(return_value=None)
                mock_collection.update_one = AsyncMock()
                mock_collection.delete_many = AsyncMock()
                return mock_collection

        mock_db.__getitem__ = MagicMock(side_effect=getitem_side_effect)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        # related1 was in radio_logs, so only related2 should remain
        assert len(data["data"]["songs"]) == 1
        assert data["data"]["songs"][0]["videoId"] == "related2"

    @pytest.mark.asyncio
    async def test_handles_missing_radio_logs(self, client, mock_ytmusic, mock_db):
        """When radio_logs don't exist, all tracks are returned normally."""
        mock_ytmusic.return_value = {"tracks": SAMPLE_TRACKS}

        # Create a shared mock collection for radio_logs
        radio_logs_mock = MagicMock()
        radio_logs_mock.find_one = AsyncMock(return_value=None)
        radio_logs_mock.update_one = AsyncMock()
        radio_logs_mock.delete_many = AsyncMock()

        def getitem_side_effect(collection_name):
            if collection_name == "radio_logs":
                return radio_logs_mock
            else:
                mock_collection = MagicMock()
                mock_collection.find_one = AsyncMock(return_value=None)
                mock_collection.update_one = AsyncMock()
                mock_collection.delete_many = AsyncMock()
                return mock_collection

        mock_db.__getitem__ = MagicMock(side_effect=getitem_side_effect)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        assert len(data["data"]["songs"]) == 2


class TestRadioNormalizationBoundary:
    """Fresh provider tracks are normalized at the response boundary; DB-sampled
    songs are returned exactly as stored."""

    @pytest.mark.asyncio
    async def test_watch_playlist_tracks_are_normalized(
        self, client, mock_ytmusic
    ):
        """A raw prefixed watch-playlist title is split and cleaned before the
        response is emitted."""
        mock_ytmusic.return_value = {"tracks": [
            {
                "videoId": "prefixed1",
                "title": "KK - Aankhon Mein Teri",
                "artists": [{"name": "KK"}],
                "length": 210,
                "thumbnail": [{"url": "https://img.youtube.com/vi/prefixed1/hqdefault.jpg"}],
            },
            {
                "videoId": "omv1",
                "title": "Bones (Official Music Video)",
                "artists": [{"name": "ImagineDragonsVEVO"}],
                "length": 195,
                "thumbnail": [{"url": "https://img.youtube.com/vi/omv1/hqdefault.jpg"}],
            },
        ]}

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        songs = {s["videoId"]: s for s in data["data"]["songs"]}
        assert songs["prefixed1"]["title"] == "Aankhon Mein Teri"
        assert songs["prefixed1"]["artist"] == "KK"
        assert songs["omv1"]["title"] == "Bones"
        assert songs["omv1"]["artist"] == "Imagine Dragons"

    @pytest.mark.asyncio
    async def test_db_artist_fallback_is_returned_verbatim(
        self, client, mock_ytmusic, mock_find_song, mock_db
    ):
        """Legacy DB rows fetched by artist match are NOT re-normalized on read."""
        mock_ytmusic.return_value = None
        mock_find_song.return_value = {
            "videoId": "testSeed",
            "title": "Seed Song",
            "artist": "Old Artist",
            "thumbnail": "",
            "duration": 180,
        }

        db_songs = [
            {"videoId": "dbraw1", "title": "Legacy - Raw Title",
             "artist": "Old Artist", "thumbnail": "", "duration": 180},
        ]
        playlist_cursor = AsyncMock()
        playlist_cursor.__aiter__.return_value = iter(db_songs)
        mock_db[mock_db.PLAYLISTS].aggregate = MagicMock(return_value=playlist_cursor)

        async with client:
            resp = await client.get("/radio/testSeed?limit=10")
            data = resp.json()

        assert data["success"] is True
        assert data["data"]["songs"][0]["videoId"] == "dbraw1"
        assert data["data"]["songs"][0]["title"] == "Legacy - Raw Title"
        assert data["data"]["songs"][0]["artist"] == "Old Artist"
