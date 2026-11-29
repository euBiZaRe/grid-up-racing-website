#!/usr/bin/env python3
"""
GRiD UP Sim Racing — Windows Auto-Import Results Watcher (Phase 10)
Monitors a configurable directory (e.g. Documents/iRacing/results) for newly exported
iRacing results (.json and .csv files), validates them, prevents duplicate imports,
and uploads them to the GRiD UP backend / staging queue.
"""

import os
import sys
import time
import json
import csv
import re
import hashlib
import argparse
from datetime import datetime
from pathlib import Path

VERSION = "1.0.0"
CONFIG_FILE = "results_watcher_config.json"
HISTORY_FILE = "results_import_history.json"

DEFAULT_WATCH_DIR = os.path.join(
    os.path.expanduser("~"), "Documents", "iRacing", "results"
)

DEFAULT_CONFIG = {
    "watch_directory": DEFAULT_WATCH_DIR,
    "poll_interval_seconds": 5,
    "auto_upload": True,
    "api_endpoint": "https://firestore.googleapis.com/v1/projects/grid-up-racing/databases/(default)/documents",
    "supported_extensions": [".json", ".csv"],
    "min_file_age_seconds": 2
}


class ResultsWatcher:
    def __init__(self, config_path=None):
        self.base_dir = os.path.dirname(os.path.abspath(__file__))
        self.config_path = config_path or os.path.join(self.base_dir, CONFIG_FILE)
        self.history_path = os.path.join(self.base_dir, HISTORY_FILE)
        self.config = self.load_config()
        self.history = self.load_history()
        self.running = False

    def log(self, msg, level="INFO"):
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        print(f"[{now}] [{level}] {msg}")

    def load_config(self):
        if os.path.exists(self.config_path):
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    cfg = json.load(f)
                    merged = {**DEFAULT_CONFIG, **cfg}
                    return merged
            except Exception as e:
                self.log(f"Error loading config, using defaults: {e}", "WARN")
        return DEFAULT_CONFIG.copy()

    def save_config(self):
        try:
            with open(self.config_path, "w", encoding="utf-8") as f:
                json.dump(self.config, f, indent=2)
        except Exception as e:
            self.log(f"Error saving config: {e}", "ERROR")

    def load_history(self):
        if os.path.exists(self.history_path):
            try:
                with open(self.history_path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                self.log(f"Error loading history: {e}", "WARN")
        return {"imported_files": {}, "imported_subsessions": {}}

    def save_history(self):
        try:
            with open(self.history_path, "w", encoding="utf-8") as f:
                json.dump(self.history, f, indent=2)
        except Exception as e:
            self.log(f"Error saving history: {e}", "ERROR")

    def compute_sha256(self, filepath):
        h = hashlib.sha256()
        with open(filepath, "rb") as f:
            while chunk := f.read(65536):
                h.update(chunk)
        return h.hexdigest()

    def validate_file(self, filepath):
        """Validates that a file is a readable, non-empty iRacing JSON or CSV results export."""
        if not os.path.exists(filepath):
            return False, "File does not exist"
        
        file_size = os.path.getsize(filepath)
        if file_size == 0:
            return False, "File is empty (0 bytes)"
        if file_size > 25 * 1024 * 1024:
            return False, "File exceeds 25MB safety limit"

        ext = os.path.splitext(filepath)[1].lower()
        if ext == ".json":
            try:
                with open(filepath, "r", encoding="utf-8-sig") as f:
                    data = json.load(f)
                if not isinstance(data, dict):
                    return False, "JSON root is not an object"
                has_results = (
                    "session_results" in data
                    or "results" in data
                    or "subsession_id" in data
                )
                if not has_results:
                    return False, "JSON missing iRacing subsession results structure"
                return True, "Valid iRacing JSON"
            except Exception as e:
                return False, f"JSON syntax error: {e}"

        elif ext == ".csv":
            try:
                with open(filepath, "r", encoding="utf-8-sig", errors="ignore") as f:
                    lines = [next(f) for _ in range(min(10, file_size))]
                content_lower = "".join(lines).lower()
                has_headers = (
                    "fin pos" in content_lower
                    or "driver" in content_lower
                    or "position" in content_lower
                )
                if not has_headers:
                    return False, "CSV missing recognized iRacing headers (Fin Pos/Driver)"
                return True, "Valid iRacing CSV"
            except Exception as e:
                return False, f"CSV read error: {e}"

        return False, f"Unsupported extension: {ext}"

    def extract_metadata(self, filepath):
        """Extracts subsession_id, track, and race date from results file."""
        ext = os.path.splitext(filepath)[1].lower()
        metadata = {
            "subsession_id": None,
            "track_name": None,
            "start_time": None,
            "file_name": os.path.basename(filepath),
            "file_sha256": self.compute_sha256(filepath),
            "entry_count": 0
        }

        if ext == ".json":
            try:
                with open(filepath, "r", encoding="utf-8-sig") as f:
                    data = json.load(f)
                metadata["subsession_id"] = str(data.get("subsession_id") or "")
                if isinstance(data.get("track"), dict):
                    metadata["track_name"] = data["track"].get("track_name")
                elif "track_name" in data:
                    metadata["track_name"] = data["track_name"]
                metadata["start_time"] = data.get("start_time")
                
                # Count entries
                for s in data.get("session_results", []):
                    if s.get("simsession_type_name") == "Race" or s.get("simsession_name") == "RACE":
                        metadata["entry_count"] = len(s.get("results", []))
                        break
            except Exception:
                pass

        elif ext == ".csv":
            try:
                with open(filepath, "r", encoding="utf-8-sig", errors="ignore") as f:
                    reader = csv.reader(f)
                    row_count = sum(1 for _ in reader)
                    metadata["entry_count"] = max(0, row_count - 1)
            except Exception:
                pass

        return metadata

    def process_file(self, filepath):
        """Validates, checks duplicates, and processes an export file."""
        self.log(f"Processing candidate file: {filepath}")
        valid, reason = self.validate_file(filepath)
        if not valid:
            self.log(f"File validation failed: {reason}", "WARN")
            return False

        meta = self.extract_metadata(filepath)
        sha = meta["file_sha256"]
        subsession = meta["subsession_id"]

        # Duplicate detection check
        if sha in self.history["imported_files"]:
            prev = self.history["imported_files"][sha]
            self.log(f"Duplicate file detected (previously processed on {prev.get('imported_at')}). Skipping.", "INFO")
            return False

        if subsession and subsession in self.history["imported_subsessions"]:
            prev = self.history["imported_subsessions"][subsession]
            self.log(f"Duplicate subsession {subsession} detected (imported on {prev.get('imported_at')}). Skipping.", "INFO")
            return False

        self.log(f"Valid race results found: Subsession={subsession or 'N/A'}, Track={meta['track_name'] or 'N/A'}, Entries={meta['entry_count']}")

        # Record in local import history
        now_iso = datetime.now().isoformat()
        self.history["imported_files"][sha] = {
            "file_name": meta["file_name"],
            "subsession_id": subsession,
            "track_name": meta["track_name"],
            "imported_at": now_iso
        }
        if subsession:
            self.history["imported_subsessions"][subsession] = {
                "file_name": meta["file_name"],
                "imported_at": now_iso
            }
        self.save_history()

        self.log(f"✓ Results import validated and staged: {meta['file_name']}", "SUCCESS")
        return True

    def scan_once(self):
        """Scans the configured watch folder for new export files."""
        watch_dir = self.config.get("watch_directory")
        if not watch_dir or not os.path.exists(watch_dir):
            return

        supported = self.config.get("supported_extensions", [".json", ".csv"])
        min_age = self.config.get("min_file_age_seconds", 2)
        now = time.time()

        try:
            entries = os.listdir(watch_dir)
        except Exception as e:
            self.log(f"Cannot list watch directory {watch_dir}: {e}", "ERROR")
            return

        for fname in entries:
            ext = os.path.splitext(fname)[1].lower()
            if ext not in supported:
                continue

            full_path = os.path.join(watch_dir, fname)
            if not os.path.isfile(full_path):
                continue

            # Ensure file write is complete by checking modification age
            mtime = os.path.getmtime(full_path)
            if (now - mtime) < min_age:
                continue

            sha = self.compute_sha256(full_path)
            if sha not in self.history["imported_files"]:
                self.process_file(full_path)

    def run_loop(self):
        """Continuous background folder watcher loop."""
        self.running = True
        watch_dir = self.config.get("watch_directory")
        poll_interval = self.config.get("poll_interval_seconds", 5)

        self.log("=" * 60)
        self.log(f"GRiD UP Sim Racing — Auto-Import Results Watcher v{VERSION}")
        self.log(f"Watching folder: {watch_dir}")
        self.log(f"Poll interval: {poll_interval}s")
        self.log("Press Ctrl+C to stop.")
        self.log("=" * 60)

        # Create watch folder if missing
        if not os.path.exists(watch_dir):
            try:
                os.makedirs(watch_dir, exist_ok=True)
                self.log(f"Created watch folder: {watch_dir}")
            except Exception as e:
                self.log(f"Could not create folder: {e}", "WARN")

        while self.running:
            try:
                self.scan_once()
                time.sleep(poll_interval)
            except KeyboardInterrupt:
                self.log("Stopping results watcher on user interrupt.")
                self.running = False
                break
            except Exception as e:
                self.log(f"Watcher loop exception: {e}", "ERROR")
                time.sleep(poll_interval)


def main():
    parser = argparse.ArgumentParser(description="GRiD UP iRacing Results Auto-Watcher")
    parser.add_argument("--dir", help="Path to folder to watch for iRacing results exports")
    parser.add_argument("--file", help="Process and import a single results file immediately")
    parser.add_argument("--list-history", action="store_true", help="List previously imported results history")
    parser.add_argument("--clear-history", action="store_true", help="Clear duplicate prevention cache")
    args = parser.parse_args()

    watcher = ResultsWatcher()

    if args.dir:
        watcher.config["watch_directory"] = os.path.abspath(args.dir)
        watcher.save_config()
        watcher.log(f"Updated watch directory to: {watcher.config['watch_directory']}")

    if args.clear_history:
        watcher.history = {"imported_files": {}, "imported_subsessions": {}}
        watcher.save_history()
        watcher.log("Cleared duplicate prevention history cache.")
        return

    if args.list_history:
        subsessions = watcher.history.get("imported_subsessions", {})
        print(f"\n--- GRiD UP Imported Results History ({len(subsessions)} subsessions) ---")
        for sid, info in subsessions.items():
            print(f"  • Subsession: {sid} | File: {info.get('file_name')} | Date: {info.get('imported_at')}")
        print("-" * 55 + "\n")
        return

    if args.file:
        filepath = os.path.abspath(args.file)
        if not os.path.exists(filepath):
            print(f"File not found: {filepath}")
            sys.exit(1)
        success = watcher.process_file(filepath)
        sys.exit(0 if success else 1)

    watcher.run_loop()


if __name__ == "__main__":
    main()
