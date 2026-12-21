# --- Grid Up Telemetry Bridge Logic ---
import sys
import json
import time
import os
import random
import socket
import threading
import hashlib
import base64
import re
import secrets
import uuid
import zipfile
import subprocess
import logging
from logging.handlers import RotatingFileHandler
import ctypes
import ctypes.wintypes
import irsdk
import math
import webbrowser
import firebase_admin
from firebase_admin import credentials, db, firestore
import urllib.request
import urllib.error
import urllib.parse
import ipaddress
from http.server import HTTPServer, ThreadingHTTPServer, BaseHTTPRequestHandler

try:
    import pystray
    from PIL import Image, ImageDraw
    HAS_TRAY = True
except ImportError:
    HAS_TRAY = False

# Resolve base directory dynamically
if getattr(sys, 'frozen', False):
    BASE_DIR = os.path.dirname(sys.executable)
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))

APP_DATA_DIR = os.path.join(os.environ.get('LOCALAPPDATA') or os.path.expanduser('~'), 'GRiD UP')
CONFIG_FILE = os.path.join(APP_DATA_DIR, "config.json")
LEGACY_CONFIG_FILE = os.path.join(BASE_DIR, "config.json")
PENDING_UPLOADS_FILE = os.path.join(APP_DATA_DIR, "pending_uploads.json")
UPLOADED_SESSIONS_FILE = os.path.join(APP_DATA_DIR, "uploaded_sessions.json")
RACE_LOGS_DIR = os.path.join(APP_DATA_DIR, "race_logs")
LEGACY_RACE_LOGS_DIR = os.path.join(BASE_DIR, "race_logs")
PAIRING_PIN_TTL_SECONDS = 120
PAIRING_MAX_FAILURES = 3
PAIRING_COOLDOWN_SECONDS = 60
SENSITIVE_CONFIG_KEYS = ("firebaseRefreshToken", "firebaseIdToken", "dashToken")


class _DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", ctypes.wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_ubyte)),
    ]


def dpapi_encrypt(plaintext):
    """Encrypts sensitive text using Windows DPAPI (CurrentUser scope). Returns 'dpapi:<b64>'."""
    if not plaintext:
        return ""
    raw = str(plaintext).encode("utf-8")
    if os.name != "nt":
        raise RuntimeError("Windows DPAPI encryption is only available on Windows")
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    in_blob = _DATA_BLOB(len(raw), (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw))
    out_blob = _DATA_BLOB()
    if not crypt32.CryptProtectData(ctypes.byref(in_blob), "GRiD_UP_Token", None, None, None, 0x01, ctypes.byref(out_blob)):
        raise OSError("CryptProtectData failed")
    try:
        encrypted = ctypes.string_at(out_blob.pbData, out_blob.cbData)
        return "dpapi:" + base64.b64encode(encrypted).decode("ascii")
    finally:
        kernel32.LocalFree(out_blob.pbData)


def dpapi_decrypt(stored_value):
    """Decrypts 'dpapi:<b64>' using Windows DPAPI. Passes through legacy plaintext for migration."""
    if not stored_value:
        return ""
    val = str(stored_value)
    if not val.startswith("dpapi:"):
        return val
    if os.name != "nt":
        raise RuntimeError("Windows DPAPI decryption is only available on Windows")
    raw = base64.b64decode(val[6:].encode("ascii"))
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    in_blob = _DATA_BLOB(len(raw), (ctypes.c_ubyte * len(raw)).from_buffer_copy(raw))
    out_blob = _DATA_BLOB()
    if not crypt32.CryptUnprotectData(ctypes.byref(in_blob), None, None, None, None, 0x01, ctypes.byref(out_blob)):
        raise OSError("CryptUnprotectData failed")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData).decode("utf-8")
    finally:
        kernel32.LocalFree(out_blob.pbData)
BRIDGE_VERSION = "2.4.6"
PROD_PROJECT_ID = "grid-up"
PROD_RTDB_URL = "https://grid-up-racedash-default-rtdb.europe-west1.firebasedatabase.app"
SUPABASE_URL = "https://mwkpstkxljrezoyqqyjs.supabase.co"
SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im13a3BzdGt4bGpyZXpveXFxeWpzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1MDg5NTAsImV4cCI6MjExMzA4NDk1MH0.g2TzL_SqIDZfshtt8DwnWMLQ5aomCT9xhVNa33pcMa8"
PROD_STORAGE_BUCKETS = ("grid-up.firebasestorage.app", "grid-up.appspot.com")
PROD_RTDB_HOSTS = {
    "grid-up-racedash-default-rtdb.europe-west1.firebasedatabase.app",
    "grid-up-racedash-default-rtdb.firebaseio.com",
    "grid-up-default-rtdb.firebaseio.com",
    "grid-up.firebaseio.com",
    "grid-up-racedash.firebaseio.com",
}
_PROJECT_ID_RE = re.compile(r"^[a-z][a-z0-9-]{4,28}[a-z0-9]$")
_RTDB_HOST_RE = re.compile(r"^([a-z0-9-]+)\.(?:[a-z0-9-]+\.firebasedatabase\.app|firebaseio\.com)$")
_BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$")

try:
    import build_environment as _build_environment
except Exception as _be_err:
    _build_environment = None
    _BUILD_ENV_IMPORT_ERR = _be_err
else:
    _BUILD_ENV_IMPORT_ERR = None


def get_build_mode():
    """Returns the immutable build-time mode ('production' or 'staging'); fails closed if missing/invalid."""
    if _build_environment is None:
        raise RuntimeError(f"Missing build_environment.py build identity ({_BUILD_ENV_IMPORT_ERR}).")
    mode = str(getattr(_build_environment, "BUILD_MODE", "")).strip().lower()
    if mode not in ("production", "staging"):
        raise RuntimeError(f"Invalid build_environment.BUILD_MODE: {mode!r} (expected 'production' or 'staging').")
    return mode


def is_staging_runtime():
    """Returns True only when compiled/configured with immutable BUILD_MODE == 'staging'."""
    return get_build_mode() == "staging"


def _is_production_rtdb_host(host, project_id=""):
    host_l = (host or "").lower()
    if host_l in PROD_RTDB_HOSTS:
        return True
    if host_l.startswith("grid-up-default-rtdb.") or host_l.startswith("grid-up-racedash"):
        return True
    if project_id.lower() == PROD_PROJECT_ID:
        return True
    return False


def resolve_firebase_environment(staging_mode=None, base_dir=None, environ=None):
    """Resolves Firebase endpoints with fail-closed staging isolation (never falls back to production)."""
    env_map = environ if environ is not None else os.environ
    bdir = base_dir if base_dir is not None else BASE_DIR
    staging = is_staging_runtime() if staging_mode is None else bool(staging_mode)

    if not staging:
        return {
            "mode": "production",
            "project_id": PROD_PROJECT_ID,
            "rtdb_url": PROD_RTDB_URL,
            "storage_buckets": PROD_STORAGE_BUCKETS,
            "app_data_dir_name": "GRiD UP",
            "local_only": False,
        }

    cfg_path = os.path.join(bdir, "staging_config.json")
    file_cfg = {}
    if os.path.exists(cfg_path):
        with open(cfg_path, "r", encoding="utf-8") as f:
            loaded = json.load(f)
        if not isinstance(loaded, dict):
            raise RuntimeError("Invalid staging_config.json: top-level JSON value must be an object.")
        file_cfg = loaded

    raw_local_only = file_cfg.get("localOnly", False)
    if not isinstance(raw_local_only, bool):
        raise RuntimeError("Invalid staging_config.json: 'localOnly' must be a boolean.")
    local_only = bool(raw_local_only)

    project_id = str(env_map.get("GRIDUP_STAGING_PROJECT_ID") or file_cfg.get("projectId") or "").strip()
    rtdb_url = str(env_map.get("GRIDUP_STAGING_RTDB_URL") or file_cfg.get("rtdbUrl") or "").strip().rstrip("/")
    bucket = str(env_map.get("GRIDUP_STAGING_STORAGE_BUCKET") or file_cfg.get("storageBucket") or "").strip().lower()

    if local_only and not project_id and not rtdb_url:
        project_id = "grid-up-staging-local"
        rtdb_url = "https://grid-up-staging-local.firebaseio.com"

    if not project_id or not rtdb_url:
        raise RuntimeError(
            "Staging/TEST build requires explicit staging_config.json or "
            "GRIDUP_STAGING_PROJECT_ID + GRIDUP_STAGING_RTDB_URL (production fallback is disabled)."
        )

    if not _PROJECT_ID_RE.fullmatch(project_id) or project_id.lower() == PROD_PROJECT_ID:
        raise RuntimeError("Invalid or forbidden staging projectId.")

    parsed_rtdb = urllib.parse.urlparse(rtdb_url)
    if (
        parsed_rtdb.scheme != "https"
        or not parsed_rtdb.netloc
        or parsed_rtdb.username is not None
        or parsed_rtdb.password is not None
        or parsed_rtdb.port is not None
        or parsed_rtdb.query
        or parsed_rtdb.fragment
        or parsed_rtdb.path not in ("", "/")
    ):
        raise RuntimeError("Invalid staging RTDB URL: must be a clean https:// Firebase RTDB URL without credentials, query, fragment, or path.")

    rtdb_host = (parsed_rtdb.hostname or "").lower()
    host_match = _RTDB_HOST_RE.fullmatch(rtdb_host)
    if not host_match:
        raise RuntimeError("Invalid staging RTDB hostname: must be a *.firebasedatabase.app or *.firebaseio.com host.")

    if _is_production_rtdb_host(rtdb_host, project_id):
        raise RuntimeError("SECURITY VIOLATION: Staging/TEST build cannot target production Firebase endpoints.")

    db_instance = host_match.group(1)
    if db_instance != project_id and not db_instance.startswith(f"{project_id}-"):
        raise RuntimeError("Staging RTDB hostname does not match the configured staging projectId.")

    if bucket:
        if (
            not _BUCKET_RE.fullmatch(bucket)
            or bucket in PROD_STORAGE_BUCKETS
            or bucket not in (f"{project_id}.firebasestorage.app", f"{project_id}.appspot.com")
        ):
            raise RuntimeError("Invalid or mismatched staging storageBucket for the configured staging projectId.")
        buckets = (bucket,)
    else:
        buckets = (f"{project_id}.firebasestorage.app", f"{project_id}.appspot.com")

    return {
        "mode": "staging",
        "project_id": project_id,
        "rtdb_url": f"https://{rtdb_host}",
        "storage_buckets": buckets,
        "app_data_dir_name": "GRiD UP Staging",
        "local_only": local_only,
    }

# Optional shared secret for the local dashboard gateway. Never hardcode it: set the DASH_TOKEN
# environment variable (same value on the gateway) or "dashToken" in config.json.
def get_local_dash_token(config=None):
    return os.environ.get("DASH_TOKEN") or (config or {}).get("dashToken", "")


FLAG_CAUTION = 0x4000
FLAG_CAUTION_WAVING = 0x8000


def resolve_fuel_capacity(driver_info, target_car_str='', car_setup_snap=None, is_spectating=False):
    """Resolve tank capacity (L) from iRacing DriverInfo first, then setup, then car-class fallback."""
    if isinstance(driver_info, dict) and not is_spectating:
        raw_max = driver_info.get('DriverCarFuelMaxLtr')
        try:
            if raw_max is not None and float(raw_max) > 10.0:
                return float(raw_max)
        except (TypeError, ValueError):
            pass

    if isinstance(car_setup_snap, dict) and 'fuel_capacity' in car_setup_snap and not is_spectating:
        try:
            c_val = float(car_setup_snap['fuel_capacity'])
            if c_val > 10.0:
                return c_val
        except (TypeError, ValueError):
            pass

    car_l = (target_car_str or '').lower()
    if 'p217' in car_l or 'lmp2' in car_l or 'dallara' in car_l:
        return 75.0
    if 'gtp' in car_l or 'lmdh' in car_l or '963' in car_l or 'v-series' in car_l or 'acura' in car_l:
        return 110.0
    if 'gt3' in car_l or 'imsa23' in car_l:
        return 115.0
    if 'gt4' in car_l:
        return 105.0
    if 'cup' in car_l:
        return 110.0
    return 100.0


def update_driver_fuel_tracker(
    tracker,
    *,
    target_lap,
    target_fuel,
    target_last_lap,
    fuel_capacity,
    default_burn,
    fuel_is_estimated,
    fuel_data_valid,
    is_on_pit_road,
    session_flags=0,
    now_ts=None,
    log_fn=None,
    car_num='-',
    driver_name='Driver',
):
    """Update a driver's fuel tracker state across ticks, pit stops, FCY cautions, and lap transitions."""
    if now_ts is None:
        now_ts = time.time()

    if fuel_is_estimated and tracker.get('estimated_fuel', 0) <= 0:
        tracker['estimated_fuel'] = target_fuel

    caution_active = bool((session_flags or 0) & (FLAG_CAUTION | FLAG_CAUTION_WAVING))
    if is_on_pit_road:
        tracker['lap_had_pit'] = True
    if caution_active:
        tracker['lap_had_caution'] = True

    was_on_pit = tracker.get('is_on_pit_road', False)
    tracker['is_on_pit_road'] = bool(is_on_pit_road)
    if was_on_pit and not is_on_pit_road:
        tracker['stint_start_lap'] = target_lap
        if fuel_is_estimated:
            tracker['estimated_fuel'] = fuel_capacity
            tracker['last_fuel'] = fuel_capacity
            target_fuel = fuel_capacity
            if log_fn:
                log_fn(f"[STINT] Pit exit detected for #{car_num} {driver_name}. Estimated fuel reset to full tank ({fuel_capacity}L) on Lap {target_lap}.")
        else:
            if log_fn:
                if fuel_data_valid and target_fuel is not None:
                    log_fn(f"[STINT] Pit exit detected for #{car_num} {driver_name} on Lap {target_lap} (live FuelLevel={target_fuel:.2f}L).")
                else:
                    log_fn(f"[STINT] Pit exit detected for #{car_num} {driver_name} on Lap {target_lap} (live FuelLevel=N/A).")

    lap_delta = target_lap - tracker['last_lap']
    if lap_delta > 0 and tracker['last_lap'] > 0:
        prev_fuel_val = tracker['last_fuel']
        is_clean_lap = (
            lap_delta == 1
            and not tracker.get('lap_had_pit', False)
            and not tracker.get('lap_had_caution', False)
            and not is_on_pit_road
        )

        if fuel_is_estimated:
            lap_burn = tracker['lap_consumptions'][-1] if tracker['lap_consumptions'] else default_burn
            tracker['estimated_fuel'] = round(max(2.0, tracker.get('estimated_fuel', fuel_capacity) - lap_burn), 2)
            target_fuel = tracker['estimated_fuel']
            tracker['last_fuel'] = target_fuel
            if is_clean_lap:
                tracker['lap_consumptions'].append(lap_burn)
                if target_last_lap > 15.0:
                    tracker['lap_times'].append(round(target_last_lap, 3))
                if len(tracker['lap_consumptions']) > 30:
                    tracker['lap_consumptions'].pop(0)
                if len(tracker['lap_times']) > 30:
                    tracker['lap_times'].pop(0)
        elif fuel_data_valid and target_fuel is not None and prev_fuel_val > 0 and target_fuel > 0:
            if target_fuel > prev_fuel_val + 1.2:
                tracker['refuel_events'].append({
                    'lap': target_lap,
                    'added': round(target_fuel - prev_fuel_val, 2),
                    'ts': now_ts
                })
                if log_fn:
                    log_fn(f"[FUEL] Refuel detected for #{car_num} {driver_name} on Lap {target_lap}: +{round(target_fuel - prev_fuel_val, 2)}L")
            elif is_clean_lap:
                consumed = prev_fuel_val - target_fuel
                if 0.3 <= consumed <= 15.0:
                    recent = tracker['lap_consumptions'][-5:]
                    is_outlier = False
                    if len(tracker['lap_consumptions']) >= 3 and recent:
                        ref_avg = sum(recent) / len(recent)
                        if consumed < ref_avg * 0.5 or consumed > ref_avg * 1.6:
                            is_outlier = True
                    if not is_outlier:
                        tracker['lap_consumptions'].append(round(consumed, 3))
                        if target_last_lap > 15.0:
                            tracker['lap_times'].append(round(target_last_lap, 3))
                        if len(tracker['lap_consumptions']) > 30:
                            tracker['lap_consumptions'].pop(0)
                        if len(tracker['lap_times']) > 30:
                            tracker['lap_times'].pop(0)

        tracker['completed_lap_num'] = target_lap
        tracker['completed_lap_had_pit'] = bool(tracker.get('lap_had_pit', False) or is_on_pit_road)
        tracker['completed_lap_had_caution'] = bool(tracker.get('lap_had_caution', False) or caution_active)
        if not fuel_is_estimated:
            tracker['last_fuel'] = target_fuel if (fuel_data_valid and target_fuel is not None) else 0.0
        tracker['last_lap'] = target_lap
        tracker['last_lap_time'] = target_last_lap
        tracker['last_update_ts'] = now_ts
        tracker['lap_had_pit'] = bool(is_on_pit_road)
        tracker['lap_had_caution'] = caution_active
    elif tracker['last_lap'] <= 0:
        tracker['last_lap'] = target_lap
        if fuel_data_valid and target_fuel is not None and target_fuel > 0:
            tracker['last_fuel'] = target_fuel

    return target_fuel


class TelemetryBridge:
    def __init__(self, status_callback=None):
        self.status_callback = status_callback
        self.ir = irsdk.IRSDK()
        self.running = False
        self.fb_env = resolve_firebase_environment()
        self.is_staging_build = (self.fb_env["mode"] == "staging")
        self.is_local_only = bool(self.is_staging_build and self.fb_env.get("local_only", False))
        self.firebase_project_id = self.fb_env["project_id"]
        self.rtdb_base_url = self.fb_env["rtdb_url"]
        self.storage_buckets = self.fb_env["storage_buckets"]
        if self.is_staging_build:
            global APP_DATA_DIR, CONFIG_FILE, PENDING_UPLOADS_FILE, UPLOADED_SESSIONS_FILE, RACE_LOGS_DIR
            APP_DATA_DIR = os.path.join(os.environ.get('LOCALAPPDATA') or os.path.expanduser('~'), self.fb_env["app_data_dir_name"])
            CONFIG_FILE = os.path.join(APP_DATA_DIR, "config.json")
            PENDING_UPLOADS_FILE = os.path.join(APP_DATA_DIR, "pending_uploads.json")
            UPLOADED_SESSIONS_FILE = os.path.join(APP_DATA_DIR, "uploaded_sessions.json")
            RACE_LOGS_DIR = os.path.join(APP_DATA_DIR, "race_logs")
            if self.is_local_only:
                self.log(f"[Env] Running in LOCAL-ONLY (Offline) STAGING mode | Project: {self.firebase_project_id} | Cloud network disabled")
            else:
                self.log(f"[Env] Running in STAGING mode | Project: {self.firebase_project_id}")

        self.clients = set()
        self.clients_lock = threading.Lock()
        
        # Local dashboard streaming states
        self.local_batch_queue = []
        self.local_counter = 0
        
        # Load saved config
        self.config = {
            "teamId": "solo",
            "driverName": "GRiD UP Driver",
            "streamKey": "",
            "driverUid": "",
            "machineId": self.get_machine_id()
        }
        self._pairing_lock = threading.Lock()
        self._approval_lock = threading.Lock()
        self._queue_lock = threading.RLock()
        self._log_lock = threading.Lock()
        self._file_logger = None
        self._file_logger_dir = None
        self._approval_in_progress = False
        self.pairing_nonce = secrets.token_urlsafe(24)
        self.pairing_pin = f"{secrets.randbelow(1000000):06d}"
        self.pairing_pin_expiry = time.time() + PAIRING_PIN_TTL_SECONDS
        self.pairing_failed_attempts = 0
        self.pairing_cooldown_until = 0.0
        self.pairing_last_ui_notify_ts = 0.0
        self.pairing_nonce_req_window_start = 0.0
        self.pairing_nonce_req_count = 0
        self.auth_state = "LOCAL_ONLY" if self.is_local_only else "OK"
        self.auth_error_msg = ""
        self._loop_tick_count = 0
        self._last_stream_write_path = "None"
        self._last_stream_write_status = "Not attempted"
        self.pending_race_logs = {}
        self.uploaded_sessions = set()
        self.load_config()
        self._load_uploaded_sessions()
        self._load_pending_uploads()
        
        self.has_firebase = False
        self.init_firebase()
        self.sync_driver_name_from_db()
        self.sync_teams_from_db()
        
        # Session and recording state
        self.last_session_id = -1
        self._active_session_key = None
        self._offline_session_id = None
        self._in_pits_state = False
        self.last_processed_lap = -1
        self.is_on_track = False
        self.stint_lap_count = 0
        self.stint_start_time = 0.0
        self.accum_throttle = []
        self.accum_brake = []
        self.accum_lock = threading.Lock()
        self._trace_sample_buf = []
        self._trace_sample_counter = 0
        self._stream_queue_lock = threading.Lock()
        self._pending_stream_payload = None
        self._stream_event = threading.Event()
        self._stream_worker_started = False
        self._broadcast_conn = None
        self._broadcast_conn_host = None
        
        # High detail lap analysis variables
        self.current_lap_points = []
        self.last_lap_point_time = 0.0
        
        # Race reports states
        self.db_fs = None
        self.race_log = None
        self.active_driver_name = ""
        self.stint_start_lap = -1
        self.stint_start_fuel = -1.0
        self.stint_start_time = -1.0
        self.current_stint_laps = []

        # Fuel Engineer & Spotter Tracking States
        self.driver_fuel_trackers = {}
        self.current_telemetry_state = "DISCONNECTED"

    def get_machine_id(self):
        try:
            import winreg
            registry = winreg.ConnectRegistry(None, winreg.HKEY_LOCAL_MACHINE)
            key = winreg.OpenKey(registry, r"SOFTWARE\Microsoft\Cryptography")
            value, regtype = winreg.QueryValueEx(key, "MachineGuid")
            return str(value).strip('{}').upper()
        except:
            return "standalone-bg-id"

    def load_config(self):
        if getattr(self, "is_staging_build", False):
            src_path = CONFIG_FILE if os.path.exists(CONFIG_FILE) else None
        else:
            src_path = CONFIG_FILE if os.path.exists(CONFIG_FILE) else (LEGACY_CONFIG_FILE if os.path.exists(LEGACY_CONFIG_FILE) else None)
        if not src_path:
            return
        migrating_legacy = (src_path == LEGACY_CONFIG_FILE)
        needs_resave = migrating_legacy
        try:
            with open(src_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                for k, v in data.items():
                    if k in SENSITIVE_CONFIG_KEYS and isinstance(v, str) and v:
                        if v.startswith("dpapi:"):
                            try:
                                self.config[k] = dpapi_decrypt(v)
                            except Exception:
                                self.config[k] = ""
                                self.log(f"[Security] Could not decrypt {k}; re-pairing may be required.")
                        else:
                            self.config[k] = v
                            needs_resave = True
                    else:
                        self.config[k] = v
            if needs_resave:
                self.save_config()
                if migrating_legacy:
                    try:
                        scrubbed = {k: v for k, v in data.items() if k not in SENSITIVE_CONFIG_KEYS}
                        with open(LEGACY_CONFIG_FILE, "w", encoding="utf-8") as lf:
                            json.dump(scrubbed, lf, indent=4)
                        self.log(f"[Config] Migrated configuration to {CONFIG_FILE} and scrubbed legacy tokens.")
                    except Exception:
                        pass
        except Exception as e:
            self.log(f"Failed to load config: {e}")

    @staticmethod
    def _atomic_write_json(target_path, data, indent=2):
        parent = os.path.dirname(target_path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp_path = f"{target_path}.tmp.{os.getpid()}.{threading.get_ident()}"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=indent)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, target_path)

    def save_config(self):
        try:
            to_write = dict(self.config)
            for k in SENSITIVE_CONFIG_KEYS:
                val = to_write.get(k)
                if val and isinstance(val, str) and not val.startswith("dpapi:"):
                    if os.name == "nt":
                        to_write[k] = dpapi_encrypt(val)
            self._atomic_write_json(CONFIG_FILE, to_write, indent=4)
        except Exception as e:
            self.log(f"Failed to save config: {e}")

    def _get_queue_lock(self):
        lock = getattr(self, "_queue_lock", None)
        if lock is None:
            lock = threading.RLock()
            self._queue_lock = lock
        return lock

    def _load_uploaded_sessions(self):
        with self._get_queue_lock():
            if os.path.exists(UPLOADED_SESSIONS_FILE):
                try:
                    with open(UPLOADED_SESSIONS_FILE, "r", encoding="utf-8") as f:
                        data = json.load(f)
                        if isinstance(data, list):
                            self.uploaded_sessions = set(str(x) for x in data)
                except Exception:
                    self.uploaded_sessions = set()

    def _save_uploaded_sessions(self):
        with self._get_queue_lock():
            snapshot = sorted(self.uploaded_sessions)
        try:
            self._atomic_write_json(UPLOADED_SESSIONS_FILE, snapshot, indent=2)
        except Exception:
            pass

    def migrate_legacy_race_logs(self):
        """Migrates legacy BASE_DIR/race_logs/session_*.json into RACE_LOGS_DIR without overwriting."""
        if getattr(self, "is_staging_build", False):
            return 0
        try:
            os.makedirs(RACE_LOGS_DIR, exist_ok=True)
        except Exception as e:
            self.log(f"[Sync] Could not create race_logs directory: {type(e).__name__}")
            return 0
        if not os.path.isdir(LEGACY_RACE_LOGS_DIR) or os.path.abspath(LEGACY_RACE_LOGS_DIR) == os.path.abspath(RACE_LOGS_DIR):
            return 0
        migrated = 0
        queue_updated = False
        try:
            entries = sorted(os.listdir(LEGACY_RACE_LOGS_DIR))
        except Exception:
            return 0
        for fname in entries:
            if not (fname.startswith("session_") and fname.endswith(".json")):
                continue
            src = os.path.join(LEGACY_RACE_LOGS_DIR, fname)
            dst = os.path.join(RACE_LOGS_DIR, fname)
            if os.path.exists(dst):
                continue
            try:
                with open(src, "r", encoding="utf-8") as rf:
                    data = json.load(rf)
                self._atomic_write_json(dst, data, indent=4)
                migrated += 1
                for q_entry in self.pending_race_logs.values():
                    if isinstance(q_entry, dict) and os.path.abspath(str(q_entry.get("file", ""))) == os.path.abspath(src):
                        q_entry["file"] = dst
                        queue_updated = True
            except Exception as e:
                self.log(f"[Sync] Preserving unreadable legacy session file {fname} ({type(e).__name__}).")
        if queue_updated:
            self._save_pending_uploads()
        if migrated > 0:
            self.log(f"[Sync] Migrated {migrated} legacy race log(s) to {RACE_LOGS_DIR}.")
        return migrated

    def recover_pending_race_logs_from_disk(self):
        """Unconditionally scans RACE_LOGS_DIR (and legacy dir in production only) for unuploaded sessions."""
        dirs_to_scan = [RACE_LOGS_DIR]
        if (
            not getattr(self, "is_staging_build", False)
            and os.path.isdir(LEGACY_RACE_LOGS_DIR)
            and os.path.abspath(LEGACY_RACE_LOGS_DIR) != os.path.abspath(RACE_LOGS_DIR)
        ):
            dirs_to_scan.append(LEGACY_RACE_LOGS_DIR)
        recovered = 0
        for scan_dir in dirs_to_scan:
            if not os.path.isdir(scan_dir):
                continue
            try:
                fnames = sorted(os.listdir(scan_dir))
            except Exception:
                continue
            for fname in fnames:
                if not (fname.startswith("session_") and fname.endswith(".json")):
                    continue
                fpath = os.path.join(scan_dir, fname)
                try:
                    with open(fpath, "r", encoding="utf-8") as rf:
                        doc = json.load(rf)
                    if not isinstance(doc, dict):
                        continue
                    sinfo = doc.get("session_info")
                    laps = doc.get("laps")
                    if not isinstance(sinfo, dict) or not isinstance(laps, list) or len(laps) == 0:
                        continue
                    sid = str(sinfo.get("sid", "")).strip()
                    if not sid or sid == "-1":
                        continue
                    if sid in self.uploaded_sessions or sid in self.pending_race_logs:
                        continue
                    with self._get_queue_lock():
                        if sid in self.uploaded_sessions or sid in self.pending_race_logs:
                            continue
                        self.pending_race_logs[sid] = {
                            "file": fpath,
                            "attempts": 0,
                            "status": "pending",
                            "last_status": 0,
                            "next_retry_ts": 0,
                        }
                        recovered += 1
                except Exception as e:
                    self.log(f"[Sync] Preserving unreadable local session file {fname} ({type(e).__name__}).")
        if recovered > 0:
            self._save_pending_uploads()
            self.log(f"[Sync] Recovered {recovered} unuploaded race session(s) from disk.")
        return recovered

    def _load_pending_uploads(self):
        with self._get_queue_lock():
            if os.path.exists(PENDING_UPLOADS_FILE):
                try:
                    with open(PENDING_UPLOADS_FILE, "r", encoding="utf-8") as f:
                        data = json.load(f)
                        if isinstance(data, dict):
                            self.pending_race_logs = data
                except Exception as e:
                    self.log(f"[Sync] Pending uploads file corrupted ({type(e).__name__}); preserving backup and scanning local race_logs.")
                    try:
                        os.replace(PENDING_UPLOADS_FILE, PENDING_UPLOADS_FILE + ".corrupt")
                    except Exception:
                        pass
                    self.pending_race_logs = {}
        self.migrate_legacy_race_logs()
        self.recover_pending_race_logs_from_disk()

    def _save_pending_uploads(self):
        with self._get_queue_lock():
            snapshot = json.loads(json.dumps(self.pending_race_logs))
        try:
            self._atomic_write_json(PENDING_UPLOADS_FILE, snapshot, indent=2)
        except Exception:
            pass

    def _cloud_network_allowed(self):
        return not bool(getattr(self, "is_local_only", False))

    def retry_pending_uploads(self, include_action_required=True, include_partial=False):
        if not self._cloud_network_allowed():
            self.log("[Sync] Local-Only mode active: pending uploads retained locally without cloud retry.")
            return 0
        """Resets backoff (and optionally requires_action/partial entries) so pending uploads retry immediately."""
        changed = False
        with self._get_queue_lock():
            for sid, entry in self.pending_race_logs.items():
                if not isinstance(entry, dict):
                    continue
                st = entry.get("status")
                if st in ("permanent_error", "requires_action") and include_action_required:
                    entry["status"] = "pending"
                    entry["attempts"] = 0
                    entry["next_retry_ts"] = 0
                    changed = True
                elif st == "partial" and include_partial:
                    entry["status"] = "pending"
                    entry["attempts"] = 0
                    entry["next_retry_ts"] = 0
                    changed = True
                elif st == "pending":
                    entry["next_retry_ts"] = 0
                    changed = True
        if changed:
            self._save_pending_uploads()
            self.log("[Sync] Pending race logs queued for immediate retry.")

    def init_firebase(self):
        if not self._cloud_network_allowed():
            self.has_firebase = False
            self.db_fs = None
            return
        # Security: Never load bundled Firebase Admin serviceAccountKey.json from desktop executables.
        # Admin SDK is only initialized when explicitly supplied via environment variables (server/dev use).
        sa_json = os.environ.get('FIREBASE_SERVICE_ACCOUNT')
        key_path = os.environ.get('GOOGLE_APPLICATION_CREDENTIALS')
        target_rtdb_url = getattr(self, 'rtdb_base_url', None) or self.fb_env['rtdb_url']
        if sa_json:
            try:
                if not firebase_admin._apps:
                    cred = credentials.Certificate(json.loads(sa_json))
                    firebase_admin.initialize_app(cred, {
                        'databaseURL': target_rtdb_url
                    })
                self.db_fs = firestore.client()
                self.has_firebase = True
                self.log("Firebase initialized via FIREBASE_SERVICE_ACCOUNT env.")
                return
            except Exception as e:
                self.log(f"Firebase env init failed: {e}")

        if key_path and os.path.exists(key_path):
            try:
                if not firebase_admin._apps:
                    cred = credentials.Certificate(key_path)
                    firebase_admin.initialize_app(cred, {
                        'databaseURL': target_rtdb_url
                    })
                self.db_fs = firestore.client()
                self.has_firebase = True
                self.log("Firebase initialized successfully (including Cloud Firestore).")
            except Exception as e:
                self.log(f"Firebase failed: {e}")
                self.has_firebase = False
                self.db_fs = None
        else:
            self.log("Running in least-privilege local/REST client mode (no Admin SDK key loaded).")
            self.has_firebase = False
            
    def sync_driver_name_from_db(self):
        if not self.has_firebase:
            return
        try:
            self.log("Syncing driver profile from cloud registry...")
            db_ref = db.reference(f"driver_registry/{self.config['machineId']}/name")
            db_name = db_ref.get()
            
            if db_name:
                db_name = str(db_name).strip()
                if db_name and db_name != self.config["driverName"]:
                    self.config["driverName"] = db_name
                    self.save_config()
                    self.log(f"Driver profile loaded from Cloud: {db_name}")
                    # Notify GUI of config change
                    if self.status_callback:
                        self.status_callback("config", self.config)
            else:
                # Name not in database yet. If we have a local name configured, write it to cloud
                local_name = self.config.get("driverName", "").strip()
                if local_name and local_name != "GRiD UP Driver":
                    db_ref.set(local_name)
                    self.log(f"Driver profile registered to Cloud: {local_name}")
        except Exception as e:
            self.log(f"Failed to sync driver profile from cloud: {e}")

    def sync_teams_from_db(self):
        if not self.has_firebase:
            return
        try:
            self.log("Syncing teams list from cloud config...")
            teams_ref = db.reference("config/teams")
            teams_data = teams_ref.get()
            
            if teams_data and isinstance(teams_data, dict):
                # Format: { "Display Name": "team_id", ... } sorted by 'order' or key
                team_items = []
                for tid, tinfo in teams_data.items():
                    if isinstance(tinfo, dict):
                        # only include enabled teams
                        if tinfo.get("enabled", True):
                            team_items.append((
                                tinfo.get("order", 999),
                                tinfo.get("name", tid),
                                tinfo.get("id", tid)
                            ))
                    elif isinstance(tinfo, str):
                        team_items.append((999, tinfo, tid))
                
                team_items.sort(key=lambda x: x[0])
                fetched_teams_dict = {item[1]: item[2] for item in team_items}
                
                if fetched_teams_dict:
                    self.log(f"Loaded {len(fetched_teams_dict)} active teams from Cloud config.")
                    if self.status_callback:
                        self.status_callback("teams", fetched_teams_dict)
        except Exception as e:
            self.log(f"Failed to sync teams from cloud: {e}")

    def send_local_post(self, path, payload):
        def worker():
            try:
                url = f"http://localhost:3000{path}"
                data = json.dumps(payload).encode('utf-8')
                headers = {'Content-Type': 'application/json'}
                token = get_local_dash_token(self.config)
                if token:
                    headers['Authorization'] = f'Bearer {token}'
                req = urllib.request.Request(
                    url,
                    data=data,
                    headers=headers,
                    method='POST'
                )
                with urllib.request.urlopen(req, timeout=1.0) as response:
                    response.read()
            except Exception as e:
                pass # Silent local server down
        threading.Thread(target=worker, daemon=True).start()

    def log(self, message):
        log_msg = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] [Bridge] {message}"
        print(log_msg)
        log_lock = getattr(self, "_log_lock", None)
        if log_lock is None:
            log_lock = threading.Lock()
            self._log_lock = log_lock
        try:
            log_dir = APP_DATA_DIR if APP_DATA_DIR else BASE_DIR
            with log_lock:
                if getattr(self, "_file_logger", None) is None or getattr(self, "_file_logger_dir", None) != log_dir:
                    os.makedirs(log_dir, exist_ok=True)
                    log_file = os.path.join(log_dir, "telemetry_recorder.log")
                    if getattr(self, "_file_logger", None) is not None:
                        for h in list(self._file_logger.handlers):
                            try:
                                h.close()
                                self._file_logger.removeHandler(h)
                            except Exception:
                                pass
                    logger_name = f"gridup.bridge.{id(self)}"
                    logger = logging.getLogger(logger_name)
                    logger.setLevel(logging.INFO)
                    logger.propagate = False
                    for h in list(logger.handlers):
                        logger.removeHandler(h)
                    handler = RotatingFileHandler(
                        log_file,
                        maxBytes=5 * 1024 * 1024,
                        backupCount=3,
                        encoding="utf-8",
                    )
                    handler.setFormatter(logging.Formatter("%(message)s"))
                    logger.addHandler(handler)
                    self._file_logger = logger
                    self._file_logger_dir = log_dir
                self._file_logger.info(log_msg)
        except Exception:
            pass
        if self.status_callback:
            self.status_callback("log", message)

    def close_logger(self):
        """Flushes and closes the RotatingFileHandler safely under _log_lock."""
        log_lock = getattr(self, "_log_lock", None)
        if log_lock is None:
            return
        with log_lock:
            logger = getattr(self, "_file_logger", None)
            if logger is not None:
                for h in list(logger.handlers):
                    try:
                        h.flush()
                        h.close()
                    except Exception:
                        pass
                    try:
                        logger.removeHandler(h)
                    except Exception:
                        pass
                self._file_logger = None
                self._file_logger_dir = None

    def is_safe_websocket_origin(self, origin):
        if not origin:
            # Local non-browser client without Origin header (e.g. CLI, python script)
            return True
        if origin == "null":
            # Reject sandboxed iframes or opaque origin attempts
            return False
        try:
            parsed = urllib.parse.urlparse(origin)
            if parsed.scheme.lower() not in ("http", "https"):
                return False
            # Accessing parsed.port validates that the port (if present) is a valid integer, preventing parser confusion
            _ = parsed.port
            host = (parsed.hostname or "").lower()
            if not host:
                return False
            if host in ("localhost", "127.0.0.1"):
                return True
            if host in ("gridupracing.co.uk", "grid-up-racing.web.app", "grid-up-racing.firebaseapp.com", "gridup.online", "eubizare.github.io"):
                return True
            if host.endswith(".gridupracing.co.uk") or host.endswith(".gridup.online"):
                return True
            return False
        except Exception:
            return False

    # --- Cloud Auth & RTDB/Firestore REST Helpers ---
    def _handle_revoked_token(self, reason):
        self.auth_state = "REPAIR_REQUIRED"
        self.auth_error_msg = f"Cloud authentication expired or revoked ({reason}). Please click 'Pair Local Telemetry Bridge' in profile.html."
        self._firebase_id_token = None
        self._firebase_token_expiry = 0
        self.config['firebaseIdToken'] = ""
        self.config['firebaseRefreshToken'] = ""
        self.save_config()
        self.log(f"[Cloud Auth] {self.auth_error_msg}")
        if getattr(self, 'status_callback', None):
            try:
                self.status_callback("auth_error", self.auth_error_msg)
            except Exception:
                pass

    def _is_supabase_backend(self):
        return (
            self.config.get("backend") == "supabase"
            or bool(self.config.get("supabaseUrl"))
            or bool(self.config.get("supabaseRefreshToken"))
        )

    def _supabase_url(self):
        return str(self.config.get("supabaseUrl") or SUPABASE_URL).strip().rstrip("/")

    def _supabase_key(self):
        return str(self.config.get("supabaseAnonKey") or SUPABASE_ANON_KEY).strip()

    def _supabase_request(self, method, path, body_obj=None, extra_headers=None, timeout=3.0):
        tok = self.ensure_id_token()
        url = f"{self._supabase_url()}{path}"
        headers = {
            "apikey": self._supabase_key(),
            "Content-Type": "application/json",
        }
        if tok:
            headers["Authorization"] = f"Bearer {tok}"
        if extra_headers:
            headers.update(extra_headers)
        data_bytes = json.dumps(body_obj).encode("utf-8") if body_obj is not None else None
        req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                raw = res.read()
                return True, res.status, (json.loads(raw.decode("utf-8")) if raw else None)
        except urllib.error.HTTPError as he:
            if he.code == 401 and tok:
                new_tok = self.ensure_id_token(force_refresh=True)
                if new_tok and new_tok != tok:
                    headers["Authorization"] = f"Bearer {new_tok}"
                    req2 = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
                    try:
                        with urllib.request.urlopen(req2, timeout=timeout) as res2:
                            raw2 = res2.read()
                            return True, res2.status, (json.loads(raw2.decode("utf-8")) if raw2 else None)
                    except Exception:
                        pass
            self.log(f"[Supabase] HTTP {he.code} on {method} {path}")
            return False, he.code, None
        except Exception as e:
            self.log(f"[Supabase] Error on {method} {path}: {type(e).__name__}")
            return False, 0, None

    def _supabase_broadcast_stream(self, team_id, stream_key, payload):
        import http.client
        tok = self.ensure_id_token()
        s_url = self._supabase_url()
        parsed = urllib.parse.urlparse(s_url)
        host = parsed.hostname or ""
        if not host:
            return False
        headers = {
            "apikey": self._supabase_key(),
            "Content-Type": "application/json",
            "Connection": "keep-alive",
        }
        if tok:
            headers["Authorization"] = f"Bearer {tok}"
        body = json.dumps({
            "messages": [{
                "topic": f"telemetry:{team_id}",
                "event": "telemetry_tick",
                "payload": {"streamKey": stream_key, "data": payload}
            }]
        }).encode("utf-8")
        for attempt in range(2):
            try:
                if self._broadcast_conn is None or self._broadcast_conn_host != host:
                    self._broadcast_conn = http.client.HTTPSConnection(host, timeout=1.5)
                    self._broadcast_conn_host = host
                self._broadcast_conn.request("POST", "/realtime/v1/api/broadcast", body=body, headers=headers)
                res = self._broadcast_conn.getresponse()
                res.read()
                return 200 <= res.status < 300
            except Exception:
                try:
                    if self._broadcast_conn is not None:
                        self._broadcast_conn.close()
                except Exception:
                    pass
                self._broadcast_conn = None
                if attempt == 1:
                    return False
        return False

    def _enqueue_stream_payload(self, stream_path, payload):
        with self._stream_queue_lock:
            self._pending_stream_payload = (stream_path, payload)
            if not self._stream_worker_started:
                self._stream_worker_started = True
                t = threading.Thread(target=self._stream_sender_worker, daemon=True)
                t.start()
        self._stream_event.set()

    def _stream_sender_worker(self):
        while self.running:
            self._stream_event.wait(timeout=1.0)
            self._stream_event.clear()
            while self.running:
                with self._stream_queue_lock:
                    item = self._pending_stream_payload
                    self._pending_stream_payload = None
                if not item:
                    break
                stream_path, payload = item
                try:
                    ok_stream = self.send_rtdb_payload(stream_path, payload)
                    self._last_stream_write_status = getattr(self, '_last_rtdb_put_status', str(ok_stream))
                except Exception:
                    pass

    def ensure_id_token(self, force_refresh=False):
        """Returns a valid Firebase ID token using cached token or refreshToken exchange."""
        if not self._cloud_network_allowed():
            return None
        now = time.time()
        if not force_refresh:
            cached_tok = getattr(self, '_firebase_id_token', None)
            cached_exp = getattr(self, '_firebase_token_expiry', 0)
            if cached_tok and now < (cached_exp - 60):
                return cached_tok

        if self._is_supabase_backend():
            supa_refresh = self.config.get('supabaseRefreshToken') or self.config.get('firebaseRefreshToken', '')
            if supa_refresh:
                try:
                    t_url = f"{self._supabase_url()}/auth/v1/token?grant_type=refresh_token"
                    req = urllib.request.Request(
                        t_url,
                        data=json.dumps({"refresh_token": supa_refresh}).encode("utf-8"),
                        headers={"apikey": self._supabase_key(), "Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=5.0) as res:
                        sdata = json.loads(res.read().decode("utf-8"))
                        acc = sdata.get("access_token")
                        if acc:
                            self._firebase_id_token = acc
                            self._firebase_token_expiry = now + int(sdata.get("expires_in", 3600))
                            self.auth_state = "OK"
                            self.auth_error_msg = ""
                            new_ref = sdata.get("refresh_token")
                            if new_ref and new_ref != supa_refresh:
                                self.config["supabaseRefreshToken"] = new_ref
                                self.config["firebaseRefreshToken"] = new_ref
                                self.save_config()
                            return acc
                except Exception as se:
                    self.log(f"[Supabase Auth] Refresh note: {type(se).__name__}")
            fallback_tok = self.config.get('firebaseIdToken')
            fallback_exp = self.config.get('firebaseIdTokenExpiry', 0)
            if fallback_tok and now < fallback_exp:
                return fallback_tok
            return None

        refresh_tok = self.config.get('firebaseRefreshToken', '')
        api_key = self.config.get('firebaseApiKey', '')
        if refresh_tok and api_key:
            try:
                token_url = f"https://securetoken.googleapis.com/v1/token?key={urllib.parse.quote(api_key)}"
                body = urllib.parse.urlencode({
                    'grant_type': 'refresh_token',
                    'refresh_token': refresh_tok
                }).encode('utf-8')
                req = urllib.request.Request(
                    token_url,
                    data=body,
                    headers={'Content-Type': 'application/x-www-form-urlencoded'},
                    method='POST'
                )
                with urllib.request.urlopen(req, timeout=5.0) as res:
                    data = json.loads(res.read().decode('utf-8'))
                    id_tok = data.get('id_token')
                    if id_tok:
                        self._firebase_id_token = id_tok
                        self._firebase_token_expiry = now + int(data.get('expires_in', 3600))
                        self.auth_state = "OK"
                        self.auth_error_msg = ""
                        new_refresh = data.get('refresh_token')
                        if new_refresh and new_refresh != refresh_tok:
                            self.config['firebaseRefreshToken'] = new_refresh
                            self.save_config()
                        return id_tok
            except urllib.error.HTTPError as he:
                err_msg = ""
                try:
                    err_body = json.loads(he.read().decode('utf-8'))
                    err_msg = str(err_body.get('error', {}).get('message', he.code))
                except Exception:
                    err_msg = f"HTTP {he.code}"
                if he.code in (400, 401, 403) and any(k in err_msg.upper() for k in ("TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN", "REVOKED")):
                    self._handle_revoked_token(err_msg)
                else:
                    self.log(f"[Cloud Auth] Token refresh failed (HTTP {he.code}: {err_msg})")
            except Exception as e:
                self.log(f"[Cloud Auth] Network error during token refresh: {type(e).__name__}")

        if not force_refresh:
            fallback_tok = self.config.get('firebaseIdToken')
            fallback_exp = self.config.get('firebaseIdTokenExpiry', 0)
            if fallback_tok and now < fallback_exp:
                return fallback_tok
        return None

    def has_cloud_auth(self):
        if not self._cloud_network_allowed():
            return False
        return bool(self.has_firebase or self.ensure_id_token())

    def _rtdb_url(self, path, token=None):
        clean_path = str(path).lstrip('/')
        base_rtdb = getattr(self, "rtdb_base_url", PROD_RTDB_URL)
        url = f"{base_rtdb}/{clean_path}.json"
        tok = token if token is not None else self.ensure_id_token()
        if tok:
            url += f"?auth={urllib.parse.quote(tok)}"
        return url

    def _http_request_with_retry(self, url_builder, method='GET', data_bytes=None, headers=None, timeout=3.0, max_retries=2, use_bearer=False):
        """Executes an HTTP request with bounded retry on transient failures and structured 401/403 diagnostics."""
        if not self._cloud_network_allowed():
            return False, 0, None
        last_status = 0
        for attempt in range(max_retries + 1):
            tok = self.ensure_id_token(force_refresh=(attempt > 0 and last_status == 401))
            if use_bearer and not tok:
                return False, 401, None
            url = url_builder(tok)
            safe_path = url.split('?')[0]
            req_headers = dict(headers or {})
            if use_bearer and tok:
                req_headers['Authorization'] = f'Bearer {tok}'
            req = urllib.request.Request(url, data=data_bytes, headers=req_headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=timeout) as res:
                    raw = res.read()
                    return True, res.status, raw
            except urllib.error.HTTPError as he:
                last_status = he.code
                if he.code == 401:
                    self._firebase_id_token = None
                    if attempt == 0 and self.config.get('firebaseRefreshToken'):
                        continue
                    self.log(f"[Cloud Auth] HTTP 401 Unauthorized on {method} {safe_path}")
                    return False, 401, None
                if he.code == 403:
                    self.log(f"[Cloud Auth] HTTP 403 Permission Denied on {method} {safe_path}")
                    return False, 403, None
                if he.code == 400:
                    self.log(f"[Cloud] HTTP 400 Bad Request on {method} {safe_path}")
                    return False, 400, None
                if he.code in (429, 500, 502, 503, 504) and attempt < max_retries:
                    time.sleep(0.3 * (attempt + 1))
                    continue
                self.log(f"[Cloud] HTTP {he.code} on {method} {safe_path}")
                return False, he.code, None
            except (urllib.error.URLError, TimeoutError, OSError) as net_err:
                if attempt < max_retries:
                    time.sleep(0.3 * (attempt + 1))
                    continue
                self.log(f"[Cloud] Network error on {method} {safe_path}: {type(net_err).__name__}")
                return False, 0, None
        return False, last_status, None

    def _supa_rtdb_write(self, path, payload, merge=False):
        parts = [x for x in str(path or "").strip("/").split("/") if x]
        if parts[:2] == ["teams", "meta_teams"] and len(parts) >= 3:
            ok, st, _ = self._supabase_request("POST", "/rest/v1/meta_teams?on_conflict=id", {"id": parts[2], "data": payload}, {"Prefer": "resolution=merge-duplicates,return=minimal"})
            return ok, st
        if parts[:1] == ["driver_registry"] and len(parts) >= 2:
            existing = {}
            if merge:
                existing = self._supa_rtdb_read(path) or {}
            merged = {**existing, **(payload if isinstance(payload, dict) else {})} if merge else payload
            row = {"id": parts[1], "data": merged, "owner_uid": (merged.get("ownerUid") if isinstance(merged, dict) else None) or self.config.get("driverUid")}
            ok, st, _ = self._supabase_request("POST", "/rest/v1/driver_registry?on_conflict=id", row, {"Prefer": "resolution=merge-duplicates,return=minimal"})
            return ok, st
        if parts[:1] == ["setup_jobs"] and len(parts) >= 3:
            existing = self._supa_rtdb_read(path) or {} if merge else {}
            merged = {**existing, **(payload if isinstance(payload, dict) else {})} if merge else payload
            row = {"id": parts[2], "machine_id": parts[1], "data": merged, "owner_uid": self.config.get("driverUid")}
            ok, st, _ = self._supabase_request("POST", "/rest/v1/setup_jobs?on_conflict=id", row, {"Prefer": "resolution=merge-duplicates,return=minimal"})
            return ok, st
        if len(parts) >= 4 and parts[0] == "teams" and parts[2] == "streams":
            team_id, stream_key = parts[1], parts[3]
            stream_path = f"teams/{team_id}/streams/{stream_key}"
            if payload is None:
                ok, st, _ = self._supabase_request("DELETE", f"/rest/v1/live_streams?path=eq.{urllib.parse.quote(stream_path, safe='')}")
                return ok, st
            b_ok = self._supabase_broadcast_stream(team_id, stream_key, payload)
            now = time.time()
            last_db = getattr(self, "_last_supa_stream_upsert", 0.0)
            if (now - last_db) >= 3.0 or not b_ok:
                self._last_supa_stream_upsert = now
                row = {"path": stream_path, "team_id": team_id, "stream_key": stream_key, "owner_uid": self.config.get("driverUid"), "data": payload}
                ok, st, _ = self._supabase_request("POST", "/rest/v1/live_streams?on_conflict=path", row, {"Prefer": "resolution=merge-duplicates,return=minimal"})
                return (ok or b_ok), (st or 200)
            return True, 200
        parent_path = "rtdb/" + ("/".join(parts[:-1]) if len(parts) > 1 else "")
        doc_id = parts[-1] if parts else "root"
        sub_path = f"{parent_path}/{doc_id}".strip("/")
        collection_name = parts[-2] if len(parts) >= 2 else "rtdb"
        row = {"path": sub_path, "parent_path": parent_path, "collection_name": collection_name, "doc_id": doc_id, "data": payload, "owner_uid": self.config.get("driverUid")}
        ok, st, _ = self._supabase_request("POST", "/rest/v1/subcollection_docs?on_conflict=path", row, {"Prefer": "resolution=merge-duplicates,return=minimal"})
        return ok, st

    def _supa_rtdb_read(self, path):
        parts = [x for x in str(path or "").strip("/").split("/") if x]
        if parts[:2] == ["teams", "meta_teams"]:
            if len(parts) == 2:
                ok, _, rows = self._supabase_request("GET", "/rest/v1/meta_teams?select=id,data")
                return {r["id"]: r["data"] for r in (rows or [])} if ok else None
            ok, _, rows = self._supabase_request("GET", f"/rest/v1/meta_teams?id=eq.{urllib.parse.quote(parts[2])}&select=data")
            return rows[0]["data"] if (ok and rows) else None
        if parts[:1] == ["driver_registry"] and len(parts) >= 2:
            ok, _, rows = self._supabase_request("GET", f"/rest/v1/driver_registry?id=eq.{urllib.parse.quote(parts[1])}&select=data")
            return rows[0]["data"] if (ok and rows) else None
        if parts[:1] == ["setup_jobs"]:
            if len(parts) == 2:
                ok, _, rows = self._supabase_request("GET", f"/rest/v1/setup_jobs?machine_id=eq.{urllib.parse.quote(parts[1])}&select=id,data")
                return {r["id"]: r["data"] for r in (rows or [])} if ok else None
            if len(parts) >= 3:
                ok, _, rows = self._supabase_request("GET", f"/rest/v1/setup_jobs?id=eq.{urllib.parse.quote(parts[2])}&select=data")
                return rows[0]["data"] if (ok and rows) else None
        parent_path = "rtdb/" + ("/".join(parts[:-1]) if len(parts) > 1 else "")
        doc_id = parts[-1] if parts else "root"
        ok, _, rows = self._supabase_request("GET", f"/rest/v1/subcollection_docs?parent_path=eq.{urllib.parse.quote(parent_path)}&doc_id=eq.{urllib.parse.quote(doc_id)}&select=data")
        return rows[0]["data"] if (ok and rows) else None

    def send_rtdb_payload(self, path, payload):
        """Sends payload to Realtime Database via Admin SDK if initialized, or authenticated REST API."""
        if not self._cloud_network_allowed():
            return False
        if self._is_supabase_backend():
            ok, st = self._supa_rtdb_write(path, payload, merge=False)
            self._last_rtdb_put_status = f"{'OK' if ok else 'FAIL'} (HTTP {st})"
            return ok
        if self.has_firebase:
            try:
                db.reference(path).set(payload)
                return True
            except Exception:
                pass
        data_bytes = json.dumps(payload).encode('utf-8')
        ok, status_code, _ = self._http_request_with_retry(
            lambda tok: self._rtdb_url(path, token=tok),
            method='PUT',
            data_bytes=data_bytes,
            headers={'Content-Type': 'application/json'},
            timeout=2.5,
            max_retries=1,
        )
        self._last_rtdb_put_status = f"{'OK' if ok else 'FAIL'} (HTTP {status_code})"
        return ok

    def rtdb_patch(self, path, payload):
        """Patches fields in Realtime Database via Admin SDK or authenticated REST API."""
        if not self._cloud_network_allowed():
            return False
        if self._is_supabase_backend():
            ok, _ = self._supa_rtdb_write(path, payload, merge=True)
            return ok
        if self.has_firebase:
            try:
                db.reference(path).update(payload)
                return True
            except Exception:
                pass
        data_bytes = json.dumps(payload).encode('utf-8')
        ok, _, _ = self._http_request_with_retry(
            lambda tok: self._rtdb_url(path, token=tok),
            method='PATCH',
            data_bytes=data_bytes,
            headers={'Content-Type': 'application/json'},
            timeout=2.5,
            max_retries=1,
        )
        return ok

    def rtdb_get(self, path):
        """Reads a node from Realtime Database via Admin SDK or authenticated REST API."""
        if not self._cloud_network_allowed():
            return None
        if self._is_supabase_backend():
            return self._supa_rtdb_read(path)
        if self.has_firebase:
            try:
                return db.reference(path).get()
            except Exception:
                pass
        ok, _, raw = self._http_request_with_retry(
            lambda tok: self._rtdb_url(path, token=tok),
            method='GET',
            timeout=3.0,
            max_retries=1,
        )
        if ok and raw:
            try:
                return json.loads(raw.decode('utf-8'))
            except Exception:
                return None
        return None

    def register_driver_machine(self, mid, driver_name, owner_uid, extra_fields=None):
        """Safely registers or updates driver_registry/{mid} without overwriting another user's ownership."""
        if not mid:
            return False
        existing = self.rtdb_get(f"driver_registry/{mid}")
        if isinstance(existing, dict) and existing.get("ownerUid") and owner_uid and existing.get("ownerUid") != owner_uid:
            self.log(f"[Driver Registry] Ownership conflict for machine {mid}: registered to another account.")
            return False
        payload = {
            "name": driver_name or "GRiD UP Driver",
            "machineId": mid,
            "last_seen": int(time.time() * 1000),
        }
        if owner_uid:
            payload["ownerUid"] = owner_uid
        if isinstance(extra_fields, dict):
            payload.update(extra_fields)
        return self.rtdb_patch(f"driver_registry/{mid}", payload)

    @staticmethod
    def _to_firestore_value(val):
        if val is None:
            return {'nullValue': None}
        if isinstance(val, bool):
            return {'booleanValue': val}
        if isinstance(val, int):
            return {'integerValue': str(val)}
        if isinstance(val, float):
            return {'doubleValue': val}
        if isinstance(val, str):
            return {'stringValue': val}
        if isinstance(val, (list, tuple)):
            return {'arrayValue': {'values': [TelemetryBridge._to_firestore_value(v) for v in val]}}
        if isinstance(val, dict):
            return {'mapValue': {'fields': {str(k): TelemetryBridge._to_firestore_value(v) for k, v in val.items()}}}
        return {'stringValue': str(val)}

    def firestore_set_document_detailed(self, collection, doc_id, data, merge=False):
        """Writes a Firestore document and returns (ok: bool, http_status: int)."""
        if not self._cloud_network_allowed():
            return False, 0
        if self._is_supabase_backend():
            existing = (self.firestore_get_document(collection, doc_id) or {}) if merge else {}
            merged = {**existing, **(data if isinstance(data, dict) else {})} if merge else data
            row = {"id": str(doc_id), "data": merged}
            if collection in ("race_logs", "setups", "claims", "applications", "suggestions"):
                row["owner_uid"] = self.config.get("driverUid")
            if collection == "race_logs" and isinstance(merged, dict) and merged.get("teamId"):
                row["team_id"] = merged.get("teamId")
            ok, st, _ = self._supabase_request("POST", f"/rest/v1/{urllib.parse.quote(str(collection))}?on_conflict=id", row, {"Prefer": "resolution=merge-duplicates,return=minimal"})
            return ok, st
        if self.has_firebase and self.db_fs:
            try:
                self.db_fs.collection(collection).document(str(doc_id)).set(data, merge=merge)
                return True, 200
            except Exception:
                pass
        fields = {str(k): self._to_firestore_value(v) for k, v in data.items()}
        proj_id = getattr(self, "firebase_project_id", PROD_PROJECT_ID)
        base_url = f"https://firestore.googleapis.com/v1/projects/{urllib.parse.quote(proj_id)}/databases/(default)/documents/{urllib.parse.quote(str(collection))}/{urllib.parse.quote(str(doc_id))}"
        if merge and data:
            mask = "&".join(f"updateMask.fieldPaths={urllib.parse.quote(str(k))}" for k in data.keys())
            target_url = f"{base_url}?{mask}"
        else:
            target_url = base_url
        ok, status, _ = self._http_request_with_retry(
            lambda _tok: target_url,
            method='PATCH',
            data_bytes=json.dumps({'fields': fields}).encode('utf-8'),
            headers={'Content-Type': 'application/json'},
            timeout=4.0,
            max_retries=2,
            use_bearer=True,
        )
        return ok, status

    def firestore_set_document(self, collection, doc_id, data, merge=False):
        ok, _ = self.firestore_set_document_detailed(collection, doc_id, data, merge=merge)
        return ok

    @staticmethod
    def _from_firestore_value(val):
        if not isinstance(val, dict):
            return None
        if "nullValue" in val:
            return None
        if "booleanValue" in val:
            return bool(val["booleanValue"])
        if "integerValue" in val:
            try:
                return int(val["integerValue"])
            except Exception:
                return 0
        if "doubleValue" in val:
            try:
                return float(val["doubleValue"])
            except Exception:
                return 0.0
        if "stringValue" in val:
            return str(val["stringValue"])
        if "arrayValue" in val:
            return [TelemetryBridge._from_firestore_value(x) for x in (val["arrayValue"].get("values") or [])]
        if "mapValue" in val:
            return {k: TelemetryBridge._from_firestore_value(v) for k, v in (val["mapValue"].get("fields") or {}).items()}
        return None

    def firestore_get_document(self, collection, doc_id):
        """Fetches a Firestore document dict if it exists, or None."""
        if not self._cloud_network_allowed():
            return None
        if self._is_supabase_backend():
            ok, _, rows = self._supabase_request("GET", f"/rest/v1/{urllib.parse.quote(str(collection))}?id=eq.{urllib.parse.quote(str(doc_id))}&select=data")
            return rows[0]["data"] if (ok and rows) else None
        proj_id = getattr(self, "firebase_project_id", PROD_PROJECT_ID)
        target_url = f"https://firestore.googleapis.com/v1/projects/{urllib.parse.quote(proj_id)}/databases/(default)/documents/{urllib.parse.quote(str(collection))}/{urllib.parse.quote(str(doc_id))}"
        ok, status, body = self._http_request_with_retry(
            lambda _tok: target_url,
            method='GET',
            timeout=4.0,
            max_retries=1,
            use_bearer=True,
        )
        if not ok or status != 200 or not body:
            return None
        try:
            parsed = json.loads(body.decode('utf-8'))
            fields = parsed.get('fields') if isinstance(parsed, dict) else None
            if not isinstance(fields, dict):
                return None
            return {k: self._from_firestore_value(v) for k, v in fields.items()}
        except Exception:
            return None

    @staticmethod
    def _normalize_team_id(team_id):
        raw = str(team_id or 'solo').strip()
        key = raw.lower().replace('-', '_')
        aliases = {
            'grid_up_sim_racing': 'gridUp_sim',
            'gridup_sim_racing': 'gridUp_sim',
            'grid_up_sim': 'gridUp_sim',
            'gridup_sim': 'gridUp_sim',
            'grid_up_black': 'gridUp_black',
            'gridup_black': 'gridUp_black',
            'grid_up_blue': 'gridUp_blue',
            'gridup_blue': 'gridUp_blue',
            'grid_up_red': 'gridUp_red',
            'gridup_red': 'gridUp_red',
            'grid_up_white': 'gridUp_white',
            'gridup_white': 'gridUp_white',
            'grid_up_purple': 'gridUp_purple',
            'gridup_purple': 'gridUp_purple',
            'grid_up_practice': 'gridUp_practice',
            'gridup_practice': 'gridUp_practice',
        }
        return aliases.get(key, raw or 'solo')

    # --- Dynamic Telemetry Channel Routing from Firestore ---
    def sync_telemetry_routing(self):
        """Checks settings/telemetry_routing (Supabase or Firestore) and dynamically sets destination teamId."""
        if not self._cloud_network_allowed():
            return
        try:
            driver_name_clean = (self.config.get('driverName') or '').strip().lower()
            target_team = None
            target_team_name = None
            route_reason = None

            if self._is_supabase_backend():
                ok, status, res_data = self._supabase_request(
                    "GET",
                    "/rest/v1/settings?id=eq.telemetry_routing&select=data",
                    timeout=3.0,
                )
                if not ok or not isinstance(res_data, list) or not res_data:
                    return
                row_data = res_data[0].get("data") if isinstance(res_data[0], dict) else None
                if not isinstance(row_data, dict):
                    return

                manual_overrides = row_data.get("manualOverrides") or {}
                if isinstance(manual_overrides, dict) and driver_name_clean in manual_overrides:
                    entry = manual_overrides.get(driver_name_clean) or {}
                    target_team = self._normalize_team_id(entry.get("teamId") or "solo")
                    target_team_name = str(entry.get("teamName") or target_team)
                    evt_lbl = str(entry.get("eventLabel") or "").strip()
                    route_reason = f"MANUAL OVERRIDE{f' ({evt_lbl})' if evt_lbl else ''}"
                else:
                    mode = str(row_data.get("mode") or "solo")
                    active_event = str(row_data.get("activeEventName") or "")
                    active_event_id = str(row_data.get("activeEventId") or "")
                    drivers_map = row_data.get("driversMap") or {}
                    if mode == "event" and active_event_id and isinstance(drivers_map, dict) and driver_name_clean in drivers_map:
                        entry = drivers_map.get(driver_name_clean) or {}
                        target_team = self._normalize_team_id(entry.get("teamId") or "solo")
                        target_team_name = str(entry.get("teamName") or target_team)
                        route_reason = f"EVENT '{active_event or active_event_id}'"
                    else:
                        target_team = "solo"
                        target_team_name = "Solo / Practice"
                        route_reason = "STANDBY"
            else:
                proj_id = getattr(self, "firebase_project_id", PROD_PROJECT_ID)
                url = f"https://firestore.googleapis.com/v1/projects/{urllib.parse.quote(proj_id)}/databases/(default)/documents/settings/telemetry_routing"
                req = urllib.request.Request(url, headers={'User-Agent': f'GRiDUP-Bridge/{BRIDGE_VERSION}'})
                with urllib.request.urlopen(req, timeout=3.0) as res:
                    if res.status != 200:
                        return
                    raw = json.loads(res.read().decode('utf-8'))
                    fields = raw.get('fields', {})
                    manual_map = fields.get('manualOverrides', {}).get('mapValue', {}).get('fields', {})
                    if driver_name_clean in manual_map:
                        entry = manual_map[driver_name_clean].get('mapValue', {}).get('fields', {})
                        target_team = self._normalize_team_id(entry.get('teamId', {}).get('stringValue', 'solo'))
                        target_team_name = entry.get('teamName', {}).get('stringValue', target_team)
                        route_reason = "MANUAL OVERRIDE"
                    else:
                        mode = fields.get('mode', {}).get('stringValue', 'solo')
                        active_event = fields.get('activeEventName', {}).get('stringValue', '')
                        active_event_id = fields.get('activeEventId', {}).get('stringValue', '')
                        if mode == 'event' and active_event_id:
                            drivers_map_val = fields.get('driversMap', {}).get('mapValue', {}).get('fields', {})
                            if driver_name_clean in drivers_map_val:
                                entry = drivers_map_val[driver_name_clean].get('mapValue', {}).get('fields', {})
                                target_team = self._normalize_team_id(entry.get('teamId', {}).get('stringValue', 'solo'))
                                target_team_name = entry.get('teamName', {}).get('stringValue', target_team)
                                route_reason = f"EVENT '{active_event}'"
                            else:
                                target_team = 'solo'
                                target_team_name = 'Solo / Practice'
                                route_reason = "STANDBY"
                        else:
                            target_team = 'solo'
                            target_team_name = 'Solo / Practice'
                            route_reason = "STANDBY"

            if target_team and self.config.get('teamId') != target_team:
                self.config['teamId'] = target_team
                self.save_config()
                self.log(f"[{route_reason}] Switched telemetry route to: {target_team_name} ({target_team})")
                if self.status_callback:
                    self.status_callback("route", {"teamId": target_team, "teamName": target_team_name, "event": route_reason})
        except Exception:
            pass

    def generate_new_pairing_session(self, notify_ui=True, force_rotate=False):
        """Generates or coalesces an active 6-digit Pairing PIN and one-time nonce with 2-minute TTL. Never logged."""
        now_ts = time.time()
        should_notify = False
        with self._pairing_lock:
            has_active = (
                not force_rotate
                and bool(self.pairing_pin)
                and bool(self.pairing_nonce)
                and now_ts < self.pairing_pin_expiry
            )
            if not has_active:
                self.pairing_nonce = secrets.token_urlsafe(24)
                self.pairing_pin = f"{secrets.randbelow(1000000):06d}"
                self.pairing_pin_expiry = now_ts + PAIRING_PIN_TTL_SECONDS
            pin_val = self.pairing_pin
            nonce_val = self.pairing_nonce
        return nonce_val, pin_val

    def _prompt_pairing_approval_dialog(self, new_uid, new_name):
        if sys.platform == "win32" and "--no-tray" not in sys.argv:
            try:
                msg = (
                    f"Allow GRiD UP website to pair this PC with driver:\n\n"
                    f"  {new_name or 'Driver'} ({new_uid})\n\n"
                    f"Click Yes to connect live telemetry to your account."
                )
                res = ctypes.windll.user32.MessageBoxW(0, msg, "GRiD UP - Confirm Pairing", 0x04 | 0x20 | 0x40000)
                return res == 6  # IDYES
            except Exception:
                return False
        return False

    def confirm_pairing_approval_status(self, new_uid, new_name, timeout=45.0):
        """Returns 'approved', 'declined', or 'timeout' for 1-click desktop pairing."""
        result = {"approved": False}
        done = threading.Event()

        def _ask():
            try:
                result["approved"] = bool(self._prompt_pairing_approval_dialog(new_uid, new_name))
            finally:
                done.set()

        threading.Thread(target=_ask, daemon=True).start()
        if not done.wait(timeout=timeout):
            self.log("[Pairing] Desktop pairing confirmation timed out.")
            return "timeout"
        return "approved" if result["approved"] else "declined"

    def _prompt_account_replacement_dialog(self, current_uid, current_name, new_uid, new_name):
        if sys.platform == "win32" and "--no-tray" not in sys.argv:
            try:
                msg = (
                    f"This Telemetry Recorder is currently paired to:\n"
                    f"  {current_name or 'Driver'} ({current_uid})\n\n"
                    f"A new pairing request wants to replace it with:\n"
                    f"  {new_name or 'Driver'} ({new_uid})\n\n"
                    f"Do you approve replacing the existing paired account?"
                )
                res = ctypes.windll.user32.MessageBoxW(0, msg, "GRiD UP - Confirm Account Replacement", 0x04 | 0x30 | 0x40000 | 0x100)
                return res == 6  # IDYES
            except Exception:
                return False
        return False

    def confirm_account_replacement_status(self, current_uid, current_name, new_uid, new_name, timeout=45.0):
        """Returns 'approved', 'declined', or 'timeout' without blocking other loopback clients."""
        result = {"approved": False}
        done = threading.Event()

        def _ask():
            try:
                result["approved"] = bool(self._prompt_account_replacement_dialog(current_uid, current_name, new_uid, new_name))
            finally:
                done.set()

        threading.Thread(target=_ask, daemon=True).start()
        if not done.wait(timeout=timeout):
            self.log("[Pairing] Account replacement approval timed out; existing credentials preserved.")
            return "timeout"
        return "approved" if result["approved"] else "declined"

    def confirm_account_replacement(self, current_uid, current_name, new_uid, new_name, timeout=45.0):
        """Boolean wrapper preserved for compatibility; returns True only when explicitly approved."""
        return self.confirm_account_replacement_status(current_uid, current_name, new_uid, new_name, timeout=timeout) == "approved"

    # --- Local Pairing Listener (1-Click Web Pairing) ---
    def verify_pairing_credentials(
        self,
        id_token,
        api_key,
        expected_uid,
        token_verifier=None,
        api_key_verifier=None,
    ):
        """Cryptographically verifies Firebase ID token signature/claims and API key project binding."""
        if not id_token or not api_key or not expected_uid:
            raise ValueError("Missing required Firebase authentication credentials (idToken, apiKey, uid).")

        expected_project = getattr(self, "firebase_project_id", PROD_PROJECT_ID)
        expected_issuer = f"https://securetoken.google.com/{expected_project}"

        if token_verifier is not None:
            claims = token_verifier(id_token, expected_project)
        else:
            from google.oauth2 import id_token as google_id_token
            from google.auth.transport import requests as google_auth_requests
            claims = google_id_token.verify_firebase_token(
                id_token,
                google_auth_requests.Request(),
                audience=expected_project,
            )

        if not isinstance(claims, dict):
            raise ValueError("Invalid Firebase ID token claims.")

        aud = str(claims.get("aud") or "").strip()
        iss = str(claims.get("iss") or "").strip()
        sub = str(claims.get("sub") or "").strip()

        if aud != expected_project or iss != expected_issuer:
            raise PermissionError(f"PROJECT_MISMATCH: Token does not belong to configured project '{expected_project}'.")
        if not sub or not secrets.compare_digest(sub, str(expected_uid).strip()):
            raise PermissionError("Token subject does not match pairing UID.")

        if api_key_verifier is not None:
            lookup_ok = bool(api_key_verifier(api_key, id_token, sub))
        else:
            lookup_url = f"https://identitytoolkit.googleapis.com/v1/accounts:lookup?key={urllib.parse.quote(api_key)}"
            req = urllib.request.Request(
                lookup_url,
                data=json.dumps({"idToken": id_token}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=5.0) as res:
                    lookup_data = json.loads(res.read().decode("utf-8"))
            except urllib.error.HTTPError as he:
                raise PermissionError(f"PROJECT_MISMATCH: Firebase API key verification failed (HTTP {he.code}).")
            except Exception as exc:
                raise ValueError(f"Could not verify Firebase API key: {type(exc).__name__}")
            users = lookup_data.get("users") if isinstance(lookup_data, dict) else None
            lookup_uid = str(users[0].get("localId") or "").strip() if isinstance(users, list) and users and isinstance(users[0], dict) else ""
            lookup_ok = bool(lookup_uid) and secrets.compare_digest(lookup_uid, sub)

        if not lookup_ok:
            raise PermissionError("PROJECT_MISMATCH: Firebase API key does not match the token or configured project.")

        return claims

    def start_pairing_listener(self):
        """Starts a local loopback HTTP server on 127.0.0.1:9099 for 1-Click web pairing from profile.html."""
        bridge_self = self

        class PairingHandler(BaseHTTPRequestHandler):
            MAX_BODY_BYTES = 4096

            def log_message(self, format, *args):
                pass  # Suppress stdout noise

            def _get_allowed_origin(self):
                origin = (self.headers.get('Origin') or '').strip()
                if origin and bridge_self.is_safe_websocket_origin(origin):
                    return origin
                return None

            def _send_cors_headers(self, allowed_origin):
                if allowed_origin:
                    self.send_header('Access-Control-Allow-Origin', allowed_origin)
                    self.send_header('Vary', 'Origin')

            def do_OPTIONS(self):
                allowed = self._get_allowed_origin()
                if not allowed:
                    self.send_response(403)
                    self.end_headers()
                    return
                self.send_response(200)
                self._send_cors_headers(allowed)
                self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type')
                self.end_headers()

            def do_GET(self):
                allowed = self._get_allowed_origin()
                if not allowed:
                    self.send_response(403)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(json.dumps({'error': 'Forbidden origin'}).encode('utf-8'))
                    return
                if self.path == '/nonce':
                    now_ts = time.time()
                    with bridge_self._pairing_lock:
                        if now_ts < bridge_self.pairing_cooldown_until:
                            self.send_response(429)
                            self._send_cors_headers(allowed)
                            self.send_header('Content-Type', 'application/json')
                            self.end_headers()
                            self.wfile.write(json.dumps({'error': 'Pairing temporarily locked due to failed attempts'}).encode('utf-8'))
                            return
                        if now_ts - bridge_self.pairing_nonce_req_window_start > 30.0:
                            bridge_self.pairing_nonce_req_window_start = now_ts
                            bridge_self.pairing_nonce_req_count = 0
                        bridge_self.pairing_nonce_req_count += 1
                        if bridge_self.pairing_nonce_req_count > 5:
                            self.send_response(429)
                            self._send_cors_headers(allowed)
                            self.send_header('Content-Type', 'application/json')
                            self.end_headers()
                            self.wfile.write(json.dumps({'error': 'Too many pairing session requests. Please wait.'}).encode('utf-8'))
                            return
                    nonce_val, _ = bridge_self.generate_new_pairing_session(notify_ui=True, force_rotate=False)
                    self.send_response(200)
                    self._send_cors_headers(allowed)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(json.dumps({'nonce': nonce_val, 'expiresIn': PAIRING_PIN_TTL_SECONDS}).encode('utf-8'))
                    return
                if self.path == '/' or self.path == '/status':
                    self.send_response(200)
                    self._send_cors_headers(allowed)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    status_payload = {
                        'status': 'online',
                        'version': BRIDGE_VERSION,
                        'buildMode': 'staging' if getattr(bridge_self, 'is_staging_build', False) else 'production',
                        'localOnly': bool(getattr(bridge_self, 'is_local_only', False)),
                        'firebaseProject': getattr(bridge_self, 'firebase_project_id', PROD_PROJECT_ID),
                        'paired': bool(bridge_self.config.get('driverUid')) if not getattr(bridge_self, 'is_local_only', False) else False,
                        'authState': getattr(bridge_self, 'auth_state', 'OK')
                    }
                    self.wfile.write(json.dumps(status_payload).encode('utf-8'))
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                if self.path == '/pair':
                    allowed = self._get_allowed_origin()
                    if not allowed:
                        bridge_self.log(f"[Pairing] Blocked untrusted cross-origin /pair request from: {self.headers.get('Origin')}")
                        self.send_response(403)
                        self.send_header('Content-Type', 'application/json')
                        self.end_headers()
                        self.wfile.write(json.dumps({'error': 'Forbidden origin'}).encode('utf-8'))
                        return
                    if getattr(bridge_self, 'is_local_only', False):
                        self.send_response(403)
                        self._send_cors_headers(allowed)
                        self.send_header('Content-Type', 'application/json')
                        self.end_headers()
                        self.wfile.write(json.dumps({'code': 'LOCAL_ONLY_MODE', 'error': 'Cloud pairing is disabled in Local-Only (Offline) mode.'}).encode('utf-8'))
                        return
                    try:
                        content_len = int(self.headers.get('Content-Length', 0))
                        if content_len <= 0 or content_len > self.MAX_BODY_BYTES:
                            self.send_response(413)
                            self._send_cors_headers(allowed)
                            self.send_header('Content-Type', 'application/json')
                            self.end_headers()
                            self.wfile.write(json.dumps({'error': 'Payload size out of bounds'}).encode('utf-8'))
                            return
                        body = self.rfile.read(content_len)
                        data = json.loads(body.decode('utf-8'))
                        if not isinstance(data, dict):
                            raise ValueError('Invalid JSON payload')

                        req_nonce = str(data.get('nonce', '')).strip()
                        req_pin = str(data.get('pin', '')).strip()
                        driver_name = str(data.get('driverName', '')).strip()[:120]
                        stream_key = str(data.get('streamKey', '')).strip()[:128]
                        driver_uid = str(data.get('uid', '')).strip()[:128]
                        refresh_token = str(data.get('refreshToken', '')).strip()
                        id_token = str(data.get('idToken', '')).strip()
                        api_key = str(data.get('apiKey', '')).strip()

                        if not driver_uid or not id_token or not api_key:
                            self.send_response(400)
                            self._send_cors_headers(allowed)
                            self.send_header('Content-Type', 'application/json')
                            self.end_headers()
                            self.wfile.write(json.dumps({'code': 'MISSING_CREDENTIALS', 'error': 'Missing uid, idToken, or apiKey'}).encode('utf-8'))
                            return

                        now_ts = time.time()
                        with bridge_self._pairing_lock:
                            if not bridge_self.pairing_nonce or now_ts > bridge_self.pairing_pin_expiry:
                                bridge_self.pairing_pin = ""
                                bridge_self.pairing_nonce = ""
                                bridge_self.log("[Pairing] Rejected /pair request: Pairing nonce expired.")
                                self.send_response(403)
                                self._send_cors_headers(allowed)
                                self.send_header('Content-Type', 'application/json')
                                self.end_headers()
                                self.wfile.write(json.dumps({'code': 'NONCE_EXPIRED', 'error': 'Pairing session expired. Click 1-Click Pair again.'}).encode('utf-8'))
                                return

                            nonce_ok = bool(req_nonce) and secrets.compare_digest(req_nonce, bridge_self.pairing_nonce)
                            if not nonce_ok:
                                bridge_self.log("[Pairing] Rejected invalid /pair attempt (invalid nonce).")
                                self.send_response(403)
                                self._send_cors_headers(allowed)
                                self.send_header('Content-Type', 'application/json')
                                self.end_headers()
                                self.wfile.write(json.dumps({'code': 'INVALID_NONCE', 'error': 'Invalid pairing nonce'}).encode('utf-8'))
                                return

                            # Single-use: immediately invalidate current nonce before applying
                            bridge_self.pairing_nonce = ""
                            bridge_self.pairing_pin = ""
                            bridge_self.pairing_pin_expiry = 0.0
                            bridge_self.pairing_failed_attempts = 0
                            bridge_self.pairing_cooldown_until = 0.0

                        is_supabase_pair = (data.get('backend') == 'supabase')
                        if is_supabase_pair:
                            s_url = str(data.get('supabaseUrl') or SUPABASE_URL).strip().rstrip('/')
                            s_key = str(data.get('supabaseAnonKey') or api_key or SUPABASE_ANON_KEY).strip()
                            try:
                                u_req = urllib.request.Request(
                                    f"{s_url}/auth/v1/user",
                                    headers={"apikey": s_key, "Authorization": f"Bearer {id_token}"},
                                    method="GET"
                                )
                                with urllib.request.urlopen(u_req, timeout=5.0) as u_res:
                                    u_obj = json.loads(u_res.read().decode("utf-8"))
                                if str(u_obj.get("id") or "").strip() != str(driver_uid).strip():
                                    raise PermissionError("Supabase user ID mismatch.")
                                bridge_self.config['backend'] = 'supabase'
                                bridge_self.config['supabaseUrl'] = s_url
                                bridge_self.config['supabaseAnonKey'] = s_key
                                if refresh_token:
                                    bridge_self.config['supabaseRefreshToken'] = refresh_token
                            except Exception as se:
                                bridge_self.log(f"[Pairing] Rejected Supabase /pair request: {type(se).__name__}")
                                self.send_response(403)
                                self._send_cors_headers(allowed)
                                self.send_header('Content-Type', 'application/json')
                                self.end_headers()
                                self.wfile.write(json.dumps({'code': 'INVALID_AUTH_TOKEN', 'error': 'Supabase access token verification failed.'}).encode('utf-8'))
                                return
                        else:
                            try:
                                bridge_self.verify_pairing_credentials(id_token, api_key, driver_uid)
                            except PermissionError as pe:
                                err_str = str(pe)
                                err_code = 'PROJECT_MISMATCH' if 'PROJECT_MISMATCH' in err_str else 'INVALID_AUTH_TOKEN'
                                bridge_self.log(f"[Pairing] Rejected /pair request ({err_code}).")
                                self.send_response(403)
                                self._send_cors_headers(allowed)
                                self.send_header('Content-Type', 'application/json')
                                self.end_headers()
                                self.wfile.write(json.dumps({
                                    'code': err_code,
                                    'error': f"Pairing credentials rejected for configured project '{bridge_self.firebase_project_id}'."
                                }).encode('utf-8'))
                                return
                            except Exception:
                                bridge_self.log("[Pairing] Rejected /pair request: Firebase ID token verification failed.")
                                self.send_response(403)
                                self._send_cors_headers(allowed)
                                self.send_header('Content-Type', 'application/json')
                                self.end_headers()
                                self.wfile.write(json.dumps({
                                    'code': 'INVALID_AUTH_TOKEN',
                                    'error': 'Firebase ID token verification failed.'
                                }).encode('utf-8'))
                                return

                        with bridge_self._approval_lock:
                            if bridge_self._approval_in_progress:
                                self.send_response(409)
                                self._send_cors_headers(allowed)
                                self.send_header('Content-Type', 'application/json')
                                self.end_headers()
                                self.wfile.write(json.dumps({'code': 'APPROVAL_IN_PROGRESS', 'error': 'Pairing approval already in progress'}).encode('utf-8'))
                                return
                            existing_uid = str(bridge_self.config.get('driverUid', '')).strip()
                            bridge_self._approval_in_progress = True
                            try:
                                if existing_uid and existing_uid != driver_uid:
                                    decision = bridge_self.confirm_account_replacement_status(
                                        existing_uid,
                                        bridge_self.config.get('driverName', 'Current Driver'),
                                        driver_uid,
                                        driver_name or 'New Driver',
                                    )
                                    is_replacement = True
                                else:
                                    decision = bridge_self.confirm_pairing_approval_status(
                                        driver_uid,
                                        driver_name or 'Driver',
                                    )
                                    is_replacement = False
                            finally:
                                bridge_self._approval_in_progress = False
                            if decision != 'approved':
                                if decision == 'timeout':
                                    self.send_response(408)
                                    self._send_cors_headers(allowed)
                                    self.send_header('Content-Type', 'application/json')
                                    self.end_headers()
                                    self.wfile.write(json.dumps({
                                        'code': 'REPLACEMENT_TIMEOUT' if is_replacement else 'APPROVAL_TIMEOUT',
                                        'error': 'Account replacement approval timed out' if is_replacement else 'Desktop pairing confirmation timed out'
                                    }).encode('utf-8'))
                                else:
                                    bridge_self.log("[Pairing] Pairing declined by user.")
                                    self.send_response(403)
                                    self._send_cors_headers(allowed)
                                    self.send_header('Content-Type', 'application/json')
                                    self.end_headers()
                                    self.wfile.write(json.dumps({
                                        'code': 'REPLACEMENT_DECLINED' if is_replacement else 'PAIRING_DECLINED',
                                        'error': 'Account replacement declined by user' if is_replacement else 'Pairing declined by user'
                                    }).encode('utf-8'))
                                return

                        if driver_name:
                            bridge_self.config['driverName'] = driver_name
                        if stream_key:
                            bridge_self.config['streamKey'] = stream_key
                        bridge_self.config['driverUid'] = driver_uid
                        if refresh_token:
                            bridge_self.config['firebaseRefreshToken'] = refresh_token
                        if api_key:
                            bridge_self.config['firebaseApiKey'] = api_key
                        if id_token:
                            bridge_self.config['firebaseIdToken'] = id_token
                            bridge_self.config['firebaseIdTokenExpiry'] = time.time() + 3300
                            bridge_self._firebase_id_token = id_token
                            bridge_self._firebase_token_expiry = time.time() + 3300

                        bridge_self.auth_state = "OK"
                        bridge_self.auth_error_msg = ""
                        bridge_self.save_config()
                        bridge_self.retry_pending_uploads(include_action_required=True)
                        bridge_self.log(f"[+] Paired via Web Portal! Driver: {driver_name or 'Driver'}")

                        # Trigger immediate routing check with new driver name
                        threading.Thread(target=bridge_self.sync_telemetry_routing, daemon=True).start()

                        if bridge_self.status_callback:
                            bridge_self.status_callback("config", bridge_self.config)

                        self.send_response(200)
                        self._send_cors_headers(allowed)
                        self.send_header('Content-Type', 'application/json')
                        self.end_headers()
                        res = {'status': 'ok', 'paired': True, 'driverName': driver_name}
                        self.wfile.write(json.dumps(res).encode('utf-8'))
                    except Exception:
                        self.send_response(400)
                        self._send_cors_headers(allowed)
                        self.send_header('Content-Type', 'application/json')
                        self.end_headers()
                        self.wfile.write(json.dumps({'error': 'Invalid pairing payload'}).encode('utf-8'))
                else:
                    self.send_response(404)
                    self.end_headers()

        def run_server():
            try:
                server = ThreadingHTTPServer(('127.0.0.1', 9099), PairingHandler)
                bridge_self.log("Local pairing listener active on http://127.0.0.1:9099 (PIN protected)")
                server.serve_forever()
            except Exception as e:
                bridge_self.log(f"Pairing listener note: {e}")

        threading.Thread(target=run_server, daemon=True).start()

    # --- WebSocket Server Implementation ---
    def start_websocket_server(self):
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            server.bind(("127.0.0.1", 23099))
            server.listen(5)
            self.log("WebSocket server listening on ws://127.0.0.1:23099")
        except Exception as e:
            self.log(f"WebSocket server failed to bind: {e}")
            return

        def handle_client(client_socket):
            try:
                request = client_socket.recv(4096).decode('utf-8', errors='ignore')
                if "Upgrade: websocket" not in request:
                    client_socket.close()
                    return

                # CSWSH Protection: Validate Origin header if present
                origin_match = re.search(r"(?i)^Origin:\s*(\S+)", request, re.MULTILINE)
                if origin_match:
                    origin = origin_match.group(1).strip()
                    if not self.is_safe_websocket_origin(origin):
                        self.log(f"[WebSocket] Blocked untrusted cross-origin connection from: {origin}")
                        client_socket.sendall(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
                        client_socket.close()
                        return

                key_match = re.search(r"Sec-WebSocket-Key:\s*(\S+)", request)
                if not key_match:
                    client_socket.close()
                    return

                key = key_match.group(1)
                guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
                accept_hash = hashlib.sha1((key + guid).encode('utf-8')).digest()
                accept_key = base64.b64encode(accept_hash).decode('utf-8')

                response = (
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Accept: {accept_key}\r\n\r\n"
                )
                client_socket.send(response.encode('utf-8'))
                
                with self.clients_lock:
                    self.clients.add(client_socket)
                self.log("Client connected to local telemetry WebSocket.")

                try:
                    sync_payload = self.get_setup_engineer_sync_payload()
                    self.broadcast(sync_payload)
                except Exception as e:
                    pass

                while self.running:
                    header = client_socket.recv(2)
                    if not header or len(header) < 2:
                        break
                    
                    second_byte = header[1]
                    masked = (second_byte & 128) != 0
                    payload_len = second_byte & 127
                    
                    if payload_len == 126:
                        payload_len = int.from_bytes(client_socket.recv(2), byteorder='big')
                    elif payload_len == 127:
                        payload_len = int.from_bytes(client_socket.recv(8), byteorder='big')
                        
                    if masked:
                        mask_key = client_socket.recv(4)
                        
                    payload = client_socket.recv(payload_len)
                    if masked:
                        decoded = bytearray(payload_len)
                        for i in range(payload_len):
                            decoded[i] = payload[i] ^ mask_key[i % 4]
                        payload = decoded
                        
                    try:
                        cmd = json.loads(payload.decode('utf-8'))
                        self.process_command(cmd)
                    except Exception as e:
                        pass
            except Exception as e:
                pass
            finally:
                with self.clients_lock:
                    self.clients.discard(client_socket)
                try:
                    client_socket.close()
                except:
                    pass
                self.log("Client disconnected from local telemetry WebSocket.")

        def accept_loop():
            while self.running:
                try:
                    server.settimeout(1.0)
                    client, addr = server.accept()
                    threading.Thread(target=handle_client, args=(client,), daemon=True).start()
                except socket.timeout:
                    continue
                except Exception as e:
                    break

        threading.Thread(target=accept_loop, daemon=True).start()

    def broadcast(self, data):
        payload = json.dumps(data).encode('utf-8')
        payload_len = len(payload)
        
        frame = bytearray()
        frame.append(129)
        
        if payload_len <= 125:
            frame.append(payload_len)
        elif payload_len <= 65535:
            frame.append(126)
            frame.extend(payload_len.to_bytes(2, byteorder='big'))
        else:
            frame.append(127)
            frame.extend(payload_len.to_bytes(8, byteorder='big'))
            
        frame.extend(payload)
        
        closed_clients = []
        with self.clients_lock:
            for client in self.clients:
                try:
                    client.sendall(frame)
                except:
                    closed_clients.append(client)
            for client in closed_clients:
                self.clients.discard(client)

    def process_command(self, cmd):
        action = cmd.get("action")
        if action == "set_team":
            self.config["teamId"] = cmd.get("teamId", "solo")
            self.save_config()
            self.log(f"Target Team Locked: {self.config['teamId']}")
            if self.status_callback:
                self.status_callback("config", self.config)
        elif action == "set_name":
            name = cmd.get("name", "GRiD UP Driver").strip()
            self.config["driverName"] = name
            self.save_config()
            self.log(f"Driver Name Locked: {self.config['driverName']}")
            if self.has_cloud_auth() and name != "GRiD UP Driver":
                if self.register_driver_machine(self.config.get('machineId'), name, self.config.get('driverUid', '')):
                    self.log("Driver Name updated in Cloud registry.")
                else:
                    self.log("Failed to save driver name to Cloud.")
            if self.status_callback:
                self.status_callback("config", self.config)
        elif action == "set_mid":
            self.config["machineId"] = cmd.get("mid", "").upper()
            self.save_config()
            self.log(f"Machine ID Locked: {self.config['machineId']}")
            if self.status_callback:
                self.status_callback("config", self.config)
        elif action == "get_car_setup":
            snap = self.get_car_setup_snapshot(force_refresh=True)
            self.broadcast({
                "type": "car_setup_response",
                "car_setup": snap,
                "is_live": bool(self.ir.is_connected),
                "v": BRIDGE_VERSION
            })
        elif action == "get_setup_engineer_state":
            self.broadcast(self.get_setup_engineer_sync_payload(force_refresh=True))
        elif action in ("check_update", "check_updates"):
            self.check_and_apply_remote_update()

    def _is_allowed_update_url(self, url):
        try:
            parsed = urllib.parse.urlparse(str(url or "").strip())
            if parsed.scheme != "https":
                return False
            host = (parsed.hostname or "").lower()
            path = parsed.path or ""
            if host == "raw.githubusercontent.com" and path.startswith("/euBiZaRe/grid-up-racing-website/"):
                return True
            if host == "github.com" and path.startswith("/euBiZaRe/grid-up-racing-website/"):
                return True
            return False
        except Exception:
            return False

    def _show_update_messagebox(self, text, title="GRiD UP Telemetry Updates", flags=0x40 | 0x40000):
        if sys.platform == "win32" and "--no-tray" not in sys.argv:
            try:
                return ctypes.windll.user32.MessageBoxW(0, str(text), str(title), flags)
            except Exception:
                return 0
        return 0

    def check_and_apply_remote_update(self, show_dialog=False, prompt_if_available=False):
        if not self._cloud_network_allowed() or getattr(self, "is_staging_build", False):
            self.log("[OTA] Automatic OTA updates are disabled in staging/local-only builds.")
            if show_dialog:
                self._show_update_messagebox("Updates are disabled in staging/local-only builds.")
            return

        def worker():
            try:
                self.log("[OTA] Checking for remote updates from GitHub...")
                manifest_url = f"https://raw.githubusercontent.com/euBiZaRe/grid-up-racing-website/master/telemetry-app/version.json?_nocache={int(time.time())}"
                req = urllib.request.Request(manifest_url, headers={'User-Agent': 'GRiD-UP-Telemetry-Client/1.0'})
                with urllib.request.urlopen(req, timeout=8.0) as resp:
                    manifest = json.loads(resp.read().decode('utf-8'))

                remote_ver = str(manifest.get('binary_version') or manifest.get('logic_version') or '0.0.0').strip()
                notes = str(manifest.get('notes', '') or '').strip()
                binary_url = str(manifest.get('binary_url', '') or '').strip()
                expected_bin_sha = str(manifest.get('binary_sha256', '') or '').strip().lower()

                def parse_v(v):
                    return tuple(int(p) for p in re.findall(r'\d+', str(v))) or (0, 0, 0)

                current_v = parse_v(BRIDGE_VERSION)
                target_v = parse_v(remote_ver)

                if target_v > current_v:
                    self.log(f"[OTA] Newer version available: v{remote_ver} (current: v{BRIDGE_VERSION}).")
                    if (show_dialog or prompt_if_available) and sys.platform == "win32" and "--no-tray" not in sys.argv:
                        prompt_msg = (
                            f"A new version of GRiD UP Telemetry is available!\n\n"
                            f"Current: v{BRIDGE_VERSION}\n"
                            f"Latest:  v{remote_ver}\n"
                            + (f"\n{notes}\n" if notes else "")
                            + "\nDownload and install now? (The app will restart automatically.)"
                        )
                        if self._show_update_messagebox(prompt_msg, "GRiD UP Telemetry - Update Available", 0x04 | 0x20 | 0x40000) != 6:
                            return

                    if not self._is_allowed_update_url(binary_url):
                        raise ValueError("Update rejected: untrusted binary_url in manifest.")

                    dl_url = f"{binary_url}{'&' if '?' in binary_url else '?'}_nocache={int(time.time())}"
                    req_bin = urllib.request.Request(dl_url, headers={'User-Agent': 'GRiD-UP-Telemetry-Client/1.0'})
                    with urllib.request.urlopen(req_bin, timeout=60.0) as resp_bin:
                        zip_bytes = resp_bin.read(100 * 1024 * 1024 + 1)
                    if len(zip_bytes) > 100 * 1024 * 1024:
                        raise ValueError("Downloaded update archive exceeds 100MB safety limit.")

                    if expected_bin_sha:
                        if not re.fullmatch(r'[0-9a-f]{64}', expected_bin_sha):
                            raise ValueError("Update rejected: malformed binary_sha256 in manifest.")
                        actual_bin_sha = hashlib.sha256(zip_bytes).hexdigest().lower()
                        if actual_bin_sha != expected_bin_sha:
                            raise ValueError(f"Update archive checksum mismatch: expected {expected_bin_sha[:12]}..., got {actual_bin_sha[:12]}...")

                    local_app_dir = os.path.join(os.environ.get('LOCALAPPDATA', os.path.expanduser('~')), 'GRiD_UP_Telemetry', 'update_tmp')
                    os.makedirs(local_app_dir, exist_ok=True)
                    zip_path = os.path.join(local_app_dir, 'GridUpTelemetryRecorder.zip')
                    with open(zip_path, 'wb') as f:
                        f.write(zip_bytes)

                    new_exe_path = os.path.join(local_app_dir, 'GridUpTelemetryRecorder_new.exe')
                    with zipfile.ZipFile(zip_path, 'r') as zf:
                        exe_member = next((n for n in zf.namelist() if n.lower().endswith('.exe') and '..' not in n and not n.startswith('/')), None)
                        if not exe_member:
                            raise ValueError("Update archive did not contain a valid .exe binary.")
                        exe_bytes = zf.read(exe_member)
                    if len(exe_bytes) < 1024 or not exe_bytes.startswith(b'MZ'):
                        raise ValueError("Extracted update binary is invalid.")
                    with open(new_exe_path, 'wb') as f:
                        f.write(exe_bytes)

                    if getattr(sys, 'frozen', False) and sys.platform == "win32":
                        target_exe = sys.executable
                        pid = os.getpid()
                        bat_path = os.path.join(local_app_dir, 'apply_update.cmd')
                        update_log = os.path.join(local_app_dir, 'update.log')
                        bat_content = (
                            "@echo off\r\n"
                            "setlocal\r\n"
                            f"set \"LOG={update_log}\"\r\n"
                            f"echo [%date% %time%] Starting update to v{remote_ver} (PID={pid}) > \"%LOG%\"\r\n"
                            f"set PID={pid}\r\n"
                            "for /L %%i in (1,1,30) do (\r\n"
                            "  tasklist /FI \"PID eq %PID%\" 2>NUL | find /I \"%PID%\" >NUL\r\n"
                            "  if errorlevel 1 goto wait_unlock\r\n"
                            "  ping -n 2 127.0.0.1 >NUL\r\n"
                            ")\r\n"
                            ":wait_unlock\r\n"
                            "ping -n 2 127.0.0.1 >NUL\r\n"
                            "for /L %%j in (1,1,20) do (\r\n"
                            f"  copy /Y \"{new_exe_path}\" \"{target_exe}\" >> \"%LOG%\" 2>&1\r\n"
                            "  if not errorlevel 1 goto launch_exe\r\n"
                            "  ping -n 2 127.0.0.1 >NUL\r\n"
                            ")\r\n"
                            "echo [%date% %time%] ERROR: Failed to overwrite target exe, launching downloaded update directly >> \"%LOG%\"\r\n"
                            "set \"_MEIPASS2=\"\r\n"
                            "set \"_PYI_APPLICATION_HOME_DIR=\"\r\n"
                            "set \"_PYI_PARENT_PROCESS_LEVEL=\"\r\n"
                            "set \"_PYI_ARCHIVE_FILE=\"\r\n"
                            "set \"_PYI_SPLASH_IPC=\"\r\n"
                            f"powershell -NoProfile -WindowStyle Hidden -Command \"Start-Process -FilePath '{new_exe_path}'\" >> \"%LOG%\" 2>&1 || start \"\" \"{new_exe_path}\"\r\n"
                            "goto cleanup\r\n"
                            ":launch_exe\r\n"
                            f"echo [%date% %time%] Copy succeeded, launching v{remote_ver} >> \"%LOG%\"\r\n"
                            "set \"_MEIPASS2=\"\r\n"
                            "set \"_PYI_APPLICATION_HOME_DIR=\"\r\n"
                            "set \"_PYI_PARENT_PROCESS_LEVEL=\"\r\n"
                            "set \"_PYI_ARCHIVE_FILE=\"\r\n"
                            "set \"_PYI_SPLASH_IPC=\"\r\n"
                            f"powershell -NoProfile -WindowStyle Hidden -Command \"Start-Process -FilePath '{target_exe}'\" >> \"%LOG%\" 2>&1 || start \"\" \"{target_exe}\"\r\n"
                            ":cleanup\r\n"
                            "del \"%~f0\" >NUL 2>&1\r\n"
                        )
                        with open(bat_path, 'w', encoding='utf-8') as f:
                            f.write(bat_content)
                        clean_env = {
                            k: v for k, v in os.environ.items()
                            if not k.startswith("_PYI_") and not k.startswith("_MEIPASS") and k not in ("TCL_LIBRARY", "TK_LIBRARY")
                        }
                        creation_flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
                        subprocess.Popen(['cmd.exe', '/c', bat_path], env=clean_env, creationflags=creation_flags, close_fds=True)
                        self.log(f"[OTA] Installing v{remote_ver} and restarting...")
                        self.running = False
                        if self.status_callback:
                            self.status_callback("exit_for_update", {"version": remote_ver})
                        time.sleep(0.3)
                        os._exit(0)
                        return

                    res_payload = {
                        "type": "update_check_result",
                        "has_update": True,
                        "updated": True,
                        "current_version": remote_ver,
                        "remote_version": remote_ver,
                        "notes": notes,
                        "message": f"Downloaded v{remote_ver} to {new_exe_path}."
                    }
                    if show_dialog:
                        self._show_update_messagebox(f"Downloaded v{remote_ver} to:\n{new_exe_path}")
                else:
                    self.log(f"[OTA] Telemetry Recorder is up to date (v{BRIDGE_VERSION}).")
                    res_payload = {
                        "type": "update_check_result",
                        "has_update": False,
                        "updated": False,
                        "current_version": BRIDGE_VERSION,
                        "remote_version": remote_ver,
                        "notes": notes,
                        "message": f"GRiD UP Telemetry is fully up to date (v{BRIDGE_VERSION})."
                    }
                    if show_dialog:
                        self._show_update_messagebox(res_payload["message"])

                self.broadcast(res_payload)
                if self.status_callback:
                    self.status_callback("update_result", res_payload)

            except Exception as e:
                err_msg = f"Update check failed: {e}"
                self.log(f"[OTA] {err_msg}")
                fail_payload = {
                    "type": "update_check_result",
                    "has_update": False,
                    "updated": False,
                    "error": True,
                    "current_version": BRIDGE_VERSION,
                    "message": err_msg
                }
                self.broadcast(fail_payload)
                if self.status_callback:
                    self.status_callback("update_result", fail_payload)
                if show_dialog:
                    self._show_update_messagebox(err_msg, "GRiD UP Telemetry - Update Error", 0x10 | 0x40000)

        threading.Thread(target=worker, daemon=True).start()

    def get_setup_engineer_sync_payload(self, force_refresh=False):
        saved_sessions = []
        try:
            logs_dir = RACE_LOGS_DIR
            if os.path.exists(logs_dir):
                files = [
                    os.path.join(logs_dir, f)
                    for f in os.listdir(logs_dir)
                    if f.startswith("session_") and f.endswith(".json")
                ]
                files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
                for fpath in files[:15]:
                    try:
                        with open(fpath, "r", encoding="utf-8") as fh:
                            saved_sessions.append(json.load(fh))
                    except Exception:
                        pass
        except Exception:
            pass

        active_log = getattr(self, "race_log", None)
        return {
            "type": "setup_engineer_sync",
            "v": BRIDGE_VERSION,
            "is_live": bool(self.ir.is_connected),
            "active_car_setup": self.get_car_setup_snapshot(force_refresh=force_refresh),
            "active_race_log": active_log,
            "saved_sessions": saved_sessions,
        }

    # --- Telemetry Processing & Sync ---
    @staticmethod
    def _parse_numeric_setting(val):
        if val is None or isinstance(val, bool):
            return None
        if isinstance(val, (int, float)):
            return float(val) if math.isfinite(float(val)) else None
        s = str(val).strip()
        if not s:
            return None
        m = re.search(r'-?\d+(?:\.\d+)?', s)
        if not m:
            return None
        try:
            num = float(m.group(0))
            return num if math.isfinite(num) else None
        except Exception:
            return None

    @classmethod
    def _find_yaml_value(cls, obj, candidate_keys):
        if not isinstance(obj, dict):
            return None
        lower_map = {str(k).lower(): v for k, v in obj.items()}
        for ck in candidate_keys:
            if ck.lower() in lower_map:
                parsed = cls._parse_numeric_setting(lower_map[ck.lower()])
                if parsed is not None:
                    return parsed
        for v in obj.values():
            if isinstance(v, dict):
                found = cls._find_yaml_value(v, candidate_keys)
                if found is not None:
                    return found
        return None

    def _build_live_in_car_electronics(self, raw_car_setup=None):
        bb = self._parse_numeric_setting(self.get_safe('dcBrakeBias', None))
        if bb is None and isinstance(raw_car_setup, dict):
            bb = self._find_yaml_value(raw_car_setup, ('BrakePressureBias', 'BrakeBias', 'FrontBrakeBias'))
        if bb is not None and 0.0 < bb <= 1.0:
            bb = round(bb * 100.0, 2)

        abs_val = self._parse_numeric_setting(self.get_safe('dcABS', None))
        if abs_val is None and self.get_safe('dcABSToggle', None) is not None:
            abs_val = 1.0 if bool(self.get_safe('dcABSToggle', False)) else 0.0
        if abs_val is None and isinstance(raw_car_setup, dict):
            abs_val = self._find_yaml_value(raw_car_setup, ('AbsSetting', 'ABS', 'Abs', 'AntiLockBrakes'))

        tc1 = self._parse_numeric_setting(self.get_safe('dcTractionControl', None))
        if tc1 is None and self.get_safe('dcTractionControlToggle', None) is not None:
            tc1 = 1.0 if bool(self.get_safe('dcTractionControlToggle', False)) else 0.0
        if tc1 is None and isinstance(raw_car_setup, dict):
            tc1 = self._find_yaml_value(raw_car_setup, ('TractionControl', 'TractionControlGain', 'TcLevel', 'TC'))

        tc2 = self._parse_numeric_setting(self.get_safe('dcTractionControl2', None))
        if tc2 is None and isinstance(raw_car_setup, dict):
            tc2 = self._find_yaml_value(raw_car_setup, ('TractionControlSlip', 'TractionControl2', 'TC2'))

        return {
            'dcBrakeBias': round(bb, 1) if bb is not None else None,
            'dcAntiRollFront': self._parse_numeric_setting(self.get_safe('dcAntiRollFront', None)),
            'dcAntiRollRear': self._parse_numeric_setting(self.get_safe('dcAntiRollRear', None)),
            'dcABS': int(round(abs_val)) if abs_val is not None else None,
            'dcTractionControl': int(round(tc1)) if tc1 is not None else None,
            'dcTractionControl2': int(round(tc2)) if tc2 is not None else None,
            'dcWingSetting': self._parse_numeric_setting(self.get_safe('dcWingSetting', None)),
            'LFcoldPressure': round(self.get_safe('LFcoldPressure', 0), 1),
            'RFcoldPressure': round(self.get_safe('RFcoldPressure', 0), 1),
            'LRcoldPressure': round(self.get_safe('LRcoldPressure', 0), 1),
            'RRcoldPressure': round(self.get_safe('RRcoldPressure', 0), 1),
            'LFrideHeight': round(self.get_safe('LFrideHeight', 0) * 1000, 1) if self.get_safe('LFrideHeight', 0) < 1.0 else round(self.get_safe('LFrideHeight', 0), 1),
            'RFrideHeight': round(self.get_safe('RFrideHeight', 0) * 1000, 1) if self.get_safe('RFrideHeight', 0) < 1.0 else round(self.get_safe('RFrideHeight', 0), 1),
            'LRrideHeight': round(self.get_safe('LRrideHeight', 0) * 1000, 1) if self.get_safe('LRrideHeight', 0) < 1.0 else round(self.get_safe('LRrideHeight', 0), 1),
            'RRrideHeight': round(self.get_safe('RRrideHeight', 0) * 1000, 1) if self.get_safe('RRrideHeight', 0) < 1.0 else round(self.get_safe('RRrideHeight', 0), 1),
            'FuelLevel': round(self.get_safe('FuelLevel', 0), 2),
        }

    def get_car_setup_snapshot(self, force_refresh=False):
        now = time.time()
        if (
            not force_refresh
            and hasattr(self, "_cached_car_setup")
            and self._cached_car_setup is not None
            and (now - getattr(self, "_cached_car_setup_ts", 0)) < 2.0
        ):
            cached = dict(self._cached_car_setup)
            cached['liveInCar'] = self._build_live_in_car_electronics(cached.get('garageYaml'))
            return cached

        if not self.ir.is_connected:
            return None

        try:
            raw_car_setup = getattr(self, "_cached_raw_car_setup", None)
            last_yaml_ts = getattr(self, "_cached_raw_car_setup_ts", 0.0)
            if (force_refresh or raw_car_setup is None or (now - last_yaml_ts) >= 5.0) and not getattr(self, "_car_setup_fetch_in_flight", False):
                self._car_setup_fetch_in_flight = True
                def _fetch_car_setup():
                    try:
                        val = self.ir['CarSetup']
                        self._cached_raw_car_setup = val if isinstance(val, dict) else {}
                        self._cached_raw_car_setup_ts = time.time()
                    except Exception:
                        self._cached_raw_car_setup_ts = time.time()
                    finally:
                        self._car_setup_fetch_in_flight = False
                t_setup = threading.Thread(target=_fetch_car_setup, daemon=True)
                t_setup.start()
                if raw_car_setup is None:
                    t_setup.join(timeout=0.15)
                    raw_car_setup = getattr(self, "_cached_raw_car_setup", None)

            driver_info = None
            try:
                driver_info = self.ir['DriverInfo']
            except Exception:
                driver_info = None

            setup_name = "iRacing Garage Setup"
            setup_modified = False
            setup_load_type = "user"
            car_screen_name = "Unknown Car"
            car_path = ""
            my_idx = self.get_safe('PlayerCarIdx', -1)

            if isinstance(driver_info, dict):
                setup_name = driver_info.get('DriverSetupName') or setup_name
                setup_modified = bool(driver_info.get('DriverSetupIsModified', 0))
                setup_load_type = driver_info.get('DriverSetupLoadTypeName') or setup_load_type
                for d in driver_info.get('Drivers', []):
                    if isinstance(d, dict) and d.get('CarIdx') == my_idx:
                        car_screen_name = d.get('CarScreenName') or car_screen_name
                        car_path = d.get('CarPath') or car_path
                        break

            live_dc = self._build_live_in_car_electronics(raw_car_setup)

            snapshot = {
                'setupName': str(setup_name),
                'isModified': setup_modified,
                'loadType': str(setup_load_type),
                'carScreenName': str(car_screen_name),
                'carPath': str(car_path),
                'updateCount': raw_car_setup.get('UpdateCount', 0) if isinstance(raw_car_setup, dict) else 0,
                'garageYaml': raw_car_setup if isinstance(raw_car_setup, dict) else {},
                'liveInCar': live_dc,
                'capturedAt': now,
            }
            self._cached_car_setup = snapshot
            self._cached_car_setup_ts = now
            return snapshot
        except Exception as e:
            self.log(f"CarSetup snapshot warning: {e}")
            return None

    def get_safe(self, key, default_val=0):
        try:
            if key in self.ir.var_headers_names:
                val = self.ir[key]
                return val if val is not None else default_val
        except:
            pass
        return default_val

    def get_array_val(self, array_name, index, default_val=0):
        try:
            arr = self.get_safe(array_name, [])
            if type(arr) in (list, tuple) and index >= 0 and index < len(arr):
                val = arr[index]
                return val if val is not None else default_val
        except Exception as e:
            self.log(f"Error accessing array {array_name} at index {index}: {e}")
        return default_val

    def _diagnose_iracing_status(self):
        sim_status = "Unknown"
        event_status = "Unknown"
        if sys.platform == "win32":
            try:
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with opener.open("http://127.0.0.1:32034/get_sim_status?object=SimStatus", timeout=1.0) as resp:
                    sim_status = resp.read().decode("utf-8", errors="replace").strip()
            except Exception as e:
                sim_status = f"Unreachable ({e})"

            try:
                kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
                h = kernel32.OpenEventW(0x00100000, False, "Local\\IRSDKDataValidEvent")
                if h:
                    kernel32.CloseHandle(h)
                    event_status = "OK (Shared memory event openable)"
                else:
                    err = ctypes.get_last_error()
                    if err == 5:
                        event_status = "ACCESS DENIED (err=5: iRacing is running as Admin — run this app as Admin)"
                    elif err == 2:
                        event_status = "Not Found (err=2: Load into a 3D iRacing session)"
                    else:
                        event_status = f"OpenEventW failed (err={err})"
            except Exception as e:
                event_status = f"Error ({e})"
        return sim_status, event_status

    def _try_startup_iracing(self):
        if self.ir.is_connected:
            return True
        if self.ir.startup():
            return True
        if sys.platform == "win32":
            # Fallback: if a system proxy broke pyirsdk's urlopen(127.0.0.1:32034)
            # or SimStatus is lagging, check shared memory event directly.
            try:
                kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
                h = kernel32.OpenEventW(0x00100000, False, "Local\\IRSDKDataValidEvent")
                if h:
                    kernel32.CloseHandle(h)
                    orig_check = getattr(self.ir, "_check_sim_status", None)
                    if callable(orig_check):
                        self.ir._check_sim_status = lambda: True
                        try:
                            if self.ir.startup():
                                self.log("[iRacing] Connected via direct shared-memory fallback (bypassed SimStatus proxy).")
                                return True
                        finally:
                            self.ir._check_sim_status = orig_check
                else:
                    err = ctypes.get_last_error()
                    now_ts = time.time()
                    if err == 5 and (now_ts - getattr(self, "_last_ir_diag_log_ts", 0.0)) >= 30.0:
                        self._last_ir_diag_log_ts = now_ts
                        self.log("[iRacing] Access denied opening shared memory (err=5). Run GRiD UP Telemetry as Administrator.")
            except Exception:
                pass
        return False

    def get_telemetry_data(self, consume=False):
        if not self._try_startup_iracing():
            return None
            
        try:
            self._loop_stage = "get_telemetry:start"
            f2_times = self.get_safe('CarIdxF2Time', [])
            my_idx = self.get_safe('PlayerCarIdx', -1)
            cam_car_idx = self.get_safe('CamCarIdx', -1)
            is_player_on_track = bool(self.get_safe('IsOnTrack', False))

            # Spectating detection:
            # If camera is focused on another car, or player is not actively on track:
            is_spectating = False
            target_car_idx = my_idx
            if cam_car_idx is not None and cam_car_idx >= 0:
                if cam_car_idx != my_idx or not is_player_on_track:
                    target_car_idx = cam_car_idx
                    is_spectating = True

            if target_car_idx < 0 and my_idx >= 0:
                target_car_idx = my_idx
                is_spectating = False

            self.is_spectating_active = is_spectating

            gap_ahead = "--"
            gap_behind = "--"
            ref_idx = target_car_idx if target_car_idx >= 0 else my_idx
            if type(f2_times) in (list, tuple) and len(f2_times) > 0 and ref_idx >= 0:
                ahead = [t for i, t in enumerate(f2_times) if t > 0 and i != ref_idx]
                behind = [t for i, t in enumerate(f2_times) if t < 0 and i != ref_idx]
                if ahead: gap_ahead = f"+{round(min(ahead), 1)}"
                if behind: gap_behind = f"{round(max(behind), 1)}"

            # Weekend / Track info
            self._loop_stage = "get_telemetry:weekend_info"
            weekend_info = self.ir['WeekendInfo']
            track_id = 1
            track_name = 'iRacing UI'
            raw_subsession_id = None
            if weekend_info:
                track_id = weekend_info.get('TrackID') or weekend_info.get('trackID') or 1
                track_name = weekend_info.get('TrackName') or weekend_info.get('trackName') or 'iRacing'
                raw_subsession_id = weekend_info.get('SubSessionID')

            sub_session_num = 0
            session_type = "Practice"
            try:
                sub_session_num = int(self.get_safe('SessionNum', 0) or 0)
                if weekend_info and hasattr(self.ir, 'session_info_dict') and isinstance(self.ir.session_info_dict, dict):
                    sessions = self.ir.session_info_dict.get('SessionInfo', {}).get('Sessions', [])
                    if isinstance(sessions, list) and 0 <= sub_session_num < len(sessions):
                        session_type = str(sessions[sub_session_num].get('SessionType', 'Practice') or 'Practice')
            except Exception:
                pass

            try:
                parsed_sub_id = int(raw_subsession_id) if raw_subsession_id is not None else -1
            except (TypeError, ValueError):
                parsed_sub_id = -1

            if parsed_sub_id > 0:
                if session_type.strip().lower() == 'race':
                    sid = str(parsed_sub_id)
                else:
                    sid = f"{parsed_sub_id}_s{sub_session_num}"
                session_key = (parsed_sub_id, sub_session_num, session_type)
            else:
                offline_key = ('offline', sub_session_num, session_type)
                if not getattr(self, '_offline_session_id', None) or getattr(self, '_offline_session_meta_key', None) != offline_key:
                    cur_lap_arr = self.get_safe('CarIdxLap', [])
                    cur_p_idx = self.get_safe('PlayerCarIdx', -1)
                    cur_p_lap = cur_lap_arr[cur_p_idx] if (type(cur_lap_arr) in (list, tuple) and 0 <= cur_p_idx < len(cur_lap_arr)) else self.get_safe('Lap', 0)
                    recovered_off_sid = self._find_resumable_offline_sid(
                        sub_session_num,
                        session_type,
                        (weekend_info or {}).get('TrackID', 1),
                        cur_p_lap,
                    )
                    self._offline_session_id = recovered_off_sid or f"offline_{time.strftime('%Y%m%d_%H%M%S', time.gmtime())}_{uuid.uuid4().hex[:8]}"
                    self._offline_session_meta_key = offline_key
                sid = self._offline_session_id
                session_key = (sid, sub_session_num, session_type)

            raw_tl = str((weekend_info or {}).get('TrackLength') or '4000 m').strip()
            tl_parts = raw_tl.split()
            track_len_str = tl_parts[0] if tl_parts else '4000'
            track_len_unit = tl_parts[1] if len(tl_parts) > 1 else 'm'
            try:
                track_len = float(track_len_str)
                if 'km' in track_len_unit.lower(): track_len *= 1000
                elif 'mi' in track_len_unit.lower(): track_len *= 1609.34
            except:
                track_len = 4000

            # Drivers Info & Arrays
            self._loop_stage = "get_telemetry:driver_info"
            drivers = {}
            driver_info = self.ir['DriverInfo']
            
            pos_arr = self.get_safe('CarIdxPosition', [])
            class_pos_arr = self.get_safe('CarIdxClassPosition', [])
            lap_arr = self.get_safe('CarIdxLap', [])
            last_lap_arr = self.get_safe('CarIdxLastLapTime', [])
            best_lap_arr = self.get_safe('CarIdxBestLapTime', [])
            track_surface_arr = self.get_safe('CarIdxTrackSurface', [])
            lap_dist_arr = self.get_safe('CarIdxLapDistPct', [])
            gear_arr = self.get_safe('CarIdxGear', [])
            rpm_arr = self.get_safe('CarIdxRPM', [])

            # Flags resolution & bitmasks
            session_flags = int(self.get_safe('SessionFlags', 0))
            car_idx_flags_arr = self.get_safe('CarIdxSessionFlags', [])

            FLAG_CHECKERED = 0x00000001
            FLAG_WHITE = 0x00000002
            FLAG_GREEN = 0x00000004
            FLAG_YELLOW = 0x00000008
            FLAG_RED = 0x00000010
            FLAG_BLUE = 0x00000020
            FLAG_DEBRIS = 0x00000040
            FLAG_YELLOW_WAVING = 0x00000100
            FLAG_CAUTION = 0x00004000
            FLAG_CAUTION_WAVING = 0x00008000
            FLAG_BLACK = 0x00010000        # Black Flag (penalty / drive-through / stop-and-go)
            FLAG_DISQUALIFY = 0x00020000   # Disqualified
            FLAG_SERVICIBLE = 0x00040000   # Serviceable in pit
            FLAG_FURLED = 0x00080000       # Furled Black Flag (Black & White warning)
            FLAG_REPAIR = 0x00100000       # Meatball Flag (Mechanical defect, pit repair required)

            def decode_flags(f_val):
                res = []
                if not f_val:
                    return res
                if f_val & FLAG_REPAIR:
                    res.append('meatball')
                if f_val & FLAG_BLACK:
                    res.append('black')
                if f_val & FLAG_DISQUALIFY:
                    res.append('dq')
                if f_val & FLAG_FURLED:
                    res.append('black_white')
                if f_val & FLAG_BLUE:
                    res.append('blue')
                if f_val & (FLAG_YELLOW | FLAG_YELLOW_WAVING | FLAG_CAUTION | FLAG_CAUTION_WAVING):
                    res.append('yellow')
                return res

            if not hasattr(self, 'car_prev_progress'):
                self.car_prev_progress = {}
                self.car_prev_time = time.time()
            if not hasattr(self, 'driver_last_valid_pos'):
                self.driver_last_valid_pos = {}

            now_ts = time.time()
            dt = max(0.01, now_ts - getattr(self, 'car_prev_time', now_ts - 0.1))

            target_driver_meta = None
            if driver_info and 'Drivers' in driver_info:
                for d in driver_info['Drivers']:
                    idx = d['CarIdx']
                    if idx == target_car_idx:
                        target_driver_meta = d

                    # Skip pace car or ghost slots
                    if d.get('IsPaceCar', False) or d.get('UserName') == 'Pace Car' or not d.get('UserName'):
                        continue

                    dist = lap_dist_arr[idx] if (type(lap_dist_arr) in (list, tuple) and idx < len(lap_dist_arr)) else -1.0
                    surface = track_surface_arr[idx] if (type(track_surface_arr) in (list, tuple) and idx < len(track_surface_arr)) else -1
                    pit_arr_tmp = self.get_safe('CarIdxOnPitRoad', [])
                    if type(pit_arr_tmp) in (list, tuple) and idx < len(pit_arr_tmp) and pit_arr_tmp[idx] is not None:
                        is_on_pit = bool(pit_arr_tmp[idx])
                    else:
                        is_on_pit = (surface == 1)  # 1 = in_pit_stall (3 = on_track!)
                    
                    raw_pos = pos_arr[idx] if (type(pos_arr) in (list, tuple) and idx < len(pos_arr)) else 0
                    raw_class_pos = class_pos_arr[idx] if (type(class_pos_arr) in (list, tuple) and idx < len(class_pos_arr)) else 0
                    raw_lap = lap_arr[idx] if (type(lap_arr) in (list, tuple) and idx < len(lap_arr)) else 0
                    driver_last = last_lap_arr[idx] if (type(last_lap_arr) in (list, tuple) and idx < len(last_lap_arr)) else -1.0
                    driver_best = best_lap_arr[idx] if (type(best_lap_arr) in (list, tuple) and idx < len(best_lap_arr)) else -1.0
                    driver_gear = gear_arr[idx] if (type(gear_arr) in (list, tuple) and idx < len(gear_arr)) else 0
                    driver_rpm = rpm_arr[idx] if (type(rpm_arr) in (list, tuple) and idx < len(rpm_arr)) else 0.0
                    f2_val = f2_times[idx] if (type(f2_times) in (list, tuple) and idx < len(f2_times)) else 0.0

                    # Position persistence & anti-flicker
                    cached_pos = self.driver_last_valid_pos.get(idx, {'pos': 99, 'classPos': 99, 'lap': 0})
                    if raw_pos > 0:
                        cached_pos['pos'] = raw_pos
                    driver_pos = cached_pos['pos']

                    if raw_class_pos > 0:
                        cached_pos['classPos'] = raw_class_pos
                    driver_class_pos = cached_pos['classPos']

                    if raw_lap > 0:
                        cached_pos['lap'] = raw_lap
                    driver_lap = cached_pos['lap']
                    self.driver_last_valid_pos[idx] = cached_pos

                    # Per-driver flags
                    car_flags = 0
                    if type(car_idx_flags_arr) in (list, tuple) and idx < len(car_idx_flags_arr):
                        car_flags = int(car_idx_flags_arr[idx] or 0)
                    elif idx == target_car_idx or idx == my_idx:
                        car_flags = session_flags

                    driver_flags = decode_flags(car_flags)

                    # Speed estimation (use direct SDK Speed for player; smoothed progress delta for other cars)
                    if not hasattr(self, 'car_prev_speed'):
                        self.car_prev_speed = {}
                    if not hasattr(self, 'car_prev_speed_ts'):
                        self.car_prev_speed_ts = {}
                    if not hasattr(self, 'car_prev_speed_prog'):
                        self.car_prev_speed_prog = {}

                    car_speed = self.car_prev_speed.get(idx, 0.0)
                    if idx == my_idx and not is_spectating:
                        sdk_spd = float(self.get_safe('Speed', 0.0) or 0.0)
                        car_speed = round(max(0.0, sdk_spd), 2)
                        self.car_prev_speed[idx] = car_speed
                    else:
                        prev_sp_p = self.car_prev_speed_prog.get(idx, dist)
                        prev_sp_t = self.car_prev_speed_ts.get(idx, now_ts)
                        sp_dt = now_ts - prev_sp_t
                        if dist >= 0 and prev_sp_p >= 0 and sp_dt >= 0.05 and track_len > 0:
                            d_prog = dist - prev_sp_p
                            if d_prog < -0.5:
                                d_prog += 1.0  # crossed finish line
                            if 0.00001 < d_prog < 0.2:
                                car_speed = round((d_prog * track_len) / sp_dt, 2)
                                self.car_prev_speed[idx] = car_speed
                            elif d_prog == 0.0 and sp_dt > 0.5:
                                car_speed = 0.0
                                self.car_prev_speed[idx] = 0.0
                            self.car_prev_speed_prog[idx] = dist
                            self.car_prev_speed_ts[idx] = now_ts
                        elif idx not in self.car_prev_speed_ts and dist >= 0:
                            self.car_prev_speed_prog[idx] = dist
                            self.car_prev_speed_ts[idx] = now_ts

                    if dist >= 0:
                        self.car_prev_progress[idx] = dist

                    clean_progress = dist if dist >= 0 else self.car_prev_progress.get(idx, 0.0)

                    # iRating, Licence Class, SR, and CustID extraction
                    irating_raw = d.get('IRating', 0)
                    try:
                        irating_val = int(irating_raw) if irating_raw is not None else 0
                    except (ValueError, TypeError):
                        irating_val = 0

                    user_id_raw = d.get('UserID', d.get('CustID', 0))
                    try:
                        user_id_val = int(user_id_raw) if user_id_raw is not None else 0
                    except (ValueError, TypeError):
                        user_id_val = 0

                    lic_str = str(d.get('LicString', '') or '').strip()
                    try:
                        lic_level = int(d.get('LicLevel', 0) or 0)
                    except:
                        lic_level = 0

                    try:
                        lic_sub_level = int(d.get('LicSubLevel', 0) or 0)
                    except:
                        lic_sub_level = 0

                    lic_class = None
                    if lic_str:
                        u_str = lic_str.upper()
                        if 'PRO' in u_str or 'PWC' in u_str or u_str.startswith('P '):
                            lic_class = 'PRO'
                        elif 'CLASS A' in u_str or u_str.startswith('A ') or u_str == 'A':
                            lic_class = 'A'
                        elif 'CLASS B' in u_str or u_str.startswith('B ') or u_str == 'B':
                            lic_class = 'B'
                        elif 'CLASS C' in u_str or u_str.startswith('C ') or u_str == 'C':
                            lic_class = 'C'
                        elif 'CLASS D' in u_str or u_str.startswith('D ') or u_str == 'D':
                            lic_class = 'D'
                        elif 'ROOKIE' in u_str or u_str.startswith('R ') or u_str == 'R':
                            lic_class = 'R'

                    if not lic_class:
                        # Scaled or fast-track thresholds (>=9)
                        if lic_level >= 20:
                            lic_class = 'PRO'
                        elif lic_level >= 17:
                            lic_class = 'A'
                        elif lic_level >= 13:
                            lic_class = 'B'
                        elif lic_level >= 9:
                            lic_class = 'C'
                        # Standard iRacing SDK LicLevel (1=R, 2=D, 3=C, 4=B, 5=A, 6=Pro)
                        elif lic_level >= 6:
                            lic_class = 'PRO'
                        elif lic_level == 5:
                            lic_class = 'A'
                        elif lic_level == 4:
                            lic_class = 'B'
                        elif lic_level == 3:
                            lic_class = 'C'
                        elif lic_level == 2:
                            lic_class = 'D'
                        else:
                            lic_class = 'R'

                    sr_val = 0.0
                    if lic_sub_level > 0:
                        sr_val = round(lic_sub_level / 100.0, 2)
                    elif lic_str:
                        m = re.search(r'\b([0-4]\.\d{1,2})\b', lic_str)
                        if m:
                            try:
                                sr_val = float(m.group(1))
                            except:
                                pass

                    drivers[str(idx)] = {
                        'name': d['UserName'],
                        'carNum': d['CarNumber'],
                        'classId': d['CarClassID'],
                        'className': d.get('CarClassShortName', str(d['CarClassID'])),
                        'classColor': hex(d['CarClassColor'])[2:].zfill(6),
                        'carPath': d.get('CarPath', ''),
                        'progress': clean_progress,
                        'surface': surface,
                        'inPit': is_on_pit,
                        'pos': driver_pos,
                        'classPos': driver_class_pos,
                        'lap': driver_lap,
                        'lastLap': driver_last,
                        'bestLap': driver_best,
                        'gear': driver_gear,
                        'rpm': round(driver_rpm),
                        'speed': car_speed,
                        'isPlayer': idx == my_idx,
                        'f2Time': f2_val,
                        'inc': d.get('CurDriverIncidentCount', 0),
                        'flags': driver_flags,
                        'flagBitmask': car_flags,
                        'irating': irating_val,
                        'licClass': lic_class,
                        'licLevel': lic_level,
                        'licSubLevel': lic_sub_level,
                        'sr': sr_val,
                        'licString': lic_str or f"{lic_class} {sr_val:.2f}",
                        'userId': user_id_val,
                        'projIR': 0,
                        'gap': 0.0,
                        'gapStr': 'LEADER',
                        'delta': 0.0,
                        'deltaStr': '-'
                    }

                # Multi-player class-based Elo Projected iRating & Real-time Gap/Delta
                class_groups = {}
                for d_idx_str, d_obj in drivers.items():
                    cid = d_obj.get('classId', 0)
                    if cid not in class_groups:
                        class_groups[cid] = []
                    class_groups[cid].append(d_obj)

                for cid, c_drivers in class_groups.items():
                    # Sort drivers strictly by class running position
                    c_drivers.sort(key=lambda x: (x.get('classPos', 999) if x.get('classPos', 0) > 0 else 999, -(float(x.get('lap', 0)) + float(x.get('progress', 0.0)))))

                    # 1. Real-time Gap to Class Leader & Interval Delta to Car Ahead
                    if len(c_drivers) > 0:
                        class_leader = c_drivers[0]
                        lead_dist = float(class_leader.get('lap', 0)) + float(class_leader.get('progress', 0.0))
                        
                        valid_laps = [dr['bestLap'] for dr in c_drivers if dr.get('bestLap', 0) > 15]
                        if not valid_laps:
                            valid_laps = [dr['lastLap'] for dr in c_drivers if dr.get('lastLap', 0) > 15]
                        bench_lap = (sum(valid_laps) / len(valid_laps)) if valid_laps else 90.0

                        for idx_in_cls, dr in enumerate(c_drivers):
                            c_pos = dr.get('classPos', idx_in_cls + 1)
                            if c_pos <= 0:
                                c_pos = idx_in_cls + 1

                            if idx_in_cls == 0 or c_pos == 1:
                                dr['gap'] = 0.0
                                dr['gapStr'] = 'LEADER'
                                dr['delta'] = 0.0
                                dr['deltaStr'] = '-'
                            else:
                                car_dist = float(dr.get('lap', 0)) + float(dr.get('progress', 0.0))
                                diff_lead = max(0.0, lead_dist - car_dist)

                                if diff_lead >= 1.0:
                                    laps_down = int(math.floor(diff_lead))
                                    dr['gap'] = round(diff_lead * bench_lap, 1)
                                    dr['gapStr'] = f"+{laps_down} LAP" if laps_down == 1 else f"+{laps_down} LAPS"
                                else:
                                    gap_sec = round(diff_lead * bench_lap, 1)
                                    dr['gap'] = gap_sec
                                    dr['gapStr'] = f"+{gap_sec:.1f}s"

                                ahead_dr = c_drivers[idx_in_cls - 1]
                                ahead_dist = float(ahead_dr.get('lap', 0)) + float(ahead_dr.get('progress', 0.0))
                                diff_ahead = max(0.0, ahead_dist - car_dist)

                                if diff_ahead >= 1.0:
                                    dr['delta'] = round(diff_ahead * bench_lap, 1)
                                    dr['deltaStr'] = f"+{int(math.floor(diff_ahead))} L"
                                else:
                                    int_sec = round(diff_ahead * bench_lap, 1)
                                    dr['delta'] = int_sec
                                    dr['deltaStr'] = f"+{int_sec:.1f}s"

                    # 2. Elo Projected iRating
                    ranked = [dr for dr in c_drivers if dr.get('irating', 0) > 0]
                    n_ranked = len(ranked)
                    if n_ranked <= 1:
                        for dr in c_drivers:
                            dr['projIR'] = 0
                        continue

                    # Official multi-player Elo split scaling: K = 200.0 / n_ranked
                    k_factor = 200.0 / n_ranked
                    for i_dr in ranked:
                        r_i = i_dr['irating']
                        pos_i = i_dr.get('classPos', 999)
                        if pos_i <= 0:
                            pos_i = 999

                        expected_score = 0.0
                        actual_score = 0.0

                        for j_dr in ranked:
                            if j_dr is i_dr:
                                continue
                            r_j = j_dr['irating']
                            pos_j = j_dr.get('classPos', 999)
                            if pos_j <= 0:
                                pos_j = 999

                            p_ij = 1.0 / (1.0 + (10.0 ** ((r_j - r_i) / 400.0)))
                            expected_score += p_ij

                            if pos_i < pos_j:
                                actual_score += 1.0
                            elif pos_i == pos_j:
                                actual_score += 0.5

                        proj_delta = int(round(k_factor * (actual_score - expected_score)))
                        i_dr['projIR'] = proj_delta

            self.car_prev_time = now_ts
            self._loop_stage = "get_telemetry:freeze_buffer"
            self.ir.freeze_var_buffer_latest()

            fuel_current = self.get_safe('FuelLevel', 0)
            current_lap_num = self.get_safe('Lap', 0)

            # Target Car telemetry resolution
            target_name = target_driver_meta['UserName'] if target_driver_meta else self.config.get('driverName', 'Active Driver')
            target_car_num = target_driver_meta['CarNumber'] if target_driver_meta else self.get_safe('CarNumber', '-')

            target_pos = class_pos_arr[target_car_idx] if (type(class_pos_arr) in (list, tuple) and target_car_idx < len(class_pos_arr) and class_pos_arr[target_car_idx] > 0) else (pos_arr[target_car_idx] if (type(pos_arr) in (list, tuple) and target_car_idx < len(pos_arr)) else 0)
            target_lap = lap_arr[target_car_idx] if (type(lap_arr) in (list, tuple) and target_car_idx < len(lap_arr)) else current_lap_num
            target_progress = lap_dist_arr[target_car_idx] if (type(lap_dist_arr) in (list, tuple) and target_car_idx < len(lap_dist_arr) and lap_dist_arr[target_car_idx] >= 0) else round(self.get_safe('LapDistPct', 0), 5)
            target_last_lap = last_lap_arr[target_car_idx] if (type(last_lap_arr) in (list, tuple) and target_car_idx < len(last_lap_arr)) else -1.0
            target_best_lap = best_lap_arr[target_car_idx] if (type(best_lap_arr) in (list, tuple) and target_car_idx < len(best_lap_arr)) else -1.0

            target_gear = gear_arr[target_car_idx] if (type(gear_arr) in (list, tuple) and target_car_idx < len(gear_arr)) else self.get_safe('Gear', 0)
            target_rpm = rpm_arr[target_car_idx] if (type(rpm_arr) in (list, tuple) and target_car_idx < len(rpm_arr)) else self.get_safe('RPM', 0)

            # Speed
            if not is_spectating:
                target_speed = round(max(0.0, float(self.get_safe('Speed', 0.0) or 0.0)), 2)
            else:
                target_speed = drivers.get(str(target_car_idx), {}).get('speed', 0.0)

            # Delta to fastest lap
            delta = 0.0
            if not is_spectating and self.get_safe('LapDeltaToBestLap') is not None:
                delta = round(self.get_safe('LapDeltaToBestLap', 0.0), 3)
            elif target_best_lap > 15.0 and target_last_lap > 15.0:
                delta = round(target_last_lap - target_best_lap, 3)

            # --- TELEMETRY STATE MACHINE ---
            if not self.ir.is_connected:
                telemetry_state = "DISCONNECTED"
            elif my_idx < 0:
                telemetry_state = "WAITING"
            elif not is_spectating and is_player_on_track:
                telemetry_state = "DRIVING"
            elif is_spectating:
                telemetry_state = "SPOTTING"
            else:
                telemetry_state = "WAITING"

            # --- FUEL MEASUREMENT & RESOLUTION (DRIVING & SPOTTING) ---
            raw_fuel = self.get_safe('FuelLevel', None)
            raw_fuel_pct = self.get_safe('FuelLevelPct', None)
            sdk_fuel_per_hour = self.get_safe('FuelUsePerHour', 0.0)

            # Automatic car tank capacity and class discovery
            target_car_name = target_driver_meta.get('CarScreenName', '') if target_driver_meta else ''
            target_class = target_driver_meta.get('CarClassShortName', '') if target_driver_meta else ''
            target_car_str = f"{target_car_name} {target_class}".lower()
            self._loop_stage = "get_telemetry:car_setup"
            car_setup_snap = self.get_car_setup_snapshot()
            fuel_capacity = resolve_fuel_capacity(
                driver_info,
                target_car_str=target_car_str,
                car_setup_snap=car_setup_snap,
                is_spectating=is_spectating,
            )

            # Class-specific fuel consumption benchmark based on track length
            track_km = track_len / 1000.0 if track_len > 500 else 7.004
            if fuel_capacity == 75.0:  # LMP2
                default_burn = round(track_km * 0.25, 2)  # ~1.75L at Spa
            elif fuel_capacity == 110.0 and ('gtp' in target_car_str or 'lmdh' in target_car_str):
                default_burn = round(track_km * 0.31, 2)  # ~2.17L at Spa
            elif fuel_capacity >= 115.0:  # GT3
                default_burn = round(track_km * 0.40, 2)  # ~2.80L at Spa
            else:
                default_burn = round(track_km * 0.33, 2)

            pit_road_arr = self.get_safe('CarIdxOnPitRoad', [])
            has_pit_road = type(pit_road_arr) in (list, tuple) and 0 <= target_car_idx < len(pit_road_arr) and pit_road_arr[target_car_idx] is not None
            has_surface = type(track_surface_arr) in (list, tuple) and 0 <= target_car_idx < len(track_surface_arr) and track_surface_arr[target_car_idx] is not None
            target_surface = int(track_surface_arr[target_car_idx]) if has_surface else -1
            # Pit lane (CarIdxOnPitRoad) or pit stall (TrkLoc.in_pit_stall == 1); approaching_pits (2) is NOT on pit road.
            is_on_pit_road = (bool(pit_road_arr[target_car_idx]) if has_pit_road else False) or (target_surface == 1)

            target_fuel = None
            fuel_data_valid = False
            fuel_is_estimated = False

            # Only read live FuelLevel when driving or when the player's own car telemetry is populated
            if not is_spectating and raw_fuel is not None and float(raw_fuel) >= 0.0:
                target_fuel = round(float(raw_fuel), 2)
                fuel_data_valid = True
            elif is_spectating and target_car_idx == my_idx and raw_fuel is not None and float(raw_fuel) > 0.05:
                target_fuel = round(float(raw_fuel), 2)
                fuel_data_valid = True
            else:
                if is_spectating:
                    telemetry_state = "LIMITED_DATA"

            # Compute percentage (None when fuel unavailable)
            if fuel_data_valid and fuel_capacity > 0 and target_fuel is not None and target_fuel > 0:
                target_fuel_pct = round((target_fuel / fuel_capacity) * 100.0, 1)
            elif not is_spectating and raw_fuel_pct is not None and raw_fuel_pct > 0:
                target_fuel_pct = round(raw_fuel_pct * 100.0, 1)
            else:
                target_fuel_pct = None

            # --- PER-DRIVER FUEL TRACKING ENGINE ---
            if not hasattr(self, 'driver_fuel_trackers'):
                self.driver_fuel_trackers = {}

            driver_key = f"{target_car_idx}_{target_name}"
            if driver_key not in self.driver_fuel_trackers:
                self.driver_fuel_trackers[driver_key] = {
                    'car_idx': target_car_idx,
                    'car_num': target_car_num,
                    'driver_name': target_name,
                    'last_fuel': target_fuel if (fuel_data_valid and target_fuel is not None) else 0.0,
                    'estimated_fuel': 0.0,
                    'fuel_is_estimated': False,
                    'last_lap': target_lap,
                    'last_lap_time': target_last_lap,
                    'stint_start_lap': target_lap,
                    'is_on_pit_road': is_on_pit_road,
                    'lap_had_pit': bool(is_on_pit_road),
                    'lap_had_caution': False,
                    'lap_consumptions': [],
                    'lap_times': [target_last_lap] if target_last_lap > 15 else [],
                    'refuel_events': [],
                    'last_update_ts': time.time()
                }

            self._loop_stage = "get_telemetry:fuel_tracker"
            tracker = self.driver_fuel_trackers[driver_key]
            session_flags = self.get_safe('SessionFlags', 0) or 0
            fuel_valid_for_tracker = bool(fuel_data_valid and target_fuel is not None)
            tracker_fuel_result = update_driver_fuel_tracker(
                tracker,
                target_lap=target_lap,
                target_fuel=target_fuel,
                target_last_lap=target_last_lap,
                fuel_capacity=fuel_capacity,
                default_burn=default_burn,
                fuel_is_estimated=False,
                fuel_data_valid=fuel_valid_for_tracker,
                is_on_pit_road=is_on_pit_road,
                session_flags=session_flags,
                log_fn=self.log,
                car_num=target_car_num,
                driver_name=target_name,
            )
            if fuel_valid_for_tracker:
                target_fuel = tracker_fuel_result

            # Multi-period rolling averages
            c_history = tracker['lap_consumptions']
            c_count = len(c_history)
            avg_3 = round(sum(c_history[-3:]) / len(c_history[-3:]), 3) if c_count >= 3 else (c_history[-1] if c_count > 0 else 0.0)
            avg_5 = round(sum(c_history[-5:]) / len(c_history[-5:]), 3) if c_count >= 5 else (round(sum(c_history) / c_count, 3) if c_count > 0 else 0.0)
            avg_10 = round(sum(c_history[-10:]) / len(c_history[-10:]), 3) if c_count >= 10 else (round(sum(c_history) / c_count, 3) if c_count > 0 else 0.0)

            # Primary consumption rate (5-lap default)
            primary_avg_consumption = avg_5 if avg_5 > 0.1 else (avg_3 if avg_3 > 0.1 else (c_history[-1] if c_count > 0 else 0.0))

            # Lap time calculation for fuel rates (never invent 90s default)
            t_history = tracker['lap_times']
            avg_lap_time = round(sum(t_history[-5:]) / len(t_history[-5:]), 3) if len(t_history) >= 1 else (target_last_lap if target_last_lap > 15.0 else 0.0)

            # Fuel per hour (L/h)
            calc_fuel_per_hour = 0.0
            if not is_spectating and sdk_fuel_per_hour and sdk_fuel_per_hour > 0.5:
                calc_fuel_per_hour = round(float(sdk_fuel_per_hour), 2)
            elif primary_avg_consumption > 0.1 and avg_lap_time > 15.0:
                calc_fuel_per_hour = round((primary_avg_consumption / avg_lap_time) * 3600.0, 2)

            # Time remaining on tank (seconds) & Laps remaining
            time_remaining_sec = None if not fuel_data_valid else 0.0
            laps_remaining = None if not fuel_data_valid else 0.0
            if fuel_data_valid and target_fuel is not None and target_fuel > 0:
                if primary_avg_consumption > 0.05:
                    laps_remaining = round(target_fuel / primary_avg_consumption, 1)
                if calc_fuel_per_hour > 0.5:
                    time_remaining_sec = round((target_fuel / calc_fuel_per_hour) * 3600.0, 1)
                elif laps_remaining and laps_remaining > 0 and avg_lap_time > 15.0:
                    time_remaining_sec = round(laps_remaining * avg_lap_time, 1)

            self.fuel_history = c_history[-5:] if c_history else []

            # ABS Intervention
            is_abs = False
            try:
                if 'BrakeABSactive' in self.ir.var_headers_names:
                    is_abs = bool(self.ir['BrakeABSactive'])
                if not is_abs:
                    brake_raw = self.ir['BrakeRaw']
                    brake_actual = self.ir['Brake']
                    if brake_raw is not None and brake_actual is not None:
                        if brake_raw > (brake_actual + 0.05) and brake_actual > 0.1:
                            is_abs = True
            except:
                pass

            self._loop_stage = "get_telemetry:accum_lock"
            with self.accum_lock:
                if consume:
                    self.accum_throttle = []
                    self.accum_brake = []

            raw_thr = self.get_safe('Throttle', None)
            raw_brk_applied = self.get_safe('Brake', None)
            raw_brk_pedal = self.get_safe('BrakeRaw', None)
            current_throttle = float(raw_thr) if raw_thr is not None else 0.0
            current_brake = float(raw_brk_applied) if raw_brk_applied is not None else (float(raw_brk_pedal) if raw_brk_pedal is not None else 0.0)
            current_brake_raw = float(raw_brk_pedal) if raw_brk_pedal is not None else current_brake

            # Pedals
            if not is_spectating and is_player_on_track:
                target_throttle = round(max(0.0, min(100.0, current_throttle * 100.0)), 1)
                target_brake = round(max(0.0, min(100.0, current_brake * 100.0)), 1)
                target_brake_applied = target_brake
                target_brake_raw = round(max(0.0, min(100.0, current_brake_raw * 100.0)), 1)
                target_abs = is_abs
            else:
                target_throttle = 0.0
                target_brake = 0.0
                target_brake_applied = 0.0
                target_brake_raw = 0.0
                target_abs = False

            telemetry_source = 'LOCAL_DRIVING' if (not is_spectating and is_player_on_track) else ('LOCAL_SPOTTING' if fuel_data_valid else 'LIMITED_DATA')

            telemetry = {
                'speed': target_speed,
                'rpm': int(target_rpm),
                'gear': target_gear,
                'throttle': target_throttle,
                'brake': target_brake,
                'brake_applied': target_brake_applied,
                'brake_raw': target_brake_raw,
                'fuel': target_fuel,
                'fuel_capacity': fuel_capacity,
                'fuel_pct': target_fuel_pct,
                'fuel_per_lap': primary_avg_consumption,
                'fuel_avg_3': avg_3,
                'fuel_avg_5': avg_5,
                'fuel_avg_10': avg_10,
                'fuel_per_hour': calc_fuel_per_hour,
                'fuel_per_hour_sdk': round(float(sdk_fuel_per_hour), 2) if sdk_fuel_per_hour else 0.0,
                'fuel_time_rem': time_remaining_sec,
                'fuel_laps_rem': laps_remaining,
                'fuel_data_valid': fuel_data_valid,
                'fuel_is_estimated': fuel_is_estimated,
                'lap_had_pit': bool(tracker.get('completed_lap_had_pit', tracker.get('lap_had_pit', False))) if not is_spectating else False,
                'lap_had_caution': bool(tracker.get('completed_lap_had_caution', tracker.get('lap_had_caution', False))) if not is_spectating else False,
                'pit_caution_valid': bool(not is_spectating and (has_pit_road or has_surface)),
                'fuel_history': c_history[-10:],
                'avg_lap_time': avg_lap_time,
                'telemetry_state': telemetry_state,
                'telemetry_source': telemetry_source,
                'lap': target_lap,
                'position': target_pos,
                'track_temp': round(self.get_safe('TrackTemp', 0), 1),
                'air_temp': round(self.get_safe('AirTemp', 0), 1),
                'wind_vel': round(self.get_safe('WindVel', 0) * 3.6, 1),
                'wind_dir': round(self.get_safe('WindDir', 0), 2),
                'timestamp': time.time(),
                'abs': target_abs,
                'gap_ahead': gap_ahead,
                'gap_behind': gap_behind,
                'steering': round(self.get_safe('SteeringWheelAngle', 0), 3) if not is_spectating else 0.0,
                'delta': delta,
                'progress': target_progress,
                'lat': self.get_safe('Lat', 0) or self.get_safe('PlayerCarLat', 0),
                'lon': self.get_safe('Lon', 0) or self.get_safe('PlayerCarLon', 0),
                'health': {
                    'oilTemp': round(self.get_safe('OilTemp', 0), 1),
                    'waterTemp': round(self.get_safe('WaterTemp', 0), 1),
                    'oilPress': round(self.get_safe('OilPress', 0), 2),
                    'tyres': {
                        'LF': { 'p': round(self.get_safe('LFcoldPressure', 0), 1), 't': round(self.get_safe('LFtempCM', 0), 1) },
                        'RF': { 'p': round(self.get_safe('RFcoldPressure', 0), 1), 't': round(self.get_safe('RFtempCM', 0), 1) },
                        'LR': { 'p': round(self.get_safe('LRcoldPressure', 0), 1), 't': round(self.get_safe('LRtempCM', 0), 1) },
                        'RR': { 'p': round(self.get_safe('RRcoldPressure', 0), 1), 't': round(self.get_safe('RRtempCM', 0), 1) }
                    }
                },
                'session_time': round(self.get_safe('SessionTime', 0.0), 3),
                'session_flags': session_flags,
                'target_flags': decode_flags(session_flags if (target_car_idx == my_idx or is_spectating) else 0),
                'target_flag_bitmask': session_flags,
                'drivers': drivers,
                'is_live': True,
                'v': BRIDGE_VERSION,
                # Spectator & Delta Extensions
                'isSpectating': is_spectating,
                'isPlayerOnTrack': is_player_on_track,
                'playerLap': current_lap_num,
                'spectatingCarIdx': target_car_idx,
                'spectatingCarNum': target_car_num,
                'spectatingDriverName': target_name,
                'camCarIdx': cam_car_idx,
                'playerIdx': my_idx,
                'driverName': target_name,
                'carNum': target_car_num,
                'bestLap': target_best_lap,
                'lastLap': target_last_lap,
                'car_setup': car_setup_snap,
                'dcBrakeBias': car_setup_snap.get('liveInCar', {}).get('dcBrakeBias') if isinstance(car_setup_snap, dict) else None,
                'dcABS': car_setup_snap.get('liveInCar', {}).get('dcABS') if isinstance(car_setup_snap, dict) else None,
                'dcTractionControl': car_setup_snap.get('liveInCar', {}).get('dcTractionControl') if isinstance(car_setup_snap, dict) else None,
                'dcTractionControl2': car_setup_snap.get('liveInCar', {}).get('dcTractionControl2') if isinstance(car_setup_snap, dict) else None
            }

            session = {
                'active': True,
                'sid': sid,
                'subsessionId': parsed_sub_id if parsed_sub_id > 0 else None,
                'sessionNum': sub_session_num,
                'sessionType': session_type,
                'sessionKey': session_key,
                'trackId': track_id,
                'trackName': track_name,
                'trackLength': track_len,
                'fuel_level': target_fuel,
                'fuel_capacity': fuel_capacity,
                'laps_remaining': laps_remaining,
                'time_remaining': time_remaining_sec,
                'session_time_remain': self.get_safe('SessionTimeRemain', 0),
                'is_live': True
            }
            self._loop_stage = "get_telemetry:done"
            return telemetry, session
        except Exception as e:
            import traceback
            self.log(f"Telemetry retrieval error: {e}\n{traceback.format_exc()}")
            return None

    def simulate_telemetry(self):
        telemetry = {
            'speed': 185, 'rpm': 6400, 'gear': 4, 'throttle': 85, 'brake': 0, 'fuel': 42.5,
            'fuel_capacity': 100.0, 'fuel_pct': 42.5, 'fuel_per_lap': 3.12, 'fuel_avg_3': 3.10, 'fuel_avg_5': 3.12, 'fuel_avg_10': 3.15,
            'fuel_per_hour': 118.5, 'fuel_per_hour_sdk': 118.5, 'fuel_time_rem': 1290, 'fuel_laps_rem': 13.6,
            'fuel_data_valid': True, 'fuel_history': [3.18, 3.14, 3.09, 3.12, 3.08], 'avg_lap_time': 94.8,
            'telemetry_state': 'SIMULATING', 'telemetry_source': 'LOCAL_DRIVING',
            'lap': 18, 'position': 4, 'is_live': False, 'v': BRIDGE_VERSION
        }
        session = {
            'active': False, 'sid': -1, 'trackName': 'WAITING FOR SIMULATION...', 'is_live': False,
            'fuel_level': 42.5, 'fuel_capacity': 100.0, 'laps_remaining': 13.6, 'time_remaining': 1290
        }
        return telemetry, session

    def _startup_reg_value(self):
        if getattr(sys, "frozen", False):
            return f'"{sys.executable}"'
        return None

    def is_windows_startup_enabled(self):
        if sys.platform != "win32":
            return False
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_READ) as key:
                val, _ = winreg.QueryValueEx(key, "GridUpTelemetryRecorder")
                return bool(str(val or "").strip())
        except FileNotFoundError:
            return False
        except Exception:
            return False

    def set_windows_startup(self, enabled=True):
        if sys.platform != "win32":
            return False
        if getattr(self, "is_staging_build", False):
            return False
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_ALL_ACCESS) as key:
                if enabled:
                    reg_val = self._startup_reg_value()
                    if not reg_val:
                        return False
                    winreg.SetValueEx(key, "GridUpTelemetryRecorder", 0, winreg.REG_SZ, reg_val)
                else:
                    try:
                        winreg.DeleteValue(key, "GridUpTelemetryRecorder")
                    except FileNotFoundError:
                        pass
            self.config["autoStartWithWindows"] = bool(enabled)
            self.save_config()
            return True
        except Exception as e:
            self.log(f"[Startup] Failed to update Windows startup setting: {type(e).__name__}")
            return False

    def loop(self):
        self.running = True
        if sys.platform == "win32" and getattr(sys, "frozen", False) and not getattr(self, "is_staging_build", False):
            if self.config.get("autoStartWithWindows", True):
                self.set_windows_startup(True)
        self.start_websocket_server()
        self.start_pairing_listener()
        if self._cloud_network_allowed():
            threading.Thread(target=self.sync_telemetry_routing, daemon=True).start()
            if not getattr(self, "is_staging_build", False):
                def _startup_ota_check():
                    time.sleep(4.0)
                    if self.running:
                        self.check_and_apply_remote_update(show_dialog=False, prompt_if_available=True)
                threading.Thread(target=_startup_ota_check, daemon=True).start()

        self.start_setup_installer_worker()
        
        def sampler():
            while self.running:
                if self.ir.is_connected:
                    try:
                        with self.accum_lock:
                            self.accum_throttle.append(float(self.get_safe('Throttle', 0.0)))
                            self.accum_brake.append(float(self.get_safe('BrakeRaw', 0.0) or self.get_safe('Brake', 0.0)))
                            if len(self.accum_throttle) > 100:
                                self.accum_throttle.pop(0)
                                self.accum_brake.pop(0)
                    except:
                        pass
                time.sleep(0.003)

        threading.Thread(target=sampler, daemon=True).start()

        last_fb_update = 0
        last_presence_update = 0
        last_conn_status = False
        last_routing_sync = time.time()

        while self.running:
            loop_start = time.time()
            self._loop_tick_count = getattr(self, '_loop_tick_count', 0) + 1
            self._loop_stage = "loop:start"
            try:
                if (loop_start - last_routing_sync) >= 30.0:
                    last_routing_sync = loop_start
                    if self._cloud_network_allowed():
                        threading.Thread(target=self.sync_telemetry_routing, daemon=True).start()

                curr_conn = self.ir.is_connected
            
                if curr_conn != last_conn_status:
                    self.log(f"iRacing Connection: {'Connected' if curr_conn else 'Disconnected'}")
                    if not curr_conn:
                        self.save_race_log()
                        self.reset_session_telemetry_state()
                        self._active_session_key = None
                        self._offline_session_id = None
                        self._offline_session_meta_key = None
                        self.send_local_post("/api/bridge/end_session", {})
                        try:
                            self.ir.shutdown()
                        except:
                            pass
                    if self.status_callback:
                        self.status_callback("connection", curr_conn)
                    last_conn_status = curr_conn

                is_in_car_or_active = bool(self.is_on_track or self.get_safe('IsOnTrack', False) or getattr(self, 'is_spectating_active', False))
                current_interval = 0.1 if (curr_conn and is_in_car_or_active) else 1.0
                should_consume = (loop_start - last_fb_update) >= current_interval
            
                self._loop_stage = "loop:get_telemetry"
                result = self.get_telemetry_data(consume=should_consume)
                if result:
                    telemetry, session = result
                
                    # Initialize race log if session changes or starts
                    sid = session.get('sid', -1)
                    if sid != -1:
                        self._loop_stage = "loop:check_session_init"
                        self.check_session_init(sid, telemetry, session)
                        # Periodically re-sync local dashboard session status (every 5 seconds)
                        if not hasattr(self, 'last_local_start_post'):
                            self.last_local_start_post = 0.0
                        now = time.time()
                        if now - self.last_local_start_post > 5.0:
                            self.last_local_start_post = now
                            player_car = "Unknown Car"
                            try:
                                driver_info = self.ir['DriverInfo']
                                my_idx = self.get_safe('PlayerCarIdx', -1)
                                if driver_info and 'Drivers' in driver_info:
                                    for d in driver_info['Drivers']:
                                        if d['CarIdx'] == my_idx:
                                            player_car = d.get('CarScreenName', 'Unknown Car')
                                            break
                            except:
                                pass
                            self.send_local_post("/api/bridge/start_session", {
                                "sessionId": sid,
                                "trackName": session.get('trackName', 'iRacing'),
                                "carName": player_car,
                                "driverName": self.config['driverName']
                            })
                    
                    # Stint state and driver change detection
                    self.check_stint_transition(telemetry)
                
                    # Check for race incidents/overtakes
                    self.check_race_events(telemetry)
                
                    # Stream to local dashboard if on track
                    if self.is_on_track:
                        self.local_counter += 1
                        # Sample at approx 30Hz (every 4 frames since loop runs at 120Hz)
                        if self.local_counter % 4 == 0:
                            frame = {
                                "lapDist": float(self.get_safe('LapDist', 0.0)),
                                "speed": float(telemetry.get('speed', 0.0)),
                                "throttle": float(telemetry.get('throttle', 0.0) / 100.0),
                                "brake": float(telemetry.get('brake', 0.0) / 100.0),
                                "gear": int(telemetry.get('gear', 0)),
                                "steeringAngle": float(telemetry.get('steering', 0.0)),
                                "timestamp": float(telemetry.get('session_time', 0.0)),
                                "latAccel": float(self.get_safe('LatAccel', 0.0)),
                                "longAccel": float(self.get_safe('LongAccel', 0.0)),
                                "lfTemp": float(self.get_safe('LFtempCL', 0.0)),
                                "rfTemp": float(self.get_safe('RFtempCL', 0.0)),
                                "lrTemp": float(self.get_safe('LRtempCL', 0.0)),
                                "rrTemp": float(self.get_safe('RRtempCL', 0.0)),
                                "fuelLevel": float(telemetry.get('fuel') or 0.0),
                                "trackTemp": float(telemetry.get('track_temp', 0.0)),
                                "airTemp": float(telemetry.get('air_temp', 0.0)),
                                "tyreCompound": int(self.get_safe('PlayerTireCompound', 0))
                            }
                            self.local_batch_queue.append(frame)

                            # Flush batch when it reaches 10 frames (about every 0.3s)
                            if len(self.local_batch_queue) >= 10:
                                self.send_local_post("/api/bridge/telemetry_batch", {"frames": list(self.local_batch_queue)})
                                self.local_batch_queue.clear()

                        # Collect high-density lap points (60Hz - iRacing Native Max) for detailed analysis
                        now_time = time.time()
                        if now_time - self.last_lap_point_time >= 0.015:
                            self.last_lap_point_time = now_time
                            lap_dist_pct = self.get_safe('LapDistPct', 0.0)
                            if 0.0 <= lap_dist_pct <= 1.0:
                                my_idx = self.get_safe('PlayerCarIdx', -1)
                                idx_lats = self.get_safe('CarIdxLat', [])
                                idx_lons = self.get_safe('CarIdxLon', [])
                                car_idx_lat = idx_lats[my_idx] if (type(idx_lats) in (list, tuple) and my_idx >= 0 and my_idx < len(idx_lats)) else 0.0
                                car_idx_lon = idx_lons[my_idx] if (type(idx_lons) in (list, tuple) and my_idx >= 0 and my_idx < len(idx_lons)) else 0.0
                            
                                raw_lat = float(self.get_safe('Lat', 0.0) or self.get_safe('PlayerCarLat', 0.0) or car_idx_lat or 0.0)
                                raw_lon = float(self.get_safe('Lon', 0.0) or self.get_safe('PlayerCarLon', 0.0) or car_idx_lon or 0.0)

                                self.current_lap_points.append({
                                    'pct': round(float(lap_dist_pct), 5),
                                    'lat': raw_lat,
                                    'lon': raw_lon,
                                    'spd': float(telemetry.get('speed', 0.0)),
                                    'rpm': int(telemetry.get('rpm', 0)),
                                    'thr': int(telemetry.get('throttle', 0.0)),
                                    'brk': int(telemetry.get('brake', 0.0)),
                                    'str': round(float(telemetry.get('steering', 0.0)), 3),
                                    'abs': bool(telemetry.get('abs', False)),
                                    'gear': int(telemetry.get('gear', 0)),
                                    'lata': round(float(self.get_safe('LatAccel', 0.0)), 2),
                                    'lona': round(float(self.get_safe('LongAccel', 0.0)), 2)
                                })
                            
                    velocity = telemetry.get('speed', 0)
                    if not self.is_on_track and velocity > 1:
                        self.is_on_track = True
                        self.stint_lap_count = 0
                        self.stint_start_time = time.time()
                    elif self.is_on_track and velocity < 0.5:
                        if not hasattr(self, 'stop_timer'):
                            self.stop_timer = time.time()
                        if time.time() - self.stop_timer > 5.0:
                            self.is_on_track = False
                    else:
                        self.stop_timer = time.time()
                    
                    is_player_frame = (not telemetry.get('isSpectating', False)) and bool(telemetry.get('isPlayerOnTrack', False))
                    curr_lap = telemetry.get('playerLap', -1) if is_player_frame else -1
                    if is_player_frame:
                        if self.last_processed_lap == -1 and curr_lap != -1:
                            self.last_processed_lap = curr_lap
                            self.current_lap_points = []
                        elif curr_lap > self.last_processed_lap and self.last_processed_lap != -1:
                            self.stint_lap_count += 1

                            # Log completed lap (only for active local player, never spectator)
                            last_lap_time = self.get_safe('LapLastLapTime', -1.0)
                            if last_lap_time > 0:
                                self.log_completed_lap(self.last_processed_lap, last_lap_time, telemetry)

                                # Upload high-density lap details for track analysis
                                if self.has_cloud_auth() and self.current_lap_points:
                                    try:
                                        lap_num_str = str(self.last_processed_lap)
                                        # Resolve car name for player
                                        player_car = "Unknown Car"
                                        try:
                                            driver_info = self.ir['DriverInfo']
                                            my_idx = self.get_safe('PlayerCarIdx', -1)
                                            if driver_info and 'Drivers' in driver_info:
                                                for d in driver_info['Drivers']:
                                                    if d['CarIdx'] == my_idx:
                                                        player_car = d.get('CarScreenName', 'Unknown Car')
                                                        break
                                        except:
                                            pass

                                        lap_payload = {
                                            'lap_num': self.last_processed_lap,
                                            'lap_time': round(last_lap_time, 3),
                                            'driver_name': self.config['driverName'],
                                            'points': self.current_lap_points,
                                            'timestamp': time.time(),
                                            'track_name': session.get('trackName', 'Unknown Track'),
                                            'track_id': session.get('trackId', 1),
                                            'car_name': player_car
                                        }
                                        self.send_rtdb_payload(f"teams/{self.config['teamId']}/laps_analysis/{self.config['machineId']}/laps/{lap_num_str}", lap_payload)

                                        # Duplicate to 'best' if this matches best session lap
                                        best_lap_time = self.get_safe('LapBestLapTime', -1.0)
                                        if abs(last_lap_time - best_lap_time) < 0.05 or best_lap_time <= 0:
                                            self.send_rtdb_payload(f"teams/{self.config['teamId']}/laps_analysis/{self.config['machineId']}/best", lap_payload)
                                    except Exception as e:
                                        self.log(f"Failed to upload lap telemetry analysis: {e}")

                            self.last_processed_lap = curr_lap
                            self.current_lap_points = []
                
                    telemetry['stint_laps'] = self.stint_lap_count
                    telemetry['sid'] = session.get('sid', -1)
                else:
                    telemetry, session = self.simulate_telemetry()

                packet = {
                    'telemetry': telemetry,
                    'session': session,
                    'is_live': session.get('is_live', False),
                    'v': BRIDGE_VERSION
                }
                self._loop_stage = "loop:broadcast"
                self.broadcast(packet)

                if curr_conn and isinstance(telemetry, dict) and not telemetry.get('isSpectating', False):
                    self._trace_sample_counter += 1
                    if self._trace_sample_counter % 4 == 0:
                        self._trace_sample_buf.append({
                            't': round(time.time(), 3),
                            'thr': telemetry.get('throttle', 0.0),
                            'brk': telemetry.get('brake_applied', telemetry.get('brake', 0.0)),
                            'str': telemetry.get('steering', 0.0),
                            'abs': bool(telemetry.get('abs', False))
                        })
                        if len(self._trace_sample_buf) > 30:
                            self._trace_sample_buf = self._trace_sample_buf[-30:]

                # Cloud Realtime Telemetry & Presence Streaming
                if curr_conn:
                    self._loop_stage = "loop:cloud_prep"
                    stream_identifier = self.config.get('streamKey') or self.config['machineId']
                    team_target = self._normalize_team_id(self.config.get('teamId') or 'solo')
                    is_spec = telemetry.get('isSpectating', False) if isinstance(telemetry, dict) else False
                    spec_name = telemetry.get('driverName') if is_spec else self.config['driverName']
                    spec_num = telemetry.get('carNum') if is_spec else self.get_safe('CarNumber', '-')

                    if (loop_start - last_presence_update) >= 5.0:
                        self._loop_stage = "loop:presence_put"
                        presence = {
                            'name': spec_name or self.config['driverName'],
                            'status': 'online',
                            'lastActive': int(loop_start * 1000),
                            'protocol': 'v2',
                            'carNum': spec_num or '-',
                            'isSpectating': is_spec,
                            'spectatingDriver': spec_name if is_spec else None,
                            'spectatingCarNum': spec_num if is_spec else None,
                            'uid': self.config.get('driverUid', '')
                        }
                        self.send_rtdb_payload(f"teams/{team_target}/drivers/{stream_identifier}", presence)
                        last_presence_update = loop_start

                    if should_consume:
                        self._loop_stage = "loop:stream_put"
                        diag_msg = f"Streaming Spectating (#{spec_num} {spec_name})" if is_spec else 'Streaming Standalone'
                        tel_cloud = dict(telemetry) if isinstance(telemetry, dict) else telemetry
                        if isinstance(tel_cloud, dict):
                            if self._trace_sample_buf:
                                tel_cloud['trace_samples'] = list(self._trace_sample_buf)
                                self._trace_sample_buf.clear()
                            cs = tel_cloud.get('car_setup')
                            if isinstance(cs, dict) and 'garageYaml' in cs:
                                cs_lite = dict(cs)
                                cs_lite.pop('garageYaml', None)
                                tel_cloud['car_setup'] = cs_lite
                        heartbeat = {
                            'telemetry': tel_cloud,
                            'session': session,
                            'timestamp': loop_start,
                            'is_live': True,
                            'v': BRIDGE_VERSION,
                            'diag': {'status': 'OK', 'msg': diag_msg},
                            'uid': self.config.get('driverUid', '')
                        }
                        stream_path = f"teams/{team_target}/streams/{stream_identifier}"
                        self._last_stream_write_path = stream_path
                        self._enqueue_stream_payload(stream_path, heartbeat)
                        last_fb_update = loop_start

            except Exception as loop_err:
                self.log(f"[Bridge] Loop error: {loop_err}")
            elapsed = time.time() - loop_start
            self._loop_stage = "loop:sleep"
            sleep_time = max(0, (1.0 / 120.0) - elapsed)
            time.sleep(sleep_time)

    def reset_session_telemetry_state(self):
        """Clears per-session lap, fuel, position, and pit trackers on disconnect or session transition."""
        self.last_processed_lap = -1
        self.current_lap_points = []
        self.stint_lap_count = 0
        self.is_on_track = False
        self._in_pits_state = False
        self._active_race_log_file = None
        self.driver_fuel_trackers = {}
        self.driver_last_valid_pos = {}
        self.car_prev_progress = {}
        self.fuel_history = []

    def _unique_recording_path(self, sid):
        ts = time.strftime('%Y%m%d_%H%M%S', time.gmtime())
        return os.path.join(RACE_LOGS_DIR, f"session_{sid}_rec_{ts}_{uuid.uuid4().hex[:6]}.json")

    def _find_resumable_offline_sid(self, session_num, session_type, track_id, current_lap):
        if not RACE_LOGS_DIR or not os.path.isdir(RACE_LOGS_DIR):
            return None
        driver_lower = str(self.config.get('driverName', '') or '').strip().lower()
        type_lower = str(session_type or '').strip().lower()
        candidates = []
        try:
            for fname in os.listdir(RACE_LOGS_DIR):
                if not (fname.startswith("session_offline_") and fname.endswith(".json") and "_rec_" not in fname):
                    continue
                fpath = os.path.join(RACE_LOGS_DIR, fname)
                try:
                    candidates.append((os.path.getmtime(fpath), fpath))
                except OSError:
                    continue
        except OSError:
            return None

        for _, fpath in sorted(candidates, reverse=True):
            try:
                with open(fpath, "r", encoding="utf-8") as f:
                    doc = json.load(f)
                if not isinstance(doc, dict) or not isinstance(doc.get("session_info"), dict) or not isinstance(doc.get("laps"), list):
                    continue
                sinfo = doc["session_info"]
                cand_sid = str(sinfo.get("sid") or "")
                if not cand_sid.startswith("offline_") or cand_sid in getattr(self, "uploaded_sessions", set()):
                    continue
                if sinfo.get("sessionNum") != session_num:
                    continue
                if str(sinfo.get("sessionType", "") or "").strip().lower() != type_lower:
                    continue
                if str(sinfo.get("trackId", "")) != str(track_id):
                    continue
                if str(sinfo.get("driverName", "") or "").strip().lower() != driver_lower:
                    continue
                laps = doc["laps"]
                max_lap = max((int(l.get("lap_num", 0)) for l in laps if isinstance(l, dict)), default=0)
                if len(laps) == 0 or (current_lap is not None and int(current_lap) > max_lap):
                    return cand_sid
            except Exception:
                continue
        return None

    def _resolve_or_recover_race_log(self, sid, session_num, session_type, current_lap):
        primary_path = os.path.join(RACE_LOGS_DIR, f"session_{sid}.json")
        if not os.path.exists(primary_path):
            return None, primary_path

        try:
            with open(primary_path, "r", encoding="utf-8") as f:
                doc = json.load(f)
        except Exception as e:
            self.log(f"[Recovery] Preserving corrupt race log {primary_path} ({type(e).__name__}); creating separate recording.")
            return None, self._unique_recording_path(sid)

        if not isinstance(doc, dict) or not isinstance(doc.get("session_info"), dict) or not isinstance(doc.get("laps"), list):
            self.log(f"[Recovery] Preserving invalid race log structure at {primary_path}; creating separate recording.")
            return None, self._unique_recording_path(sid)

        sinfo = doc["session_info"]
        same_sid = str(sinfo.get("sid", "")) == str(sid)
        existing_snum = sinfo.get("sessionNum")
        same_snum = (existing_snum is None) or (existing_snum == session_num)
        same_type = str(sinfo.get("sessionType", "") or "").strip().lower() == str(session_type or "").strip().lower()
        same_driver = str(sinfo.get("driverName", "") or "").strip().lower() == str(self.config.get("driverName", "") or "").strip().lower()
        not_uploaded = str(sid) not in getattr(self, "uploaded_sessions", set())

        laps = doc["laps"]
        max_existing_lap = max((int(l.get("lap_num", 0)) for l in laps if isinstance(l, dict)), default=0)
        resumable_lap = (len(laps) == 0) or (current_lap is not None and int(current_lap) > max_existing_lap)

        if same_sid and same_snum and same_type and same_driver and not_uploaded and resumable_lap:
            doc.setdefault("stints", [])
            doc.setdefault("events", [])
            doc.setdefault("summary", {})
            sinfo.setdefault("recordingInstanceId", uuid.uuid4().hex[:10])
            return doc, primary_path

        self.log(f"[Recovery] Existing race log {primary_path} is not resumable for current lap={current_lap}; preserving original and creating separate recording.")
        return None, self._unique_recording_path(sid)

    def check_session_init(self, sid, telemetry, session_data):
        if not sid or sid == -1:
            return

        session_key = session_data.get('sessionKey') or (
            sid,
            session_data.get('sessionNum', 0),
            session_data.get('sessionType', 'Practice'),
        )
        if not hasattr(self, 'race_log') or self.race_log is None or getattr(self, '_active_session_key', None) != session_key:
            # Finalize previous session log before resetting state and starting the next session
            if hasattr(self, 'race_log') and self.race_log is not None:
                self.save_race_log()
            self.reset_session_telemetry_state()
            self._active_session_key = session_key
                
            self.log(f"Starting new race log for Session ID: {sid}")
            
            # Resolve car name for player
            player_car = "Unknown Car"
            try:
                driver_info = self.ir['DriverInfo']
                my_idx = self.get_safe('PlayerCarIdx', -1)
                if driver_info and 'Drivers' in driver_info:
                    for d in driver_info['Drivers']:
                        if d['CarIdx'] == my_idx:
                            player_car = d.get('CarScreenName', 'Unknown Car')
                            break
            except:
                pass
            
            # Post start_session locally to dashboard
            self.send_local_post("/api/bridge/start_session", {
                "sessionId": sid,
                "trackName": session_data.get('trackName', 'iRacing'),
                "carName": player_car,
                "driverName": self.config['driverName']
            })

            session_type = session_data.get('sessionType') or "Practice"
            try:
                # Retrieve session type from YAML info if not already resolved
                if session_type == "Practice" and weekend_info and hasattr(self.ir, 'session_info_dict') and 'SessionInfo' in self.ir.session_info_dict:
                    sessions = self.ir.session_info_dict['SessionInfo']['Sessions']
                    sub_session_num = self.get_safe('SessionNum', 0)
                    if sub_session_num < len(sessions):
                        session_type = sessions[sub_session_num].get('SessionType', 'Practice')
            except Exception:
                pass
                
            current_lap_val = telemetry.get('playerLap', telemetry.get('lap', 1))
            recovered_doc, resolved_log_path = self._resolve_or_recover_race_log(
                sid,
                session_data.get('sessionNum', 0),
                session_type,
                current_lap_val,
            )
            self._active_race_log_file = resolved_log_path

            if recovered_doc is not None:
                self.race_log = recovered_doc
                rec_laps = self.race_log.get('laps', [])
                rec_stints = self.race_log.get('stints', [])
                self.stint_start_lap = (rec_stints[-1].get('end_lap', 0) + 1) if rec_stints else (rec_laps[0].get('lap_num', current_lap_val) if rec_laps else current_lap_val)
                self.current_stint_laps = [l for l in rec_laps if isinstance(l, dict) and l.get('lap_num', 0) >= self.stint_start_lap]
                init_fuel_valid = bool(telemetry.get('fuel_data_valid', True)) and telemetry.get('fuel') is not None
                last_valid_lap_fuel = None
                for l in reversed(rec_laps):
                    if isinstance(l, dict) and l.get('fuel_valid', True) and l.get('fuel_level') is not None:
                        last_valid_lap_fuel = float(l['fuel_level'])
                        break
                self.stint_start_fuel = last_valid_lap_fuel if last_valid_lap_fuel is not None else (float(telemetry.get('fuel') or 0.0) if init_fuel_valid else None)
                self._last_logged_fuel = last_valid_lap_fuel if last_valid_lap_fuel is not None else self.stint_start_fuel
                self.log(f"[Recovery] Resumed existing race log {resolved_log_path} with {len(rec_laps)} preserved lap(s).")
            else:
                initial_setup = self.get_car_setup_snapshot(force_refresh=True)
                init_setup_id, car_setup_registry = self._register_setup_in_registry({}, initial_setup)

                self.race_log = {
                    'uid': self.config.get('driverUid', ''),
                    'machineId': self.config.get('machineId', ''),
                    'session_info': {
                        'schemaVersion': 2,
                        'sid': sid,
                        'subsessionId': session_data.get('subsessionId'),
                        'sessionNum': session_data.get('sessionNum', 0),
                        'trackId': session_data.get('trackId', 1),
                        'trackName': session_data.get('trackName', 'iRacing'),
                        'sessionType': session_type,
                        'carName': player_car,
                        'date': time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime()),
                        'driverName': self.config['driverName'],
                        'teamId': self.config['teamId'],
                        'recordingInstanceId': uuid.uuid4().hex[:10],
                    },
                    'car_setup': car_setup_registry if init_setup_id else None,
                    'laps': [],
                    'stints': [],
                    'events': [],
                    'summary': {
                        'total_laps': 0,
                        'fastest_lap': -1.0,
                        'fastest_lap_num': -1,
                        'avg_lap_time': -1.0,
                        'fuel_used': 0.0,
                        'fuel_added': 0.0
                    }
                }
                self.stint_start_lap = current_lap_val
                init_fuel_valid = bool(telemetry.get('fuel_data_valid', True)) and telemetry.get('fuel') is not None
                self.stint_start_fuel = float(telemetry.get('fuel') or 0.0) if init_fuel_valid else None
                self._last_logged_fuel = self.stint_start_fuel
                self.current_stint_laps = []
            self.stint_start_time = time.time()
            self.active_driver_name = self.config['driverName']
            self.last_position = telemetry.get('position', 0)
            self.last_incident_count = self.get_safe('PlayerCarIncidentCount', 0)

    @staticmethod
    def _register_setup_in_registry(car_setup_field, car_setup_snap):
        """Deduplicates car setup snapshots by content hash so lap records reference setup_id instead of repeating YAML."""
        if not isinstance(car_setup_field, dict) or "setups" not in car_setup_field:
            registry = {"activeSetupId": None, "setups": {}}
        else:
            registry = {
                "activeSetupId": car_setup_field.get("activeSetupId"),
                "setups": dict(car_setup_field.get("setups") or {}),
            }

        if not isinstance(car_setup_snap, dict):
            return registry.get("activeSetupId"), registry

        canonical = {k: v for k, v in car_setup_snap.items() if k != "capturedAt"}
        digest = hashlib.sha256(json.dumps(canonical, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:12]
        if digest not in registry["setups"]:
            registry["setups"][digest] = car_setup_snap
        registry["activeSetupId"] = digest
        return digest, registry

    @staticmethod
    def _prepare_firestore_race_log_payload(race_log_doc):
        """Returns a Firestore-compliant copy within isValidRaceLog limits (<=1000 laps, <=500 events, <900KB)."""
        doc = json.loads(json.dumps(race_log_doc))
        laps = list(doc.get("laps") or [])
        events = list(doc.get("events") or [])
        summary = dict(doc.get("summary") or {})

        if len(events) > 500:
            priority_types = {"crash", "spin", "impact", "offtrack", "incident"}
            prioritized = [e for e in events if isinstance(e, dict) and e.get("type") in priority_types]
            if len(prioritized) >= 500:
                doc["events"] = prioritized[-500:]
            else:
                others = [e for e in events if not (isinstance(e, dict) and e.get("type") in priority_types)]
                needed = 500 - len(prioritized)
                doc["events"] = (others[-needed:] + prioritized)[-500:]
            summary["events_truncated"] = True
            summary["total_events_local"] = len(events)

        if len(laps) > 1000:
            doc["laps"] = laps[-1000:]
            summary["laps_truncated"] = True
            summary["total_laps_local"] = len(laps)

        doc["summary"] = summary
        encoded_size = len(json.dumps(doc).encode("utf-8"))
        if encoded_size > 900000 and isinstance(doc.get("car_setup"), dict) and isinstance(doc["car_setup"].get("setups"), dict):
            # Strip bulky garageYaml blobs in cloud summary if needed while keeping local JSON complete
            compact_setups = {}
            for sid_key, s_val in doc["car_setup"]["setups"].items():
                if isinstance(s_val, dict):
                    compact_setups[sid_key] = {k: v for k, v in s_val.items() if k != "garageYaml"}
            doc["car_setup"]["setups"] = compact_setups
            doc["summary"]["setup_yaml_omitted_cloud"] = True

        is_partial = bool(
            doc["summary"].get("laps_truncated")
            or doc["summary"].get("events_truncated")
            or doc["summary"].get("setup_yaml_omitted_cloud")
        )
        doc["summary"]["upload_completeness"] = "partial" if is_partial else "complete"
        return doc

    def log_completed_lap(self, lap_num, lap_time, telemetry):
        if not hasattr(self, 'race_log') or self.race_log is None:
            return
        if telemetry.get('isSpectating', False):
            return
            
        # Avoid logging duplicate lap numbers
        if any(l['lap_num'] == lap_num for l in self.race_log['laps']):
            return
            
        # Consistent fuel accounting: separate fuel_used (>=0) from fuel_added (>=0)
        fuel_valid = bool(telemetry.get('fuel_data_valid', True)) and telemetry.get('fuel') is not None
        current_fuel = round(float(telemetry.get('fuel') or 0.0), 2) if fuel_valid else None
        fuel_used = 0.0
        fuel_added = 0.0
        is_pit_lap = bool(telemetry.get('lap_had_pit', False) or getattr(self, '_in_pits_state', False))
        is_caution_lap = bool(telemetry.get('lap_had_caution', False))

        if fuel_valid and current_fuel is not None:
            prev_fuel = getattr(self, '_last_logged_fuel', None)
            if prev_fuel is None:
                if len(self.race_log['laps']) > 0 and self.race_log['laps'][-1].get('fuel_valid', True):
                    prev_fuel = self.race_log['laps'][-1].get('fuel_level')
                elif getattr(self, 'stint_start_fuel', None) is not None:
                    prev_fuel = self.stint_start_fuel
            refuel_thresh = 0.25 if is_pit_lap else 0.5
            if prev_fuel is not None:
                if current_fuel > prev_fuel + refuel_thresh:
                    fuel_added = round(current_fuel - prev_fuel, 3)
                    fuel_used = 0.0
                elif prev_fuel > current_fuel:
                    fuel_used = round(prev_fuel - current_fuel, 3)
            self._last_logged_fuel = current_fuel

        car_setup_snap = self.get_car_setup_snapshot(force_refresh=True)
        setup_id = None
        if car_setup_snap:
            setup_id, registry = self._register_setup_in_registry(self.race_log.get('car_setup'), car_setup_snap)
            self.race_log['car_setup'] = registry

        lap_entry = {
            'lap_num': lap_num,
            'lap_time': round(lap_time, 3),
            'fuel_level': current_fuel,
            'fuel_used': round(max(0.0, fuel_used), 3),
            'fuel_added': round(max(0.0, fuel_added), 3),
            'fuel_used_is_partial': bool(fuel_added > 0.0),
            'fuel_valid': fuel_valid,
            'is_pit_lap': is_pit_lap,
            'is_caution_lap': is_caution_lap,
            'position': telemetry.get('position', 0),
            'track_temp': telemetry.get('track_temp'),
            'air_temp': telemetry.get('air_temp'),
            'tyres': telemetry.get('tyres', {}),
            'setup_id': setup_id,
            'setup_name': car_setup_snap.get('setupName') if isinstance(car_setup_snap, dict) else 'iRacing Garage Setup',
            'setup_modified': bool(car_setup_snap.get('isModified')) if isinstance(car_setup_snap, dict) else False,
            'timestamp': time.time()
        }
        self.race_log['laps'].append(lap_entry)
        self.current_stint_laps.append(lap_entry)
        fuel_disp = f"{current_fuel}L" if current_fuel is not None else "N/A"
        self.log(f"Logged Lap {lap_num}: {lap_time}s (Fuel Remaining: {fuel_disp}, Setup: {lap_entry['setup_name']})")
        self.send_local_post("/api/bridge/end_lap", {"lapTime": lap_time})

        # Persist incremental race_log checkpoint so Setup Engineer always sees completed laps
        try:
            sid = self.race_log['session_info']['sid']
            logs_dir = RACE_LOGS_DIR
            if not os.path.exists(logs_dir):
                os.makedirs(logs_dir)
            log_file = getattr(self, '_active_race_log_file', None) or os.path.join(logs_dir, f"session_{sid}.json")
            self._atomic_write_json(log_file, self.race_log, indent=4)
        except Exception:
            pass

        try:
            self.broadcast(self.get_setup_engineer_sync_payload(force_refresh=False))
        except Exception:
            pass

    def check_stint_transition(self, telemetry):
        if not hasattr(self, 'race_log') or self.race_log is None:
            return
        if telemetry.get('isSpectating', False):
            return

        # Resolve player pit state: prefer CarIdxOnPitRoad, fall back to TrkLoc.in_pit_stall (1).
        # TrkLoc enum: not_in_world=-1, off_track=0, in_pit_stall=1, aproaching_pits=2, on_track=3.
        my_idx = self.get_safe('PlayerCarIdx', -1)
        if my_idx is None or my_idx < 0:
            return

        pit_road_arr = self.get_safe('CarIdxOnPitRoad', [])
        track_surface_arr = self.get_safe('CarIdxTrackSurface', [])

        has_pit_road = type(pit_road_arr) in (list, tuple) and my_idx < len(pit_road_arr) and pit_road_arr[my_idx] is not None
        has_surface = type(track_surface_arr) in (list, tuple) and my_idx < len(track_surface_arr) and track_surface_arr[my_idx] is not None

        if not has_pit_road and not has_surface:
            return

        surface = int(track_surface_arr[my_idx]) if has_surface else -1
        if has_surface and surface == -1:
            return

        if has_pit_road:
            in_pits = bool(pit_road_arr[my_idx]) or (surface == 1)
        else:
            in_pits = (surface == 1)

        prev_in_pits = getattr(self, '_in_pits_state', False)
        self._in_pits_state = in_pits

        if in_pits and not prev_in_pits and len(self.current_stint_laps) > 0:
            self.close_current_stint(reason="Pit Stop")

        if not in_pits and prev_in_pits and hasattr(self, 'stint_start_lap') and self.stint_start_lap == -1:
            self.stint_start_lap = telemetry.get('playerLap', telemetry.get('lap', 1))
            exit_fuel_valid = bool(telemetry.get('fuel_data_valid', True)) and telemetry.get('fuel') is not None
            self.stint_start_fuel = float(telemetry.get('fuel') or 0.0) if exit_fuel_valid else None
            self._last_logged_fuel = self.stint_start_fuel
            self.stint_start_time = time.time()
            
        # Check driver swap
        driver_name = self.config['driverName']
        if hasattr(self, 'active_driver_name') and self.active_driver_name and self.active_driver_name != driver_name:
            self.close_current_stint(reason="Driver Swap")
            self.active_driver_name = driver_name

    def close_current_stint(self, reason="End of Session"):
        if not hasattr(self, 'race_log') or self.race_log is None or len(self.current_stint_laps) == 0:
            return
            
        end_lap = self.current_stint_laps[-1]['lap_num']
        end_time = time.time()
        
        # Sum per-lap fuel_used and fuel_added (accurate even with refuelling inside stint)
        total_laps = len(self.current_stint_laps)
        fuel_used = sum(max(0.0, float(l.get('fuel_used') or 0.0)) for l in self.current_stint_laps)
        fuel_added = sum(max(0.0, float(l.get('fuel_added') or 0.0)) for l in self.current_stint_laps)
        duration = end_time - self.stint_start_time
        
        lap_times = [l['lap_time'] for l in self.current_stint_laps if l['lap_time'] > 0]
        avg_lap = round(sum(lap_times) / len(lap_times), 3) if lap_times else 0.0
        best_lap = min(lap_times) if lap_times else 0.0
        
        stint_entry = {
            'stint_num': len(self.race_log['stints']) + 1,
            'driver': self.active_driver_name or self.config['driverName'],
            'start_lap': self.stint_start_lap,
            'end_lap': end_lap,
            'total_laps': total_laps,
            'avg_lap_time': avg_lap,
            'best_lap_time': best_lap,
            'fuel_used': round(max(0.0, fuel_used), 2),
            'fuel_added': round(max(0.0, fuel_added), 2),
            'duration_secs': int(duration),
            'reason_ended': reason
        }
        self.race_log['stints'].append(stint_entry)
        self.log(f"Closed Stint {stint_entry['stint_num']} for {stint_entry['driver']}: {total_laps} laps, Avg Pace: {avg_lap}s")
        
        # Reset stint markers
        self.stint_start_lap = -1
        self.stint_start_fuel = -1.0
        self.stint_start_time = -1.0
        self.current_stint_laps = []

    def save_race_log(self):
        if not hasattr(self, 'race_log') or self.race_log is None:
            return
            
        # Close any active stint first
        if len(self.current_stint_laps) > 0:
            self.close_current_stint(reason="Session Completed")
            
        laps = self.race_log['laps']
        if len(laps) == 0:
            # Nothing to save if no laps were completed
            self.race_log = None
            return
            
        sid = self.race_log['session_info']['sid']
        
        # Calculate summary stats
        lap_times = [l['lap_time'] for l in laps if l['lap_time'] > 0]
        fastest_lap = min(lap_times) if lap_times else -1.0
        fastest_lap_num = next((l['lap_num'] for l in laps if l['lap_time'] == fastest_lap), -1)
        avg_lap = round(sum(lap_times) / len(lap_times), 3) if lap_times else -1.0
        total_fuel = round(sum(max(0.0, float(l.get('fuel_used') or 0.0)) for l in laps), 2)
        total_added = round(sum(max(0.0, float(l.get('fuel_added') or 0.0)) for l in laps), 2)
        
        self.race_log['summary'] = {
            'total_laps': len(laps),
            'fastest_lap': fastest_lap,
            'fastest_lap_num': fastest_lap_num,
            'avg_lap_time': avg_lap,
            'fuel_used': total_fuel,
            'fuel_added': total_added
        }
        
        # Make directories if not exist
        logs_dir = RACE_LOGS_DIR
        try:
            os.makedirs(logs_dir, exist_ok=True)
        except Exception as e:
            self.log(f"[Sync] Failed to create {logs_dir}: {type(e).__name__}")
            
        log_file = getattr(self, '_active_race_log_file', None) or os.path.join(logs_dir, f"session_{sid}.json")
        try:
            self._atomic_write_json(log_file, self.race_log, indent=4)
            self.log(f"Saved local race log to: {log_file}")
        except Exception as e:
            self.log(f"Failed to write local race log: {e}")

        # Upload to Firebase Firestore (do not hold queue lock during network call)
        uploaded = False
        status_code = 0
        cloud_payload = self._prepare_firestore_race_log_payload(self.race_log)
        is_partial = (cloud_payload.get("summary", {}).get("upload_completeness") == "partial")
        skipped_overwrite_complete = False
        if self.has_cloud_auth():
            if is_partial:
                existing_doc = self.firestore_get_document("race_logs", str(sid))
                existing_sum = existing_doc.get("summary") if isinstance(existing_doc, dict) else None
                if isinstance(existing_sum, dict) and existing_sum.get("upload_completeness") == "complete":
                    skipped_overwrite_complete = True
                    self.log(f"[Sync] Preserving existing complete cloud race log for {sid}; skipping partial overwrite.")
            if not skipped_overwrite_complete:
                uploaded, status_code = self.firestore_set_document_detailed("race_logs", str(sid), cloud_payload, merge=False)
                if uploaded:
                    if not is_partial:
                        with self._get_queue_lock():
                            self.uploaded_sessions.add(str(sid))
                            self.pending_race_logs.pop(str(sid), None)
                        self._save_uploaded_sessions()
                        self._save_pending_uploads()
                        self.log(f"Uploaded complete race log to Cloud Firestore collection 'race_logs' document ID: {sid}")
                    else:
                        with self._get_queue_lock():
                            self.pending_race_logs[str(sid)] = {
                                'file': log_file,
                                'attempts': 0,
                                'status': 'partial',
                                'upload_completeness': 'partial',
                                'laps_truncated': bool(cloud_payload['summary'].get('laps_truncated')),
                                'events_truncated': bool(cloud_payload['summary'].get('events_truncated')),
                                'setup_yaml_omitted_cloud': bool(cloud_payload['summary'].get('setup_yaml_omitted_cloud')),
                                'last_status': status_code,
                                'error_ts': time.time(),
                                'last_error': 'Partial cloud upload (truncated to Firestore document limits)',
                                'next_retry_ts': 0,
                            }
                        self._save_pending_uploads()
                        self.log(f"[Sync] Uploaded PARTIAL cloud summary for {sid}; full log retained locally at {log_file}.")
                else:
                    self.log(f"Failed to upload race log to Firestore (HTTP {status_code}); queued.")
        if not uploaded and not skipped_overwrite_complete:
            is_perm = status_code in (400, 403)
            with self._get_queue_lock():
                self.pending_race_logs[str(sid)] = {
                    'file': log_file,
                    'attempts': 1 if not is_perm else 0,
                    'status': 'requires_action' if is_perm else 'pending',
                    'upload_completeness': 'failed' if is_perm else 'pending',
                    'last_status': status_code,
                    'error_ts': time.time() if is_perm else 0,
                    'last_error': f"HTTP {status_code}" if is_perm else "",
                    'next_retry_ts': 0 if is_perm else (time.time() + 30)
                }
            self._save_pending_uploads()
                
        self.race_log = None

    def check_race_events(self, telemetry):
        if not hasattr(self, 'race_log') or self.race_log is None:
            return
            
        curr_lap = telemetry.get('lap', 1)
        
        # 1. Position change / Overtake detection
        curr_pos = telemetry.get('position', 0)
        if curr_pos > 0:
            if hasattr(self, 'last_position') and self.last_position != -1 and curr_pos != self.last_position:
                event_type = "overtake" if curr_pos < self.last_position else "lost_position"
                pos_diff = abs(curr_pos - self.last_position)
                
                # Filter out massive position changes during start/reset
                if pos_diff < 15:
                    desc = f"Overtook car(s) to take P{curr_pos}" if event_type == "overtake" else f"Lost position to P{curr_pos}"
                    self.log_race_event(event_type, curr_lap, desc, metadata={
                        "pos_before": self.last_position,
                        "pos_after": curr_pos
                    })
            self.last_position = curr_pos
            
        # 2. Incident detection (PlayerCarIncidentCount)
        curr_incidents = self.get_safe('PlayerCarIncidentCount', 0)
        if hasattr(self, 'last_incident_count'):
            if curr_incidents > self.last_incident_count:
                inc_diff = curr_incidents - self.last_incident_count
                
                if inc_diff == 1:
                    event_type = "offtrack"
                    desc = "Went off-track (1x)"
                elif inc_diff == 2:
                    event_type = "spin"
                    desc = "Loss of control / Spin (2x)"
                elif inc_diff >= 4:
                    event_type = "crash"
                    desc = f"Collision / Car contact ({inc_diff}x)"
                else:
                    event_type = "incident"
                    desc = f"Incident logged ({inc_diff}x)"
                    
                self.log_race_event(event_type, curr_lap, desc, metadata={
                    "incidents_gained": inc_diff,
                    "total_incidents": curr_incidents
                })
        self.last_incident_count = curr_incidents
        
        # 3. Heavy G-force Impact detection
        lat_g = abs(self.get_safe('LatAccel', 0.0) / 9.81)
        long_g = abs(self.get_safe('LongAccel', 0.0) / 9.81)
        vert_g = abs((self.get_safe('VertAccel', 0.0) - 9.81) / 9.81)
        
        max_g = max(lat_g, long_g, vert_g)
        if max_g > 3.5:
            now = time.time()
            if not hasattr(self, 'last_impact_time') or (now - self.last_impact_time) > 8.0:
                self.last_impact_time = now
                self.log_race_event("impact", curr_lap, f"Heavy G impact detected ({round(max_g, 1)} G)", metadata={
                    "lat_g": round(lat_g, 2),
                    "long_g": round(long_g, 2),
                    "vert_g": round(vert_g, 2)
                })

    def log_race_event(self, event_type, lap_num, description, metadata=None):
        if not hasattr(self, 'race_log') or self.race_log is None:
            return
        if 'events' not in self.race_log:
            self.race_log['events'] = []
            
        event_entry = {
            'type': event_type,
            'lap_num': lap_num,
            'description': description,
            'timestamp': time.time(),
            'metadata': metadata or {}
        }
        self.race_log['events'].append(event_entry)
        self.log(f"Logged Race Event: [{event_type.upper()}] Lap {lap_num} - {description}")

    def stop(self):
        self.running = False
        self.setup_installer_running = False
        self.save_race_log()
        self.ir.shutdown()
        self.send_local_post("/api/bridge/end_session", {})
        self.log("Telemetry Recorder Bridge Stopped")
        self.close_logger()

    # ==========================================
    # iRACING SETUP INSTALLATION ENGINE
    # ==========================================

    IRACING_CAR_FOLDER_MAP = {
        'supercars chevrolet camaro gen 3': 'supercarscamaro',
        'supercars ford mustang gen 3': 'supercarsmustang',
        'supercars camaro': 'supercarscamaro',
        'supercars mustang': 'supercarsmustang',
        'cadillac v-series.r gtp': 'cadillacvseriesrgtp',
        'porsche 963 gtp': 'porsche963gtp',
        'acura arx-06 gtp': 'acuraarx06gtp',
        'bmw m hybrid v8 (evo)': 'bmwmhybridv8',
        'bmw m hybrid v8': 'bmwmhybridv8',
        'ferrari 499p': 'ferrari499p',
        'dallara p217': 'dallarap217',
        'dallara p217 lmp2': 'dallarap217',
        'ferrari 296 gt3': 'ferrari296gt3',
        'porsche 911 gt3 r (992)': 'porsche992gt3r',
        'bmw m4 gt3 evo': 'bmwm4gt3evo',
        'bmw m4 gt3': 'bmwm4gt3',
        'mercedes-amg gt3 2020': 'mercedesamggt32020',
        'mercedes-amg gt3': 'mercedesamggt32020',
        'ford mustang gt3': 'fordmustanggt3',
        'mclaren 720s gt3 evo': 'mclaren720sgt3evo',
        'mclaren 720s gt3': 'mclaren720sgt3evo',
        'aston martin vantage gt3 evo': 'astonmartinvantagegt3evo',
        'aston martin vantage gt3': 'astonmartinvantagegt3evo',
        'chevrolet corvette z06 gt3.r': 'corvettez06gt3r',
        'corvette z06 gt3.r': 'corvettez06gt3r',
        'acura nsx gt3 evo 22': 'acuransxgt3evo22',
        'acura nsx gt3': 'acuransxgt3evo22',
        'audi r8 lms evo ii gt3': 'audir8gt3evo2',
        'audi r8 lms evo ii': 'audir8gt3evo2',
        'lamborghini huracán gt3 evo': 'lamborghinihuracangt3evo',
        'lamborghini huracan gt3 evo': 'lamborghinihuracangt3evo',
        'bmw m4 g82 gt4 evo': 'bmwm4gt4evo',
        'porsche 718 cayman gt4 clubsport mr': 'porsche718gt4',
        'porsche 718 cayman gt4': 'porsche718gt4',
        'aston martin vantage gt4': 'astonmartinvantagegt4',
        'mercedes-amg gt4': 'mercedesamggt4',
        'mclaren 570s gt4': 'mclaren570sgt4',
        'ford mustang gt4': 'fordmustanggt4',
        'hyundai elantra n tcr': 'hyundaielantrantcr',
        'honda civic type r tcr': 'hondacivictypertcr',
        'audi rs3 lms gen2 tcr': 'audirs3lmsgen2tcr',
        'bmw m2 cs racing': 'bmwm2cs',
        'bmw m2': 'bmwm2cs',
        'porsche 911 gt3 cup (992)': 'porsche992cup',
        'porsche cup': 'porsche992cup',
        'super formula lights 324': 'superformalights324',
        'ray ff1600': 'rayff1600',
        'dallara ir-18 indycar': 'dallarair18',
        'dallara ir-18': 'dallarair18',
        'chevrolet camaro zl1 next gen': 'nascarchevynextgen',
        'ford mustang next gen': 'nascarfordnextgen',
        'toyota camry next gen': 'nascartoyotanextgen'
    }

    def get_iracing_setups_directory(self):
        docs_path = None
        try:
            import ctypes.wintypes
            CSIDL_PERSONAL = 5
            SHGFP_TYPE_CURRENT = 0
            buf = ctypes.create_unicode_buffer(ctypes.wintypes.MAX_PATH)
            ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_PERSONAL, None, SHGFP_TYPE_CURRENT, buf)
            docs_path = buf.value
        except Exception:
            pass
        if not docs_path or not os.path.exists(docs_path):
            docs_path = os.path.join(os.path.expanduser('~'), 'Documents')
        
        iracing_setups = os.path.join(docs_path, 'iRacing', 'setups')
        try:
            os.makedirs(iracing_setups, exist_ok=True)
        except Exception as e:
            self.log(f"Warning: Could not create iRacing setups directory: {e}")
        return iracing_setups

    def resolve_car_folder(self, car_name, suggested_folder=None):
        if suggested_folder:
            clean_sug = re.sub(r'[^a-zA-Z0-9_\-]', '', str(suggested_folder)).strip().lower()
            if clean_sug:
                return clean_sug

        if not car_name:
            return "custom_car"

        raw = str(car_name).strip().lower()
        if raw in self.IRACING_CAR_FOLDER_MAP:
            return self.IRACING_CAR_FOLDER_MAP[raw]

        for key, folder in self.IRACING_CAR_FOLDER_MAP.items():
            if key in raw or raw in key:
                return folder

        try:
            setups_dir = self.get_iracing_setups_directory()
            if os.path.exists(setups_dir):
                norm_target = re.sub(r'[^a-z0-9]', '', raw)
                for existing in os.listdir(setups_dir):
                    if os.path.isdir(os.path.join(setups_dir, existing)):
                        norm_exist = re.sub(r'[^a-z0-9]', '', existing.lower())
                        if norm_exist == norm_target or (len(norm_target) > 5 and norm_target in norm_exist):
                            return existing
        except Exception:
            pass

        clean_slug = re.sub(r'[^a-z0-9]', '', raw)
        return clean_slug or "custom_car"

    def sanitize_setup_filename(self, filename):
        if not filename:
            return f"setup_{int(time.time())}.sto"
        base = os.path.basename(str(filename)).strip()
        clean = re.sub(r'[\\/*?:"<>|]', '_', base)
        clean = clean.replace('..', '_')
        if not clean.lower().endswith('.sto'):
            clean += '.sto'
        return clean or f"setup_{int(time.time())}.sto"

    def update_job_status(self, job_id, status, message, installed_path=None):
        mid = self.config.get('machineId')
        update_data = {
            'status': status,
            'statusMessage': message,
            'updatedAt': int(time.time() * 1000)
        }
        if installed_path:
            update_data['installedPath'] = str(installed_path)
            update_data['installedAt'] = int(time.time() * 1000)

        if self.has_cloud_auth():
            if not self.rtdb_patch(f"setup_jobs/{mid}/{job_id}", update_data):
                self.log("RTDB job update error.")
            self.firestore_set_document("setup_jobs", job_id, update_data, merge=True)

    def is_safe_download_url(self, url):
        try:
            raw_url = str(url or '').strip()
            parsed = urllib.parse.urlparse(raw_url)
            if parsed.scheme.lower() != 'https':
                return False
            if parsed.username is not None or parsed.password is not None:
                return False
            if parsed.port is not None or parsed.fragment:
                return False
            hostname = parsed.hostname
            if not hostname:
                return False
            hostname_lower = hostname.lower()

            # Security: Restrict setup downloads strictly to official Firebase Storage hosts
            allowed_hosts = {'firebasestorage.googleapis.com', 'storage.googleapis.com'}
            if hostname_lower not in allowed_hosts:
                return False

            raw_path = parsed.path or ''
            decoded_path = urllib.parse.unquote(raw_path)
            decoded_query = urllib.parse.unquote(parsed.query or '')
            for text_part in (raw_path, decoded_path, decoded_query):
                if '\x00' in text_part or '\\' in text_part:
                    return False
                if '..' in text_part.split('/') or '/../' in text_part or text_part.startswith('../') or text_part.endswith('/..'):
                    return False

            bucket = None
            if hostname_lower == 'firebasestorage.googleapis.com':
                m = re.fullmatch(r'/v0/b/([^/]+)/o/([^/]+)', raw_path)
                if not m:
                    return False
                bucket = urllib.parse.unquote(m.group(1)).lower()
                obj_decoded = urllib.parse.unquote(m.group(2))
                if not obj_decoded or '..' in obj_decoded.split('/'):
                    return False
            elif hostname_lower == 'storage.googleapis.com':
                m = re.fullmatch(r'/([^/]+)/(.+)', raw_path)
                if not m:
                    return False
                bucket = urllib.parse.unquote(m.group(1)).lower()
                obj_decoded = urllib.parse.unquote(m.group(2))
                if not obj_decoded or '..' in obj_decoded.split('/'):
                    return False

            allowed_buckets = {b.lower() for b in getattr(self, 'storage_buckets', PROD_STORAGE_BUCKETS)}
            if getattr(self, 'is_staging_build', False):
                allowed_buckets -= {b.lower() for b in PROD_STORAGE_BUCKETS}
            if not bucket or bucket not in allowed_buckets:
                return False

            # Strict DNS resolution and private network check (SSRF / DNS rebinding prevention)
            addr_info = socket.getaddrinfo(hostname_lower, 443, proto=socket.IPPROTO_TCP)
            for family, socktype, proto, canonname, sockaddr in addr_info:
                ip_str = sockaddr[0]
                ip_obj = ipaddress.ip_address(ip_str)
                if ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_reserved:
                    return False

            return True
        except Exception:
            return False

    def process_setup_job(self, job_id, job):
        if not self._cloud_network_allowed():
            self.log(f"[Setup Installer] Skipped job {job_id}: Local-Only mode active.")
            return False
        try:
            download_url = job.get('downloadUrl')
            expected_checksum = str(job.get('checksum') or '').strip().lower()
            car_name = job.get('carName') or job.get('car') or ''
            suggested_folder = job.get('carFolder') or job.get('carId')
            raw_filename = job.get('fileName') or job.get('filename') or job.get('setupName') or 'setup.sto'

            if not download_url:
                raise ValueError("Job payload missing downloadUrl.")

            if not re.fullmatch(r'[0-9a-f]{64}', expected_checksum):
                raise ValueError("Job payload missing valid 64-char SHA-256 checksum.")

            if not self.is_safe_download_url(download_url):
                raise ValueError("Insecure downloadUrl rejected (must be official GRiD UP Firebase Storage HTTPS URL).")

            self.update_job_status(job_id, 'downloading', f"Downloading setup for {car_name or 'car'}...")
            self.log(f"[Setup Installer] Downloading job {job_id} from {download_url[:60]}...")

            class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    raise ValueError("HTTP redirects are not allowed for setup downloads.")

            opener = urllib.request.build_opener(_NoRedirectHandler)
            req = urllib.request.Request(download_url, headers={'User-Agent': 'GRiD-UP-Telemetry-SetupInstaller/1.0'})
            with opener.open(req, timeout=15) as resp:
                data = resp.read(3 * 1024 * 1024 + 1)

            if not data:
                raise ValueError("Downloaded file is empty (0 bytes).")

            if len(data) > 3 * 1024 * 1024:
                raise ValueError(f"Setup file exceeds 3MB limit ({len(data)} bytes).")

            computed_checksum = hashlib.sha256(data).hexdigest().lower()
            if computed_checksum != expected_checksum:
                raise ValueError(f"SHA-256 Checksum mismatch! Expected {expected_checksum[:12]}..., got {computed_checksum[:12]}...")

            if len(data) < 16:
                raise ValueError("File is too small to be a valid iRacing .sto setup.")

            setups_dir = self.get_iracing_setups_directory()
            car_folder = self.resolve_car_folder(car_name, suggested_folder)
            target_car_dir = os.path.join(setups_dir, car_folder)
            os.makedirs(target_car_dir, exist_ok=True)

            safe_filename = self.sanitize_setup_filename(raw_filename)
            target_path = os.path.join(target_car_dir, safe_filename)

            # Strict path containment verification to eliminate path traversal risks
            abs_setups = os.path.abspath(setups_dir)
            abs_target = os.path.abspath(target_path)
            if not abs_target.startswith(abs_setups + os.sep) and abs_target != abs_setups:
                raise ValueError("Invalid target setup path: path traversal detected.")

            temp_path = target_path + f".tmp_{int(time.time())}"
            with open(temp_path, "wb") as f:
                f.write(data)

            if os.path.exists(target_path):
                os.replace(temp_path, target_path)
            else:
                os.rename(temp_path, target_path)

            success_msg = f"Successfully installed to iRacing ({car_folder}/{safe_filename})"
            self.update_job_status(job_id, 'installed', success_msg, installed_path=target_path)
            self.log(f"[Setup Installer] SUCCESS: {success_msg}")

            if self.status_callback:
                self.status_callback("setup_installed", {
                    "jobId": job_id,
                    "carFolder": car_folder,
                    "fileName": safe_filename,
                    "targetPath": target_path
                })

        except Exception as e:
            err_msg = str(e)
            self.log(f"[Setup Installer] FAILED job {job_id}: {err_msg}")
            self.update_job_status(job_id, 'failed', f"Installation failed: {err_msg}")

    def start_setup_installer_worker(self):
        if getattr(self, 'setup_installer_running', False):
            return
        self.setup_installer_running = True

        def worker():
            mid = self.config.get('machineId')
            self.log(f"[Setup Installer] Background worker started for machineId: {mid}")
            processed_jobs = set()

            while self.running and getattr(self, 'setup_installer_running', False):
                if not self._cloud_network_allowed():
                    time.sleep(5)
                    continue
                if self.has_cloud_auth():
                    try:
                        # 1. Announce presence to driver_registry (with ownership protection)
                        self.register_driver_machine(
                            mid,
                            self.config.get("driverName", "GRiD UP Driver"),
                            self.config.get("driverUid", ""),
                            extra_fields={"online": True, "installer_active": True}
                        )

                        # 1b. Flush any pending race logs saved while offline (snapshot under lock; upload outside lock)
                        now_ts = time.time()
                        with self._get_queue_lock():
                            due_items = [
                                (p_sid, dict(entry))
                                for p_sid, entry in self.pending_race_logs.items()
                                if isinstance(entry, dict)
                                and entry.get('status') not in ('permanent_error', 'requires_action', 'partial')
                                and now_ts >= entry.get('next_retry_ts', 0)
                            ]
                        for p_sid, entry in due_items:
                            p_file = entry.get('file')
                            if p_file and os.path.exists(p_file):
                                try:
                                    with open(p_file, 'r', encoding='utf-8') as pf:
                                        p_data = json.load(pf)
                                    cloud_doc = self._prepare_firestore_race_log_payload(p_data)
                                    is_partial = (cloud_doc.get("summary", {}).get("upload_completeness") == "partial")
                                    if is_partial:
                                        existing_doc = self.firestore_get_document("race_logs", str(p_sid))
                                        existing_sum = existing_doc.get("summary") if isinstance(existing_doc, dict) else None
                                        if isinstance(existing_sum, dict) and existing_sum.get("upload_completeness") == "complete":
                                            with self._get_queue_lock():
                                                self.pending_race_logs.pop(p_sid, None)
                                            self._save_pending_uploads()
                                            continue
                                    ok, st = self.firestore_set_document_detailed("race_logs", str(p_sid), cloud_doc, merge=False)
                                    if ok:
                                        if not is_partial:
                                            with self._get_queue_lock():
                                                self.uploaded_sessions.add(str(p_sid))
                                                self.pending_race_logs.pop(p_sid, None)
                                            self._save_uploaded_sessions()
                                            self._save_pending_uploads()
                                            self.log(f"[Sync] Uploaded complete queued race log {p_sid} to Firestore.")
                                        else:
                                            with self._get_queue_lock():
                                                self.pending_race_logs[p_sid] = {
                                                    'file': p_file,
                                                    'attempts': 0,
                                                    'status': 'partial',
                                                    'upload_completeness': 'partial',
                                                    'laps_truncated': bool(cloud_doc['summary'].get('laps_truncated')),
                                                    'events_truncated': bool(cloud_doc['summary'].get('events_truncated')),
                                                    'setup_yaml_omitted_cloud': bool(cloud_doc['summary'].get('setup_yaml_omitted_cloud')),
                                                    'last_status': st,
                                                    'error_ts': now_ts,
                                                    'last_error': 'Partial cloud upload (truncated to Firestore document limits)',
                                                    'next_retry_ts': 0,
                                                }
                                            self._save_pending_uploads()
                                            self.log(f"[Sync] Uploaded PARTIAL queued summary for {p_sid}; full local log preserved.")
                                    elif st in (400, 403):
                                        with self._get_queue_lock():
                                            if p_sid in self.pending_race_logs:
                                                self.pending_race_logs[p_sid]['status'] = 'requires_action'
                                                self.pending_race_logs[p_sid]['last_status'] = st
                                                self.pending_race_logs[p_sid]['error_ts'] = now_ts
                                                self.pending_race_logs[p_sid]['last_error'] = f"HTTP {st}"
                                        self.log(f"[Sync] Race log {p_sid} requires action (HTTP {st} permission/schema error).")
                                        self._save_pending_uploads()
                                    else:
                                        with self._get_queue_lock():
                                            if p_sid in self.pending_race_logs:
                                                att = self.pending_race_logs[p_sid].get('attempts', 0) + 1
                                                self.pending_race_logs[p_sid]['attempts'] = att
                                                self.pending_race_logs[p_sid]['last_status'] = st
                                                self.pending_race_logs[p_sid]['next_retry_ts'] = now_ts + min(1800, 30 * (2 ** min(att, 6)))
                                        self._save_pending_uploads()
                                except Exception:
                                    with self._get_queue_lock():
                                        if p_sid in self.pending_race_logs:
                                            att = self.pending_race_logs[p_sid].get('attempts', 0) + 1
                                            self.pending_race_logs[p_sid]['attempts'] = att
                                            self.pending_race_logs[p_sid]['next_retry_ts'] = now_ts + min(1800, 30 * (2 ** min(att, 6)))
                                    self._save_pending_uploads()

                        # 2. Check pending jobs for this machine
                        jobs_snap = self.rtdb_get(f"setup_jobs/{mid}")

                        if jobs_snap and isinstance(jobs_snap, dict):
                            for jid, jdata in jobs_snap.items():
                                if isinstance(jdata, dict):
                                    status = jdata.get('status')
                                    if status == 'queued' and jid not in processed_jobs:
                                        processed_jobs.add(jid)
                                        self.process_setup_job(jid, jdata)

                    except Exception as e:
                        pass

                time.sleep(2.0)

        t = threading.Thread(target=worker, daemon=True)
        t.start()

class GridUpTelemetryTray:
    """Manages the Windows taskbar system tray icon, notification menu, and background state."""
    def __init__(self, bridge):
        self.bridge = bridge
        self.icon = None
        self.is_connected = False
        self.console_visible = False
        self._lock = threading.Lock()

    def get_icon_image(self):
        possible_paths = [
            os.path.join(BASE_DIR, "icon.ico"),
            os.path.join(BASE_DIR, "icon.png"),
            os.path.join(BASE_DIR, "..", "assets", "G_2.png"),
            os.path.join(BASE_DIR, "assets", "G_2.png")
        ]
        for p in possible_paths:
            if os.path.exists(p):
                try:
                    img = Image.open(p).convert("RGBA")
                    return img.resize((64, 64), Image.Resampling.LANCZOS)
                except Exception:
                    pass

        try:
            img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
            draw = ImageDraw.Draw(img)
            draw.rounded_rectangle([2, 2, 62, 62], radius=14, fill="#0A0E17", outline="#00CFFF", width=3)
            draw.arc([16, 16, 48, 48], start=45, end=315, fill="#00CFFF", width=6)
            draw.line([32, 32, 48, 32], fill="#00CFFF", width=6)
            draw.line([48, 32, 48, 44], fill="#00CFFF", width=6)
            return img
        except Exception:
            return Image.new("RGBA", (64, 64), (0, 207, 255, 255))

    def build_menu(self):
        console_action = "Hide Console Window" if self.console_visible else "Show Console Window"

        mode_suffix = ""
        if getattr(self.bridge, 'is_local_only', False):
            mode_suffix = " [Local-Only (Offline)]"
        elif getattr(self.bridge, 'is_staging_build', False):
            mode_suffix = f" [STAGING: {getattr(self.bridge, 'firebase_project_id', '')}]"

        return pystray.Menu(
            pystray.MenuItem(f"GRiD UP Telemetry (v{BRIDGE_VERSION}){mode_suffix}", lambda: None, enabled=False),
            pystray.MenuItem(
                lambda item: ("Status: iRacing Connected" if (self.is_connected or self.bridge.ir.is_connected) else "Status: Waiting for iRacing...")
                + (" [Local-Only (Offline)]" if getattr(self.bridge, 'is_local_only', False) else ""),
                lambda: None,
                enabled=False,
            ),
            pystray.MenuItem(lambda item: f"Driver: {self.bridge.config.get('driverName', 'GRiD UP Driver')}", lambda: None, enabled=False),
            pystray.MenuItem(lambda item: f"Team: {self.bridge.config.get('teamId', 'solo').upper()}", lambda: None, enabled=False),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Open Team Portal", lambda: webbrowser.open("https://gridup.online/portal.html"), default=True),
            pystray.MenuItem("Open Live Telemetry", lambda: webbrowser.open("https://gridup.online/telemetry")),
            pystray.MenuItem("Open Live Data Center", lambda: webbrowser.open("https://gridup.online/data-center.html")),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Retry Pending Uploads", lambda: self.bridge.retry_pending_uploads(include_action_required=True)),
            pystray.MenuItem("Connection Diagnostics", self.show_connection_diagnostics),
            pystray.MenuItem("Check for Updates", lambda: self.bridge.check_and_apply_remote_update(show_dialog=True)),
            pystray.MenuItem("Start with Windows", self.toggle_windows_startup, checked=lambda item: self.bridge.is_windows_startup_enabled()),
            pystray.MenuItem(console_action, self.toggle_console),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Exit Telemetry Tool", self.exit_app)
        )

    def show_connection_diagnostics(self):
        def _show():
            sim_status, event_status = self.bridge._diagnose_iracing_status()
            log_path = getattr(self.bridge, "log_file_path", None) or os.path.join(APP_DATA_DIR, "telemetry_recorder.log")
            msg = (
                f"GRiD UP Telemetry v{BRIDGE_VERSION}\n\n"
                f"iRacing Connected: {bool(self.bridge.ir.is_connected)}\n"
                f"SimStatus (32034): {sim_status}\n"
                f"Shared Memory: {event_status}\n"
                f"Driver: {self.bridge.config.get('driverName', 'Unknown')}\n"
                f"Team: {self.bridge.config.get('teamId', 'solo')}\n"
                f"Auth State: {getattr(self.bridge, 'auth_state', 'OK')}\n"
                f"Loop Ticks: {getattr(self.bridge, '_loop_tick_count', 0)}\n"
                f"Loop Stage: {getattr(self.bridge, '_loop_stage', 'unknown')}\n"
                f"Stream Path: {getattr(self.bridge, '_last_stream_write_path', 'None')}\n"
                f"Last Stream Write: {getattr(self.bridge, '_last_stream_write_status', 'Not attempted')}\n"
                f"Log File: {log_path}"
            )
            self.bridge._show_update_messagebox(msg, "GRiD UP Telemetry - Diagnostics")
        threading.Thread(target=_show, daemon=True).start()

    def show_pairing_pin(self):
        _, pin = self.bridge.generate_new_pairing_session(notify_ui=False, force_rotate=True)
        if sys.platform == "win32" and "--no-tray" not in sys.argv:
            try:
                msg = f"Your 6-digit GRiD UP Pairing PIN is:\n\n    {pin}\n\nValid for 2 minutes (single-use)."
                threading.Thread(
                    target=lambda: ctypes.windll.user32.MessageBoxW(0, msg, "GRiD UP - Pairing PIN", 0x40 | 0x40000),
                    daemon=True,
                ).start()
            except Exception:
                pass

    def toggle_windows_startup(self, icon=None, item=None):
        next_state = not self.bridge.is_windows_startup_enabled()
        self.bridge.set_windows_startup(next_state)

    def toggle_console(self):
        if sys.platform == "win32" and "--no-tray" not in sys.argv:
            try:
                import ctypes
                hwnd = ctypes.windll.kernel32.GetConsoleWindow()
                if hwnd:
                    if self.console_visible:
                        ctypes.windll.user32.ShowWindow(hwnd, 0) # SW_HIDE
                        self.console_visible = False
                    else:
                        ctypes.windll.user32.ShowWindow(hwnd, 5) # SW_SHOW
                        ctypes.windll.user32.SetForegroundWindow(hwnd)
                        self.console_visible = True
                else:
                    if not self.console_visible:
                        ctypes.windll.kernel32.AllocConsole()
                        try:
                            sys.stdout = open("CONOUT$", "w")
                            sys.stderr = open("CONOUT$", "w")
                        except Exception:
                            pass
                        self.console_visible = True
                    else:
                        ctypes.windll.kernel32.FreeConsole()
                        self.console_visible = False
                self.update_menu()
            except Exception:
                pass

    def update_menu(self):
        if self.icon:
            try:
                self.icon.menu = self.build_menu()
                if hasattr(self.icon, "update_menu"):
                    self.icon.update_menu()
                is_live_conn = bool(self.is_connected or self.bridge.ir.is_connected)
                status_str = "Connected to iRacing" if is_live_conn else "Waiting for iRacing..."
                if getattr(self.bridge, 'is_local_only', False):
                    status_str = f"Local-Only (Offline) - {status_str}"
                self.icon.title = f"GRiD UP Telemetry - {status_str}"
            except Exception:
                pass

    def on_status_change(self, event_type, data):
        with self._lock:
            if event_type == "connection":
                self.is_connected = bool(data)
                self.update_menu()
            elif event_type in ("config", "route", "teams"):
                self.update_menu()
            elif event_type == "pairing_pin" and isinstance(data, dict):
                pin_val = data.get("pin", "")
                if pin_val and sys.platform == "win32":
                    msg = f"Web Pairing Requested!\n\nEnter this 6-digit PIN in your browser:\n\n    {pin_val}\n\nValid for 2 minutes (single-use)."
                    threading.Thread(
                        target=lambda m=msg: ctypes.windll.user32.MessageBoxW(0, m, "GRiD UP - Pairing PIN", 0x40 | 0x40000),
                        daemon=True,
                    ).start()
            elif event_type == "setup_installed":
                if self.icon and isinstance(data, dict):
                    try:
                        self.icon.notify(f"Installed setup for {data.get('carFolder')}", title="GRiD UP Setup Installer")
                    except Exception:
                        pass
            elif event_type == "exit_for_update":
                self.exit_app()
            elif event_type == "update_result":
                if self.icon and isinstance(data, dict):
                    try:
                        msg = data.get("message", "Update check complete.")
                        self.icon.notify(msg, title="GRiD UP Telemetry Updates")
                    except Exception:
                        pass

    def run(self):
        image = self.get_icon_image()
        status_str = "Connected to iRacing" if self.is_connected else "Waiting for iRacing..."
        if getattr(self.bridge, 'is_local_only', False):
            status_str = f"Local-Only (Offline) - {status_str}"
        self.icon = pystray.Icon(
            "GridUpTelemetry",
            image,
            f"GRiD UP Telemetry - {status_str}",
            menu=self.build_menu()
        )
        self.icon.run()

    def exit_app(self):
        self.bridge.running = False
        if self.icon:
            try:
                self.icon.stop()
            except Exception:
                pass


def hide_console_window():
    """Hides the console window on Windows if not running with explicit --console or --debug."""
    if sys.platform == "win32" and "--console" not in sys.argv and "--debug" not in sys.argv:
        try:
            import ctypes
            hwnd = ctypes.windll.kernel32.GetConsoleWindow()
            if hwnd:
                ctypes.windll.user32.ShowWindow(hwnd, 0) # SW_HIDE
        except Exception:
            pass


if __name__ == "__main__":
    hide_console_window()

    print("=" * 65)
    print("   GRiD UP SIM RACING - TELEMETRY RECORDER & PITWALL BRIDGE")
    print(f"   Version:    {BRIDGE_VERSION}")
    print("=" * 65)

    try:
        bridge = TelemetryBridge()
    except Exception as startup_err:
        err_txt = f"GRiD UP Telemetry failed to start:\n\n{startup_err}"
        print(f"[FATAL] {startup_err}")
        if sys.platform == "win32" and "--no-tray" not in sys.argv:
            try:
                ctypes.windll.user32.MessageBoxW(0, err_txt, "GRiD UP Telemetry - Configuration Error", 0x10 | 0x40000)
            except Exception:
                pass
        sys.exit(1)
    print("[+] Ready for iRacing simulator connection...")
    print("[*] WebSocket server: ws://127.0.0.1:23099")
    print("[*] Local Web Pairing: http://127.0.0.1:9099")

    if HAS_TRAY and "--no-tray" not in sys.argv:
        tray_app = GridUpTelemetryTray(bridge)
        bridge.status_callback = tray_app.on_status_change

        bridge_thread = threading.Thread(target=bridge.loop, daemon=True)
        bridge_thread.start()

        try:
            tray_app.run()
        except KeyboardInterrupt:
            pass
        finally:
            bridge.running = False
    else:
        try:
            bridge.loop()
        except KeyboardInterrupt:
            print("\n[-] Shutting down bridge cleanly...")
            bridge.running = False
