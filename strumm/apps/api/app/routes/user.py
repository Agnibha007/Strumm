from fastapi import APIRouter, Depends, HTTPException, Body, Query
from typing import Optional, Dict, Any, List
from bson import ObjectId
from datetime import datetime, timedelta
from app.database import mongodb as db
from app.routes.dependencies import get_current_user
from app.models.schemas import PlayEventSongSchema, SongSchema, UserSettingsSchema
from app.services.security import escaped_regex, parse_object_id, sanitize_text
from app.services.normalizer import canonical_artist, normalize_artist, classify_genre
from app.services.email_service import send_account_deleted_email
from app.services.avatar import decorate_user_avatar
from app.services.user_serializer import serialize_user
from pydantic import BaseModel, field_validator
from pymongo.errors import DuplicateKeyError
import asyncio
import logging
import math
import re
import traceback as _traceback
logger = logging.getLogger("strumm-user")
router = APIRouter(tags=["user"])


async def _get_owned_avatar_media(database, media_id_str, owner_id):
    """Return a ready, undeleted *avatar* media record owned by ``owner_id``."""
    if not ObjectId.is_valid(str(media_id_str)):
        return None
    try:
        return await database[db.MEDIA].find_one({
            "_id": ObjectId(str(media_id_str)),
            "ownerId": owner_id,
            "category": "avatar",
            "status": "ready",
            "deletedAt": None,
        })
    except Exception:
        return None


async def _soft_delete_avatar_media(database, media_id_str):
    """Soft-delete a (now-displaced) B2 avatar record + remove its B2 object.

    B2 is deleted *first*; the Mongo record is only soft-deleted once the
    object is confirmed gone. If the B2 deletion fails the record is left
    intact (``deletedAt`` stays None, status stays ``ready``) so the object
    can never become a permanent orphan: the record is already unreferenced
    (the user now points at the new avatar) and once its ``lastAccessedAt``
    goes stale the periodic media-lifecycle cleanup re-attempts the B2 delete
    and finalizes the record. Soft-deleting here on a B2 failure would hide
    the record from the cleanup candidate query (``deletedAt: None``) forever.
    B2 DELETE is idempotent (a missing object is a no-op success), so a retry
    is always safe.
    """
    if not ObjectId.is_valid(str(media_id_str)):
        return
    record = await database[db.MEDIA].find_one({"_id": ObjectId(str(media_id_str))})
    if not record:
        return
    from app.services import storage as _storage
    try:
        _storage.delete_object(record["objectKey"])
    except _storage.StorageError:
        logger.warning(
            f"failed to delete displaced avatar object key={record['objectKey']!r}; "
            f"record left intact for lifecycle cleanup to retry"
        )
        return
    await database[db.MEDIA].update_one(
        {"_id": record["_id"]},
        {"$set": {"status": "deleted", "deletedAt": datetime.utcnow(), "updatedAt": datetime.utcnow()}},
    )

# Helper to calculate sound DNA
def calculate_sound_dna(histories: List[Dict[str, Any]]) -> Dict[str, int]:
    """Calculate Sound DNA metrics from real listening patterns.
    
    All metrics are scaled 1-10 and represent actual listening behavior.
    Uses only REAL history (never simulated entries).
    """
    if not histories:
        return {
            "energy": 5,
            "discovery": 5,
            "nostalgia": 5,
            "variety": 5,
            "repeatRate": 5
        }
    
    total_listens = len(histories)
    total_minutes = sum(h.get("listenDuration", 0) for h in histories) / 60
    
    # Track metrics
    unique_songs = set()
    unique_artists = set()
    song_play_counts = {}  # videoId -> play count
    artist_play_counts = {}  # canonical_artist -> play count
    
    high_energy_count = 0
    low_energy_count = 0
    nostalgia_count = 0
    
    high_energy_keywords = {"funk", "remix", "dance", "rock", "hype", "party", "rap", "metal", "electronic", "techno", "edm"}
    low_energy_keywords = {"lo-fi", "sleep", "binaural", "serenity", "delta", "theta", "acoustic", "sad", "relax", "meditation", "ambient"}
    nostalgia_keywords = {"classic", "retro", "vintage", "old", "hemanta", "kishore", "lata", "ghazal", "90s", "80s", "70s"}
    
    for h in histories:
        song = h.get("song", {})
        title = str(song.get("title", "")).lower()
        artist = str(song.get("artist", "")).lower()
        vid = song.get("videoId")
        
        if vid:
            unique_songs.add(vid)
            song_play_counts[vid] = song_play_counts.get(vid, 0) + 1
        
        if artist:
            processed_artist = re.sub(r'\s+(?:&|feat\.?|ft\.?|and)\s+', ',', artist)
            artists_list = [a.strip() for a in processed_artist.split(',') if a.strip()]
            for single_art in artists_list:
                canonical_key = canonical_artist(single_art)
                if canonical_key:
                    unique_artists.add(single_art)
                    artist_play_counts[canonical_key] = artist_play_counts.get(canonical_key, 0) + 1
        
        # Energy assessment
        if any(kw in title or kw in artist for kw in high_energy_keywords):
            high_energy_count += 1
        if any(kw in title or kw in artist for kw in low_energy_keywords):
            low_energy_count += 1
        
        # Nostalgia assessment
        if any(kw in title or kw in artist for kw in nostalgia_keywords):
            nostalgia_count += 1
    
    # 1. Energy (1-10): Based on high vs low energy music ratio
    if high_energy_count + low_energy_count > 0:
        energy_ratio = high_energy_count / (high_energy_count + low_energy_count)
        energy_score = int(round(energy_ratio * 10))
    else:
        energy_score = 5  # Neutral if no energy keywords found
    energy_score = max(1, min(10, energy_score))
    
    # 2. Discovery (1-10): Artist diversity - higher = more diverse
    unique_artist_ratio = min(1.0, len(unique_artists) / max(1, total_listens / 5))
    discovery_score = int(round(unique_artist_ratio * 10))
    discovery_score = max(1, min(10, discovery_score))
    
    # 3. Nostalgia (1-10): Proportion of classic/retro music
    nostalgia_ratio = nostalgia_count / total_listens
    nostalgia_score = int(round(nostalgia_ratio * 10))
    nostalgia_score = max(1, min(10, nostalgia_score))
    
    # 4. Variety (1-10): Song diversity - higher = more variety
    unique_song_ratio = len(unique_songs) / max(1, total_listens)
    variety_score = int(round(unique_song_ratio * 10))
    variety_score = max(1, min(10, variety_score))
    
    # 5. Repeat Rate (1-10): How much user replays same songs (1=minimal repeats, 10=heavily repeated)
    if len(unique_songs) > 0:
        avg_plays_per_song = total_listens / len(unique_songs)
        # Map avg_plays_per_song to 1-10 scale:
        # 1 play per song = 1, 2 = ~3, 3 = ~4, 5 = ~6, 10 = ~8, 20+ = 10
        # Using logarithmic scale for natural distribution
        repeat_score = int(round(1 + 3 * math.log2(max(1, avg_plays_per_song))))
    else:
        repeat_score = 1
    repeat_score = max(1, min(10, repeat_score))
    
    return {
        "energy": energy_score,
        "discovery": discovery_score,
        "nostalgia": nostalgia_score,
        "variety": variety_score,
        "repeatRate": repeat_score
    }

def get_music_personality(histories: List[Dict[str, Any]], sound_dna: Dict[str, int]) -> str:
    """Classify the user's music personality from time-of-day patterns and Sound DNA.
    
    Uses all 5 DNA dimensions plus listening time for richer archetypes.
    """
    if not histories:
        return "Novice Listener"
    
    midnight_count = 0
    for h in histories:
        played_at = h.get("playedAt")
        if isinstance(played_at, datetime):
            hour = played_at.hour
            if 0 <= hour < 6:
                midnight_count += 1

    midnight_ratio = midnight_count / len(histories) if histories else 0

    energy = sound_dna.get("energy", 5)
    discovery = sound_dna.get("discovery", 5)
    nostalgia = sound_dna.get("nostalgia", 5)
    variety = sound_dna.get("variety", 5)
    repeat_rate = sound_dna.get("repeatRate", 5)

    # Late-night listener
    if midnight_ratio > 0.4:
        return "Midnight Explorer"

    # High energy + high variety = high-octane explorer
    if energy >= 7 and variety >= 7:
        return "Adrenaline Seeker"

    # High discovery + high variety = genre-hopping explorer
    if discovery >= 7 and variety >= 7:
        return "Sonic Pathfinder"

    # High repeat = creature of comfort
    if repeat_rate >= 7 and nostalgia >= 6:
        return "Memory Collector"

    # High nostalgia + low energy = vintage soul
    if nostalgia >= 7 and energy <= 4:
        return "Retro Archivist"

    # High energy + high repeat = playlist loyalist
    if energy >= 6 and repeat_rate >= 6:
        return "Power Anthem Lover"

    # High discovery + low repeat = fresh-chaser
    if discovery >= 6 and repeat_rate <= 3:
        return "New Release Hunter"

    # High variety + moderate everything = eclectic curator
    if variety >= 7:
        return "Eclectic Curator"

    # High nostalgia = classic soul
    if nostalgia >= 6:
        return "Retro Archivist"

    # High repeat = loyal listener
    if repeat_rate >= 6:
        return "Memory Collector"

    # High energy = vibe chaser
    if energy >= 6:
        return "Vibe Architect"

    return "Melody Harmonizer"


# Helper to calculate user stats dynamically
def compute_user_stats(histories: List[Dict[str, Any]], current_user_statistics: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Compute user stats from REAL playback histories only (no simulated data)."""
    # Always use real histories only - never inject simulated entries
    real_histories = histories

    # 1. Total & Monthly seconds:
    #    The authoritative single source of truth for total listening time is
    #    the atomic counter stored in users.statistics.totalListeningTime (incremented
    #    live by /play-event and monotonically reconciled via CAS).
    #    History sum is used only if it proves a higher total (e.g. data import or
    #    repair) or as fallback if stored statistics are missing. It must NEVER
    #    overwrite the canonical atomic counter with a lower partial history sum.
    total_seconds_hist = sum(h.get("listenDuration", 0) for h in real_histories)
    total_seconds_stored = (current_user_statistics or {}).get("totalListeningTime", 0) or 0

    total_seconds = max(total_seconds_stored, total_seconds_hist)
    total_minutes = int(round(total_seconds / 60))

    thirty_days_ago = datetime.utcnow() - timedelta(days=30)
    monthly_seconds_hist = sum(
        h.get("listenDuration", 0)
        for h in real_histories
        if isinstance(h.get("playedAt"), datetime) and h["playedAt"] >= thirty_days_ago
    )
    monthly_seconds_stored = (current_user_statistics or {}).get("monthlyListeningTime", 0) or 0

    if monthly_seconds_hist > 0:
        monthly_seconds = monthly_seconds_hist
    else:
        monthly_seconds = monthly_seconds_stored
    monthly_seconds = min(monthly_seconds, total_seconds)
    monthly_minutes = int(round(monthly_seconds / 60))
    
    # 2. Top Songs from REAL data
    song_counts = {}
    for h in real_histories:
        song = h.get("song", {})
        vid = song.get("videoId")
        duration = song.get("duration", 180) or 180
        if vid:
            if vid not in song_counts:
                song_counts[vid] = {
                    "title": song.get("title", "Unknown Track"),
                    "artist": song.get("artist", "Unknown Artist"),
                    "thumbnail": song.get("thumbnail", ""),
                    "image": song.get("thumbnail", ""),
                    "videoId": vid,
                    "plays": 0,
                    "minutes": 0,
                    "totalSeconds": 0,
                    "duration": duration
                }
            song_counts[vid]["totalSeconds"] += h.get("listenDuration", 0)
            
    # Post-calculate song plays
    for vid, sc in song_counts.items():
        sc["plays"] = max(1, int(round(sc["totalSeconds"] / max(1, sc["duration"]))))
        sc["count"] = sc["plays"]
        sc["minutes"] = int(round(sc["totalSeconds"] / 60))
        sc["totalMinutes"] = sc["minutes"]
        if "totalSeconds" in sc:
            del sc["totalSeconds"]
            
    sorted_songs = sorted(song_counts.values(), key=lambda x: x["plays"], reverse=True)[:5]
    if not sorted_songs and current_user_statistics and current_user_statistics.get("topSongs"):
        sorted_songs = current_user_statistics.get("topSongs")
    
    # 3. Top Artists from REAL data — grouped by canonicalArtist to prevent duplicates
    #    e.g. "Arijit Singh", "ARIJIT SINGH", "Arijit Singh Official" all collapse
    #    under the same canonical key.  The most-played display name wins.
    canonical_groups: dict = {}
    for h in real_histories:
        artist = h.get("song", {}).get("artist", "Unknown Artist")
        thumbnail = h.get("song", {}).get("thumbnail", "")
        if artist:
            processed_artist = re.sub(r'\s+(?:&|feat\.?|ft\.?|and)\s+', ',', artist)
            artists_list = [a.strip() for a in processed_artist.split(',') if a.strip()]
            for single_art in artists_list:
                canonical_key = canonical_artist(single_art)
                if not canonical_key:
                    continue
                if canonical_key not in canonical_groups:
                    canonical_groups[canonical_key] = {
                        "artist": single_art,
                        "thumbnail": thumbnail,
                        "image": thumbnail,
                        "count": 0,
                        "plays": 0,
                        "minutes": 0,
                        "totalSeconds": 0,
                        "display_name": single_art,
                        "name_counts": {single_art.lower(): 1},
                    }
                else:
                    # Track display name frequencies — most common wins
                    name_lower = single_art.lower()
                    group = canonical_groups[canonical_key]
                    group["name_counts"][name_lower] = group["name_counts"].get(name_lower, 0) + 1
                    # Update display name if this variant is more common
                    if group["name_counts"][name_lower] > group["name_counts"].get(group["display_name"].lower(), 0):
                        group["display_name"] = single_art
                    # Keep the best thumbnail
                    if thumbnail and not group["thumbnail"]:
                        group["thumbnail"] = thumbnail
                        group["image"] = thumbnail
                canonical_groups[canonical_key]["totalSeconds"] += h.get("listenDuration", 0)
                
    # Sum up artist plays based on their songs' calculated plays
    for canonical_key, ac in canonical_groups.items():
        artist_plays = 0
        for s in song_counts.values():
            song_artist = s.get("artist", "")
            if song_artist:
                song_artists_list = [sa.strip().lower() for sa in re.sub(r'\s+(?:&|feat\.?|ft\.?|and)\s+', ',', song_artist).split(',') if sa.strip()]
                # Match against canonical artist
                for sa in song_artists_list:
                    if canonical_artist(sa) == canonical_key:
                        artist_plays += s["plays"]
                        break
        ac["plays"] = max(1, artist_plays)
        ac["count"] = ac["plays"]
        ac["artist"] = ac["display_name"]  # Use best display name
        ac["minutes"] = int(round(ac["totalSeconds"] / 60))
        # Remove internal tracking fields
        for field in ["totalSeconds", "display_name", "name_counts"]:
            ac.pop(field, None)
            
    sorted_artists = sorted(canonical_groups.values(), key=lambda x: x["plays"], reverse=True)[:5]
    if not sorted_artists and current_user_statistics and current_user_statistics.get("topArtists"):
        sorted_artists = []
        for art in current_user_statistics.get("topArtists"):
            sorted_artists.append({
                "artist": art.get("name", "Unknown Artist"),
                "plays": art.get("playCount", 0),
                "count": art.get("playCount", 0),
                "thumbnail": "",
                "image": ""
            })
    
    # Ensure canonicalName is set for all entries (backward compat with legacy data)
    for art in sorted_artists:
        if not art.get("canonicalName"):
            art["canonicalName"] = canonical_artist(art.get("artist", ""))
            
    # 4. Sound DNA — always calculated from REAL histories only
    # Never use simulated entries - sound DNA must reflect actual listening patterns
    sound_dna = calculate_sound_dna(real_histories)
    
    return {
        "totalListeningTime": total_seconds,
        "monthlyListeningTime": monthly_seconds,
        "totalMinutes": total_minutes,
        "monthlyMinutes": monthly_minutes,
        "topSongs": sorted_songs,
        "topArtists": sorted_artists,
        "soundDNA": sound_dna
    }

# User Profile
@router.get("/profile")
async def get_profile(current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        user_id_str = current_user["id"]
        possible_ids = [user_id_str]
        if ObjectId.is_valid(user_id_str):
            possible_ids.append(ObjectId(user_id_str))
            
        histories = await database[db.PLAYBACK_HISTORIES].find(
            {"userId": {"$in": possible_ids}},
            {"song": 1, "listenDuration": 1, "playedAt": 1, "_id": 0}
        ).sort("playedAt", -1).to_list(length=5000)
        fresh_user = await database[db.USERS].find_one({"_id": parse_object_id(user_id_str)})
        stored_statistics = (fresh_user or {}).get("statistics") or current_user.get("statistics")

        stats = compute_user_stats(histories, stored_statistics)
        user_data = serialize_user(fresh_user or current_user)
        user_data["soundDNA"] = stats["soundDNA"]
        user_data["statistics"] = {
            "totalListeningTime": stats["totalListeningTime"],
            "monthlyListeningTime": stats["monthlyListeningTime"],
            "topArtists": stats["topArtists"],
            "topSongs": stats["topSongs"]
        }
        await decorate_user_avatar(user_data)
        return {
            "success": True,
            "data": user_data
        }
    except Exception as e:
        logger.error(f"Error calculating soundDNA for profile: {e}\n{_traceback.format_exc()}")
        current_user["soundDNA"] = {
            "energy": 5, "discovery": 5, "nostalgia": 5, "variety": 5, "repeatRate": 5
        }
        return {
            "success": True,
            "data": serialize_user(current_user)
        }

@router.patch("/profile")
async def update_profile(
    displayName: Optional[str] = Body(None),
    username: Optional[str] = Body(None),
    avatar: Optional[str] = Body(None),
    avatarMediaId: Optional[str] = Body(None),
    theme: Optional[str] = Body(None),
    settings: Optional[UserSettingsSchema] = Body(None),
    current_user: dict = Depends(get_current_user)
):
    try:
        database = db.get_db()
        update_data = {}
        if username is not None:
            cleaned_username = sanitize_text(username, max_length=50).strip().lower()
            if not cleaned_username:
                return {"success": False, "error": "Username cannot be empty."}
            if not re.match(r"^[a-z0-9_-]+$", cleaned_username):
                return {"success": False, "error": "Username can only contain lowercase letters, numbers, underscores, and dashes."}
            existing = await database[db.USERS].find_one({
                "username": cleaned_username,
                "_id": {"$ne": parse_object_id(current_user["id"])}
            })
            if existing:
                return {"success": False, "error": "Username is already taken by another user."}
            update_data["username"] = cleaned_username

        if displayName is not None:
            cleaned_display_name = sanitize_text(displayName, max_length=120)
            if not cleaned_display_name:
                return {"success": False, "error": "Display name cannot be empty."}
            update_data["displayName"] = cleaned_display_name
        old_avatar_media_id = current_user.get("avatarMediaId")
        if avatarMediaId is not None:
            # B2-backed avatar: the new object must already be confirmed by the
            # frontend (POST /media/confirm) before we repoint the reference.
            new_media = await _get_owned_avatar_media(database, avatarMediaId, current_user["id"])
            if new_media is None:
                return {"success": False, "error": "Avatar media was not found or is not ready."}
            update_data["avatarMediaId"] = avatarMediaId
            # Drop the legacy base64 so we don't store both; the media record is
            # now the source of truth.
            update_data["avatar"] = ""
        elif avatar is not None:
            is_data_uri = avatar.startswith("data:image/")
            max_len = 2_500_000 if is_data_uri else 1500
            update_data["avatar"] = sanitize_text(avatar, max_length=max_len)
            # A legacy base64 upload clears any previous B2 reference.
            update_data["avatarMediaId"] = ""
        if theme is not None:
            update_data["theme"] = sanitize_text(theme, max_length=80)
            
        if settings is not None:
            # Map settings dictionary
            for key, val in settings.model_dump().items():
                if val is not None:
                    update_data[f"settings.{key}"] = val

        if update_data:
            await database[db.USERS].update_one(
                {"_id": parse_object_id(current_user["id"])},
                {"$set": update_data}
            )

        # Retrieve updated user doc
        user = await database[db.USERS].find_one({"_id": parse_object_id(current_user["id"])})
        user["id"] = str(user["_id"])
        del user["_id"]
        await decorate_user_avatar(user)

        # If we swapped in a new B2 avatar, the old B2 avatar can now be
        # cleaned up (new one is confirmed & referenced at this point).
        if old_avatar_media_id and old_avatar_media_id != update_data.get("avatarMediaId"):
            await _soft_delete_avatar_media(database, old_avatar_media_id)

        return {
            "success": True,
            "data": serialize_user(user)
        }
    except Exception as e:
        logger.error(f"Error updating profile: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

# Library Aggregator
@router.get("/library")
async def get_library(current_user: dict = Depends(get_current_user)):
    user_id_str = current_user["id"]
    logger.debug(f"[/library] Authenticated User ID: {user_id_str}")
    try:
        database = db.get_db()
        possible_ids = [user_id_str]
        if ObjectId.is_valid(user_id_str):
            possible_ids.append(ObjectId(user_id_str))
            
        mongo_query = {"userId": {"$in": possible_ids}}
        logger.debug(f"[/library] Mongo Query for Playlists: {mongo_query}")
        
        # 1. Playlists
        playlists_cursor = database[db.PLAYLISTS].find(mongo_query)
        playlists = []
        async for doc in playlists_cursor:
            doc["_id"] = str(doc["_id"])
            doc["id"] = str(doc["_id"])
            doc["userId"] = str(doc["userId"])
            playlists.append(doc)
            
        playlist_count = len(playlists)
        logger.debug(f"[/library] Playlist count: {playlist_count}")
        
        # 2. Liked Songs Count
        liked_query = {"userId": {"$in": possible_ids}}
        liked_count = await database[db.LIKED_SONGS].count_documents(liked_query)
        logger.debug(f"[/library] Liked songs count: {liked_count}")
        
        return {
            "success": True,
            "data": {
                "playlists": playlists,
                "likedSongsCount": liked_count
            }
        }
    except Exception as e:
        tb_str = _traceback.format_exc()
        logger.error(f"[/library] Exception traceback:\n{tb_str}")
        logger.error(f"Error fetching library: {str(e)}\n{tb_str}")
        return {"success": False, "error": "An internal error occurred."}

# Liked Songs CRUD
async def _sync_liked_songs_playlist(database, user_id_str: str, user_id_oid):
    """Keep the user's automatic 'Liked Songs' playlist in sync with the
    LIKED_SONGS collection. Rebuilds the playlist's songs array to exactly
    match the user's liked songs (newest first)."""
    liked = []
    cursor = database[db.LIKED_SONGS].find(
        {"userId": {"$in": [user_id_str, user_id_oid]}}
    ).sort("likedAt", -1)
    async for doc in cursor:
        song = doc.get("song")
        if song and isinstance(song, dict):
            liked.append(song)

    playlist = await database[db.PLAYLISTS].find_one({
        "userId": user_id_oid,
        "special": "liked"
    })
    if playlist is None:
        await database[db.PLAYLISTS].insert_one({
            "userId": user_id_oid,
            "name": "Liked Songs",
            "description": "All the songs you've hearted, kept up to date automatically.",
            "songs": liked,
            "visibility": "private",
            "followers": 0,
            "collaborators": [],
            "special": "liked",
            "createdAt": datetime.utcnow()
        })
    else:
        await database[db.PLAYLISTS].update_one(
            {"_id": playlist["_id"]},
            {"$set": {"songs": liked}}
        )


@router.get("/liked")
async def get_liked_songs(
    limit: int = 50,
    skip: int = 0,
    current_user: dict = Depends(get_current_user)
):
    try:
        database = db.get_db()
        user_id_str = current_user["id"]
        user_id_oid = ObjectId(user_id_str)
        # Lazily materialize the auto 'Liked Songs' playlist for existing likes.
        playlist_exists = await database[db.PLAYLISTS].find_one({
            "userId": user_id_oid,
            "special": "liked"
        })
        if playlist_exists is None:
            await _sync_liked_songs_playlist(database, user_id_str, user_id_oid)
        cursor = database[db.LIKED_SONGS].find({"userId": {"$in": [user_id_str, user_id_oid]}}).sort("likedAt", -1).skip(skip).limit(limit)
        liked_songs = []
        async for doc in cursor:
            doc["id"] = str(doc["_id"])
            doc["userId"] = str(doc["userId"])
            del doc["_id"]
            if "likedAt" in doc:
                doc["likedAt"] = doc["likedAt"].isoformat()
            liked_songs.append(doc)
            
        return {
            "success": True,
            "data": liked_songs
        }
    except Exception as e:
        logger.error(f"Error listing liked songs: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.get("/liked/{video_id}")
async def check_if_liked(
    video_id: str,
    current_user: dict = Depends(get_current_user)
):
    try:
        database = db.get_db()
        user_id_str = current_user["id"]
        user_id_oid = ObjectId(user_id_str)
        existing = await database[db.LIKED_SONGS].find_one({
            "userId": {"$in": [user_id_str, user_id_oid]},
            "song.videoId": video_id
        })
        return {
            "success": True,
            "data": {"liked": bool(existing)}
        }
    except Exception as e:
        return {"success": False, "error": "An internal error occurred."}

@router.post("/liked")
async def toggle_like_song(
    song: SongSchema,
    current_user: dict = Depends(get_current_user)
):
    try:
        database = db.get_db()
        user_id_str = current_user["id"]
        user_id_oid = ObjectId(user_id_str)
        # Check if already liked
        existing = await database[db.LIKED_SONGS].find_one({
            "userId": {"$in": [user_id_str, user_id_oid]},
            "song.videoId": song.videoId
        })
        
        if existing:
            # Unlike the song
            await database[db.LIKED_SONGS].delete_one({"_id": existing["_id"]})
            await _sync_liked_songs_playlist(database, user_id_str, user_id_oid)
            return {
                "success": True,
                "data": {"liked": False, "message": "Song removed from Liked Songs."}
            }
        else:
            # Like the song
            new_like = {
                "userId": user_id_str,
                "song": song.model_dump(),
                "likedAt": datetime.utcnow()
            }
            await database[db.LIKED_SONGS].insert_one(new_like)
            await _sync_liked_songs_playlist(database, user_id_str, user_id_oid)
            return {
                "success": True,
                "data": {"liked": True, "message": "Song added to Liked Songs."}
            }
    except Exception as e:
        logger.error(f"Error toggling liked song status: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

# --- Background task debouncing for play events ---
_stats_recalc_pending: Dict[str, asyncio.Task] = {}
STATS_RECALC_DEBOUNCE = 30  # seconds

def _schedule_stats_recalculation(user_id: str) -> None:
    """Debounce stats recalculation: max once per 30 seconds per user."""
    if user_id in _stats_recalc_pending:
        _stats_recalc_pending[user_id].cancel()
    _stats_recalc_pending[user_id] = asyncio.create_task(
        _debounced_recalc(user_id)
    )

async def _debounced_recalc(user_id: str) -> None:
    """Wait for debounce window, then recalculate stats."""
    await asyncio.sleep(STATS_RECALC_DEBOUNCE)
    _stats_recalc_pending.pop(user_id, None)
    try:
        await recalculate_user_stats_and_save(user_id)
    except Exception as e:
        logger.error(f"Debounced stats recalc failed for {user_id}: {type(e).__name__}")

async def _check_podcast_badges(user_id: str, video_id: str) -> None:
    """Check and award podcast badges in background (off the hot path)."""
    try:
        database = db.get_db()
        user_oid = parse_object_id(user_id)
        episode_id = video_id.replace("podcast-", "")

        episode_doc = None
        if ObjectId.is_valid(episode_id):
            episode_doc = await database[db.PODCAST_EPISODES].find_one({"_id": ObjectId(episode_id)})

        if not episode_doc:
            return

        show_id = episode_doc.get("showId")

        # Count unique podcast episodes for this user via aggregation (faster than fetch-all)
        possible_ids = [user_id]
        if ObjectId.is_valid(user_id):
            possible_ids.append(ObjectId(user_id))

        count_pipeline = [
            {"$match": {"userId": {"$in": possible_ids}, "song.videoId": {"$regex": "^podcast-"}}},
            {"$group": {"_id": "$song.videoId"}},
            {"$count": "total"}
        ]
        count_result = await database[db.PLAYBACK_HISTORIES].aggregate(count_pipeline).to_list(1)
        unique_count = count_result[0]["total"] if count_result else 0
        # +1 for current episode
        unique_count = max(unique_count, 1)

        user_doc = await database[db.USERS].find_one({"_id": user_oid})
        existing_badges = user_doc.get("badges", []) if user_doc else []
        existing_badge_ids = {b["id"] for b in existing_badges}

        new_badges = []

        if unique_count >= 1 and "podcast-first" not in existing_badge_ids:
            new_badges.append({
                "id": "podcast-first",
                "title": "Podcast Pioneer",
                "description": "Listened to your first podcast episode.",
                "icon": "🎙️",
                "earnedAt": datetime.utcnow().isoformat()
            })

        if unique_count >= 5 and "podcast-fifth" not in existing_badge_ids:
            new_badges.append({
                "id": "podcast-fifth",
                "title": "Podcast Devotee",
                "description": "Listened to 5 podcast episodes.",
                "icon": "🎧",
                "earnedAt": datetime.utcnow().isoformat()
            })

        if show_id:
            completist_badge_id = f"podcast-completist-{show_id}"
            if completist_badge_id not in existing_badge_ids:
                show_episode_count = await database[db.PODCAST_EPISODES].count_documents({"showId": show_id})
                if unique_count >= show_episode_count and show_episode_count > 0:
                    show_doc = await database[db.PODCAST_SHOWS].find_one({"_id": parse_object_id(show_id)})
                    show_title = show_doc.get("title", "this podcast") if show_doc else "this podcast"
                    new_badges.append({
                        "id": completist_badge_id,
                        "title": f"{show_title} Completist",
                        "description": f"Listened to every episode of '{show_title}'.",
                        "icon": "🏆",
                        "earnedAt": datetime.utcnow().isoformat()
                    })

        if new_badges:
            await database[db.USERS].update_one(
                {"_id": user_oid},
                {"$push": {"badges": {"$each": new_badges}}}
            )
    except Exception as e:
        logger.error(f"Podcast badge check failed for {user_id}: {type(e).__name__}")

# Upper bound on the listening time a single play event may contribute. A client
# already caps its batches here; anything larger is a client bug or a corrupt
# delta, and is clamped rather than rejected (see _coerce_listen_duration).
PLAY_EVENT_MAX_SECONDS = 300


class PlayEventRequest(BaseModel):
    song: PlayEventSongSchema
    listenDuration: int # seconds listened in this interval (e.g., 30s sync)
    # Client-generated idempotency key. When present, the same eventId is never
    # counted twice (a unique sparse index on playbackhistories.eventId backs an
    # insert-first claim). Retries after a lost response therefore cannot double
    # the user's total listening time.
    eventId: Optional[str] = None

    @field_validator("listenDuration", mode="before")
    @classmethod
    def _coerce_listen_duration(cls, value):
        """Accept fractional, stringified, and null durations.

        The client measures seconds from media-position deltas, so a float is a
        perfectly ordinary value here, and a JSON `null` is what a NaN position
        becomes on the wire. Both are measurement artefacts, not abuse.

        Rejecting the whole event with a 422 was the worst possible response: the
        client keeps unacknowledged events in a persisted queue and replays
        them, so a value that can never become valid is retried forever while the
        user's real listening time is silently lost for the rest of the session.

        Everything is therefore normalised rather than rejected:
          * null / non-numeric / non-positive -> 0 ("nothing measurable")
          * fractional -> truncated (never rounded up, so a value cannot inflate
            the total)
          * above the per-event ceiling -> clamped, for the same reason: the
            alternative is a permanent replay loop for an event that can never
            succeed.
        """
        if value is None:
            return 0
        # bool is an int subclass; True must not become 1 second of listening.
        if isinstance(value, bool):
            return 0
        if isinstance(value, str):
            value = value.strip()
            if not value:
                return 0
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            return 0
        if not math.isfinite(parsed) or parsed <= 0:
            return 0
        return min(int(parsed), PLAY_EVENT_MAX_SECONDS)

class PlayerStateRequest(BaseModel):
    deviceId: str = "primary"
    currentSong: Optional[SongSchema] = None
    queue: List[SongSchema] = []
    volume: float = 0.8
    currentTime: float = 0.0
    isPlaying: bool = False
    currentIndex: int = -1
    isShuffle: bool = False
    repeatMode: str = "none"
    playbackRate: float = 1.0

@router.post("/play-event")
async def register_play_event(
    payload: PlayEventRequest,
    current_user: dict = Depends(get_current_user)
):
    try:
        database = db.get_db()
        userId = ObjectId(current_user["id"])
        song_dict = payload.song.model_dump()

        if payload.listenDuration <= 0:
            # Nothing measurable to count. Acknowledge rather than 422: the
            # client keeps unacknowledged events in a persisted queue and
            # retries them, so an error response here would replay a value that
            # can never become valid and stall the whole queue behind it.
            return {
                "success": True,
                "data": {
                    "message": "No measurable listening time in this interval; +0 seconds added.",
                    "totalListeningTime": (current_user.get("statistics", {}).get("totalListeningTime", 0) or 0)
                }
            }

        # The schema has already normalised and clamped this to
        # [0, PLAY_EVENT_MAX_SECONDS], and 0 returned above, so this cannot
        # raise. Clamping rather than validating is deliberate: a rejected event
        # is replayed by the client forever.
        duration_delta = min(payload.listenDuration, PLAY_EVENT_MAX_SECONDS)

        event_id = sanitize_text(payload.eventId or "", max_length=64) or None

        # 1. Log playback event in history. When an eventId is supplied this
        # insert doubles as an *atomic claim*: the unique sparse index on
        # playbackhistories.eventId guarantees the same event is inserted at
        # most once, so retried flushes (a lost response, then an offline
        # retry) can never increment totalListeningTime twice.
        from app.services.similarity_service import is_skip_event
        from app.services.cache import invalidate_user_recommendations
        history_entry = {
            "userId": userId,
            "song": song_dict,
            "listenDuration": duration_delta,
            "isSkip": is_skip_event(duration_delta, song_dict.get("duration") or 0),
            "playedAt": datetime.utcnow()
        }
        if event_id:
            history_entry["eventId"] = event_id

        try:
            await database[db.PLAYBACK_HISTORIES].insert_one(history_entry)
        except DuplicateKeyError:
            # The event was already claimed by this request earlier. Return the
            # same success the client would have seen — no history row, no $inc.
            return {
                "success": True,
                "data": {
                    "message": f"Listening stats already recorded for event; +0 seconds added.",
                    "totalListeningTime": (current_user.get("statistics", {}).get("totalListeningTime", 0) or 0)
                }
            }
        # Refresh Discovery Mix on new real listens/skips so taste updates live
        invalidate_user_recommendations(str(userId))
        
        # 2. Update user activity (single atomic upsert, no extra query)
        show_act = current_user.get("settings", {}).get("showListeningActivity", True)
        if show_act:
            await database["activities"].update_one(
                {"userId": userId},
                {"$set": {
                    "userId": userId,
                    "type": "listening",
                    "song": song_dict,
                    "timestamp": datetime.utcnow(),
                    "expiresAt": datetime.utcnow() + timedelta(minutes=5)
                }},
                upsert=True
            )
        
        # 3. Update totalListeningTime atomically (single query)
        await database[db.USERS].update_one(
            {"_id": parse_object_id(userId)},
            {"$inc": {"statistics.totalListeningTime": duration_delta}}
        )
        
        # 4. Fire-and-forget background tasks (no blocking queries on hot path)
        # Debounce stats recalculation per user (max once per 30 seconds)
        _schedule_stats_recalculation(str(userId))
        
        # Podcast badge check is also offloaded to background
        if song_dict.get("videoId", "").startswith("podcast-"):
            asyncio.create_task(_check_podcast_badges(str(userId), song_dict["videoId"]))

        return {
            "success": True,
            "data": {
                "message": f"Listening stats updated. +{duration_delta} seconds added.",
                "totalListeningTime": (current_user.get("statistics", {}).get("totalListeningTime", 0) or 0) + duration_delta
            }
        }
    except Exception as e:
        logger.error(f"Error registering playback event: {type(e).__name__}")
        return {"success": False, "error": "Failed to register play event."}

@router.get("/player-state")
async def get_player_state(current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        state = await database[db.PLAYER_STATES].find_one({"userId": current_user["id"], "deviceId": "primary"})
        if not state:
            return {"success": True, "data": None}

        state["id"] = str(state["_id"])
        del state["_id"]
        if "updatedAt" in state:
            state["updatedAt"] = state["updatedAt"].isoformat()
        return {"success": True, "data": state}
    except Exception as e:
        logger.error(f"Error loading player state: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.put("/player-state")
async def save_player_state(
    payload: PlayerStateRequest,
    current_user: dict = Depends(get_current_user)
):
    try:
        database = db.get_db()
        volume = max(0.0, min(1.0, float(payload.volume)))
        current_time = max(0.0, float(payload.currentTime))
        playback_rate = max(0.25, min(2.0, float(payload.playbackRate)))
        repeat_mode = payload.repeatMode if payload.repeatMode in {"none", "all", "one"} else "none"

        state_doc = {
            "userId": current_user["id"],
            "deviceId": "primary",
            "currentSong": payload.currentSong.model_dump() if payload.currentSong else None,
            "queue": [song.model_dump() for song in payload.queue[:200]],
            "volume": volume,
            "currentTime": current_time,
            "isPlaying": payload.isPlaying,
            "currentIndex": payload.currentIndex,
            "isShuffle": payload.isShuffle,
            "repeatMode": repeat_mode,
            "playbackRate": playback_rate,
            "updatedAt": datetime.utcnow()
        }

        await database[db.PLAYER_STATES].update_one(
            {"userId": current_user["id"], "deviceId": "primary"},
            {"$set": state_doc},
            upsert=True
        )

        # Update/delete direct listening activities to reflect real-time playing state
        show_act = current_user.get("settings", {}).get("showListeningActivity", True)
        if show_act:
            if payload.isPlaying and payload.currentSong:
                await database["activities"].update_one(
                    {"userId": current_user["id"]},
                    {"$set": {
                        "userId": current_user["id"],
                        "type": "listening",
                        "song": payload.currentSong.model_dump(),
                        "timestamp": datetime.utcnow(),
                        "expiresAt": datetime.utcnow() + timedelta(minutes=2)
                    }},
                    upsert=True
                )
            else:
                await database["activities"].delete_one({"userId": current_user["id"], "type": "listening"})
        else:
            await database["activities"].delete_one({"userId": current_user["id"], "type": "listening"})

        return {"success": True, "data": {"message": "Player state saved."}}
    except Exception as e:
        logger.error(f"Error saving player state: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.delete("/profile")
async def delete_user_account(current_user: dict = Depends(get_current_user)):
    user_id = str(current_user["id"])
    user_email = str(current_user.get("email") or "").strip().lower()
    try:
        database = db.get_db()
        user_oid = parse_object_id(user_id)
        possible_ids = [user_id, user_oid]
        possible_id_strings = {user_id, str(user_oid)}

        # Remove owned objects from B2 before deleting their MongoDB records.
        # If object storage is unavailable, keep the account intact so a retry
        # can finish erasure instead of claiming that all data was removed.
        from app.services import storage
        media_records = await database[db.MEDIA].find({
            "ownerId": {"$in": possible_ids},
        }).to_list(length=None)
        active_media_records = [record for record in media_records if not record.get("deletedAt")]
        media_objects_to_remove = [record for record in active_media_records if record.get("objectKey")]
        if media_objects_to_remove and not storage.storage_enabled():
            logger.error("Account deletion blocked: media storage is not configured for user %s", user_id)
            return {
                "success": False,
                "error": "Uploaded media could not be removed from active storage because storage is unavailable. Your account has not been deleted; please retry later.",
            }

        # B2 DELETE is safe to retry. Do not remove MongoDB ownership records
        # until every active owned object has been processed successfully.
        for record in media_objects_to_remove:
            try:
                storage.delete_object(record["objectKey"])
            except Exception as exc:
                logger.error(
                    "Account deletion blocked: failed to remove owned media user=%s media=%s: %s",
                    user_id,
                    record.get("_id"),
                    str(exc)[:200],
                )
                return {
                    "success": False,
                    "error": "Uploaded media could not be removed from active storage. Your account has not been deleted; please retry.",
                }

        # Remove all media metadata, including already-soft-deleted records.
        # B2 Keep-all-versions behavior is disclosed in the privacy/terms pages;
        # old physical versions are governed by the bucket's lifecycle policy.
        await database[db.MEDIA].delete_many({"ownerId": {"$in": possible_ids}})

        # Capture owned playlist IDs before deleting playlists so their shared
        # activity history can be removed even when another collaborator wrote it.
        owned_playlists = await database[db.PLAYLISTS].find(
            {"userId": {"$in": possible_ids}}
        ).to_list(length=None)
        owned_playlist_ids = [str(item["_id"]) for item in owned_playlists if item.get("_id") is not None]

        # Delete records owned by this account. Include both legacy string and
        # ObjectId representations where a collection has used both formats.
        await database[db.SESSIONS].delete_many({"userId": {"$in": possible_ids}})
        await database[db.PLAYLISTS].delete_many({"userId": {"$in": possible_ids}})
        await database[db.LIKED_SONGS].delete_many({"userId": {"$in": possible_ids}})
        await database[db.PLAYBACK_HISTORIES].delete_many({"userId": {"$in": possible_ids}})
        await database[db.PLAYER_STATES].delete_many({"userId": {"$in": possible_ids}})
        await database[db.SHARES].delete_many({"userId": {"$in": possible_ids}})
        await database[db.PODCAST_PROGRESS].delete_many({"userId": {"$in": possible_ids}})
        await database[db.RECENTLY_PLAYED].delete_many({"userId": {"$in": possible_ids}})
        await database["songMemories"].delete_many({"userId": {"$in": possible_ids}})
        await database["follows"].delete_many({
            "$or": [
                {"userId": {"$in": possible_ids}},
                {"contentType": "user", "contentId": {"$in": possible_ids}},
            ]
        })
        await database["activities"].delete_many({"userId": {"$in": possible_ids}})
        playlist_activity_query = [{"userId": {"$in": possible_ids}}]
        if owned_playlist_ids:
            playlist_activity_query.append({"playlistId": {"$in": owned_playlist_ids}})
        await database["playlist_activity"].delete_many({"$or": playlist_activity_query})
        await database["radio_logs"].delete_many({"userId": {"$in": possible_ids}})
        await database["recommendation_logs"].delete_many({"userId": {"$in": possible_ids}})
        await database["feedback"].delete_many({"userId": {"$in": possible_ids}})
        if user_email:
            await database["otps"].delete_many({"email": user_email})
            await database["password_resets"].delete_many({"email": user_email})
            await database["login_attempts"].delete_many({"email": user_email})

        # Remove the account from social connections and the new room model.
        await database[db.CONNECTIONS].delete_many({
            "$or": [
                {"requesterId": {"$in": possible_ids}},
                {"receiverId": {"$in": possible_ids}},
            ]
        })

        await database[db.ROOM_PRESENCE].delete_many({
            "userId": {"$in": possible_id_strings}
        })

        room_ids_to_remove = []
        affected_rooms = database[db.ROOMS].find({
            "$or": [
                {"hostId": {"$in": possible_ids}},
                {"members": {"$in": possible_ids}},
            ]
        })
        async for room in affected_rooms:
            room_id = room.get("_id")
            if room_id is None:
                continue
            if str(room.get("hostId", "")) in possible_id_strings:
                await database[db.ROOMS].delete_one({"_id": room_id})
                await database[db.ROOM_PRESENCE].delete_many({"roomId": str(room_id)})
                room_ids_to_remove.append(str(room_id))
            else:
                members = room.get("members")
                if isinstance(members, list):
                    remaining = [value for value in members if str(value) not in possible_id_strings]
                    if remaining != members:
                        await database[db.ROOMS].update_one(
                            {"_id": room_id},
                            {"$set": {"members": remaining}},
                        )

        notification_conditions = [
            {"userId": {"$in": possible_ids}},
            {"senderId": {"$in": possible_ids}},
        ]
        if room_ids_to_remove:
            notification_conditions.append({"roomId": {"$in": room_ids_to_remove}})
        await database[db.NOTIFICATIONS].delete_many({"$or": notification_conditions})

        # A Blend playlist owned by another user is theirs to keep, but remove
        # the deleted account from its collaborator list to avoid a dead link.
        async for playlist in database[db.PLAYLISTS].find({}):
            blend_users = playlist.get("blendUsers")
            if not isinstance(blend_users, list) or not any(
                str(value) in possible_id_strings for value in blend_users
            ):
                continue
            remaining_users = [
                value for value in blend_users if str(value) not in possible_id_strings
            ]
            patch = {"blendUsers": remaining_users}
            if playlist.get("isBlend") and len({str(value) for value in remaining_users}) < 2:
                patch["isBlend"] = False
            await database[db.PLAYLISTS].update_one(
                {"_id": playlist["_id"]},
                {"$set": patch},
            )

        # Delete the account document last. This leaves it available for a
        # retry if any required cleanup operation above fails.
        await database[db.USERS].delete_one({"_id": user_oid})
        asyncio.create_task(send_account_deleted_email(user_email))

        logger.info("User account %s and associated application data deleted successfully.", user_id)
        return {
            "success": True,
            "data": {"message": "Account and associated application data deleted successfully."},
        }
    except Exception as e:
        logger.error("Error deleting user account %s: %s", user_id, str(e)[:200])
        return {"success": False, "error": "Account deletion did not complete. Please retry."}

class MemoryCreateRequest(BaseModel):
    song: SongSchema
    note: str
    visibility: str = "private" # public, private

async def reconcile_listening_time_and_save(user_oid, stats, stored_statistics) -> None:
    """Persist recalculated stats without racing the atomic play-event increments.

    Every /play-event atomically ``$inc``s ``statistics.totalListeningTime`` as
    the immediate source of truth. A background recalculation that recomputes the
    total from a *snapshot* of playback histories and blindly ``$set``s it can
    clobber a newer ``$inc`` that landed after the snapshot was taken, which makes
    a user's listening time stall (or even drop) instead of increasing.

    So the cumulative counter is reconciled monotonically and race-free:
      * never written backwards -- we only ever add the shortfall;
      * protected by a compare-and-swap filter on the value we read, so if a
        concurrent ``$inc`` bumped the counter between our read and write, the
        update is a no-op instead of double-counting (a rescheduled recalc will
        pick up the remainder).
    The derived stats (sound DNA, monthly, top artists/songs) are set directly
    because they have a single writer and cannot regress the counter.
    """
    database = db.get_db()
    current_stored = (stored_statistics or {}).get("totalListeningTime", 0) or 0
    history_total = stats["totalListeningTime"] or 0

    # Top up the atomic counter only when history proves it should be higher.
    if history_total > current_stored:
        await database[db.USERS].update_one(
            {"_id": user_oid, "statistics.totalListeningTime": current_stored},
            {"$inc": {"statistics.totalListeningTime": history_total - current_stored}}
        )

    await database[db.USERS].update_one(
        {"_id": user_oid},
        {"$set": {
            "soundDNA": stats["soundDNA"],
            "statistics.monthlyListeningTime": stats["monthlyListeningTime"],
            "statistics.topArtists": stats["topArtists"],
            "statistics.topSongs": stats["topSongs"]
        }}
    )


async def recalculate_user_stats_and_save(user_id: str) -> None:
    """Recalculate a single user's stats from raw playback histories and save to their document."""
    try:
        database = db.get_db()
        possible_ids = [user_id]
        if ObjectId.is_valid(user_id):
            possible_ids.append(ObjectId(user_id))
        histories = await database[db.PLAYBACK_HISTORIES].find(
            {"userId": {"$in": possible_ids}},
            {"song": 1, "listenDuration": 1, "playedAt": 1, "_id": 0}
        ).sort("playedAt", -1).to_list(length=5000)
        
        # Fetch current user to get seeded statistics
        user_doc = await database[db.USERS].find_one({"_id": parse_object_id(user_id)})
        if not user_doc:
            return
        
        stats = compute_user_stats(histories, user_doc.get("statistics"))
        await reconcile_listening_time_and_save(
            parse_object_id(user_id), stats, user_doc.get("statistics")
        )
    except Exception as ex:
        logger.error(f"Failed to recalculate stats for user {user_id}: {ex}")

@router.post("/profile/recalculate")
async def recalculate_user_stats(current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        user_id_str = current_user["id"]
        possible_ids = [user_id_str]
        if ObjectId.is_valid(user_id_str):
            possible_ids.append(ObjectId(user_id_str))
            
        histories = await database[db.PLAYBACK_HISTORIES].find(
            {"userId": {"$in": possible_ids}},
            {"song": 1, "listenDuration": 1, "playedAt": 1, "_id": 0}
        ).sort("playedAt", -1).to_list(length=5000)
        # Read the live stored counter (the auth dependency returns a cached user
        # for up to 15s; the counter must reconcile against the true DB value so a
        # concurrent play-event increment is never clobbered).
        fresh_user = await database[db.USERS].find_one({"_id": parse_object_id(user_id_str)})
        stored_statistics = (fresh_user or {}).get("statistics") or (current_user or {}).get("statistics")
        stats = compute_user_stats(histories, stored_statistics)

        # Save to database (race-free monotonic counter reconciliation)
        await reconcile_listening_time_and_save(
            parse_object_id(user_id_str), stats, stored_statistics
        )
        
        # Also return updated profile representation
        user_data = serialize_user(current_user)
        user_data["soundDNA"] = stats["soundDNA"]
        user_data["statistics"] = {
            "totalListeningTime": stats["totalListeningTime"],
            "monthlyListeningTime": stats["monthlyListeningTime"],
            "topArtists": stats["topArtists"],
            "topSongs": stats["topSongs"]
        }
        
        return {
            "success": True,
            "message": "Sound DNA and statistics recalculated and synced successfully.",
            "data": user_data
        }
    except Exception as e:
        logger.error(f"Error recalculating user statistics live: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.get("/profile/export")
async def export_user_data(current_user: dict = Depends(get_current_user)):
    """Export all user data for GDPR compliance."""
    def serialize_mongo_doc(doc: Any) -> Any:
        """Recursively convert ObjectId and datetime instances to string for JSON serialization."""
        if isinstance(doc, dict):
            return {k: serialize_mongo_doc(v) for k, v in doc.items()}
        elif isinstance(doc, list):
            return [serialize_mongo_doc(item) for item in doc]
        elif isinstance(doc, ObjectId):
            return str(doc)
        elif hasattr(doc, "isoformat"):
            return doc.isoformat()
        return doc

    try:
        database = db.get_db()
        user_id = current_user["id"]
        possible_ids = [user_id, parse_object_id(user_id)]
        
        # Profile (allowlist serializer — credential material never exported)
        user_data = serialize_user(current_user)
        
        # Playlists
        playlists = []
        async for p in database[db.PLAYLISTS].find({"userId": {"$in": possible_ids}}):
            p_serial = serialize_mongo_doc(p)
            p_serial["id"] = p_serial.pop("_id", None)
            playlists.append(p_serial)
        
        # Liked songs
        liked = []
        async for l in database[db.LIKED_SONGS].find({"userId": {"$in": possible_ids}}):
            l_serial = serialize_mongo_doc(l)
            l_serial["id"] = l_serial.pop("_id", None)
            liked.append(l_serial)
        
        # History
        history = []
        async for h in database[db.PLAYBACK_HISTORIES].find({"userId": {"$in": possible_ids}}).sort("playedAt", -1):
            h_serial = serialize_mongo_doc(h)
            h_serial["id"] = h_serial.pop("_id", None)
            history.append(h_serial)
        
        # Memories
        memories = []
        async for m in database["songMemories"].find({"userId": {"$in": possible_ids}}).sort("createdAt", -1):
            m_serial = serialize_mongo_doc(m)
            m_serial["id"] = m_serial.pop("_id", None)
            memories.append(m_serial)
        
        return {
            "success": True,
            "data": {
                "exportedAt": datetime.utcnow().isoformat(),
                "profile": user_data,
                "playlists": playlists,
                "likedSongs": liked,
                "listeningHistory": history,
                "memories": memories,
                "totalPlaylists": len(playlists),
                "totalLikedSongs": len(liked),
                "totalHistoryEntries": len(history),
                "totalMemories": len(memories),
            }
        }
    except Exception as e:
        logger.error(f"Error exporting user data: {str(e)}")
        return {"success": False, "error": "Failed to export data."}


@router.get("/replay")
async def get_replay(current_user: dict = Depends(get_current_user)):
    """Get user's replay statistics (Strumm Wrapped equivalent).
    
    Always calculates from REAL playback history - never uses simulated data.
    All metrics are dynamic and coherent.
    """
    try:
        database = db.get_db()
        user_id = current_user["id"]
        possible_ids = [user_id, parse_object_id(user_id)]
        
        # Fetch ONLY real playback histories (most recent first)
        histories = await database[db.PLAYBACK_HISTORIES].find(
            {"userId": {"$in": possible_ids}},
            {"song": 1, "listenDuration": 1, "playedAt": 1, "_id": 0}
        ).sort("playedAt", -1).to_list(length=5000)
        
        # Read live stored statistics directly from DB
        fresh_user = await database[db.USERS].find_one({"_id": parse_object_id(user_id)})
        stored_statistics = (fresh_user or {}).get("statistics") or current_user.get("statistics")

        # Calculate all stats from REAL data with stored stats as canonical source of truth
        stats = compute_user_stats(histories, stored_statistics)
        
        personality = get_music_personality(histories, stats["soundDNA"])
        discovery_score = stats["soundDNA"]["discovery"] * 10
        insufficient_history = stats["totalMinutes"] < 1
        
        # Mapped top genres - from REAL data only
        genres = {}
        for h in histories:
            title = str(h.get("song", {}).get("title", "")).lower()
            artist = str(h.get("song", {}).get("artist", "")).lower()
            genre = classify_genre(artist, title)
            genres[genre] = genres.get(genre, 0) + 1
            
        sorted_genres = sorted(genres.items(), key=lambda x: x[1], reverse=True)[:3]
        top_genres = [g[0] for g in sorted_genres] if sorted_genres else ["Pop & Indie"]
        
        # Favorite Time - from REAL data only
        time_slots = {"Morning (6AM-12PM)": 0, "Afternoon (12PM-6PM)": 0, "Evening (6PM-12AM)": 0, "Midnight (12AM-6AM)": 0}
        for h in histories:
            played_at = h.get("playedAt")
            if isinstance(played_at, datetime):
                hour = played_at.hour
                if 6 <= hour < 12:
                    time_slots["Morning (6AM-12PM)"] += 1
                elif 12 <= hour < 18:
                    time_slots["Afternoon (12PM-6PM)"] += 1
                elif 18 <= hour < 24:
                    time_slots["Evening (6PM-12AM)"] += 1
                else:
                    time_slots["Midnight (12AM-6AM)"] += 1
        favorite_time = max(time_slots, key=time_slots.get) if histories else "Evening (6PM-12AM)"
        
        return {
            "success": True,
            "data": {
                "totalMinutes": stats["totalMinutes"],
                "totalListeningTime": stats["totalListeningTime"],
                "topSongs": stats["topSongs"],
                "topArtists": stats["topArtists"],
                "topGenres": top_genres,
                "favoriteTime": favorite_time,
                "discoveryScore": discovery_score,
                "personality": personality,
                "soundDNA": stats["soundDNA"],
                "insufficientHistory": insufficient_history
            }
        }
    except Exception as e:
        logger.error(f"Error generating Strumm Replay: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}


@router.get("/replay/stats")
async def get_replay_stats(
    period: str = Query("all", description="Time period: 7d, 30d, 90d, 1y, all"),
    current_user: dict = Depends(get_current_user),
):
    """Get filtered replay statistics for social sharing."""
    try:
        database = db.get_db()
        user_id = current_user["id"]
        possible_ids = [user_id, parse_object_id(user_id)]

        now = datetime.utcnow()
        date_filter = {}
        period_labels = {"7d": "Last 7 Days", "30d": "Last 30 Days", "90d": "Last 90 Days", "1y": "This Year", "all": "All Time"}
        if period == "7d":
            date_filter = {"playedAt": {"$gte": now - timedelta(days=7)}}
        elif period == "30d":
            date_filter = {"playedAt": {"$gte": now - timedelta(days=30)}}
        elif period == "90d":
            date_filter = {"playedAt": {"$gte": now - timedelta(days=90)}}
        elif period == "1y":
            date_filter = {"playedAt": {"$gte": now - timedelta(days=365)}}

        histories = await database[db.PLAYBACK_HISTORIES].find(
            {"userId": {"$in": possible_ids}, **date_filter},
            {"song": 1, "listenDuration": 1, "playedAt": 1, "_id": 0}
        ).sort("playedAt", -1).to_list(length=5000)

        if not histories:
            return {
                "success": True,
                "data": {
                    "period": period,
                    "periodLabel": period_labels.get(period, "All Time"),
                    "totalMinutes": 0,
                    "totalListeningTime": 0,
                    "topSongs": [],
                    "topArtists": [],
                    "topGenres": [],
                    "discoveryScore": 0,
                    "personality": "New Listener",
                    "trackCount": 0,
                    "uniqueArtists": 0,
                    "generatedAt": now.isoformat(),
                },
            }

        stats = compute_user_stats(histories, current_user.get("statistics"))
        personality = get_music_personality(histories, stats["soundDNA"])
        discovery_score = round(stats["soundDNA"]["discovery"] * 10)

        genres = {}
        for h in histories:
            title = str(h.get("song", {}).get("title", "")).lower()
            artist = str(h.get("song", {}).get("artist", "")).lower()
            genre = classify_genre(artist, title)
            genres[genre] = genres.get(genre, 0) + 1
        sorted_genres = sorted(genres.items(), key=lambda x: x[1], reverse=True)[:3]
        top_genres = [g[0] for g in sorted_genres] if sorted_genres else ["Pop & Indie"]

        unique_artists = {h.get("song", {}).get("artist", "") for h in histories if h.get("song", {}).get("artist", "")}

        return {
            "success": True,
            "data": {
                "period": period,
                "periodLabel": period_labels.get(period, "All Time"),
                "totalMinutes": stats["totalMinutes"],
                "totalListeningTime": stats["totalListeningTime"],
                "topSongs": stats["topSongs"][:5],
                "topArtists": stats["topArtists"][:5],
                "topGenres": top_genres,
                "discoveryScore": discovery_score,
                "personality": personality,
                "soundDNA": stats["soundDNA"],
                "trackCount": len(histories),
                "uniqueArtists": len(unique_artists),
                "generatedAt": now.isoformat(),
            },
        }
    except Exception as e:
        logger.error(f"Error generating replay stats: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}


@router.get("/users/{user_id}/taste-match")
async def get_taste_match(user_id: str, current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        my_id = current_user["id"]
        
        if my_id == user_id:
            return {
                "success": True,
                "data": {
                    "percentage": 100,
                    "commonArtists": [],
                    "commonSongs": [],
                    "sharedMoods": ["Myself"]
                }
            }
            
        target_user = await database[db.USERS].find_one({"_id": parse_object_id(user_id)})
        if not target_user:
            return {"success": False, "error": "Target user not found"}
            
        # Get histories and likes using both string and ObjectId to avoid type mismatches
        possible_my_ids = [my_id]
        if ObjectId.is_valid(my_id):
            possible_my_ids.append(ObjectId(my_id))
            
        possible_their_ids = [user_id]
        if ObjectId.is_valid(user_id):
            possible_their_ids.append(ObjectId(user_id))
            
        my_histories = await database[db.PLAYBACK_HISTORIES].find({"userId": {"$in": possible_my_ids}}).to_list(length=1000)
        their_histories = await database[db.PLAYBACK_HISTORIES].find({"userId": {"$in": possible_their_ids}}).to_list(length=1000)
        
        my_likes = await database[db.LIKED_SONGS].find({"userId": {"$in": possible_my_ids}}).to_list(length=1000)
        their_likes = await database[db.LIKED_SONGS].find({"userId": {"$in": possible_their_ids}}).to_list(length=1000)
        
        # Populate artists (case-insensitive) and song videoIds
        my_artists = set()
        my_songs = set()
        for h in my_histories:
            s = h.get("song", {})
            if s.get("artist"):
                my_artists.add(str(s["artist"]).strip().lower())
            if s.get("videoId"):
                my_songs.add(str(s["videoId"]))
        for l in my_likes:
            s = l.get("song", {})
            if s.get("artist"):
                my_artists.add(str(s["artist"]).strip().lower())
            if s.get("videoId"):
                my_songs.add(str(s["videoId"]))
                
        their_artists = set()
        their_songs = set()
        for h in their_histories:
            s = h.get("song", {})
            if s.get("artist"):
                their_artists.add(str(s["artist"]).strip().lower())
            if s.get("videoId"):
                their_songs.add(str(s["videoId"]))
        for l in their_likes:
            s = l.get("song", {})
            if s.get("artist"):
                their_artists.add(str(s["artist"]).strip().lower())
            if s.get("videoId"):
                their_songs.add(str(s["videoId"]))
        
        common_artists = list(my_artists.intersection(their_artists))
        common_songs_ids = my_songs.intersection(their_songs)
        
        # Get common song details for display
        common_songs = []
        found_song_vids = set()
        for item in (my_histories + my_likes):
            s = item.get("song", {})
            vid = s.get("videoId")
            if vid in common_songs_ids and vid not in found_song_vids:
                common_songs.append(s.get("title"))
                found_song_vids.add(vid)
                if len(common_songs) >= 5:
                    break
                
        # Calculate matching percentage using overlap coefficient
        if not my_songs and not their_songs:
            match_percentage = 50  # Neutral default for no data
        else:
            min_artist_len = min(len(my_artists), len(their_artists))
            artist_similarity = len(common_artists) / max(1, min_artist_len) if min_artist_len > 0 else 0
            
            min_song_len = min(len(my_songs), len(their_songs))
            song_similarity = len(common_songs_ids) / max(1, min_song_len) if min_song_len > 0 else 0
            
            # Scale compatibility percentage between 35% and 98%
            match_percentage = int(round(35 + 35 * artist_similarity + 28 * song_similarity))
            match_percentage = max(15, min(98, match_percentage))
        
        shared_moods = []
        if match_percentage > 70:
            shared_moods = ["Harmonious", "Eclectic"]
        elif match_percentage > 45:
            shared_moods = ["Chilled", "Curious"]
        else:
            shared_moods = ["Diverse", "Independent"]
            
        return {
            "success": True,
            "data": {
                "percentage": match_percentage,
                "commonArtists": common_artists[:5],
                "commonSongs": common_songs[:5],
                "sharedMoods": shared_moods
            }
        }
    except Exception as e:
        logger.error(f"Error calculating taste match: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

# --- Song Memories CRUD ---

@router.get("/memories")
async def get_memories(current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        memories = await database["songMemories"].find({"userId": current_user["id"]}).sort("createdAt", -1).to_list(length=100)
        for m in memories:
            m["id"] = str(m["_id"])
            del m["_id"]
            if "date" in m and m["date"]:
                m["date"] = m["date"].isoformat()
            if "createdAt" in m and m["createdAt"]:
                m["createdAt"] = m["createdAt"].isoformat()
        return {"success": True, "data": memories}
    except Exception as e:
        logger.error(f"Error fetching memories: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.post("/memories")
async def create_memory(payload: MemoryCreateRequest, current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        memory_doc = {
            "userId": current_user["id"],
            "song": payload.song.model_dump(),
            "note": sanitize_text(payload.note, max_length=1000),
            "date": datetime.utcnow(),
            "visibility": payload.visibility if payload.visibility in {"public", "private"} else "private",
            "createdAt": datetime.utcnow()
        }
        res = await database["songMemories"].insert_one(memory_doc)
        memory_doc["id"] = str(res.inserted_id)
        del memory_doc["_id"]
        memory_doc["date"] = memory_doc["date"].isoformat()
        memory_doc["createdAt"] = memory_doc["createdAt"].isoformat()
        return {"success": True, "data": memory_doc}
    except Exception as e:
        logger.error(f"Error creating memory: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.put("/memories/{memory_id}")
async def update_memory(memory_id: str, note: str = Body(..., embed=True), visibility: str = Body("private", embed=True), current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        memory_oid = parse_object_id(memory_id)
        
        memory = await database["songMemories"].find_one({"_id": memory_oid, "userId": current_user["id"]})
        if not memory:
            return {"success": False, "error": "Memory not found or access denied."}
            
        await database["songMemories"].update_one(
            {"_id": memory_oid},
            {"$set": {
                "note": sanitize_text(note, max_length=1000),
                "visibility": visibility if visibility in {"public", "private"} else "private"
            }}
        )
        return {"success": True, "data": {"message": "Memory updated successfully."}}
    except Exception as e:
        logger.error(f"Error updating memory {memory_id}: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.delete("/memories/{memory_id}")
async def delete_memory(memory_id: str, current_user: dict = Depends(get_current_user)):
    try:
        database = db.get_db()
        memory_oid = parse_object_id(memory_id)
        
        res = await database["songMemories"].delete_one({"_id": memory_oid, "userId": current_user["id"]})
        if res.deleted_count == 0:
            return {"success": False, "error": "Memory not found or access denied."}
            
        return {"success": True, "data": {"message": "Memory deleted successfully."}}
    except Exception as e:
        logger.error(f"Error deleting memory {memory_id}: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

# --- User Search (for Profiles filter in search page) ---

@router.get("/users/search")
async def search_users(
    q: str = Query(..., min_length=1, description="Search query for display name"),
    limit: int = Query(6, ge=1, le=20)
):
    """Search public user profiles by display name. No auth required."""
    try:
        database = db.get_db()
        cleaned_query = sanitize_text(q, max_length=120)
        regex_query = escaped_regex(cleaned_query)
        user_cursor = database[db.USERS].find(
            {"displayName": regex_query, "settings.privacy": "public"},
            {"displayName": 1, "username": 1, "avatar": 1, "avatarMediaId": 1, "theme": 1},
        ).limit(limit)

        users = []
        async for u in user_cursor:
            await decorate_user_avatar(u)
            users.append({
                "id": str(u.get("_id")),
                "displayName": u.get("displayName"),
                "username": u.get("username"),
                "avatar": u.get("avatar"),
            })

        return {"success": True, "data": users}
    except Exception as e:
        logger.error(f"User search failed: {str(e)}")
        return {"success": True, "data": []}

# --- Public Profiles (@username) ---

@router.get("/public/{username}")
async def get_public_profile(username: str):
    try:
        database = db.get_db()
        user = await database[db.USERS].find_one({"username": username.lower()})
        if not user:
            return {"success": False, "error": "User profile not found."}
            
        # Respect publicPassport privacy setting
        passport_enabled = user.get("settings", {}).get("publicPassport", True)
        if not passport_enabled:
            return {"success": False, "error": "This passport is set to private."}

        user_id = str(user["_id"])
        
        # Get public playlists
        playlists = await database[db.PLAYLISTS].find({"userId": {"$in": [user_id, ObjectId(user_id)]}, "visibility": "public"}).to_list(length=30)
        for p in playlists:
            p["id"] = str(p["_id"])
            p["userId"] = str(p["userId"])
            del p["_id"]
            if "createdAt" in p:
                p["createdAt"] = p["createdAt"].isoformat()
                
        # Get public memories
        memories = await database["songMemories"].find({"userId": {"$in": [user_id, ObjectId(user_id)]}, "visibility": "public"}).sort("createdAt", -1).to_list(length=20)
        for m in memories:
            m["id"] = str(m["_id"])
            m["userId"] = str(m["userId"])
            del m["_id"]
            if "date" in m:
                m["date"] = m["date"].isoformat()
            if "createdAt" in m:
                m["createdAt"] = m["createdAt"].isoformat()
                
        # Get stats
        histories = await database[db.PLAYBACK_HISTORIES].find({"userId": {"$in": [user_id, ObjectId(user_id)]}}).to_list(length=5000)
        for h in histories:
            if "userId" in h:
                h["userId"] = str(h["userId"])
                
        stats = compute_user_stats(histories, user.get("statistics"))
        
        # Respect showTopSongs privacy setting
        show_top = user.get("settings", {}).get("showTopSongs", True)
        sorted_artists = stats["topArtists"] if show_top else []
        
        # Clean private user fields for security
        public_data = {
            "id": user_id,
            "username": user["username"],
            "displayName": user["displayName"],
            "avatar": user.get("avatar"),
            "avatarMediaId": user.get("avatarMediaId"),
            "theme": user.get("theme", "Obsidian"),
            "soundDNA": stats["soundDNA"],
            "totalMinutes": stats["totalMinutes"],
            "topArtists": sorted_artists,
            "playlists": playlists,
            "memories": memories,
            "createdAt": user["createdAt"].isoformat() if "createdAt" in user else None
        }
        await decorate_user_avatar(public_data)
        
        return {"success": True, "data": public_data}
    except Exception as e:
        logger.error(f"Error fetching public profile {username}: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.get("/users/public/{username}")
async def get_users_public_profile(username: str):
    try:
        database = db.get_db()
        user = await database[db.USERS].find_one({"username": username.lower()})
        if not user:
            return {"success": False, "error": "User profile not found."}
            
        # Respect publicPassport privacy setting
        passport_enabled = user.get("settings", {}).get("publicPassport", True)
        if not passport_enabled:
            return {"success": False, "error": "This passport is set to private."}

        user_id = str(user["_id"])
        
        # Get public playlists
        playlists = await database[db.PLAYLISTS].find({"userId": {"$in": [user_id, ObjectId(user_id)]}, "visibility": "public"}).to_list(length=30)
        for p in playlists:
            p["id"] = str(p["_id"])
            p["userId"] = str(p["userId"])
            del p["_id"]
            if "createdAt" in p:
                p["createdAt"] = p["createdAt"].isoformat()
                
        # Get public memories
        memories = await database["songMemories"].find({"userId": {"$in": [user_id, ObjectId(user_id)]}, "visibility": "public"}).sort("createdAt", -1).to_list(length=20)
        for m in memories:
            m["id"] = str(m["_id"])
            m["userId"] = str(m["userId"])
            del m["_id"]
            if "date" in m:
                m["date"] = m["date"].isoformat()
            if "createdAt" in m:
                m["createdAt"] = m["createdAt"].isoformat()
                
        # Get stats
        histories = await database[db.PLAYBACK_HISTORIES].find({"userId": {"$in": [user_id, ObjectId(user_id)]}}).to_list(length=5000)
        for h in histories:
            if "userId" in h:
                h["userId"] = str(h["userId"])
                
        stats = compute_user_stats(histories, user.get("statistics"))
        
        # Get liked count
        liked_count = await database[db.LIKED_SONGS].count_documents({"userId": {"$in": [user_id, ObjectId(user_id)]}})
        
        # Respect showTopSongs privacy setting
        show_top = user.get("settings", {}).get("showTopSongs", True)
        sorted_artists = stats["topArtists"] if show_top else []
        sorted_songs = stats["topSongs"] if show_top else []
        
        public_data = {
            "id": user_id,
            "username": user["username"],
            "displayName": user["displayName"],
            "avatar": user.get("avatar"),
            "avatarMediaId": user.get("avatarMediaId"),
            "bio": user.get("bio", ""),
            "passport": {
                "createdAt": user["createdAt"].isoformat() if "createdAt" in user else None,
                "theme": user.get("theme", "Obsidian"),
            },
            "soundDNA": stats["soundDNA"],
            "replayHighlights": {
                "totalMinutes": stats["totalMinutes"],
                "monthlyMinutes": stats["monthlyMinutes"],
            },
            "likedCount": liked_count,
            "topArtists": sorted_artists,
            "topSongs": sorted_songs,
            "publicPlaylists": playlists,
            "memories": memories
        }
        await decorate_user_avatar(public_data)
        
        return {"success": True, "data": public_data}
    except Exception as e:
        logger.error(f"Error fetching users public profile {username}: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}
