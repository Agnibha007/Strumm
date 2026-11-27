"""Song download routes removed — music download feature has been removed.

The /downloads/song endpoint no longer exists. All song download
functionality (frontend SongDownloadAction and backend yt-dlp proxy) has
been removed from Strumm.
"""

from fastapi import APIRouter

router = APIRouter(prefix="/downloads", tags=["song-downloads"])
