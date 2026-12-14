"""The Shopify orders job: every SYNC_ORDERS_MINUTES (default 15), for Ridhi then Cotton Print Club,
copy the orders that changed since the last run into the shared database (stream `shopify.orders`,
mode `incremental`). Moved from the Firebase backend's orders.ts (owner, 14 Dec 2026).

One run for one store:
1. `job_start`: the database's lock and run log; refused while another copy runs.
2. Pages of orders changed since the cursor, minus a 10-minute overlap so nothing slips through.
3. `ingest_shopify_orders` once per page, in one transaction; the cursor moves only after the page
   is saved.
4. `job_finish` with the cursor and counts.
A run stops by itself after RUN_SECONDS and the next one carries on from the cursor. The first run
ever reads the last FIRST_RUN_DAYS days.

Errors: nothing here is shown to a person. A failed page ends the run as "failed" (or "partial"
when earlier pages were saved) in `flowmerce.sync_run`, with the message, and in the log; the next
round starts again from the last saved page. Off unless NEW_DB_FLOWMERCE_FILLS lists
"shopify.orders"; a store without the sync app's keys is skipped, and the log says which keys.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from ..shipping.config import flowmerce_fills, is_new_db, shipping_config
from ..shipping.supabase import client
from .order_map import map_order
from .shopify_orders import OrderReader, asker, sync_app

log = logging.getLogger(__name__)

STREAM = "shopify.orders"
MODE = "incremental"
STORES = ("RBP", "CPC")
OVERLAP = timedelta(minutes=10)
FIRST_RUN_DAYS = 3
RUN_SECONDS = 240  # per store per round, well inside the 15-minute round
DEFAULT_MINUTES = 15
START_DELAY_SECONDS = 60  # let the server finish starting first
ERROR_CHARS = 1500


class Database(Protocol):
    def rpc(self, fn: str, args: dict[str, Any]) -> Any: ...


@dataclass
class RunResult:
    store: str
    status: str  # ok | partial | failed | skipped
    pages: int = 0
    read: int = 0
    written: int = 0
    note: str = ""
    cursor: dict[str, Any] = field(default_factory=dict)


def run_store(
    db: Database,
    reader: OrderReader,
    store: str,
    owner: str,
    *,
    now: Callable[[], float] = time.time,
) -> RunResult:
    """One run of the orders job for one store. Never raises for a Shopify or save failure: it is
    recorded in the run log instead."""
    started = now()
    job = (
        db.rpc(
            "job_start",
            {
                "p_store": store,
                "p_stream": STREAM,
                "p_mode": MODE,
                "p_owner": owner,
                "p_trigger": "schedule",
            },
        )
        or {}
    )
    if not job.get("ok"):
        return RunResult(store, "skipped", note=str(job.get("reason") or "refused by job_start"))
    res = RunResult(store, "ok", cursor=dict(job.get("cursor") or {}))
    error, finished, after = None, False, None
    try:
        since = changed_since(res.cursor, started)  # inside: an unreadable cursor ends the run
        while now() - started < RUN_SECONDS:
            page = reader.changed_since(since, after)
            res.pages += 1
            _save_page(db, store, job["run_id"], page.orders, res)
            if not page.has_next:
                finished = True
                break
            after = page.end_cursor
    except Exception as e:  # noqa: BLE001 - background job boundary: recorded in the run log below
        error = f"{type(e).__name__}: {e}"[:ERROR_CHARS]
        log.warning("Shopify orders %s: page %d failed: %s", store, res.pages, error)
    if finished and not error and not res.cursor.get("updated_at"):
        res.cursor["updated_at"] = iso(started)
    res.status = run_status(error, res.written, finished)
    res.note = error or ""
    db.rpc(
        "job_finish",
        {
            "p_job": job["job_id"],
            "p_run": job["run_id"],
            "p_owner": owner,
            "p_status": res.status,
            "p_cursor": res.cursor,
            "p_rows_read": res.read,
            "p_rows_written": res.written,
            "p_api_calls": reader.calls,
            "p_error": error,
        },
    )
    return res


def _save_page(
    db: Database, store: str, run_id: str, orders: list[dict[str, Any]], res: RunResult
) -> None:
    """Save one page, then move the cursor to its newest change (only after the save worked)."""
    res.read += len(orders)
    if not orders:
        return
    saved = (
        db.rpc(
            "ingest_shopify_orders",
            {"p_store": store, "p_orders": [map_order(o) for o in orders], "p_run": run_id},
        )
        or {}
    )
    res.written += int(saved.get("orders") or 0)
    newest = max(str(o.get("updatedAt") or "") for o in orders)
    if newest > str(res.cursor.get("updated_at") or ""):
        res.cursor["updated_at"] = newest


def changed_since(cursor: dict[str, Any], now_ts: float) -> str:
    """Where this run starts: the last saved change minus the overlap; FIRST_RUN_DAYS back the
    first time."""
    last = cursor.get("updated_at")
    if last:
        moment = datetime.fromisoformat(str(last).replace("Z", "+00:00")) - OVERLAP
    else:
        moment = datetime.fromtimestamp(now_ts, UTC) - timedelta(days=FIRST_RUN_DAYS)
    return iso(moment.timestamp())


def run_status(error: str | None, written: int, finished: bool) -> str:
    """ok: everything read; partial: stopped on time, or failed after saving something;
    failed: nothing saved."""
    if error:
        return "partial" if written else "failed"
    return "ok" if finished else "partial"


def iso(ts: float) -> str:
    """A moment as Shopify's search wants it: UTC with milliseconds (2026-12-14T05:43:00.000Z)."""
    return datetime.fromtimestamp(ts, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def run_round(db: Database | None = None) -> list[RunResult]:
    """One round: every store that has the sync app's keys, one after the other."""
    db = db or client()
    owner = f"{MODE}:flowmerce:{os.getpid()}:{int(time.time() * 1000)}"
    out = []
    for store in STORES:
        app = sync_app(store)
        if app is None:
            log.warning(
                "Shopify orders %s skipped: set FLOWMERCE_%s_CLIENT_ID and "
                "FLOWMERCE_%s_CLIENT_SECRET (the store's sync app)",
                store,
                store,
                store,
            )
            continue
        try:
            res = run_store(db, OrderReader(asker(app)), store, owner)
        except Exception:  # noqa: BLE001 - run log unwritable; the other store still runs
            log.exception("Shopify orders %s: the run could not be started or finished", store)
            continue
        log.info(
            "Shopify orders %s: %s, %d pages, %d read, %d saved %s",
            store,
            res.status,
            res.pages,
            res.read,
            res.written,
            res.note,
        )
        out.append(res)
    return out


# ------------------------------------------------------------------------------ the background job
_stop = threading.Event()
_thread: threading.Thread | None = None


def minutes() -> int:
    """SYNC_ORDERS_MINUTES; 0 or less turns the job off."""
    try:
        return int(os.environ.get("SYNC_ORDERS_MINUTES", DEFAULT_MINUTES))
    except ValueError:
        log.warning("SYNC_ORDERS_MINUTES is not a number; using %d", DEFAULT_MINUTES)
        return DEFAULT_MINUTES


def should_start() -> bool:
    """Only on the new database, with "shopify.orders" in NEW_DB_FLOWMERCE_FILLS and a round
    length."""
    return (
        flowmerce_fills(STREAM)
        and minutes() > 0
        and shipping_config().configured
        and is_new_db(client())
    )


def _loop() -> None:
    if _stop.wait(START_DELAY_SECONDS):
        return
    while not _stop.is_set():
        try:
            run_round()
        except Exception:  # never let the thread die
            log.exception("Shopify orders round crashed")
        if _stop.wait(minutes() * 60):
            return


def start() -> bool:
    """Start the background job (one thread per process); False when it is switched off."""
    global _thread
    if (_thread and _thread.is_alive()) or not should_start():
        return False
    _stop.clear()
    _thread = threading.Thread(target=_loop, name="sync-shopify-orders", daemon=True)
    _thread.start()
    log.info("Shopify orders: copying changed orders every %d minutes", minutes())
    return True


def stop() -> None:
    _stop.set()
