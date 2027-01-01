# YouTube Cookie Setup for Background Audio

## The Problem
YouTube blocks yt-dlp requests from cloud hosting IPs (HF Spaces, Render, etc.). To bypass this, yt-dlp needs authenticated YouTube cookies.

## Required Cookies
The following cookies are **required** for YouTube authentication:
- `__Secure-1PSID` - Primary session ID (HttpOnly)
- `__Secure-3PSID` - Secondary session ID (HttpOnly)  
- `VISITOR_INFO1_LIVE` - Visitor tracking
- `SAPISID` - API session ID

## How to Export Cookies

### Option 1: Browser Extension (Recommended)
1. Install "Get cookies.txt LOCALLY" or "Cookie Editor" extension
2. Go to `https://youtube.com` and log in
3. Click the extension → Export as JSON
4. Save as `youtube_cookies.json`

### Option 2: Chrome DevTools
1. Open YouTube in Chrome, log in
2. Open DevTools (F12) → Application tab
3. Storage → Cookies → `https://www.youtube.com`
4. Copy all cookies to a JSON array format:
   ```json
   [
     {"domain": ".youtube.com", "name": "__Secure-1PSID", "value": "...", "path": "/", "secure": true, "httpOnly": true, "expirationDate": 1234567890},
     ...
   ]
   ```

### Option 3: Firefox DevTools
1. Open YouTube in Firefox, log in
2. Open DevTools (F12) → Storage tab
3. Cookies → `https://www.youtube.com`
4. Right-click → Copy All → Paste into editor, format as JSON array

## Generate the Secret

Run the test script:
```bash
cd /home/agnibha07/Desktop/Strumm/strumm
python test_cookie_format.py youtube_cookies.json
```

This will:
1. Validate the cookies contain required fields
2. Convert to Netscape format (what yt-dlp uses)
3. Generate a base64 secret
4. Save it to `youtube_cookies.json.b64.txt`

## Set in HF Spaces

1. Go to your HF Space settings → Secrets
2. Add new secret:
   - Key: `YTDLP_COOKIES_JSON_B64`
   - Value: (paste the base64 string from `.b64.txt`)
3. Save → The space will auto-redeploy

## Verify It Works

After redeploy, check the debug endpoint:
```bash
curl https://your-space.hf.space/debug/youtube-cookies
```

Expected response:
```json
{
  "cookies_configured": true,
  "ytdlp_blocked": false,
  "cookie_details": {
    "total_cookies": 12,
    "has_secure_1psid": true,
    "has_secure_3psid": true,
    "has_visitor_info1_live": true,
    "has_sapisid": true
  },
  "env_vars": {
    "YTDLP_COOKIES_JSON_B64": true,
    "YTDLP_COOKIES_FILE": false
  }
}
```

## Test Background Audio

```bash
# Test a known video
curl "https://your-space.hf.space/play/dQw4w9WgXcQ"
```

Should return:
```json
{
  "success": true,
  "data": {
    "videoId": "dQw4w9WgXcQ",
    "audioUrl": "https://rr1---sn-...googlevideo.com/...",
    "mimeType": "audio/mp4",
    "title": "Rick Astley - Never Gonna Give You Up",
    "duration": 212
  }
}
```

## Common Issues

| Issue | Solution |
|-------|----------|
| `cookies_configured: false` | Secret not set or invalid base64 |
| `has_secure_1psid: false` | Not logged into YouTube when exporting |
| `ytdlp_blocked: true` | Cookies expired or missing auth cookies |
| Extraction fails | Video region-blocked, private, or cookies expired |

## Cookie Expiry
YouTube cookies typically expire in 2 years. When they expire:
1. Re-export fresh cookies
2. Update the HF Spaces secret
3. Redeploy

## Security Notes
- Cookies are session credentials - treat like passwords
- Only set in HF Spaces secrets (encrypted at rest)
- Never commit cookies to git
- The debug endpoint only shows metadata, not values