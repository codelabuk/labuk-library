"""Learning history as a Delta table, written and queried through labukDB's Flight server."""
import json
import os
import subprocess
import threading
import time
import uuid
from datetime import datetime, timezone

from .config import DATA, LABUKDB, LAKE
from .db import connect, rows

PORT = 9447
FIELDS = [("event_id", "long"), ("ts", "long"), ("day", "string"), ("ref", "string"),
          ("title", "string"), ("value", "double"), ("kind", "string")]
_server = None
_lock = threading.Lock()


def create_table():
    log = LAKE / "_delta_log"
    if (log / f"{0:020}.json").exists():
        return
    log.mkdir(parents=True, exist_ok=True)
    now = int(time.time() * 1000)
    schema = {"type": "struct", "fields": [
        {"name": n, "type": t, "nullable": True, "metadata": {}} for n, t in FIELDS]}
    actions = [
        {"commitInfo": {"timestamp": now, "operation": "CREATE TABLE", "operationParameters": {}}},
        {"protocol": {"minReaderVersion": 1, "minWriterVersion": 2}},
        {"metaData": {"id": str(uuid.uuid4()), "format": {"provider": "parquet", "options": {}},
                      "schemaString": json.dumps(schema), "partitionColumns": ["kind"],
                      "configuration": {}, "createdTime": now}}]
    (log / f"{0:020}.json").write_text("\n".join(json.dumps(a) for a in actions) + "\n", "utf8", newline="\n")


def client():
    import pyarrow.flight as flight
    global _server
    if not (LABUKDB / "classes" / "LocalServer.class").exists() or not (LABUKDB / "lib").exists():
        raise RuntimeError("labukDB is not set up yet. Run 'mvn package' in app/labukdb (see app/README.md)")
    if _server is None or _server.poll() is not None:
        create_table()
        home = DATA / "labukdb-home"
        home.mkdir(exist_ok=True)
        out = open(DATA / "labukdb.log", "w", encoding="utf8")
        _server = subprocess.Popen(
            ["java", "--add-opens=java.base/java.nio=org.apache.arrow.memory.core,ALL-UNNAMED", "-Xmx512m",
             f"-Duser.home={home}", "-cp", os.pathsep.join([str(LABUKDB / "classes"), str(LABUKDB / "lib" / "*")]),
             "LocalServer", str(PORT)],
            stdin=subprocess.PIPE, stdout=out, stderr=out, cwd=DATA)
        for _ in range(120):
            if "labukdb ready" in (DATA / "labukdb.log").read_text("utf8", "replace"):
                break
            if _server.poll() is not None:
                raise RuntimeError("labukDB stopped while starting; see data/labukdb.log")
            time.sleep(0.25)
    return flight.FlightClient(f"grpc://127.0.0.1:{PORT}")


def stop():
    if _server and _server.poll() is None:
        _server.stdin.close()
        try:
            _server.wait(8)
        except subprocess.TimeoutExpired:
            _server.kill()


def query(c, **request):
    import pyarrow as pa
    import pyarrow.flight as flight
    info = c.get_flight_info(flight.FlightDescriptor.for_command(
        json.dumps({"tableRoot": str(LAKE), **request}).encode()))
    parts = [c.do_get(e.ticket).read_all() for e in info.endpoints]
    return pa.concat_tables(parts).to_pylist() if parts else []


def sync():
    """Append events labukDB has not seen yet. Returns how many were written."""
    import pyarrow as pa
    import pyarrow.flight as flight
    with _lock:
        c = client()
        with connect() as con:
            pending = rows(con, "select * from events where synced=0 order by id")
        for kind in sorted({e["kind"] for e in pending}):
            batch = [e for e in pending if e["kind"] == kind]
            # An earlier write may have landed without being marked; never append an id twice.
            have = {r["event_id"] for r in query(c, columns=["event_id"], predicate={
                "type": "cmp", "column": "kind", "op": "EQ", "literal": kind, "literalType": "string"})}
            new = [e for e in batch if e["id"] not in have]
            if new:
                table = pa.table({
                    "event_id": pa.array([e["id"] for e in new], pa.int64()),
                    "ts": pa.array([int(e["ts"] * 1000) for e in new], pa.int64()),
                    "day": [datetime.fromtimestamp(e["ts"]).strftime("%Y-%m-%d") for e in new],
                    "ref": [e["ref"] for e in new], "title": [e["title"] or "" for e in new],
                    "value": pa.array([float(e["value"]) for e in new], pa.float64())})
                writer, _ = c.do_put(flight.FlightDescriptor.for_command(json.dumps(
                    {"tableRoot": str(LAKE), "partitionValues": {"kind": kind}}).encode()), table.schema)
                writer.write_table(table)
                writer.close()
            with connect() as con:
                con.executemany("update events set synced=1 where id=?", [(e["id"],) for e in batch])
        return len(pending)


def history():
    written = sync()
    with _lock:
        c = client()
        t = time.perf_counter()
        by_kind = query(c, groupBy=["kind"], aggregates=[
            {"function": "COUNT", "column": "event_id", "outputName": "events"},
            {"function": "AVG", "column": "value", "outputName": "average"}])
        by_day = query(c, groupBy=["day"], aggregates=[
            {"function": "COUNT", "column": "event_id", "outputName": "events"}])
        # Columns are named because labukDB returns only the sort column otherwise.
        recent = query(c, columns=["event_id", "ts", "ref", "title", "value", "kind"], orderBy=[{"column": "event_id", "ascending": False}], limit=25)
        ms = (time.perf_counter() - t) * 1000
    versions = []
    for f in sorted((LAKE / "_delta_log").glob("*.json"), reverse=True)[:12]:
        acts = [json.loads(l) for l in f.read_text("utf8").splitlines() if l.strip()]
        info = next((a["commitInfo"] for a in acts if a.get("commitInfo")), {})
        versions.append({"version": int(f.stem), "operation": info.get("operation", "WRITE"),
                         "added": sum(bool(a.get("add")) for a in acts), "removed": sum(bool(a.get("remove")) for a in acts),
                         "at": datetime.fromtimestamp(f.stat().st_mtime, timezone.utc).isoformat()})
    return {"written": written, "ms": round(ms), "kinds": sorted(by_kind, key=lambda r: -r["events"]),
            "days": sorted(by_day, key=lambda r: r["day"]), "recent": recent, "versions": versions,
            "table": str(LAKE)}
