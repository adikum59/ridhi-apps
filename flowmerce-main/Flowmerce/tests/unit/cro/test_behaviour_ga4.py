"""The daily GA4 page report (cro/behaviour.py, phase 2 of docs/plans/cro-drop-points.md): how
GA4's rows become one stored row per GA4 day and page, when the read is due, how GA4 is asked
(retries, paging) and that it never breaks the CRO round. No network: GA4 and Supabase are
MockTransports, and Google sign-in is faked.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from tests.unit.cro.test_behaviour import CFG, JUST_AFTER_MIDNIGHT, NY, FakeDb

from flowmerce.modules.cro import behaviour, clarity, data
from flowmerce.modules.seo.config import config
from flowmerce.modules.seo.integrations import google
from flowmerce.modules.shipping.supabase import SupabaseClient

RIDHI = config.brands["ridhi"]
DEVICE = behaviour.GA4_READS["page+device"]
CHANNEL = behaviour.GA4_READS["page+channel"]


@pytest.fixture(autouse=True)
def _ga4(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("CRO_GA4_PAGE_READ", "true")
    monkeypatch.setattr(google, "_token", lambda scope: "google-token")
    monkeypatch.setattr(google, "ga4_configured", lambda b: True)
    behaviour._ga4_state.clear()
    data._stores.clear()
    yield
    behaviour._ga4_state.clear()
    data._stores.clear()


def ga4_row(day: str, path: str, sessions: int, split: str | None = None) -> dict[str, Any]:
    """A GA4 answer row: every figure 1 except sessions."""
    dims = [day, path] + ([split] if split is not None else [])
    figures = [sessions if m == "sessions" else 1 for m in behaviour.GA4_METRICS]
    return {
        "dimensionValues": [{"value": d} for d in dims],
        "metricValues": [{"value": str(v)} for v in figures],
    }


def answer(
    *rows: dict[str, Any], zone: str = "America/New_York", total: int | None = None
) -> httpx.Response:
    body = {
        "rows": list(rows),
        "rowCount": len(rows) if total is None else total,
        "metadata": {"timeZone": zone},
    }
    return httpx.Response(200, json=body)


def ga4_answering(
    *answers: httpx.Response | Exception,
) -> tuple[httpx.MockTransport, list[dict[str, Any]]]:
    """A GA4 that gives `answers` in turn; the request bodies it saw are kept."""
    seen: list[dict[str, Any]] = []
    queue = list(answers)

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        got = queue.pop(0)
        if isinstance(got, Exception):
            raise got
        return got

    return httpx.MockTransport(handle), seen


def connections(db: FakeDb, transport: httpx.MockTransport) -> behaviour.Connections:
    return behaviour.Connections(
        SupabaseClient(CFG, httpx.MockTransport(db)),
        google_transport=transport,
        sleep=lambda s: None,
    )


# ------------------------------------------------------------------ GA4 rows -> stored rows
def test_a_pages_spellings_are_added_up_into_one_row_on_the_store_address() -> None:
    rows = [ga4_row("20261205", "/Products/Cloth/", 3), ga4_row("20261205", "/products/cloth", 4)]
    [page] = behaviour.ga4_rows(rows, behaviour.Ga4Shape(None, "America/New_York", "shop.com"))
    assert page["page_url"] == "https://shop.com/products/cloth"
    assert page["page_path"] == "/products/cloth"
    assert (page["device"], page["channel"]) == (clarity.ALL, clarity.ALL)
    assert page["metrics"][behaviour.GA4_BLOCK]["sessions"] == 7
    assert page["metrics"][behaviour.GA4_BLOCK]["addToCarts"] == 2


def test_every_day_is_its_own_row() -> None:
    rows = [ga4_row("20261205", "/a", 9), ga4_row("20261206", "/a", 9)]
    got = behaviour.ga4_rows(rows, behaviour.Ga4Shape(None, "America/New_York", "shop.com"))
    assert sorted(r["window_start"] for r in got) == [
        "2026-12-05T05:00:00+00:00",
        "2026-12-06T05:00:00+00:00",
    ]


@pytest.mark.parametrize(("sessions", "kept"), [(0, False), (4, False), (5, True)])
def test_pages_below_the_minimum_sessions_that_day_are_left_out(sessions: int, kept: bool) -> None:
    rows = [ga4_row("20261205", "/a", sessions)]
    assert (
        bool(behaviour.ga4_rows(rows, behaviour.Ga4Shape(None, "America/New_York", "shop.com")))
        is kept
    )


@pytest.mark.parametrize(
    "path", ["", "(not set)", "(other)", "products/no-slash", "/p" + "x" * clarity.MAX_URL_LENGTH]
)
def test_unusable_paths_are_left_out(path: str) -> None:
    assert (
        behaviour.ga4_rows(
            [ga4_row("20261205", path, 9)], behaviour.Ga4Shape(None, "America/New_York", "shop.com")
        )
        == []
    )


def test_the_device_split_fills_the_device_and_the_channel_split_the_channel() -> None:
    device = behaviour.ga4_rows(
        [ga4_row("20261205", "/a", 9, "mobile")], behaviour.Ga4Shape(DEVICE, "UTC", "shop.com")
    )
    channel = behaviour.ga4_rows(
        [ga4_row("20261205", "/a", 9, "Paid Social")],
        behaviour.Ga4Shape(CHANNEL, "UTC", "shop.com"),
    )
    assert (device[0]["device"], device[0]["channel"]) == ("mobile", clarity.ALL)
    assert (channel[0]["device"], channel[0]["channel"]) == (clarity.ALL, "Paid Social")


@pytest.mark.parametrize("value", ["", "(not set)"])
def test_an_empty_split_value_is_unknown_not_all(value: str) -> None:
    [page] = behaviour.ga4_rows(
        [ga4_row("20261205", "/a", 9, value)], behaviour.Ga4Shape(DEVICE, "UTC", "shop.com")
    )
    assert page["device"] == clarity.UNKNOWN


def test_the_day_is_placed_in_ga4s_own_time_zone() -> None:
    # Cotton Print Club's GA4 property counts days in Los Angeles time (seen 8 Dec 2026).
    [page] = behaviour.ga4_rows(
        [ga4_row("20261205", "/a", 9)], behaviour.Ga4Shape(None, "America/Los_Angeles", "shop.com")
    )
    assert page["window_start"] == "2026-12-05T08:00:00+00:00"
    assert page["window_end"] == "2026-12-06T08:00:00+00:00"


def test_the_day_the_clocks_go_forward_is_23_hours_long() -> None:
    [page] = behaviour.ga4_rows(
        [ga4_row("20270314", "/a", 9)], behaviour.Ga4Shape(None, "America/New_York", "shop.com")
    )
    assert page["window_start"] == "2027-03-14T05:00:00+00:00"
    assert page["window_end"] == "2027-03-15T04:00:00+00:00"


def test_no_rows_give_nothing() -> None:
    assert behaviour.ga4_rows([], behaviour.Ga4Shape(None, "UTC", "shop.com")) == []


# ------------------------------------------------------------------ when the read is due
def test_due_with_no_read_yet() -> None:
    assert behaviour.ga4_due({}, JUST_AFTER_MIDNIGHT) is True


def test_not_due_again_on_the_same_store_day() -> None:
    late = JUST_AFTER_MIDNIGHT.replace(hour=23, minute=59)
    assert behaviour.ga4_due({"done": JUST_AFTER_MIDNIGHT.date()}, late) is False


def test_due_again_after_the_stores_midnight() -> None:
    done = (JUST_AFTER_MIDNIGHT - timedelta(days=1)).date()
    assert behaviour.ga4_due({"done": done}, JUST_AFTER_MIDNIGHT) is True


@pytest.mark.parametrize(("minutes", "due"), [(-1, False), (0, True)])
def test_after_a_failure_it_waits(minutes: int, due: bool) -> None:
    state = {"wait_until": JUST_AFTER_MIDNIGHT}
    assert behaviour.ga4_due(state, JUST_AFTER_MIDNIGHT + timedelta(minutes=minutes)) is due


def test_a_refused_ga4_waits_until_the_stores_next_day_and_other_failures_an_hour() -> None:
    evening = datetime(2026, 12, 8, 21, 30, tzinfo=NY)
    assert behaviour._ga4_wait_until("refused", evening) == datetime(2026, 12, 9, 0, 0, tzinfo=NY)
    assert behaviour._ga4_wait_until("server_error", evening) == evening + timedelta(hours=1)


# ------------------------------------------------------------------ asking GA4
def test_a_server_error_is_asked_again_after_a_pause() -> None:
    transport, seen = ga4_answering(httpx.Response(503), answer())
    pauses: list[float] = []
    got = google.ga4_run_report(RIDHI, {"x": 1}, transport=transport, sleep=pauses.append)
    assert got["rowCount"] == 0 and len(seen) == 2 and pauses == [5.0]


@pytest.mark.parametrize(
    ("status", "state"), [(401, "refused"), (403, "refused"), (429, "quota"), (400, "error")]
)
def test_a_refusal_or_the_quota_is_not_asked_again(status: int, state: str) -> None:
    transport, seen = ga4_answering(httpx.Response(status, json={"error": {"message": "no"}}))
    with pytest.raises(google.GoogleApiError) as e:
        google.ga4_run_report(RIDHI, {}, transport=transport, sleep=lambda s: None)
    assert e.value.state == state and len(seen) == 1
    assert RIDHI.id in e.value.message and "google-token" not in e.value.message


def test_network_failures_stop_after_three_attempts_with_growing_pauses() -> None:
    transport, seen = ga4_answering(*[httpx.ConnectError("down")] * 3)
    pauses: list[float] = []
    with pytest.raises(google.GoogleApiError) as e:
        google.ga4_run_report(RIDHI, {}, transport=transport, sleep=pauses.append)
    assert e.value.state == "connection_failed" and len(seen) == 3 and pauses == [5.0, 20.0]


def test_the_report_pages_through_every_row(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(behaviour, "GA4_PAGE_ROWS", 2)
    first = answer(ga4_row("20261205", "/a", 9), ga4_row("20261205", "/b", 9), total=3)
    transport, seen = ga4_answering(first, answer(ga4_row("20261205", "/c", 9), total=3))
    rows, zone = behaviour.ga4_page_report(RIDHI, None, connections(FakeDb(), transport))
    assert len(rows) == 3 and zone == "America/New_York"
    assert [b["offset"] for b in seen] == [0, 2] and {b["limit"] for b in seen} == {2}
    assert seen[0]["dateRanges"] == [{"startDate": "3daysAgo", "endDate": "yesterday"}]
    assert [d["name"] for d in seen[0]["dimensions"]] == ["date", "pagePath"]


def test_a_report_without_a_time_zone_is_an_error() -> None:
    transport, _ = ga4_answering(answer(zone=""))
    with pytest.raises(google.GoogleApiError):
        behaviour.ga4_page_report(RIDHI, DEVICE, connections(FakeDb(), transport))


# ------------------------------------------------------------------ the daily read
def three_reads() -> tuple[httpx.MockTransport, list[dict[str, Any]]]:
    return ga4_answering(
        answer(ga4_row("20261205", "/a", 30)),
        answer(ga4_row("20261205", "/a", 20, "mobile")),
        answer(ga4_row("20261205", "/a", 25, "Direct")),
    )


def test_the_three_reads_are_stored_and_the_day_counts_as_done() -> None:
    db = FakeDb()
    transport, seen = three_reads()
    out = behaviour.read_ga4_pages_if_due("RBP", JUST_AFTER_MIDNIGHT, connections(db, transport))
    assert out["state"] == "ok" and len(seen) == 3
    assert [d["name"] for d in seen[1]["dimensions"]][-1] == "deviceCategory"
    assert [d["name"] for d in seen[2]["dimensions"]][-1] == "sessionDefaultChannelGroup"
    stored = [row for _, _, _, rows in db.posted("cro_behaviour_daily") for row in rows]
    assert {(r["device"], r["channel"]) for r in stored} == {
        ("all", "all"),
        ("mobile", "all"),
        ("all", "Direct"),
    }
    assert {r["source"] for r in stored} == {"ga4"}
    assert {p["on_conflict"] for _, _, p, _ in db.posted("cro_behaviour_daily")} == {
        behaviour.CONFLICT
    }
    again, _ = ga4_answering()
    later = JUST_AFTER_MIDNIGHT + timedelta(hours=3)
    assert behaviour.read_ga4_pages_if_due("RBP", later, connections(db, again)) == {
        "state": "not_due"
    }


def test_switched_off_asks_nobody(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CRO_GA4_PAGE_READ")
    transport, seen = ga4_answering()
    assert behaviour.read_ga4_pages_if_due(
        "RBP", JUST_AFTER_MIDNIGHT, connections(FakeDb(), transport)
    ) == {"state": "off"}
    assert seen == []


def test_not_set_up_asks_nobody(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(google, "ga4_configured", lambda b: False)
    transport, seen = ga4_answering()
    out = behaviour.read_ga4_pages_if_due(
        "RBP", JUST_AFTER_MIDNIGHT, connections(FakeDb(), transport)
    )
    assert out == {"state": "not_configured"} and seen == []


def test_a_failed_read_is_tried_again_an_hour_later_and_never_breaks_the_round() -> None:
    transport, _ = ga4_answering(*[httpx.Response(500)] * 3)
    out = behaviour.read_ga4_pages_if_due(
        "RBP", JUST_AFTER_MIDNIGHT, connections(FakeDb(), transport)
    )
    assert out["state"] == "failed"
    assert (
        behaviour.ga4_due(behaviour._ga4_state["RBP"], JUST_AFTER_MIDNIGHT + timedelta(minutes=59))
        is False
    )
    assert (
        behaviour.ga4_due(behaviour._ga4_state["RBP"], JUST_AFTER_MIDNIGHT + timedelta(hours=1))
        is True
    )


def test_a_database_failure_never_breaks_the_round() -> None:
    transport, _ = three_reads()
    out = behaviour.read_ga4_pages_if_due(
        "RBP", JUST_AFTER_MIDNIGHT, connections(FakeDb(fail=True), transport)
    )
    assert out["state"] == "failed" and "done" not in behaviour._ga4_state["RBP"]


def test_old_ga4_rows_are_removed_after_a_read() -> None:
    db = FakeDb()
    transport, _ = three_reads()
    behaviour.read_ga4_pages_if_due("RBP", JUST_AFTER_MIDNIGHT, connections(db, transport))
    deletes = [p for m, t, p, _ in db.writes if m == "DELETE" and t == "cro_behaviour_daily"]
    assert [p["source"] for p in deletes] == ["eq.ga4"]
    assert deletes[0]["window_end"].startswith("lt.")


# The CRO round (scheduler.run_once): both behaviour reads run after every store's orders, each
# with the store's own local time, and their answers are filed under the store.

STORE_ZONES = {"RBP": "America/New_York", "CPC": "America/Los_Angeles"}


def quiet_round(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, str]]:
    """Fake everything in the round except the behaviour reads' wiring; returns the reads asked."""
    from zoneinfo import ZoneInfo

    from flowmerce.modules.cro import alarms, brief_mail, scheduler, service, sync

    monkeypatch.setenv("CRO_WARM_VIEWS", "false")
    monkeypatch.setattr(sync, "sync_store", lambda store: {"store": store, "state": "skipped"})
    monkeypatch.setattr(alarms, "check_store", lambda store, today: {})
    monkeypatch.setattr(service, "today_for", lambda store: datetime(2026, 12, 8).date())
    monkeypatch.setattr(service, "store_timezone", lambda store: ZoneInfo(STORE_ZONES[store]))
    monkeypatch.setattr(scheduler, "_warm_catalog", lambda store: "cached")
    monkeypatch.setattr(brief_mail, "send_due", lambda brand, now: "not_due")
    asked: list[tuple[str, str, str]] = []

    def reader(name: str) -> Any:
        def read(store: str, local_now: datetime) -> dict[str, Any]:
            asked.append((name, store, str(local_now.tzinfo)))
            return {"state": f"{name} read for {store}"}

        return read

    monkeypatch.setattr(behaviour, "read_clarity_if_due", reader("clarity"))
    monkeypatch.setattr(behaviour, "read_ga4_pages_if_due", reader("ga4"))
    return asked


def test_the_round_asks_both_reads_with_each_stores_own_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from flowmerce.modules.cro import scheduler

    asked = quiet_round(monkeypatch)
    scheduler.run_once()
    assert sorted(asked) == sorted(
        [
            ("clarity", "RBP", "America/New_York"),
            ("ga4", "RBP", "America/New_York"),
            ("clarity", "CPC", "America/Los_Angeles"),
            ("ga4", "CPC", "America/Los_Angeles"),
        ]
    )


def test_the_round_files_each_read_under_its_own_name(monkeypatch: pytest.MonkeyPatch) -> None:
    from flowmerce.modules.cro import scheduler

    quiet_round(monkeypatch)
    out = scheduler.run_once()
    assert out["stores"]["RBP"]["clarity"] == {"state": "clarity read for RBP"}
    assert out["stores"]["RBP"]["ga4_pages"] == {"state": "ga4 read for RBP"}
    assert out["stores"]["CPC"]["ga4_pages"] == {"state": "ga4 read for CPC"}
    assert out["stores"]["RBP"]["state"] == "skipped"  # the order sync's answer is kept beside them


def test_a_store_without_a_time_zone_skips_both_reads_and_the_round_goes_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from flowmerce.modules.cro import scheduler, service

    asked = quiet_round(monkeypatch)

    def no_zone(store: str) -> Any:
        raise KeyError(f"no time zone saved for {store}")

    monkeypatch.setattr(service, "store_timezone", no_zone)
    out = scheduler.run_once()
    assert asked == []
    assert out["stores"]["RBP"]["clarity"]["state"] == "failed"
    assert out["stores"]["CPC"]["ga4_pages"]["state"] == "failed"
