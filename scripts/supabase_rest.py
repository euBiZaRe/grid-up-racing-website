"""
Lightweight Supabase PostgREST helper for GRiD UP GitHub Actions & sync scripts.
Replaces firebase-admin Firestore calls while preserving the {id, data, updated_at}
JSONB document model used by js/supabase-compat.js.
"""
from __future__ import annotations

import datetime as _dt
import os
from typing import Any, Dict, List, Optional

import requests

DEFAULT_SUPABASE_URL = "https://mwkpstkxljrezoyqqyjs.supabase.co"
DEFAULT_SUPABASE_ANON_KEY = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im13a3BzdGt4bGpyZXpveXFxeWpzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc1MDg5NTAsImV4cCI6MjExMzA4NDk1MH0."
    "g2TzL_SqIDZfshtt8DwnWMLQ5aomCT9xhVNa33pcMa8"
)


def _utc_now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat()


def get_config(require_service_role: bool = False) -> Optional[Dict[str, str]]:
    url = (os.environ.get("SUPABASE_URL") or DEFAULT_SUPABASE_URL).strip().rstrip("/")
    service_key = (os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or "").strip()
    anon_key = (os.environ.get("SUPABASE_ANON_KEY") or DEFAULT_SUPABASE_ANON_KEY).strip()

    if require_service_role and not service_key:
        return None
    key = service_key or anon_key
    if not url or not key:
        return None
    return {"url": url, "key": key, "is_service_role": "1" if service_key else ""}


def _headers(key: str, prefer: Optional[str] = None) -> Dict[str, str]:
    hdrs = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
    }
    if prefer:
        hdrs["Prefer"] = prefer
    return hdrs


def list_docs(table: str, require_service_role: bool = False, timeout: int = 15) -> List[Dict[str, Any]]:
    cfg = get_config(require_service_role=require_service_role)
    if not cfg:
        return []
    resp = requests.get(
        f"{cfg['url']}/rest/v1/{table}",
        params={"select": "id,data,updated_at"},
        headers=_headers(cfg["key"]),
        timeout=timeout,
    )
    resp.raise_for_status()
    rows = resp.json()
    out: List[Dict[str, Any]] = []
    for row in rows if isinstance(rows, list) else []:
        data = dict(row.get("data") or {})
        data["_docId"] = row.get("id")
        out.append(data)
    return out


def get_doc(table: str, doc_id: str, require_service_role: bool = False, timeout: int = 15) -> Optional[Dict[str, Any]]:
    cfg = get_config(require_service_role=require_service_role)
    if not cfg:
        return None
    resp = requests.get(
        f"{cfg['url']}/rest/v1/{table}",
        params={"id": f"eq.{doc_id}", "select": "id,data,updated_at"},
        headers=_headers(cfg["key"]),
        timeout=timeout,
    )
    resp.raise_for_status()
    rows = resp.json()
    if not rows:
        return None
    data = dict(rows[0].get("data") or {})
    data["_docId"] = rows[0].get("id")
    return data


def merge_doc(table: str, doc_id: str, patch: Dict[str, Any], timeout: int = 15) -> bool:
    """Merge `patch` into existing `data` JSONB without dropping unrelated fields."""
    cfg = get_config(require_service_role=True)
    if not cfg:
        return False
    existing = get_doc(table, doc_id, require_service_role=True, timeout=timeout) or {}
    existing.pop("_docId", None)
    merged = {**existing, **patch}
    payload = {"id": doc_id, "data": merged, "updated_at": _utc_now_iso()}
    resp = requests.post(
        f"{cfg['url']}/rest/v1/{table}",
        params={"on_conflict": "id"},
        json=payload,
        headers=_headers(cfg["key"], prefer="resolution=merge-duplicates,return=minimal"),
        timeout=timeout,
    )
    resp.raise_for_status()
    return True


def delete_doc(table: str, doc_id: str, timeout: int = 15) -> bool:
    cfg = get_config(require_service_role=True)
    if not cfg:
        return False
    resp = requests.delete(
        f"{cfg['url']}/rest/v1/{table}",
        params={"id": f"eq.{doc_id}"},
        headers=_headers(cfg["key"]),
        timeout=timeout,
    )
    resp.raise_for_status()
    return True


def get_subdoc(parent_path: str, doc_id: str, require_service_role: bool = False, timeout: int = 15) -> Optional[Dict[str, Any]]:
    cfg = get_config(require_service_role=require_service_role)
    if not cfg:
        return None
    resp = requests.get(
        f"{cfg['url']}/rest/v1/subcollection_docs",
        params={
            "parent_path": f"eq.{parent_path}",
            "doc_id": f"eq.{doc_id}",
            "select": "parent_path,doc_id,data,updated_at",
        },
        headers=_headers(cfg["key"]),
        timeout=timeout,
    )
    resp.raise_for_status()
    rows = resp.json()
    if not rows:
        return None
    return dict(rows[0].get("data") or {})


def merge_subdoc(parent_path: str, doc_id: str, patch: Dict[str, Any], timeout: int = 15) -> bool:
    cfg = get_config(require_service_role=True)
    if not cfg:
        return False
    existing = get_subdoc(parent_path, doc_id, require_service_role=True, timeout=timeout) or {}
    merged = {**existing, **patch}
    payload = {
        "parent_path": parent_path,
        "doc_id": doc_id,
        "data": merged,
        "updated_at": _utc_now_iso(),
    }
    resp = requests.post(
        f"{cfg['url']}/rest/v1/subcollection_docs",
        params={"on_conflict": "parent_path,doc_id"},
        json=payload,
        headers=_headers(cfg["key"], prefer="resolution=merge-duplicates,return=minimal"),
        timeout=timeout,
    )
    resp.raise_for_status()
    return True


def delete_subdoc(parent_path: str, doc_id: str, timeout: int = 15) -> bool:
    cfg = get_config(require_service_role=True)
    if not cfg:
        return False
    resp = requests.delete(
        f"{cfg['url']}/rest/v1/subcollection_docs",
        params={"parent_path": f"eq.{parent_path}", "doc_id": f"eq.{doc_id}"},
        headers=_headers(cfg["key"]),
        timeout=timeout,
    )
    resp.raise_for_status()
    return True
