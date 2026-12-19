import datetime as _dt
import os
import sys

try:
    from scripts.supabase_rest import (
        delete_doc,
        get_config,
        get_doc,
        get_subdoc,
        merge_subdoc,
    )
except ImportError:
    from supabase_rest import (
        delete_doc,
        get_config,
        get_doc,
        get_subdoc,
        merge_subdoc,
    )


def check_requests():
    workflow_id = sys.argv[1] if len(sys.argv) > 1 else 'update-profiles.yml'
    event_name = os.environ.get('GITHUB_EVENT_NAME', '')
    is_scheduled_or_manual = event_name in ('schedule', 'workflow_dispatch', '')

    if get_config(require_service_role=True):
        try:
            for bad_id in ['TEST-EVENT', 'test-event']:
                if get_doc('events', bad_id, require_service_role=True):
                    delete_doc('events', bad_id)
                    print(f"[OK] Purged '{bad_id}' from events collection.")
                delete_doc('race_lineups', bad_id)
                delete_doc('event_availability', bad_id)
        except Exception as clean_err:
            print(f"Warning during event purge: {clean_err}")

        try:
            data = get_subdoc('sync_requests', workflow_id, require_service_role=True)
            if data and data.get('status') == 'pending':
                print(f"Found pending request for {workflow_id}. Starting sync...")
                merge_subdoc(
                    'sync_requests',
                    workflow_id,
                    {
                        'status': 'running',
                        'startedAt': _dt.datetime.now(_dt.timezone.utc).isoformat(),
                    },
                )
                return True
        except Exception as e:
            print(f"Warning checking Supabase sync_requests: {e}")

    if is_scheduled_or_manual:
        print(f"Event '{event_name or 'local'}' detected. Continuing sync...")
        return True

    print(f"No pending request for {workflow_id}. Skipping.")
    return False


if __name__ == "__main__":
    if check_requests():
        sys.exit(0)
    else:
        sys.exit(1)
