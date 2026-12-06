#!/usr/bin/env python3
"""Import Sunnah.com snapshots and audit the installed catalogue locally."""
import argparse
import contextlib
import datetime as dt
import email.utils
import fcntl
import gzip
import hashlib
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import sqlite3
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
STATE = Path.home() / "Library/Application Support/Hadith Garden"
DUMP = Path.home() / "Downloads/HadithTable.sql.gz"
DUMP_URL = "https://sunnah.com/HadithTable.sql.gz"
BOOKS = {"riyadussalihin": "Riyad as-Salihin", "bukhari": "Sahih al-Bukhari",
         "muslim": "Sahih Muslim", "nawawi40": "Forty Hadith of an-Nawawi"}
LEGACY_RIYAD_COUNT = 1896
TOKEN = re.compile(r"""'(?:[^'\\]|\\.)*'|NULL|[+-]?\d+(?:\.\d+)?""")
DUBAI = ZoneInfo("Asia/Dubai")
STAGING_DUMP = "incoming/HadithTable.sql.gz"
KEYCHAIN_SERVICE = "Hadith Garden Sunnah.com API"
MAX_ATTEMPTS = 100
MAX_RECORDS = 1600
PARSER_VERSION = 2
BATCH = 20
ESCAPES = {"0": "\0", "b": "\b", "n": "\n", "r": "\r", "t": "\t", "Z": "\x1a"}


class BodyText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.ignored = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.ignored += 1
        elif tag in {"div", "br", "p", "li"} and not self.ignored:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style"} and self.ignored:
            self.ignored -= 1
        elif tag in {"div", "p", "li"} and not self.ignored:
            self.parts.append("\n")

    def handle_data(self, value):
        if not self.ignored:
            self.parts.append(value)


def body(value):
    if not value:
        return ""
    parser = BodyText()
    value = re.sub(r"\[(/?)(prematn|matn|postmatn|narrator|place|name|quran|verse|poem)(?=\s|\])[^\]\n]*\]", "", value, flags=re.I)
    value = re.sub(r"\[SAW\]", "ﷺ", value, flags=re.I)
    parser.feed(value)
    parser.close()
    return "\n".join(" ".join(line.split()) for line in "".join(parser.parts).splitlines()
                     if line.strip()).strip()


def tuple_values(line):
    tail = line.strip()
    if not tail.startswith("(") or tail[-2:] not in {"),", ");"}:
        raise ValueError("Unexpected SQL tuple")
    tail = tail[1:-2]
    fields = []
    position = 0
    while position < len(tail):
        match = TOKEN.match(tail, position)
        if not match:
            raise ValueError("Unsupported SQL value")
        value = match[0]
        if value.startswith("'"):
            value = re.sub(r"\\(.)", lambda m: ESCAPES.get(m[1], m[1]), value[1:-1])
        elif value == "NULL":
            value = None
        fields.append(value)
        position = match.end()
        if position == len(tail):
            break
        if tail[position] != ",":
            raise ValueError("Unsupported SQL delimiter")
        position += 1
    if len(fields) != 17:
        raise ValueError("Unexpected HadithTable columns")
    return fields


def dump_records(path):
    opener = gzip.open if path.suffix == ".gz" else open
    records = []
    urns = set()
    counts = {}
    timestamp = ""
    active = False
    with opener(path, "rt", encoding="utf-8") as source:
        for line in source:
            if line.startswith("INSERT INTO `HadithTable` VALUES"):
                if active or line.strip() != "INSERT INTO `HadithTable` VALUES":
                    raise ValueError("Unsupported inline or nested HadithTable INSERT")
                active = True
            elif active and line.startswith("("):
                row = tuple_values(line)
                collection, book, chapter_id, _, _, number, order, ar_urn, ar_chapter, ar, ar_grade, en_urn, en_chapter, en, en_grade, _, _ = row
                if not re.fullmatch(r"[a-z0-9]+", collection) or not ar_urn:
                    raise ValueError("Invalid hadith reference")
                urn = str(int(ar_urn))
                if urn in urns:
                    raise ValueError("Duplicate Arabic URN")
                urns.add(urn)
                counts[collection] = counts.get(collection, 0) + 1
                records.append({"urn": urn, "enUrn": str(int(en_urn)), "collection": collection,
                                "book": book, "chapterId": chapter_id, "number": number,
                                "order": int(order), "chapter": {"ar": body(ar_chapter), "en": body(en_chapter)},
                                "text": {"ar": body(ar), "en": body(en)},
                                "grade": {"ar": body(ar_grade), "en": body(en_grade)}})
                active = not line.rstrip().endswith(";")
            elif line.startswith("-- Dump completed on "):
                timestamp = line.strip().removeprefix("-- Dump completed on ")
            elif active and line.strip():
                raise ValueError("Unexpected statement in data rows")
    if not timestamp or active or len(records) < 40000 or len(counts) < 15 or any(counts.get(k, 0) < n for k, n in
            {"riyadussalihin": 1800, "bukhari": 7000, "muslim": 7000}.items()):
        raise ValueError("Incomplete snapshot")
    dt.datetime.fromisoformat(timestamp)
    return timestamp, records, counts


def payload(record):
    return json.dumps(record, ensure_ascii=False, separators=(",", ":"))


def open_db(directory):
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = sqlite3.connect(directory / "catalog.sqlite")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS hadith (urn INTEGER PRIMARY KEY, collection TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS correction (urn INTEGER PRIMARY KEY, checked TEXT NOT NULL, fields TEXT NOT NULL);
    """)
    return db


def get(db, key, default=None):
    meta = db.execute("SELECT value FROM metadata WHERE key=?", (key,)).fetchone()
    return json.loads(meta[0]) if meta else default


def put(db, key, value):
    db.execute("INSERT OR REPLACE INTO metadata VALUES (?,?)", (key, json.dumps(value)))


def fingerprint(path):
    checksum = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def import_dump(db, path):
    sha = fingerprint(path)
    if sha == get(db, "sha") and get(db, "parser") == PARSER_VERSION:
        return False
    stamp, records, counts = dump_records(path)
    if stamp < get(db, "stamp", ""):
        print("Ignored older Sunnah.com snapshot", flush=True)
        return False
    old_counts = dict(db.execute("SELECT collection, count(*) FROM hadith GROUP BY collection"))
    if any(counts.get(k, 0) < n * .95 for k, n in old_counts.items()):
        raise ValueError("Snapshot unexpectedly drops more than 5% of a collection")
    with db:
        db.execute("DELETE FROM hadith")
        db.executemany("INSERT INTO hadith VALUES (?,?,?,?)",
                       ((int(r["urn"]), r["collection"], r["order"], payload(r)) for r in records))
        db.execute("DELETE FROM correction WHERE checked <= ? OR urn NOT IN (SELECT urn FROM hadith)",
                   (stamp.replace(" ", "T") + "+00:00",))
        put(db, "stamp", stamp)
        put(db, "sha", sha)
        put(db, "parser", PARSER_VERSION)
    print(f"Accepted dump {stamp}: {len(records):,} hadith, {len(counts)} collections", flush=True)
    return True


def reading_order(record):
    book = record["book"].casefold()
    if book in {"", "0", "introduction"}:
        book_order = (0, 0, "")
    elif book.isdecimal():
        book_order = (1, int(book), "")
    else:
        book_order = (2, 0, book)
    return (*book_order, record["order"], int(record["urn"]))


def export(db, output):
    output.mkdir(parents=True, exist_ok=True)
    old_urn = {}
    summary = {"version": 1, "snapshot": get(db, "stamp"), "lastAudit": get(db, "last_audit"), "collections": []}
    for name, count in db.execute("SELECT collection,count(*) FROM hadith GROUP BY collection"):
        records = []
        for raw, changes in db.execute("""SELECT data,fields FROM hadith LEFT JOIN correction USING (urn)
                                     WHERE collection=?""", (name,)):
            record = json.loads(raw)
            if changes:
                for key, values in json.loads(changes).items():
                    record[key].update(values)
            records.append(record)
        # Sunnah.com's sequence starts over in each book, including the introduction.
        records.sort(key=reading_order)
        if name == "riyadussalihin":
            by_number = {}
            for record in records:
                by_number.setdefault(record["number"], record["urn"])
            # Legacy Riyad IDs were identical to numbers 1 through 1896.
            old_urn = {str(number): by_number[str(number)] for number in range(1, LEGACY_RIYAD_COUNT + 1)
                       if str(number) in by_number}
        with (output / (name + ".json.gz")).open("wb") as target:
            target.write(gzip.compress(payload(records).encode("utf-8"), mtime=0))
        summary["collections"].append({"id": name, "title": BOOKS.get(name, name.title()), "count": count})
    primary = list(BOOKS)
    summary["collections"].sort(key=lambda book: primary.index(book["id"]) if book["id"] in primary else len(primary))
    summary["legacyRiyad"] = old_urn
    if not summary["collections"]:
        raise ValueError("No local catalogue. Import the Sunnah.com dump first.")
    (output / "index.json").write_text(payload(summary), encoding="utf-8")


def now():
    return dt.datetime.now(dt.timezone.utc)


def api_key():
    return subprocess.check_output(["/usr/bin/security", "find-generic-password", "-s",
                                    KEYCHAIN_SERVICE, "-a", pwd.getpwuid(os.getuid()).pw_name, "-w"],
                                   text=True, stderr=subprocess.DEVNULL).strip()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, newurl):
        return None


def query(urns, key):
    params = urllib.parse.urlencode({"urns": ",".join(urns)})
    request = urllib.request.Request("https://api.sunnah.com/v1/hadiths/urns?" + params,
                                    headers={"X-API-Key": key, "Accept": "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=20) as res:
        return json.load(res)


def verified_changes(rows, response):
    if not isinstance(response, dict) or not isinstance(response.get("data"), list) or not isinstance(response.get("missing"), list):
        raise ValueError("Unexpected API response shape")
    originals = {row["urn"]: row for row in rows}
    matched = {}
    for item in response["data"]:
        langs = {h["lang"]: h for h in item["hadith"] if h["lang"] in {"ar", "en"}}
        urn = str(langs.get("ar", {}).get("urn", ""))
        if urn not in originals or urn in matched:
            raise ValueError("Unexpected API identity")
        row = originals[urn]
        if item["collection"] != row["collection"] or str(item["hadithNumber"]) != row["number"]:
            raise ValueError("Hadith reference mismatch")
        differences = {}
        for lang, data in langs.items():
            if lang == "en" and str(data.get("urn")) != row["enUrn"]:
                raise ValueError("Translation identity mismatch")
            new_text = body(data.get("body"))
            if new_text and new_text != row["text"][lang]:
                differences.setdefault("text", {})[lang] = new_text
            grades = [body(g["grade"]) for g in data.get("grades", []) if g.get("grade")]
            new_grade = " / ".join(grades)
            if new_grade and new_grade != row["grade"][lang]:
                differences.setdefault("grade", {})[lang] = new_grade
        matched[urn] = differences
    missing = set(map(str, response["missing"]))
    if missing != originals.keys() - matched.keys():
        raise ValueError("API results did not account for all requested identities")
    return matched, missing


def retry_time(header):
    try:
        delay = int(header)
    except (ValueError, TypeError):
        try:
            return max(now().timestamp() + 1, email.utils.parsedate_to_datetime(header).timestamp())
        except (ValueError, TypeError):
            delay = 3600
    return now().timestamp() + max(delay, 1)


def audit(db, key, requests=query, records_limit=MAX_RECORDS):
    day = now().astimezone(DUBAI).date().isoformat()
    progress = get(db, "daily", {})
    if progress.get("date") != day:
        progress = {"date": day, "attempts": 0, "records": 0}
    if get(db, "retry_at", 0) > now().timestamp():
        return 0
    order = get(db, "cursor", 0)
    checked = 0
    while progress["records"] < records_limit and progress["attempts"] < MAX_ATTEMPTS:
        batch_size = min(BATCH, records_limit - progress["records"])
        rows = db.execute("SELECT data FROM hadith WHERE urn > ? ORDER BY urn LIMIT ?", (order, batch_size)).fetchall()
        if not rows and order:
            order = 0
            rows = db.execute("SELECT data FROM hadith ORDER BY urn LIMIT ?", (batch_size,)).fetchall()
        if not rows:
            break
        rows = [json.loads(row[0]) for row in rows]
        with db:
            progress["attempts"] += 1
            put(db, "daily", progress)
        try:
            changes, missing = verified_changes(rows, requests([row["urn"] for row in rows], key))
        except urllib.error.HTTPError as error:
            with db:
                put(db, "retry_at", retry_time(error.headers.get("Retry-After")) if error.code == 429 else now().timestamp() + 3600)
            print(f"Audit paused: HTTP {error.code}", flush=True)
            break
        except (ValueError, TypeError, AttributeError, KeyError, urllib.error.URLError, TimeoutError) as error:
            with db:
                put(db, "retry_at", now().timestamp() + 3600)
            print(f"Audit paused: {type(error).__name__}", flush=True)
            break
        stamp = now().isoformat()
        with db:
            for urn, change in changes.items():
                if change:
                    db.execute("INSERT OR REPLACE INTO correction VALUES (?,?,?)", (int(urn), stamp, payload(change)))
                else:
                    db.execute("DELETE FROM correction WHERE urn=?", (int(urn),))
            order = int(rows[-1]["urn"])
            progress["records"] += len(rows)
            checked += len(rows)
            put(db, "cursor", order)
            put(db, "daily", progress)
            put(db, "last_audit", stamp)
            if missing:
                print("Unresolved URNs:", ", ".join(sorted(missing)), flush=True)
        if requests is query:
            time.sleep(.51)
    print(f"Audited {checked} records. Cursor {order}. Daily requests {progress['attempts']}.", flush=True)
    return checked


def refresh(db, directory):
    checked = now().timestamp()
    if checked - get(db, "dump_attempt", 0) >= 7 * 86400:
        with db:
            put(db, "dump_attempt", checked)
        headers = {"User-Agent": "Hadith Garden catalogue maintenance"}
        for tag, header in [("etag", "If-None-Match"), ("modified", "If-Modified-Since")]:
            if get(db, tag):
                headers[header] = get(db, tag)
        path = directory / "incoming.sql.gz"
        try:
            with urllib.request.urlopen(urllib.request.Request(DUMP_URL, headers=headers), timeout=25) as res, path.open("wb") as file:
                limit = 100 * 1024 * 1024
                while True:
                    block = res.read(1024 * 1024)
                    if not block:
                        break
                    limit -= len(block)
                    if limit < 0:
                        raise ValueError("Compressed dump exceeds size allowance")
                    file.write(block)
                tags = {"etag": res.headers.get("ETag"), "modified": res.headers.get("Last-Modified")}
            import_dump(db, path)
            path.replace(directory / "HadithTable.sql.gz")
            with db:
                for name, value in tags.items():
                    put(db, name, value)
                put(db, "dump_success", checked)
        except urllib.error.HTTPError as exc:
            if exc.code == 304:
                with db:
                    put(db, "dump_success", checked)
            else:
                print(f"Snapshot download returned HTTP {exc.code}. Kept current catalogue.", flush=True)
        except (OSError, ValueError, EOFError, urllib.error.URLError) as exc:
            print(f"Snapshot refresh failed ({type(exc).__name__}). Kept current catalogue.", flush=True)
        finally:
            path.unlink(missing_ok=True)
    if checked - get(db, "dump_success", 0) > 30 * 86400:
        print("No successful upstream snapshot check in the last 30 days.", flush=True)


def install_launch_agent(directory):
    label = "com.hadithgarden.catalog"
    path = Path.home() / "Library/LaunchAgents" / (label + ".plist")
    path.parent.mkdir(exist_ok=True)
    logs = Path.home() / "Library/Logs"
    logs.mkdir(exist_ok=True)
    config = {"Label": label, "ProgramArguments": ["/usr/bin/python3", str(Path(__file__).resolve()),
              "--state", str(directory), "maintain"], "StartInterval": 3600, "RunAtLoad": True,
              "StandardOutPath": str(logs / "HadithGarden-Catalog.log"),
              "StandardErrorPath": str(logs / "HadithGarden-Catalog.log")}
    config["ProgramArguments"].append("--scheduled")
    domain = f"gui/{os.getuid()}"
    (directory / "incoming").mkdir(parents=True, exist_ok=True)
    path.write_bytes(plistlib.dumps(config))
    subprocess.run(["launchctl", "bootout", domain + "/" + label], capture_output=True)
    subprocess.run(["launchctl", "bootstrap", domain, str(path)], check=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, default=STATE)
    actions = parser.add_subparsers(dest="action", required=True)
    importer = actions.add_parser("import")
    importer.add_argument("path", type=Path, default=DUMP, nargs="?")
    exporter = actions.add_parser("export")
    exporter.add_argument("output", type=Path)
    maintenance = actions.add_parser("maintain")
    maintenance.add_argument("--scheduled", action="store_true")
    actions.add_parser("install-launch-agent")
    args = parser.parse_args()
    if args.action == "install-launch-agent":
        install_launch_agent(args.state)
        return
    args.state.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (args.state / "catalog.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with contextlib.closing(open_db(args.state)) as db:
            run(args, db)


def run(args, db):
    if args.action == "import":
        import_dump(db, args.path)
    elif args.action == "export":
        export(db, args.output)
    else:
        candidates = [args.state / STAGING_DUMP]
        if not args.scheduled:
            candidates.append(DUMP)
        for source in candidates:
            try:
                if source.is_file():
                    import_dump(db, source)
            except (OSError, ValueError, EOFError) as error:
                print(f"Local dump rejected: {type(error).__name__}", flush=True)
        refresh(db, args.state)
        try:
            key = api_key()
        except subprocess.CalledProcessError:
            print("Sunnah.com key unavailable in Keychain.", flush=True)
            return
        audit(db, key)


if __name__ == "__main__":
    main()
