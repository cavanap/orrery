"""Fetch a JPL ephemeris file from the first source whose bytes match the pinned SHA-256.

Used at image build time. Tries each URL in order; a source that is unreachable or serves a
different file is skipped. Fails (exit 1) if no source yields the expected file, so an
unverified ephemeris can never reach the image. Writes ephemeris-source.json beside the file
as provenance: which URL was used, the verified hash, and what happened at every attempt.

usage: python fetch_ephemeris.py SHA256_FILE OUT_PATH URL [URL ...]
"""
import hashlib
import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path


def expected_hash(sha_file: Path) -> str:
    return sha_file.read_text().split()[0].strip().lower()


def try_source(url: str, dest: Path, want: str) -> str:
    if not url.startswith("https://"):
        return "skipped: not https"
    tmp = dest.with_suffix(".part")
    h = hashlib.sha256()
    try:
        with urllib.request.urlopen(url, timeout=120) as resp, tmp.open("wb") as out:  # nosec B310 (https only)
            for chunk in iter(lambda: resp.read(1 << 20), b""):
                h.update(chunk)
                out.write(chunk)
    except Exception as exc:  # network errors, HTTP 4xx/5xx
        tmp.unlink(missing_ok=True)
        return f"unavailable: {type(exc).__name__}: {exc}"
    got = h.hexdigest()
    if got != want:
        tmp.unlink(missing_ok=True)
        return f"rejected: sha256 mismatch ({got})"
    tmp.replace(dest)
    return "ok"


def main() -> int:
    sha_file, out, urls = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3:]
    want = expected_hash(sha_file)
    attempts = []
    for url in urls:
        result = try_source(url, out, want)
        attempts.append({"url": url, "result": result})
        print(f"{url}: {result}", flush=True)
        if result == "ok":
            record = {
                "file": out.name,
                "sha256": want,
                "source_url": url,
                "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "attempts": attempts,
            }
            out.with_name("ephemeris-source.json").write_text(json.dumps(record, indent=2))
            return 0
    print("ERROR: no source provided a file matching the pinned SHA-256", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
