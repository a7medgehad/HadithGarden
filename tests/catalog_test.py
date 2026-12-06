import datetime as dt
import gzip
import io
import json
from pathlib import Path
import tempfile
import unittest
import urllib.error
from unittest.mock import patch

from scripts import catalog


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = catalog.open_db(self.root)
        self.addCleanup(self.db.close)
        self.rows = [{"urn": str(i), "enUrn": str(i + 100), "collection": "bukhari",
                      "number": str(i), "text": {"ar": "نص", "en": "Before"},
                      "grade": {"ar": "", "en": ""}} for i in range(1, 31)]
        with self.db:
            self.db.executemany("INSERT INTO hadith VALUES (?,?,?,?)",
                                [(int(r["urn"]), "bukhari", int(r["urn"]), catalog.payload(r)) for r in self.rows])

    def fake(self, ids, _):
        return {"missing": [], "data": [{"collection": "bukhari", "hadithNumber": urn, "hadith": [
            {"lang": "ar", "urn": int(urn), "body": "نص"},
            {"lang": "en", "urn": int(urn) + 100, "body": "After", "grades": [{"grade": "Sahih"}]}]} for urn in ids]}

    def test_daily_cursor_and_wrap(self):
        def check(batch, _):
            calls.append(batch)
            return self.fake(batch, _)
        calls = []
        with patch.object(catalog, "now", return_value=dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc)):
            self.assertEqual(catalog.audit(self.db, "fixture", check, 23), 23)
            self.assertEqual(catalog.audit(self.db, "fixture", check, 23), 0)
        with patch.object(catalog, "now", return_value=dt.datetime(2026, 12, 7, tzinfo=dt.timezone.utc)):
            self.assertEqual(catalog.audit(self.db, "fixture", check, 9), 9)
        self.assertEqual(list(map(len,calls)), [20,3,7,2])
        self.assertEqual(calls[-1], ["1","2"])
        self.assertEqual(catalog.get(self.db, "cursor"), 2)
        self.assertEqual(self.db.execute("SELECT count(*) FROM correction").fetchone()[0], 30)

    def test_rate_limit_retains_cursor_and_retry(self):
        def too_many(ids, _):
            raise urllib.error.HTTPError("https://api.sunnah.com", 429, "limit", {"Retry-After": "360"}, io.BytesIO())
        baseline = dt.datetime(2026, 12, 6, tzinfo=dt.timezone.utc)
        with patch.object(catalog, "now", return_value=baseline):
            self.assertEqual(catalog.audit(self.db, "fixture", too_many), 0)
            self.assertEqual(catalog.audit(self.db, "fixture", self.fake), 0)
        self.assertEqual(catalog.get(self.db, "retry_at"), baseline.timestamp() + 360)
        self.assertIsNone(catalog.get(self.db, "cursor"))
        self.assertEqual(catalog.get(self.db, "daily")["attempts"], 1)
        with patch.object(catalog, "now", return_value=baseline + dt.timedelta(seconds=361)):
            self.assertEqual(catalog.audit(self.db, "fixture", self.fake, 1), 1)

    def test_reject_bad_dump_and_blocked_refresh(self):
        path = self.root / "bad.sql.gz"
        path.write_bytes(b"<html>challenge</html>")
        with self.assertRaises((OSError, ValueError)):
            catalog.import_dump(self.db, path)
        blocked = urllib.error.HTTPError(catalog.DUMP_URL, 403, "blocked", {}, io.BytesIO())
        with patch("urllib.request.urlopen", side_effect=blocked):
            catalog.refresh(self.db, self.root)
        self.assertIsNone(catalog.get(self.db, "dump_success"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM hadith").fetchone()[0], 30)

    def test_source_markup_cleanup(self):
        self.assertEqual(catalog.body('[matn]<b>Text</b> [narrator id="12"]Name[/narrator] [Abu][/matn]'),
                         "Text Name [Abu]")
        self.assertEqual(catalog.body('Safe<script>Ignore</script>'), 'Safe')

    def test_reject_inline_insert_instead_of_skipping_rows(self):
        path = self.root / "inline.sql"
        path.write_text("INSERT INTO `HadithTable` VALUES (1);\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Unsupported inline"):
            catalog.import_dump(self.db, path)
        self.assertEqual(self.db.execute("SELECT count(*) FROM hadith").fetchone()[0], 30)

    def test_export_orders_books_before_their_local_sequence(self):
        items = [("10", 1, "1268"), ("1", 1, "680"), ("introduction", 2, "2"),
                 ("2", 1, "727"), ("introduction", 1, "1")]
        with self.db:
            for index, (book, order, number) in enumerate(items, 101):
                row = {"urn": str(index), "book": book, "order": order, "number": number}
                self.db.execute("INSERT INTO hadith VALUES (?,?,?,?)",
                                (index, "riyadussalihin", order, catalog.payload(row)))
            self.db.execute("DELETE FROM hadith WHERE collection='bukhari'")
        catalog.export(self.db, self.root / "export")
        with gzip.open(self.root / "export/riyadussalihin.json.gz", "rt") as source:
            numbers = [row["number"] for row in json.load(source)]
        self.assertEqual(numbers, ["1", "2", "680", "727", "1268"])
        index = json.loads((self.root / "export/index.json").read_text())
        self.assertEqual(index["legacyRiyad"], {"1": "105", "2": "103", "680": "102", "727": "104", "1268": "101"})


if __name__ == "__main__":
    unittest.main()
