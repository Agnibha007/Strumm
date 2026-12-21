"""
Self-hosted HMAC-signed SVG CAPTCHA for account creation.

Zero external API keys, zero third-party tracking, and replay-protected via
bounded in-memory nonce tracking. Renders a crisp brutalist SVG data URI so
the frontend can display it in a normal ``<img>`` tag without inline HTML.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import random
import secrets
import time
from typing import Optional

# Exclude visually ambiguous characters (0/O, 1/I/l, 5/S, 2/Z).
_ALPHABET = "ABCDEFGHJKLMNPQRTUVWXY346789"
_CODE_LENGTH = 5
_TTL_SECONDS = 300  # 5 minutes

# Ephemeral fallback secret used only if JWT_SECRET is not set in local dev.
_EPHEMERAL_SECRET = secrets.token_hex(32)

# Replay protection: nonce -> expires_at
_used_nonces: dict[str, float] = {}
_MAX_USED_NONCES = 2000


def _secret_bytes() -> bytes:
    secret = (os.getenv("CAPTCHA_SECRET") or os.getenv("JWT_SECRET") or _EPHEMERAL_SECRET).encode("utf-8")
    return secret


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _sign(payload_b64: str) -> str:
    sig = hmac.new(_secret_bytes(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return _b64u_encode(sig)


def _answer_digest(nonce: str, answer: str) -> str:
    normalized = "".join(answer.upper().split())
    return hashlib.sha256(f"{nonce}:{normalized}".encode("utf-8")).hexdigest()


def _prune_nonces(now: float) -> None:
    if len(_used_nonces) < 500:
        return
    stale = [n for n, exp in _used_nonces.items() if exp < now]
    for n in stale:
        _used_nonces.pop(n, None)
    if len(_used_nonces) >= _MAX_USED_NONCES:
        oldest = sorted(_used_nonces.items(), key=lambda kv: kv[1])[:500]
        for n, _ in oldest:
            _used_nonces.pop(n, None)


def _render_svg(code: str) -> str:
    width = 200
    height = 60
    rng = random.SystemRandom()

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        f'<rect width="{width}" height="{height}" fill="#F2F0EA"/>',
        f'<rect x="0.5" y="0.5" width="{width - 1}" height="{height - 1}" fill="none" stroke="#111111" stroke-width="1"/>',
    ]

    # Subtle diagonal interference lines
    for _ in range(5):
        x1 = rng.randint(0, width)
        y1 = rng.randint(0, height)
        x2 = rng.randint(0, width)
        y2 = rng.randint(0, height)
        color = rng.choice(["#9A9890", "#B8B4AA", "#66645F"])
        sw = rng.choice(["1", "1.4"])
        parts.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{sw}" opacity="0.65"/>')

    # Small geometric specks
    for _ in range(18):
        cx = rng.randint(4, width - 4)
        cy = rng.randint(4, height - 4)
        parts.append(f'<rect x="{cx}" y="{cy}" width="2" height="2" fill="#8A8882" opacity="0.55"/>')

    # Characters with slight rotation & baseline jitter
    slot_w = width / (_CODE_LENGTH + 1)
    for idx, ch in enumerate(code):
        x = int(slot_w * (idx + 0.78) + rng.randint(-3, 3))
        y = int(41 + rng.randint(-5, 5))
        angle = rng.randint(-18, 18)
        fill = rng.choice(["#111111", "#1F1E1C", "#B82A15"])
        parts.append(
            f'<text x="{x}" y="{y}" font-family="monospace" font-size="28" font-weight="700" '
            f'fill="{fill}" transform="rotate({angle} {x} {y})">{ch}</text>'
        )

    parts.append("</svg>")
    return "".join(parts)


def create_captcha() -> dict[str, str]:
    """Generate a new signed SVG CAPTCHA challenge."""
    rng = random.SystemRandom()
    code = "".join(rng.choice(_ALPHABET) for _ in range(_CODE_LENGTH))
    nonce = secrets.token_hex(12)
    exp = int(time.time()) + _TTL_SECONDS

    payload = {
        "exp": exp,
        "nonce": nonce,
        "digest": _answer_digest(nonce, code),
    }
    payload_b64 = _b64u_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    token = f"{payload_b64}.{_sign(payload_b64)}"

    svg = _render_svg(code)
    image_data_uri = "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")

    return {
        "token": token,
        "image": image_data_uri,
        "expiresIn": _TTL_SECONDS,
    }


def verify_captcha(token: Optional[str], answer: Optional[str]) -> tuple[bool, str]:
    """Verify a signed CAPTCHA token and user answer (single-use)."""
    if not token or not isinstance(token, str) or "." not in token:
        return False, "Please complete the verification challenge."
    if not answer or not isinstance(answer, str) or not answer.strip():
        return False, "Please enter the verification characters."

    try:
        payload_b64, sig = token.rsplit(".", 1)
    except ValueError:
        return False, "Invalid verification challenge. Please refresh."

    expected_sig = _sign(payload_b64)
    if not hmac.compare_digest(sig, expected_sig):
        return False, "Invalid verification challenge. Please refresh."

    try:
        payload = json.loads(_b64u_decode(payload_b64).decode("utf-8"))
    except Exception:
        return False, "Invalid verification challenge. Please refresh."

    now = time.time()
    exp = float(payload.get("exp") or 0)
    if now > exp:
        return False, "Verification challenge expired. Please refresh and try again."

    nonce = str(payload.get("nonce") or "")
    expected_digest = str(payload.get("digest") or "")
    if not nonce or not expected_digest:
        return False, "Invalid verification challenge. Please refresh."

    _prune_nonces(now)
    if nonce in _used_nonces:
        return False, "Verification challenge already used. Please refresh and try again."

    actual_digest = _answer_digest(nonce, answer)
    if not hmac.compare_digest(actual_digest, expected_digest):
        return False, "Verification code did not match. Please try again."

    # Mark nonce spent only on success (so typo retries? Better: consume on success OR refresh on failure)
    _used_nonces[nonce] = exp
    return True, ""
