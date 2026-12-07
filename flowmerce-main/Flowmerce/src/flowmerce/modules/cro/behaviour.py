"""Once a day, store each store's Clarity behaviour figures per page (owner, 7 Dec 2026; phase 1 of
docs/plans/cro-drop-points.md). New database only (schema `flowmerce`).

* When: from the first background round after the store's local midnight, so a read covers about
  the store's previous day. Clarity only gives "the last 24 hours from now", so each read is stored
  as one 24-hour window with its real start and end (UTC). A missed window is lost, never estimated.
* What: three reads per store, most useful first: pages, pages x device, pages x channel. Each read
  counts as done for the day only once its rows are saved; a read that failed is tried again in a
  later round (its window then ends later) while calls are left. Rows go to
  `flowmerce.cro_behaviour_daily`, one row per page (its URL variants merged by `clarity.rows`;
  upsert on store, source, window, page URL, device, channel), so saving a read twice keeps one
  copy.
* Calls: every attempt is logged in `flowmerce.cro_clarity_call` (a successful one after its rows
  are saved). At most CALL_CAP attempts in any 24 hours, under Clarity's 10 a day, leaving room for
  a manual check. Only one copy of the app may run this (Render, where SCHEDULER=true): the count
  is read, then written, so two copies could each spend up to the cap.
* Switch: CRO_CLARITY_READ (off by default). Rows older than KEEP_DAYS days are removed.

Error strategy: nothing here is shown to the team as a failure; the CRO round reports the state. A
missing token or switch is a quiet "not_configured" / "off". A refused token or Clarity's limit
stops the reads for 24 hours (a warning naming the store). A network failure or 5xx is retried by
`clarity.read_insights`; what still fails is logged and tried again next round while calls are
left. A database failure is logged and ends the round's read. `read_clarity_if_due` never raises.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from datetime import time as clock
from typing import Any

import httpx

from ..shipping.supabase import SupabaseClient, SupabaseError
from . import clarity, data
from .config import STORE_BRAND, cro_client, cro_config, is_new_db

log = logging.getLogger(__name__)

BEHAVIOUR_TABLE = "cro_behaviour_daily"
CALL_TABLE = "cro_clarity_call"
SOURCE = "clarity"
# Read name (stored in the call log) -> the dimensions asked for, most useful first.
READS: dict[str, tuple[str, ...]] = {
    "URL": ("URL",),
    "URL+Device": ("URL", "Device"),
    "URL+Channel": ("URL", "Channel"),
}
CALL_CAP = 8  # attempts in any 24 hours (Clarity allows 10 a day; 2 stay free for a manual check)
STOP_STATES = ("token_refused", "daily_limit")  # after one of these, no read for 24 hours
WINDOW = timedelta(hours=24)
KEEP_DAYS = 400  # behaviour rows kept
KEEP_CALL_DAYS = 30  # call log kept
CONFLICT = "store_id,source,window_start,page_url,device,channel"


@dataclass(frozen=True)
class Connections:
    """Where the read reaches the database and Clarity; tests pass fakes."""

    db: SupabaseClient | None = None
    clarity_transport: httpx.BaseTransport | None = None
    sleep: Callable[[float], None] = time.sleep


@dataclass(frozen=True)
class ReadJob:
    """One store's reads to do now."""

    store: str
    project: clarity.ClarityProject
    local_now: datetime  # the store's own time, timezone-aware
    reads: tuple[str, ...]  # names from READS
    calls_used: int  # attempts already made in the last 24 hours


def read_clarity_if_due(
    store: str, local_now: datetime, conn: Connections | None = None
) -> dict[str, Any]:
    """Read the store's last 24 hours from Clarity for the reads still due today. `local_now` is the
    store's own time (timezone-aware). Never raises; returns {"state": ...} for the CRO round."""
    if not cro_config().clarity_read:
        return {"state": "off"}
    project = clarity.project_for(STORE_BRAND.get(store, ""))
    if project is None:
        return {"state": "not_configured"}
    conn = conn or Connections()
    c = conn.db or cro_client()
    if not is_new_db(c):
        return {"state": "old_database"}
    try:
        calls = recent_calls(store, local_now, c)
        due = reads_due(calls, local_now)
        if not due:
            return {"state": "not_due"}
        job = ReadJob(store, project, local_now, due, len(calls))
        return read_clarity(job, c, conn)
    except SupabaseError as e:
        log.warning("Clarity read for %s could not use the database: %s", store, e.message)
        return {"state": "failed", "error": e.message[:300]}
    except Exception as e:  # noqa: BLE001 - the CRO round must go on
        log.exception("Clarity read for %s crashed", store)
        return {"state": "failed", "error": str(e)[:300]}


def reads_due(calls: list[dict[str, Any]], local_now: datetime) -> tuple[str, ...]:
    """The reads still to do now, given the store's Clarity calls of the last 24 hours
    (called_at, dimensions, status): none within 24 hours of a refused token or Clarity's limit,
    none once CALL_CAP attempts were made, otherwise every read not saved since the store's
    midnight."""
    if any(c["status"] in STOP_STATES for c in calls) or len(calls) >= CALL_CAP:
        return ()
    midnight = datetime.combine(local_now.date(), clock(0), local_now.tzinfo)
    saved = {c["dimensions"] for c in calls if c["status"] == "ok" and _at(c) >= midnight}
    return tuple(name for name in READS if name not in saved)


def read_clarity(job: ReadJob, c: SupabaseClient, conn: Connections) -> dict[str, Any]:
    """The job's reads for one 24-hour window ending now, each saved as it comes. Returns what
    happened per read. Raises SupabaseError when the database refuses a write."""
    owner = _owner_ids(job.store, c)
    end = job.local_now.astimezone(UTC).replace(second=0, microsecond=0)
    window = {"window_start": (end - WINDOW).isoformat(), "window_end": end.isoformat()}
    used = job.calls_used
    out: dict[str, Any] = {"state": "ok", "window_end": window["window_end"], "reads": {}}

    def log_call(name: str, status: str) -> None:
        # If this insert fails the attempt is not counted, but the SupabaseError ends the round.
        c.insert(CALL_TABLE, {**owner, "dimensions": name, "status": status})

    def counter(name: str) -> Callable[[str], None]:
        def count(status: str) -> None:
            nonlocal used
            used += 1
            if status != "ok":  # a success is logged once its rows are saved (below)
                log_call(name, status)

        return count

    for name in job.reads:
        try:
            got = clarity.read_insights(
                job.project,
                READS[name],
                calls_left=CALL_CAP - used,
                on_call=counter(name),
                transport=conn.clarity_transport,
                sleep=conn.sleep,
            )
        except clarity.ClarityError as e:
            log.warning("Clarity read %s for %s failed: %s", name, job.store, e.message)
            out["reads"][name] = {"state": e.state}
            if e.state in STOP_STATES:
                break
            continue
        pages = clarity.rows(got.body, job.project)
        saved = [{**owner, "source": SOURCE, **window, **r} for r in pages]
        _upsert(saved, {**owner, "dimensions": name}, c)
        log_call(name, "ok")
        counts = {"rows": len(saved), **clarity.left_out(got.body, job.project.hosts)}
        out["reads"][name] = _report(f"{name} for {job.store}", got, counts)
    out["state"] = _overall(out["reads"])
    _remove_old(owner["store_id"], end, c)
    return out


def _upsert(rows: list[dict[str, Any]], call: dict[str, str], c: SupabaseClient) -> None:
    """Save one read's rows. When the database refuses them, the attempt is logged as save_failed
    (it still counts towards the cap, and the read stays due) and the error goes on."""
    try:
        c.upsert(BEHAVIOUR_TABLE, rows, CONFLICT)
    except SupabaseError:
        c.insert(CALL_TABLE, {**call, "status": "save_failed"})
        raise


def _report(label: str, got: clarity.Insights, counts: dict[str, int]) -> dict[str, Any]:
    """What one saved read gives the round's report (`counts`: rows saved, URLs left out). A cut-off
    answer, too-long URLs or figures with no merge rule are logged as warnings; other hosts (theme
    previews) are expected."""
    unknown = clarity.unknown_fields(got.body)
    if unknown:
        log.warning("Clarity read %s: figures with no merge rule left out: %s", label, unknown)
    if got.cut_off or counts["long_urls"]:
        log.warning(
            "Clarity read %s: %s; %d URL(s) longer than %d characters skipped",
            label,
            "1,000 rows, so some pages were probably left out" if got.cut_off else "complete",
            counts["long_urls"],
            clarity.MAX_URL_LENGTH,
        )
    return {"state": "ok", "cut_off": got.cut_off, **counts, "unknown_fields": len(unknown)}


def _overall(reads: dict[str, dict[str, Any]]) -> str:
    """ok when every read tried this round was saved, failed when none was, else partly."""
    states = [r["state"] for r in reads.values()]
    if all(s == "ok" for s in states):
        return "ok"
    return "partly" if "ok" in states else "failed"


def recent_calls(store: str, now: datetime, c: SupabaseClient) -> list[dict[str, Any]]:
    """The store's Clarity call attempts of the last 24 hours (called_at, dimensions, status)."""
    since = (now - WINDOW).isoformat()
    return c.select(
        CALL_TABLE,
        [
            ("select", "called_at,dimensions,status"),
            ("store_id", f"eq.{data.store_row(store, c)['id']}"),
            ("called_at", f"gte.{since}"),
        ],
        limit=100,
    ).rows


def _remove_old(store_id: str, now: datetime, c: SupabaseClient) -> None:
    """Delete behaviour rows past KEEP_DAYS and call rows past KEEP_CALL_DAYS (only ids return)."""
    c.delete_returning(
        BEHAVIOUR_TABLE,
        [
            ("store_id", f"eq.{store_id}"),
            ("source", f"eq.{SOURCE}"),
            ("window_end", f"lt.{(now - timedelta(days=KEEP_DAYS)).isoformat()}"),
            ("select", "store_id"),
        ],
    )
    c.delete_returning(
        CALL_TABLE,
        [
            ("store_id", f"eq.{store_id}"),
            ("called_at", f"lt.{(now - timedelta(days=KEEP_CALL_DAYS)).isoformat()}"),
            ("select", "id"),
        ],
    )


def _owner_ids(store: str, c: SupabaseClient) -> dict[str, str]:
    row = data.store_row(store, c)
    return {"workspace_id": str(row["workspace_id"]), "store_id": str(row["id"])}


def _at(call: dict[str, Any]) -> datetime:
    return datetime.fromisoformat(str(call["called_at"]).replace("Z", "+00:00"))
