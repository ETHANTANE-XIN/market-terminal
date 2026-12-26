"""Offline tests for the scheduled fetcher's source-specific cooldowns."""
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import Mock, patch

from scripts import fetch_data as data


class ScheduleTests(unittest.TestCase):
    def test_cadence_and_invalid_timestamps(self):
        monday = datetime(2026, 12, 21, 16, tzinfo=timezone.utc)
        for key, minutes in (("news", 10), ("calendar", 10), ("sentiment", 20),
                             ("options", 15), ("cot", 360)):
            with self.subTest(section=key):
                updated = monday - timedelta(minutes=minutes)
                source = {"updated_at": updated.isoformat()}
                self.assertTrue(data.refresh_due(key, source, monday))
                self.assertFalse(data.refresh_due(key, source, monday - timedelta(seconds=1)))
        for value in (None, "", "bad", "2026-12-21T16:00:00", "2026-12-22T00:00:00Z"):
            self.assertTrue(data.refresh_due("news", {"updated_at": value}, monday))
        for closed in (monday.replace(hour=22), monday + timedelta(days=5)):
            source = {"updated_at": (closed - timedelta(hours=1)).isoformat()}
            self.assertFalse(data.refresh_due("options", source, closed))
            self.assertTrue(data.refresh_due("options", source, closed + timedelta(hours=2)))

    def setUp(self):
        self.enterContext(patch("builtins.print"))
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "data.json"
        self.enterContext(patch.object(data, "DATA_PATH", str(self.path)))
        self.fetchers = {key: Mock(return_value=(["new"], "fresh", "ok"))
                         for key, _ in data.SECTIONS}
        self.enterContext(patch.object(data, "SECTIONS", list(self.fetchers.items())))
        self.old = {key: {"status": "partial", "detail": "cached one entry",
                          "updated_at": data.now_iso()} for key in self.fetchers}
        self.previous = {"meta": {"format_version": 2, "generated_at": data.now_iso(), "sources": self.old},
                         **{key: [{"value": "old"}] for key in self.fetchers}}
        self.path.write_text(json.dumps(self.previous), encoding="utf-8")

    def test_quotes_always_refresh_and_skips_preserve_source_metadata(self):
        self.assertEqual(data.main(scheduled=True), 0)
        result = json.loads(self.path.read_text(encoding="utf-8"))
        self.assertEqual(result["quotes"], ["new"])
        for key, fn in self.fetchers.items():
            if key != "quotes":
                fn.assert_not_called()
                self.assertEqual(result[key], self.previous[key])
                self.assertEqual(result["meta"]["sources"][key], self.old[key])

    def test_no_success_does_not_replace_snapshot(self):
        before = self.path.read_bytes()
        self.fetchers["quotes"].side_effect = RuntimeError("offline")
        self.assertEqual(data.main(scheduled=True), 1)
        self.assertEqual(self.path.read_bytes(), before)

    def test_manual_fetch_refreshes_every_source(self):
        self.assertEqual(data.main(), 0)
        for fn in self.fetchers.values():
            fn.assert_called_once_with([{"value": "old"}])

    def test_missing_section_triggers_refresh_despite_recent_metadata(self):
        self.previous["calendar"] = []
        self.path.write_text(json.dumps(self.previous), encoding="utf-8")
        self.assertEqual(data.main(scheduled=True), 0)
        self.fetchers["calendar"].assert_called_once_with([])
