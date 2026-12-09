"""What the panel accepts as a context file of a conversation (the analyst's framing). The browser checks the same limits before it sends
anything; this is the second check, for whatever reaches the kernel."""

from __future__ import annotations

import base64
import binascii
import re
import unicodedata

CONTEXT_EXTENSIONS = (".txt", ".md", ".markdown", ".pdf")
CONTEXT_MAX_BYTES = 10 * 1024 * 1024
CONTEXT_MAX_FILES = 10


CONTEXT_NAME_MAX = 100


def safe_file_name(name) -> str | None:
    """The one rule for a context file's name, applied by the page before it sends the file and again here (so it changes nothing twice),
    and by the provider that stores it. The part after the last "/" or backslash; Unicode NFC; every character that is not a letter, a digit,
    a space, ".", "_", "-", "(" or ")" becomes "_"; runs of spaces and runs of underscores collapse; leading dots and spaces go; an empty stem
    becomes "file"; the whole name is cut to 100 characters keeping the extension; the extension is lower-cased. None when the extension
    is not one of `CONTEXT_EXTENSIONS` (or there is none)."""
    if not isinstance(name, str):
        return None
    base = re.split(r"[/\\]", unicodedata.normalize("NFC", name))[-1]
    dot = base.rfind(".")
    if dot < 0:
        return None
    ext = base[dot:].lower()
    if ext not in CONTEXT_EXTENSIONS:
        return None
    stem = "".join(c if c.isalnum() or c in " ._-()" else "_" for c in base[:dot])
    stem = re.sub(r"_+", "_", re.sub(r" +", " ", stem)).lstrip(". ")
    stem = (stem or "file")[: CONTEXT_NAME_MAX - len(ext)]
    return stem + ext


def decode_context_file(name, data) -> bytes | None:
    """The bytes of a context file the page sent (`data` is base64 text), or None when the name or the extension is not acceptable,
    the data is not base64, or it is over the size limit."""
    if safe_file_name(name) is None or not isinstance(data, str):
        return None
    if len(data) > (CONTEXT_MAX_BYTES * 4) // 3 + 8:  # refuse before decoding what cannot fit
        return None
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        return None
    return raw if len(raw) <= CONTEXT_MAX_BYTES else None


def clean_framing(framing) -> dict:
    """A framing as the page shows it: `{"context", "files"}` with the context text and a list of file entries (anything else is dropped).
    An older framing, with a "question" and "assumptions" instead of a "context", reads as the non-empty old texts joined by a blank line."""
    framing = framing if isinstance(framing, dict) else {}
    files = framing.get("files")
    context = framing.get("context")
    if not isinstance(context, str):
        old = [framing.get(k) for k in ("question", "assumptions")]
        context = "\n\n".join(t for t in old if isinstance(t, str) and t.strip())
    return {
        "context": context,
        "files": [dict(f) for f in files if isinstance(f, dict)] if isinstance(files, list) else [],
    }
