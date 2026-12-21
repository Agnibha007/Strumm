"""Dedicated tests for the self-hosted HMAC-signed SVG CAPTCHA."""

from __future__ import annotations

import base64
import re
import time

from app.services.captcha import create_captcha, verify_captcha


def _extract_code(image_data_uri: str) -> str:
    assert image_data_uri.startswith("data:image/svg+xml;base64,")
    svg = base64.b64decode(image_data_uri.split(",", 1)[1]).decode("utf-8")
    return "".join(re.findall(r">([A-Z0-9])</text>", svg))


def test_create_and_verify_case_insensitive():
    challenge = create_captcha()
    code = _extract_code(challenge["image"])
    assert len(code) == 5

    ok, err = verify_captcha(challenge["token"], code.lower())
    assert ok is True
    assert err == ""


def test_rejects_missing_or_wrong_answer():
    challenge = create_captcha()

    ok, err = verify_captcha("", "ABCDE")
    assert not ok and err

    ok, err = verify_captcha(challenge["token"], "")
    assert not ok and err

    ok, err = verify_captcha(challenge["token"], "WRONG")
    assert not ok and "match" in err.lower()


def test_rejects_tampered_token():
    challenge = create_captcha()
    code = _extract_code(challenge["image"])
    tampered = challenge["token"][:-1] + ("A" if challenge["token"][-1] != "A" else "B")

    ok, err = verify_captcha(tampered, code)
    assert not ok and "invalid" in err.lower()


def test_rejects_replay_after_success():
    challenge = create_captcha()
    code = _extract_code(challenge["image"])

    ok1, _ = verify_captcha(challenge["token"], code)
    ok2, err2 = verify_captcha(challenge["token"], code)
    assert ok1 is True
    assert ok2 is False
    assert "already used" in err2.lower()


def test_rejects_expired_token(monkeypatch):
    real_time = time.time
    challenge = create_captcha()
    code = _extract_code(challenge["image"])

    monkeypatch.setattr("app.services.captcha.time.time", lambda: real_time() + 600)
    ok, err = verify_captcha(challenge["token"], code)
    assert not ok and "expired" in err.lower()
