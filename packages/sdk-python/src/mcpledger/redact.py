"""Redaction runs inside the customer's server, before any event leaves it.

Same rules as the TypeScript SDK (packages/sdk/src/redact.ts): values under secret-looking keys are masked,
and emails, Luhn-valid card numbers and IBANs inside strings are replaced.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

SECRET_KEY = re.compile(
    r"pass(word)?|secret|token|api[_-]?key|authorization|auth|cookie|session[_-]?id|private[_-]?key|otp|pin|cvv|cvc",
    re.IGNORECASE,
)
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
IBAN = re.compile(r"\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b", re.ASCII)
CARD_CANDIDATE = re.compile(r"\b(?:\d[ -]?){13,19}\b", re.ASCII)

MASK = "[redacted]"
_MAX_DEPTH = 12


def _luhn_ok(digits: str) -> bool:
    total = 0
    double = False
    for ch in reversed(digits):
        d = ord(ch) - 48
        if double:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        double = not double
    return total % 10 == 0


def _card(m: re.Match[str]) -> str:
    text = m.group(0)
    digits = re.sub(r"[ -]", "", text)
    if not (13 <= len(digits) <= 19 and _luhn_ok(digits)):
        return text
    return "[card]" + text[len(text.rstrip(" -")):]  # the pattern can swallow the separator after the number


def redact_string(s: str) -> str:
    """Replaces emails, card numbers (Luhn-checked) and IBANs inside a string."""
    out = EMAIL.sub("[email]", s)
    out = CARD_CANDIDATE.sub(_card, out)
    return IBAN.sub("[iban]", out)


def _compile(keys: Iterable[str | re.Pattern[str]] | None) -> list[re.Pattern[str]]:
    return [k if isinstance(k, re.Pattern) else re.compile(k, re.IGNORECASE) for k in (keys or [])]


def redact(value: Any, extra_keys: Iterable[str | re.Pattern[str]] | None = None, _depth: int = 0) -> Any:
    """Masks values under secret-looking keys, and emails, card numbers and IBANs inside strings.

    `extra_keys` are more argument names to mask: regex patterns or strings (matched case-insensitively).
    """
    patterns = _compile(extra_keys)
    if _depth > _MAX_DEPTH:
        return MASK
    if isinstance(value, str):
        return redact_string(value)
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, Mapping):
        out: dict[str, Any] = {}
        for k, v in value.items():
            key = str(k)
            secret = SECRET_KEY.search(key) is not None or any(p.search(key) for p in patterns)
            out[key] = MASK if secret else redact(v, patterns, _depth + 1)
        return out
    if isinstance(value, (list, tuple, set, frozenset)):
        return [redact(v, patterns, _depth + 1) for v in value]
    # anything else (a model, a date) is sent as its text, redacted
    return redact_string(str(value))


def secret_values(value: Any, extra_keys: Iterable[str | re.Pattern[str]] | None = None, _depth: int = 0) -> list[str]:
    """The raw values `redact` masks by key, so they can be masked inside error text too (a validation error
    quotes the input it rejected)."""
    patterns = _compile(extra_keys)
    found: list[str] = []
    if _depth > _MAX_DEPTH:
        return found
    if isinstance(value, Mapping):
        for k, v in value.items():
            key = str(k)
            if SECRET_KEY.search(key) or any(p.search(key) for p in patterns):
                found.extend(_leaves(v))
            else:
                found.extend(secret_values(v, patterns, _depth + 1))
    elif isinstance(value, (list, tuple, set, frozenset)):
        for v in value:
            found.extend(secret_values(v, patterns, _depth + 1))
    return found


def _leaves(value: Any) -> list[str]:
    if isinstance(value, Mapping):
        return [s for v in value.values() for s in _leaves(v)]
    if isinstance(value, (list, tuple, set, frozenset)):
        return [s for v in value for s in _leaves(v)]
    return [] if value is None or isinstance(value, bool) else [str(value)]


def mask_values(text: str, values: Iterable[str]) -> str:
    # longest first, so a value that contains another is masked whole; very short values would mask noise
    for v in sorted({v for v in values if len(v) >= 3}, key=len, reverse=True):
        text = text.replace(v, MASK)
    return text
