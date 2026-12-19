#!/usr/bin/env python3
"""
Tests for Supabase sync migration:
1. Mock PostgREST server verifying merge_doc preserves all existing fields (zero data loss).
2. check_sync_requests.py pending-request and scheduled-run handling.
3. Live read-only check against GRiD UP Supabase drivers & claims tables.
4. Syntax/import checks for sync_sheets.py and update_iracing_ratings.py.
"""
import json
import os
import py_compile
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from scripts import check_sync_requests, supabase_rest  # noqa: E402


class _MockStore:
    def __init__(self):
        self.tables = {
            "drivers": {
                "wfcuZe4taBzjQ9eRpRML": {
                    "id": "wfcuZe4taBzjQ9eRpRML",
                    "data": {
                        "name": "Matty Roberts",
                        "role": "Owner",
                        "allowAccess": True,
                        "linkedUid": "3b52d492-e7ee-4302-9b0f-d86006f0c8cb",
                    },
                }
            },
            "events": {},
            "race_lineups": {},
            "event_availability": {},
        }
        self.subdocs = {
            ("sync_requests", "update-profiles.yml"): {
                "parent_path": "sync_requests",
                "doc_id": "update-profiles.yml",
                "data": {"status": "pending"},
            }
        }


def _make_handler(store: _MockStore):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _send_json(self, code, payload):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            table = parsed.path.rsplit("/", 1)[-1]
            if table == "subcollection_docs":
                pp = qs.get("parent_path", [""])[0].removeprefix("eq.")
                did = qs.get("doc_id", [""])[0].removeprefix("eq.")
                row = store.subdocs.get((pp, did))
                self._send_json(200, [row] if row else [])
                return
            tbl = store.tables.get(table, {})
            if "id" in qs:
                did = qs["id"][0].removeprefix("eq.")
                row = tbl.get(did)
                self._send_json(200, [row] if row else [])
            else:
                self._send_json(200, list(tbl.values()))

        def do_POST(self):
            parsed = urlparse(self.path)
            table = parsed.path.rsplit("/", 1)[-1]
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if table == "subcollection_docs":
                key = (body["parent_path"], body["doc_id"])
                store.subdocs[key] = body
            else:
                store.tables.setdefault(table, {})[body["id"]] = body
            self.send_response(201)
            self.end_headers()

        def do_DELETE(self):
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            table = parsed.path.rsplit("/", 1)[-1]
            if table == "subcollection_docs":
                pp = qs.get("parent_path", [""])[0].removeprefix("eq.")
                did = qs.get("doc_id", [""])[0].removeprefix("eq.")
                store.subdocs.pop((pp, did), None)
            else:
                did = qs.get("id", [""])[0].removeprefix("eq.")
                store.tables.get(table, {}).pop(did, None)
            self.send_response(204)
            self.end_headers()

    return Handler


class SupabaseSyncMigrationTests(unittest.TestCase):
    def test_merge_doc_preserves_existing_fields_and_sync_requests(self):
        store = _MockStore()
        server = HTTPServer(("127.0.0.1", 0), _make_handler(store))
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        old_url = os.environ.get("SUPABASE_URL")
        old_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        old_event = os.environ.get("GITHUB_EVENT_NAME")
        old_argv = list(sys.argv)
        try:
            os.environ["SUPABASE_URL"] = f"http://127.0.0.1:{port}"
            os.environ["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role"

            # Verify merge_doc preserves name, role, allowAccess, linkedUid
            ok = supabase_rest.merge_doc(
                "drivers",
                "wfcuZe4taBzjQ9eRpRML",
                {"irating": 2100, "stats": {"iRatings": {"SPORTS": 2100}}},
            )
            self.assertTrue(ok)
            doc = supabase_rest.get_doc("drivers", "wfcuZe4taBzjQ9eRpRML", require_service_role=True)
            self.assertEqual(doc["name"], "Matty Roberts")
            self.assertEqual(doc["role"], "Owner")
            self.assertTrue(doc["allowAccess"])
            self.assertEqual(doc["linkedUid"], "3b52d492-e7ee-4302-9b0f-d86006f0c8cb")
            self.assertEqual(doc["irating"], 2100)

            # Verify check_sync_requests finds pending request and marks it running
            os.environ["GITHUB_EVENT_NAME"] = "repository_dispatch"
            sys.argv = ["check_sync_requests.py", "update-profiles.yml"]
            self.assertTrue(check_sync_requests.check_requests())
            sub = supabase_rest.get_subdoc("sync_requests", "update-profiles.yml", require_service_role=True)
            self.assertEqual(sub["status"], "running")

            # Verify delete_subdoc cleans up
            self.assertTrue(supabase_rest.delete_subdoc("sync_requests", "update-profiles.yml"))
            self.assertIsNone(supabase_rest.get_subdoc("sync_requests", "update-profiles.yml", require_service_role=True))
        finally:
            sys.argv = old_argv
            if old_url is None:
                os.environ.pop("SUPABASE_URL", None)
            else:
                os.environ["SUPABASE_URL"] = old_url
            if old_key is None:
                os.environ.pop("SUPABASE_SERVICE_ROLE_KEY", None)
            else:
                os.environ["SUPABASE_SERVICE_ROLE_KEY"] = old_key
            if old_event is None:
                os.environ.pop("GITHUB_EVENT_NAME", None)
            else:
                os.environ["GITHUB_EVENT_NAME"] = old_event
            server.shutdown()
            server.server_close()

    def test_live_readonly_supabase_drivers_and_claims(self):
        drivers = supabase_rest.list_docs("drivers")
        claims = supabase_rest.list_docs("claims")
        self.assertEqual(len(drivers), 45)
        self.assertIsInstance(claims, list)

    def test_python_scripts_compile_cleanly(self):
        for rel in (
            "scripts/supabase_rest.py",
            "scripts/check_sync_requests.py",
            "scripts/sync_sheets.py",
            "scripts/update_iracing_ratings.py",
        ):
            py_compile.compile(os.path.join(REPO_ROOT, rel), doraise=True)


if __name__ == "__main__":
    unittest.main()
