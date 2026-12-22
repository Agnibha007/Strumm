from fastapi import APIRouter, Depends, Query, Path
from typing import Optional, List, Dict, Any
from bson import ObjectId
from app.database import mongodb as db
from app.routes.dependencies import get_current_user, get_optional_user
from app.services.security import escaped_regex, sanitize_text, parse_object_id
from app.services.normalizer import normalize_song_display
from app.services.ai.groq_provider import get_ai_provider
from app.services.recommendation_engine import get_recommendation_engine
import asyncio
import logging
import re

logger = logging.getLogger("strumm-recommendation")
router = APIRouter(tags=["recommendation"])

ai = get_ai_provider()
rec_engine = get_recommendation_engine()

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Mood keyword map — used to extract a vibe from the user's free-text prompt
# so the recommendation engine can generate context-aware candidates.
_MOOD_KEYWORDS: dict[str, set[str]] = {
    "Chill": {"chill", "relax", "calm", "lo-fi", "lofi", "mellow", "ambient", "smooth", "peaceful", "sleep", "wind down", "unwind", "take it easy", "de-stress", "laid back", "cozy", "soft", "gentle", "cool down", "downtempo"},
    "Energetic": {"energetic", "hype", "pump", "workout", "work out", "working out", "gym", "exercise", "exercising", "running", "cardio", "active", "motivation", "pump up", "high energy", "intense", "fast", "amped", "turbo", "power", "explosive", "beast", "go hard"},
    "Focus": {"focus", "study", "work", "concentrate", "deep focus", "deep work", "productivity", "reading", "instrumental", "coding", "programming", "homework", "brain", "mental", "clarify"},
    "Happy": {"happy", "good mood", "mood booster", "cheer me up", "uplift", "feel good", "feel better", "joy", "cheerful", "sunny", "positive", "fun", "fun times", "celebrate", "good vibes", "happy", "brighten", "smile", "upbeat", "carefree"},
    "Sad": {"sad", "melancholy", "cry", "emotional", "heartbreak", "breakup", "lonely", "rainy", "down", "blue", "gloomy", "depressed", "depressing", "moody", "somber", "mournful", "moving on", "let go"},
    "Party": {"party", "dance", "club", "celebration", "festival", "party mix", "turn up", "night out", "weekend", "crowd", "banger"},
    "Romantic": {"romantic", "love", "date", "date night", "slow dance", "couple", "valentine", "intimate", "sensual", "cuddle", "crush", "kiss", "passion"},
    "Nostalgia": {"nostalgia", "nostalgic", "retro", "throwback", "old school", "classic", "90s", "80s", "70s", "vintage", "memories", "remember", "childhood", "golden oldies", "blast from the past"},
    "Creative": {"creative", "inspire", "inspiration", "artistic", "imaginative", "dreamy", "experimental", "writing", "brainstorm", "imagination", "inventive", "innovative"},
    "Travel": {"travel", "road trip", "roadtrip", "journey", "wanderlust", "explore", "summer", "vacation", "driving", "cruise", "adventure"},
}


def extract_mood_from_prompt(prompt: str) -> str:
    """
    Extract the most likely mood/vibe from a free-text user prompt.

    Matches keywords in the prompt — case-insensitive — and returns the
    best-matching mood.  Defaults to "Chill" if nothing matches.
    """
    prompt_lower = prompt.lower()
    best_mood = "Chill"
    best_score = 0

    for mood, keywords in _MOOD_KEYWORDS.items():
        score = sum(1 for kw in keywords if kw in prompt_lower)
        if score > best_score:
            best_score = score
            best_mood = mood

    return best_mood


async def resolve_suggestions(suggestions: list[dict]) -> list[dict]:
    """Resolve {title, artist} pairs from AI into full song objects.

    Searches the database and YouTube Music to find real songs matching the
    AI's suggestions.  Never returns mock/hardcoded data — if a song can't
    be found it is simply skipped.
    """
    resolved = []
    database = db.get_db()
    from app.routes.search import search_yt_music_songs

    async def resolve_single(s: dict):
        title = s.get("title", "")
        artist = s.get("artist", "")
        if not title:
            return None

        # 1. Try DB match by title
        db_match = await database[db.PLAYLISTS].find_one(
            {"songs.title": escaped_regex(title)},
            {"songs.$": 1}
        )
        if db_match and "songs" in db_match:
            song = db_match["songs"][0]
            return {
                "videoId": song["videoId"],
                "title": song["title"],
                "artist": song["artist"],
                "thumbnail": song["thumbnail"],
                "duration": song["duration"]
            }

        # 2. Search YouTube Music with title + artist
        search_results = await search_yt_music_songs(f"{title} {artist}")
        if search_results:
            best_match = normalize_song_display(search_results[0])
            return {
                "videoId": best_match.get("videoId") or search_results[0]["videoId"],
                "title": best_match.get("title"),
                "artist": best_match.get("artist"),
                "thumbnail": best_match.get("thumbnail"),
                "duration": best_match.get("duration")
            }

        # 3. Try broader search with just the title
        broader_results = await search_yt_music_songs(title)
        if broader_results:
            best_match = normalize_song_display(broader_results[0])
            return {
                "videoId": best_match.get("videoId") or broader_results[0]["videoId"],
                "title": best_match.get("title"),
                "artist": best_match.get("artist"),
                "thumbnail": best_match.get("thumbnail"),
                "duration": best_match.get("duration")
            }

        # Could not find this song — skip it rather than returning a mock
        return None

    tasks = [resolve_single(s) for s in suggestions]
    results = await asyncio.gather(*tasks)

    seen_vids = set()
    unique_results = []
    for r in results:
        if r is not None:
            vid = r.get("videoId")
            if vid and vid not in seen_vids:
                seen_vids.add(vid)
                unique_results.append(r)
    return unique_results

@router.get("/flow")
async def get_flow(
    mood: str = Query("Chill", description="Mood state: Chill, Focus, Energetic, Sad, Creative"),
    current_user: dict = Depends(get_current_user),
):
    """
    Generate a personalized Flow playlist.

    1. Uses the shared RecommendationEngine to produce candidates from
       the user's listening history, likes, top artists, and genres.
    2. Optionally enhances with AI (reorder, name, description).
    3. Falls back gracefully to engine output if AI is unavailable.
    """
    try:
        mood = sanitize_text(mood, max_length=80) or "Chill"
        user_id = current_user["id"]

        # Step 1: Engine-generated candidates (always works)
        engine_result = await rec_engine.generate(
            user_id, mood=mood, limit=20,
        )

        # Step 2: AI enhancement (optional — errors are swallowed)
        enhanced = await rec_engine.enhance_with_ai(
            engine_result["songs"],
            user_id,
            mood=mood,
            ai_provider=ai,
            limit=15,
        )

        return {
            "success": True,
            "data": enhanced,
        }
    except Exception as e:
        logger.error(f"Error resolving Flow curation: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

@router.get("/explore-mix")
async def get_discover(
    current_user: dict = Depends(get_current_user),
):
    """Generate a Discovery Mix for the Home page using the shared engine."""
    try:
        user_id = current_user["id"]
        result = await rec_engine.generate_discovery(user_id)
        return {
            "success": True,
            "data": result,
        }
    except Exception as e:
        logger.error(f"Error creating discovery recommendation: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}

# --- RADIO MODE ---

@router.get("/radio/{video_id}")
async def get_radio(
    video_id: str = Path(..., description="Seed videoId to generate radio from"),
    limit: int = Query(20, ge=5, le=50, description="Number of radio tracks to return"),
    exclude: str = Query("", description="Comma-separated videoIds to exclude (for session-level dedup)"),
    title: str = Query("", description="Optional seed track title when not yet stored in DB"),
    artist: str = Query("", description="Optional seed track artist when not yet stored in DB"),
    duration: int = Query(0, ge=0, description="Optional seed track duration in seconds"),
    current_user: Optional[dict] = Depends(get_optional_user),
):
    """Generate a vibe-matched radio stream based on a seed song.

    Uses ONLY free sources:
      1. YTMusic watch playlist / Piped related tracks (primary)
      2. ListenBrainz ``recording.getSimilar`` (free, no key — via MusicBrainz MBID)
      3. Last.fm ``track.getSimilar`` (optional — when LASTFM_API_KEY is set)
      4. DB tracks matching seed artist (multi-artist aware)
      5. YTMusic search fallback by seed title + artist

    Applies strict anti-clone filtering (no same-song reuploads, slowed/reverb,
    1-hour loops, karaoke, lyric videos, or duplicate base titles) and caps
    same-artist repeats in the top slots so the vibe flows naturally without
    playing fundamentally the same song. Blind random DB sampling is disabled.
    """
    try:
        from app.services.ytmusic import call_ytmusic_safe
        from app.services.song_lookup import find_song_in_db
        from app.services.similarity_service import (
            canonical_base_song_key,
            get_track_similar,
            is_same_song_or_variant,
            is_unwanted_derivative,
            primary_artist_key,
            split_artists,
        )
        from datetime import datetime, timedelta

        database = db.get_db()
        radio_songs: list[dict] = []

        # --- Build exclusion sets ---
        seen_vids: set[str] = {video_id}
        seen_base_keys: set[str] = set()

        if exclude:
            for vid in exclude.split(","):
                vid = vid.strip()
                if vid:
                    seen_vids.add(vid)

        user_id: Optional[str] = None
        if current_user:
            user_id = current_user.get("id")
            if user_id:
                try:
                    radio_log = await database["radio_logs"].find_one(
                        {"userId": user_id},
                        {"videoIds": 1, "_id": 0},
                    )
                    if radio_log and radio_log.get("videoIds"):
                        seen_vids.update(radio_log["videoIds"])
                except Exception:
                    pass

        seed_song = await find_song_in_db(video_id)
        seed_title = sanitize_text(title, max_length=200) or (seed_song or {}).get("title") or ""
        seed_artist = sanitize_text(artist, max_length=200) or (seed_song or {}).get("artist") or ""
        if seed_title or seed_artist:
            seed_base = canonical_base_song_key(seed_title, seed_artist)
            if seed_base and seed_base != "|":
                seen_base_keys.add(seed_base)

        def _accept_candidate(item: dict) -> bool:
            vid = item.get("videoId")
            cand_title = str(item.get("title") or "").strip()
            cand_artist = str(item.get("artist") or "Unknown Artist").strip()
            if not vid or vid in seen_vids or str(vid).startswith("podcast-"):
                return False
            # Filter same-song clones / unwanted derivatives whenever seed metadata is known
            if seed_title and is_same_song_or_variant(seed_title, seed_artist, cand_title, cand_artist):
                return False
            if seed_title and is_unwanted_derivative(seed_title, cand_title):
                return False
            bk = canonical_base_song_key(cand_title, cand_artist)
            if bk and bk != "|" and bk in seen_base_keys:
                return False
            seen_vids.add(vid)
            if bk and bk != "|":
                seen_base_keys.add(bk)
            radio_songs.append(item)
            return True

        # ------------------------------------------------------------------
        # Source 1: Last.fm similar tracks (free key, optional)
        # ------------------------------------------------------------------
        if seed_title and seed_artist:
            try:
                similar_meta = await get_track_similar(seed_title, seed_artist, limit=10)
                if similar_meta:
                    from app.routes.search import search_yt_music_songs
                    for sm in similar_meta[:8]:
                        if len(radio_songs) >= limit:
                            break
                        hits = await search_yt_music_songs(f"{sm['title']} {sm['artist']}")
                        if hits:
                            h = normalize_song_display(hits[0])
                            vid = h.get("videoId") or hits[0].get("videoId")
                            _accept_candidate({
                                "videoId": vid,
                                "title": h.get("title") or hits[0].get("title", "Unknown"),
                                "artist": h.get("artist") or hits[0].get("artist", "Unknown Artist"),
                                "thumbnail": hits[0].get("thumbnail") or f"https://img.youtube.com/vi/{vid}/hqdefault.jpg",
                                "duration": hits[0].get("duration") or 200,
                            })
            except Exception:
                pass

        # ------------------------------------------------------------------
        # Source 2: YTMusic watch playlist (related tracks)
        # ------------------------------------------------------------------
        if len(radio_songs) < limit:
            watch = await asyncio.to_thread(lambda: call_ytmusic_safe(
                "get_watch_playlist",
                videoId=video_id,
                limit=max(limit, 25),
            ))

            if watch and watch.get("tracks"):
                for track in watch["tracks"]:
                    if len(radio_songs) >= limit * 2:
                        break
                    vid = track.get("videoId")
                    if not vid or vid in seen_vids:
                        continue
                    display = normalize_song_display(track)
                    cand_title = display.get("title") or track.get("title", "Unknown")
                    cand_artist = display.get("artist") or "Unknown Artist"
                    cand_duration = track.get("length") or 200
                    thumbnails = track.get("thumbnail", [])
                    thumbnail = thumbnails[-1].get("url", "") if thumbnails else (
                        f"https://img.youtube.com/vi/{vid}/hqdefault.jpg"
                    )
                    _accept_candidate({
                        "videoId": vid,
                        "title": cand_title,
                        "artist": cand_artist,
                        "thumbnail": thumbnail,
                        "duration": cand_duration,
                    })

        # ------------------------------------------------------------------
        # Fallback 1: Database — songs by any matching seed artist
        # ------------------------------------------------------------------
        if not radio_songs and seed_artist:
            artist_terms = [a for a in split_artists(seed_artist) if a] or [seed_artist]
            artist_match = [
                {"songs.artist": {"$regex": re.escape(term), "$options": "i"}}
                for term in artist_terms[:3]
            ]
            cursor = database[db.PLAYLISTS].aggregate([
                {"$match": {"$or": artist_match}},
                {"$unwind": "$songs"},
                {"$sample": {"size": limit * 2}},
                {"$replaceRoot": {"newRoot": "$songs"}},
            ])
            async for song in cursor:
                vid = song.get("videoId")
                _accept_candidate({
                    "videoId": vid,
                    "title": song.get("title", "Unknown"),
                    "artist": song.get("artist", "Unknown Artist"),
                    "thumbnail": song.get("thumbnail", f"https://img.youtube.com/vi/{vid}/hqdefault.jpg"),
                    "duration": song.get("duration", 200),
                })
                if len(radio_songs) >= limit:
                    break

        # ------------------------------------------------------------------
        # Fallback 2: YTMusic search by seed song artist + vibe
        # ------------------------------------------------------------------
        if not radio_songs and (seed_title or seed_artist):
            from app.routes.search import search_yt_music_songs
            search_query = f"{seed_artist} similar songs" if seed_artist else seed_title
            search_results = await search_yt_music_songs(search_query)
            if search_results:
                for result in search_results:
                    vid = result.get("videoId")
                    display = normalize_song_display(result)
                    _accept_candidate({
                        "videoId": vid,
                        "title": display.get("title") or result.get("title", "Unknown"),
                        "artist": display.get("artist") or result.get("artist", "Unknown Artist"),
                        "thumbnail": result.get("thumbnail", f"https://img.youtube.com/vi/{vid}/hqdefault.jpg"),
                        "duration": result.get("duration", 200),
                    })
                    if len(radio_songs) >= limit:
                        break

        if not radio_songs:
            return {"success": False, "error": "No related tracks found for this song."}

        # Spread artists so the first few tracks aren't the exact same artist back-to-back
        varied: list[dict] = []
        deferred: list[dict] = []
        artist_seen_counts: dict[str, int] = {}
        seed_primary = primary_artist_key(seed_artist) if seed_artist else ""
        for item in radio_songs:
            pk = primary_artist_key(item.get("artist") or "")
            count = artist_seen_counts.get(pk, 0)
            limit_for_artist = 1 if (pk and pk == seed_primary and len(varied) < 5) else 2
            if count < limit_for_artist:
                artist_seen_counts[pk] = count + 1
                varied.append(item)
            else:
                deferred.append(item)
        radio_songs = (varied + deferred)[:limit]

        # --- Persist recommendations for cross-session freshness ---
        if user_id:
            try:
                await database["radio_logs"].update_one(
                    {"userId": user_id},
                    {
                        "$push": {
                            "videoIds": {
                                "$each": [s["videoId"] for s in radio_songs],
                                "$slice": -300,
                            },
                        },
                        "$set": {"updatedAt": datetime.utcnow()},
                    },
                    upsert=True,
                )
                await database["radio_logs"].delete_many({
                    "updatedAt": {"$lt": datetime.utcnow() - timedelta(days=7)},
                })
            except Exception:
                pass

        return {
            "success": True,
            "data": {
                "seed": video_id,
                "songs": radio_songs,
                "total": len(radio_songs),
                "radio_session": f"radio_{video_id}",
            },
        }
    except Exception as e:
        logger.error(f"Error generating radio for {video_id}: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}


from pydantic import BaseModel

class ChatMessageSchema(BaseModel):
    role: str  # 'user' or 'assistant'
    content: str

class ChatRequest(BaseModel):
    prompt: str
    history: Optional[List[ChatMessageSchema]] = []
    confirm_edit: Optional[bool] = False
    playlist_id: Optional[str] = None
    songs_to_add: Optional[List[dict]] = []
    songs_to_remove: Optional[List[dict]] = []

@router.post("/explore-chat")
async def explore_chat(
    payload: ChatRequest,
    current_user: dict = Depends(get_current_user)
):
    try:
        from datetime import datetime
        database = db.get_db()
        userId = current_user["id"]
        
        # Check if confirming an edit action directly
        if payload.confirm_edit:
            playlist_id = payload.playlist_id
            if not playlist_id:
                return {"success": False, "error": "Playlist ID is required for editing."}
                
            playlist = await database[db.PLAYLISTS].find_one({"_id": parse_object_id(playlist_id)})
            if not playlist:
                return {"success": False, "error": "Playlist not found."}
                
            if playlist.get("userId") != userId:
                return {"success": False, "error": "Unauthorized to edit this playlist."}
                
            updated_songs = list(playlist.get("songs", []))
            
            # Resolve songs to add
            if payload.songs_to_add:
                resolved_add = await resolve_suggestions(payload.songs_to_add)
                # Avoid adding duplicates (by videoId)
                existing_vids = {s.get("videoId") for s in updated_songs if s.get("videoId")}
                for rs in resolved_add:
                    if rs.get("videoId") not in existing_vids:
                        updated_songs.append(rs)
                        
            # Resolve songs to remove
            if payload.songs_to_remove:
                # Find matching songs in updated_songs by title / artist or videoId
                remove_titles = {s["title"].lower().strip() for s in payload.songs_to_remove}
                remove_artists = {s["artist"].lower().strip() for s in payload.songs_to_remove}
                
                new_songs = []
                for s in updated_songs:
                    title_match = s.get("title", "").lower().strip() in remove_titles
                    artist_match = s.get("artist", "").lower().strip() in remove_artists
                    if title_match and artist_match:
                        continue
                    new_songs.append(s)
                updated_songs = new_songs
                
            await database[db.PLAYLISTS].update_one(
                {"_id": parse_object_id(playlist_id)},
                {"$set": {"songs": updated_songs}}
            )
            
            return {
                "success": True,
                "data": {
                    "message": f"Playlist '{playlist.get('name')}' updated successfully!",
                    "songs": [],
                    "playlist": {
                        "id": playlist_id,
                        "name": playlist.get("name"),
                        "songs_count": len(updated_songs)
                    }
                }
            }

        user_prompt = sanitize_text(payload.prompt, max_length=1000)
        
        # 1. Fetch user data (same data sources as recommendation engine)
        likes_cursor = database[db.LIKED_SONGS].find({"userId": userId}).limit(15)
        likes = [l async for l in likes_cursor]
        likes_summary = ", ".join([f"'{s['song']['title']}' by {s['song']['artist']}" for s in likes])
        
        history_cursor = database[db.PLAYBACK_HISTORIES].find({"userId": userId}).sort("playedAt", -1).limit(15)
        history = [h async for h in history_cursor]
        history_summary = ", ".join([f"'{s['song']['title']}' by {s['song']['artist']}" for s in history])
        
        # Give the model request-scoped aliases instead of exposing stable MongoDB
        # playlist IDs to the external AI provider. The backend maps a selected
        # alias back to the real ID after the model responds.
        playlists_cursor = database[db.PLAYLISTS].find(
            {"userId": userId}
        ).sort("createdAt", -1).limit(30)
        playlists = [p async for p in playlists_cursor]
        playlist_aliases = {
            f"playlist_{index}": str(playlist["_id"])
            for index, playlist in enumerate(playlists, start=1)
        }
        playlist_summary = ", ".join(
            f"'{sanitize_text(playlist.get('name', ''), max_length=120)}' (reference: playlist_{index})"
            for index, playlist in enumerate(playlists, start=1)
        )
        
        # 2. Extract mood from user prompt and generate context-aware engine candidates
        prompt_mood = extract_mood_from_prompt(user_prompt)
        logger.debug(f"Extracted mood '{prompt_mood}' from prompt: {user_prompt[:80]}")
        engine_candidates = await rec_engine.generate(
            user_id=userId,
            mood=prompt_mood,
            limit=10,
            exclude_video_ids=set(),
        )
        engine_songs_summary = ", ".join(
            [f"'{s['title']}' by {s['artist']}" for s in engine_candidates.get("songs", [])[:6]]
        )
        
        if not likes_summary:
            likes_summary = "None (New user)"
        if not history_summary:
            history_summary = "None (New user)"
        if not playlist_summary:
            playlist_summary = "None (No playlists created yet)"
        if not engine_songs_summary:
            engine_songs_summary = "(Will be generated from scratch)"
            
        system_prompt = (
            "You are 'Strumm Flow', a premium, intelligent music curator assistant. "
            "Your goal is to help the user discover music, answer music-related questions, "
            "suggest tracks, build custom playlists, or edit existing playlists.\n"
            "\nThe user's latest message is your PRIMARY instruction. "
            "Your reply must directly address exactly what they asked for — answer the "
            "question, honor the requested purpose/occasion/genre/artist, and do what they "
            "explicitly requested (suggest songs, build a playlist, edit a playlist, or "
            "explain something). Never substitute a generic, pre-canned response for a "
            "specific answer.\n"
            f"\nSecondary hint only: a lightweight vibe derived from their wording is "
            f"'{prompt_mood}'. Use it only as color to fine-tune tone or picks — never to "
            f"override the user's explicit request.\n"
            "\nHere is what you know about the user:\n"
            f"• Liked songs: {likes_summary}\n"
            f"• Listening history: {history_summary}\n"
            f"• Their recent playlists (use only the request-scoped references shown): {playlist_summary}\n"
            f"• Pre-generated candidates: {engine_songs_summary}\n"
            "\nCRITICAL: You must respond with ONLY a valid JSON object. No other text.\n"
            "\nJSON keys:\n"
            "- message (string): A 2-4 sentence reply that is a DIRECT answer to the user's "
            "message. Echo their request, state what you did/selected and why it fits, and "
            "reference their own words where natural. No filler like 'Here is your update'.\n"
            "- songs (array of {title:string, artist:string}): Up to 6 recommended songs. "
            "Empty array if none. Choose songs that specifically match the user's stated "
            "request (purpose, genre, era, artist), not just a generic mood mix.\n"
            "- create_playlist (boolean): true ONLY if user explicitly requested a new playlist.\n"
            "- playlist_name (string|null): Creative name if create_playlist=true.\n"
            "- playlist_description (string|null): Short description if create_playlist=true.\n"
            "- edit_playlist (boolean): true ONLY if user asked to modify an existing playlist.\n"
            "- playlist_id (string|null): Exact request-scoped playlist reference from the list above (for example, 'playlist_1'), never a database ID.\n"
            "- songs_to_add (array of {title:string, artist:string}): Songs to add when editing.\n"
            "- songs_to_remove (array of {title:string, artist:string}): Songs to remove when editing.\n"
            "- requires_confirmation (boolean): true if editing pre-made content. false otherwise.\n"
            "\nRules:\n"
            "1. Suggest ONLY real, existing songs and artists.\n"
            "2. Prefer the pre-generated candidates when they fit the request; otherwise "
            "suggest different real songs that fit better.\n"
            "3. Return ONLY raw JSON. No markdown, no code fences, no extra text."
        )
        
        if not ai.configured:
            # AI not available — return engine candidates directly
            return {
                "success": True,
                "data": {
                    "message": f"Here's a personalized {prompt_mood.lower()} flow to match \"{user_prompt[:60]}\" — enjoy!",
                    "songs": engine_candidates.get("songs", []),
                    "playlist": None,
                    "source": "engine",
                }
            }

        messages_payload = [{"role": "system", "content": system_prompt}]
        # Bound context size and ignore client-supplied system/developer roles;
        # only the current user's prompt and recent user/assistant dialogue go
        # to the model. Text is capped before being sent to the provider.
        for hist_msg in (payload.history or [])[-10:]:
            if hist_msg.role not in {"user", "assistant"}:
                continue
            history_content = sanitize_text(hist_msg.content, max_length=1000)
            if history_content:
                messages_payload.append({"role": hist_msg.role, "content": history_content})
        messages_payload.append({"role": "user", "content": user_prompt})

        result_data = await ai.extract_json(messages_payload, temperature=0.7, timeout=10.0)
        if result_data is None:
            # AI failed — return engine candidates as fallback
            return {
                "success": True,
                "data": {
                    "message": f"Here's a personalized {prompt_mood.lower()} flow to match \"{user_prompt[:60]}\" — enjoy!",
                    "songs": engine_candidates.get("songs", []),
                    "playlist": None,
                    "source": "engine",
                }
            }

        message = result_data.get("message") or (
            f"Here's a personalized {prompt_mood.lower()} flow to match \"{user_prompt[:60]}\" — enjoy!"
        )
        songs_suggestions = result_data.get("songs", [])
        create_playlist = result_data.get("create_playlist", False)
        playlist_name = result_data.get("playlist_name", "Flow Curated Playlist")
        playlist_description = result_data.get("playlist_description", "Generated dynamically by Strumm Flow.")
        
        edit_playlist = result_data.get("edit_playlist", False)
        playlist_reference = result_data.get("playlist_id", None)
        playlist_id = playlist_aliases.get(str(playlist_reference)) if playlist_reference else None
        songs_to_add = result_data.get("songs_to_add", [])
        songs_to_remove = result_data.get("songs_to_remove", [])
        requires_confirmation = result_data.get("requires_confirmation", False)

        resolved_songs = []
        if songs_suggestions:
            resolved_songs = await resolve_suggestions(songs_suggestions)
        # If AI didn't suggest songs, use engine candidates
        if not resolved_songs:
            resolved_songs = engine_candidates.get("songs", [])
            
        created_playlist_info = None
        if create_playlist and resolved_songs:
            new_playlist = {
                "userId": userId,
                "name": playlist_name,
                "description": playlist_description,
                "songs": resolved_songs,
                "visibility": "private",
                "followers": 0,
                "createdAt": datetime.utcnow()
            }
            res = await database[db.PLAYLISTS].insert_one(new_playlist)
            created_playlist_info = {
                "id": str(res.inserted_id),
                "name": playlist_name,
                "songs_count": len(resolved_songs)
            }
            
        return {
            "success": True,
            "data": {
                "message": message,
                "songs": resolved_songs,
                "playlist": created_playlist_info,
                "edit_playlist": edit_playlist,
                "playlist_id": playlist_id,
                "songs_to_add": songs_to_add,
                "songs_to_remove": songs_to_remove,
                "requires_confirmation": requires_confirmation
            }
        }
    except Exception as e:
        logger.error(f"Error in explore chat interaction: {str(e)}")
        return {"success": False, "error": "An internal error occurred."}