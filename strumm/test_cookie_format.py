#!/usr/bin/env python3
"""
Test script to verify YouTube cookie format for yt-dlp.

Usage:
    python test_cookie_format.py <cookie_json_file> [video_id]

This script:
1. Reads a browser-exported JSON cookie file
2. Validates it contains required YouTube auth cookies
3. Converts to Netscape format (what yt-dlp expects)
4. Optionally tests extraction with yt-dlp
"""

import base64
import gzip
import json
import os
import sys
import tempfile
from pathlib import Path

# Add the api path to import youtube_cookies
sys.path.insert(0, str(Path(__file__).parent / "apps" / "api"))

from app.services.youtube_cookies import _convert_json_cookie_bytes, _youtube_cookie_rows

REQUIRED_COOKIES = ["__Secure-1PSID", "__Secure-3PSID", "VISITOR_INFO1_LIVE", "SAPISID"]

def load_and_validate_cookie_file(filepath: str) -> dict:
    """Load and validate a browser-exported cookie JSON file."""
    with open(filepath, 'r') as f:
        content = f.read().strip()
    
    # Try to parse as JSON
    try:
        cookies = json.loads(content)
    except json.JSONDecodeError as e:
        print(f"❌ Invalid JSON: {e}")
        sys.exit(1)
    
    # Handle different export formats
    if isinstance(cookies, dict) and "cookies" in cookies:
        cookies = cookies["cookies"]
    
    if not isinstance(cookies, list):
        print(f"❌ Cookie export must be a JSON array")
        sys.exit(1)
    
    # Check for required cookies
    found_cookies = {}
    for cookie in cookies:
        if not isinstance(cookie, dict):
            continue
        name = cookie.get("name", "")
        if name in REQUIRED_COOKIES:
            found_cookies[name] = cookie.get("value", "")
            domain = cookie.get("domain", "")
            print(f"  ✓ Found {name} (domain: {domain})")
    
    missing = [c for c in REQUIRED_COOKIES if c not in found_cookies]
    if missing:
        print(f"⚠️  Missing recommended cookies: {', '.join(missing)}")
        print("   These cookies are needed for YouTube authentication.")
        print("   Make sure you're logged into YouTube when exporting.")
    else:
        print(f"✅ All required cookies present!")
    
    return cookies


def convert_to_netscape(cookies: list) -> str:
    """Convert JSON cookies to Netscape format."""
    try:
        # Convert to bytes then use the library function
        raw = json.dumps(cookies).encode('utf-8')
        cookiefile = _convert_json_cookie_bytes(raw)
        
        # Read and display the result
        with open(cookiefile, 'r') as f:
            content = f.read()
        
        print(f"\n📄 Converted to Netscape format ({cookiefile}):")
        print("-" * 60)
        for line in content.split('\n'):
            if line.startswith('#'):
                print(f"  {line}")
            elif '\t' in line:
                parts = line.split('\t')
                if len(parts) == 7:
                    print(f"  Domain: {parts[0]}, Name: {parts[5]}, Value: {parts[6][:20]}...")
        print("-" * 60)
        
        return cookiefile
    except Exception as e:
        print(f"❌ Conversion failed: {e}")
        sys.exit(1)


def generate_base64_secret(cookies: list) -> str:
    """Generate the base64-encoded secret for YTDLP_COOKIES_JSON_B64."""
    raw = json.dumps(cookies).encode('utf-8')
    b64 = base64.b64encode(raw).decode('utf-8')
    return b64


def test_with_ytdlp(cookiefile: str, video_id: str = "dQw4w9WgXcQ") -> bool:
    """Test extraction with yt-dlp using the cookie file."""
    try:
        import yt_dlp
    except ImportError:
        print("⚠️  yt-dlp not installed, skipping live test")
        return False
    
    print(f"\n🧪 Testing yt-dlp extraction with video: {video_id}")
    
    opts = {
        "format": "bestaudio[ext=m4a]/bestaudio/best",
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        "socket_timeout": 15,
        "retries": 1,
        "cookiefile": cookiefile,
    }
    
    url = f"https://www.youtube.com/watch?v={video_id}"
    
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
        
        # Check if we got audio URL
        audio_url = None
        if info.get("url"):
            audio_url = info["url"]
        elif info.get("formats"):
            for fmt in info["formats"]:
                if fmt.get("vcodec") == "none" and fmt.get("url"):
                    audio_url = fmt["url"]
                    break
        
        if audio_url:
            print(f"✅ Extraction successful!")
            print(f"   Title: {info.get('title', 'Unknown')}")
            print(f"   Duration: {info.get('duration', 'Unknown')}s")
            print(f"   Audio URL: {audio_url[:80]}...")
            return True
        else:
            print(f"❌ No audio URL found in result")
            return False
            
    except Exception as e:
        print(f"❌ Extraction failed: {e}")
        return False


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    
    cookie_file = sys.argv[1]
    video_id = sys.argv[2] if len(sys.argv) > 2 else None
    
    print(f"🔍 Validating cookie file: {cookie_file}")
    print("=" * 60)
    
    # Load and validate
    cookies = load_and_validate_cookie_file(cookie_file)
    
    # Convert to Netscape format
    cookiefile = convert_to_netscape(cookies)
    
    # Generate base64 secret
    b64_secret = generate_base64_secret(cookies)
    print(f"\n🔐 Base64 secret for YTDLP_COOKIES_JSON_B64:")
    print(f"   {b64_secret[:80]}...")
    print(f"   (length: {len(b64_secret)} chars)")
    
    # Save to file for easy copy-paste
    secret_file = Path(cookie_file).with_suffix('.b64.txt')
    with open(secret_file, 'w') as f:
        f.write(b64_secret)
    print(f"\n💾 Secret saved to: {secret_file}")
    
    # Test with yt-dlp if video_id provided
    if video_id:
        success = test_with_ytdlp(cookiefile, video_id)
        if not success:
            print("\n⚠️  yt-dlp test failed. Check:")
            print("   1. Cookies are from a logged-in YouTube session")
            print("   2. Cookies are not expired")
            print("   3. Video is available in your region")
            sys.exit(1)
    
    print("\n✅ All checks passed!")
    print("\n📋 Next steps:")
    print("   1. Copy the base64 secret from the .b64.txt file")
    print("   2. Set YTDLP_COOKIES_JSON_B64 in HF Spaces secrets")
    print("   3. Redeploy the HF Spaces app")
    print("   4. Test with: curl https://your-app.hf.space/debug/youtube-cookies")


if __name__ == "__main__":
    main()