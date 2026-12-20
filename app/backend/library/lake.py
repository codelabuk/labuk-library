"""The learning data as Delta tables, kept and queried by labukDB. SQLite answers the same SQL, so every visit also tests labukDB:
when the two differ, the page shows SQLite's answer and the difference is written down."""
import hashlib
import json
import os
import re
import subprocess
import threading
import time
import uuid

from .config import DATA, LABUKDB, LAKE
from .db import connect, rows

PORT = 9447
# Table -> columns, the key that MERGE matches on (None means rows are only ever added), and the partition column.
TABLES = {
    "learning_events": ([("event_id", "long"), ("ts", "long"), ("day", "string"), ("ref", "string"), ("title", "string"), ("value", "double"), ("kind", "string")], None, "kind"),
    "reading_log": ([("row_key", "string"), ("day", "string"), ("book_id", "long"), ("page", "long")], "row_key", None),
    "card_topics": ([("card_id", "string"), ("slug", "string"), ("source", "string")], "card_id", None),
    "page_concepts": ([("row_key", "string"), ("slug", "string"), ("book_id", "long"), ("page", "long")], "row_key", None),
    "concepts": ([("slug", "string"), ("name", "string"), ("grp", "string"), ("pages", "long")], "slug", None),
    "daily": ([("day", "string"), ("pages", "long"), ("answers", "long"), ("correct", "double")], "day", None),
    "mastery": ([("slug", "string"), ("pages_read", "long"), ("answers", "long"), ("score", "double"), ("touched", "long")], "slug", None),
}
KEEP_DAYS = 30  # old versions stay this long, so last week can still be compared
SMALL_FILES = 8  # a partition is compacted once it holds this many
_server = None
_lock = threading.RLock()


class Trouble(RuntimeError):
    """labukDB could not do something. The text is what it said."""


# ---------- the server

def create(name):
    columns, _, partition = TABLES[name]
    log = LAKE / name / "_delta_log"
    if (log / f"{0:020}.json").exists():
        return
    log.mkdir(parents=True, exist_ok=True)
    now = int(time.time() * 1000)
    schema = {"type": "struct", "fields": [{"name": n, "type": t, "nullable": True, "metadata": {}} for n, t in columns]}
    actions = [
        {"commitInfo": {"timestamp": now, "operation": "CREATE TABLE", "operationParameters": {}}},
        {"protocol": {"minReaderVersion": 1, "minWriterVersion": 2}},
        {"metaData": {"id": str(uuid.uuid4()), "format": {"provider": "parquet", "options": {}},
                      "schemaString": json.dumps(schema), "partitionColumns": [partition] if partition else [],
                      "configuration": {}, "createdTime": now}}]
    (log / f"{0:020}.json").write_text("\n".join(json.dumps(a) for a in actions) + "\n", "utf8", newline="\n")


def client():
    import pyarrow.flight as flight
    global _server
    if not (LABUKDB / "classes" / "LocalServer.class").exists() or not list((LABUKDB / "lib").glob("labukdb-cli*.jar")):
        raise Trouble("labukDB needs to be built again. Run 'mvn package' in app/labukdb (see app/README.md)")
    if _server is None or _server.poll() is not None:
        for name in TABLES:
            create(name)
        home = DATA / "labukdb-home"
        (home / ".labukdb").mkdir(parents=True, exist_ok=True)
        # labukDB's own catalog, so a query can use the table names
        (home / ".labukdb" / "catalog.json").write_text(json.dumps({n: str(LAKE / n) for n in TABLES}), "utf8")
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
                raise Trouble("labukDB stopped while starting; see data/labukdb.log")
            time.sleep(0.25)
    return flight.FlightClient(f"grpc://127.0.0.1:{PORT}")


def stop():
    if _server and _server.poll() is None:
        _server.stdin.close()
        try:
            _server.wait(8)
        except subprocess.TimeoutExpired:
            _server.kill()


def said(e):
    """The useful part of a Flight error."""
    return re.split(r"\. gRPC client debug context|\. Detail: ", str(e))[0].removeprefix("Flight returned internal error, with message: ")[:500]


def act(c, kind, **body):
    import pyarrow.flight as flight
    try:
        return b"".join(r.body.to_pybytes() for r in c.do_action(flight.Action(kind, json.dumps(body).encode()), flight.FlightCallOptions(timeout=60))).decode("utf8")
    except flight.FlightTimedOutError as e:  # it is still busy with this one, so the next question gets a new server
        _server.kill()
        raise Trouble("No answer within a minute, so labukDB was stopped. It starts again by itself.") from e
    except flight.FlightError as e:
        raise Trouble(said(e)) from e


def put(c, name, items, partition=None, delete=False):
    """Add rows, or MERGE them in when the table has a key."""
    import pyarrow as pa
    import pyarrow.flight as flight
    kinds = {"long": pa.int64(), "double": pa.float64(), "string": pa.string()}
    columns, key, by = TABLES[name]
    if delete:
        columns = [x for x in columns if x[0] == key]
    table = pa.table({n: pa.array([r[n] for r in items], kinds[t]) for n, t in columns if n != by})
    command = {"tableRoot": str(LAKE / name), "partitionValues": partition or {}}
    if key:
        command |= {"mergeKeys": [key], "delete": delete}
    try:
        writer, _ = c.do_put(flight.FlightDescriptor.for_command(json.dumps(command).encode()), table.schema)
        writer.write_table(table)
        writer.close()
    except flight.FlightError as e:
        raise Trouble(said(e)) from e


# ---------- asking

def cell(text):
    if text == "NULL":
        return None
    if re.fullmatch(r"-?\d{1,18}", text):
        return int(text)
    if re.fullmatch(r"-?\d+\.\d+(E-?\d+)?", text):
        return float(text)
    return text


def ask(c, sql, version=None):
    """Run SQL in labukDB. Its command line tool prints a heading, a rule and the rows."""
    body = {"sql": sql} | ({"version": version} if version is not None else {})
    lines = act(c, "sql", **body).replace("\r\n", "\n").rstrip("\n").split("\n")
    count = re.fullmatch(r"(\d+) row\(s\)", lines[-1])
    at = next((i for i, l in enumerate(lines) if i and re.fullmatch(r"-{3,}", l)), None)
    if not count or (at is None and int(count[1])):
        raise Trouble("The answer could not be read: " + " ".join(lines)[:300])
    if at is None:
        return []
    # Columns of a joined table come back as "t.slug"; every other engine calls that column "slug".
    names, out = [n.rpartition(".")[2] for n in lines[at - 1].split(" | ")], []
    for l in lines[at + 1:at + 1 + int(count[1])]:
        cells = l.split(" | ")
        if len(cells) != len(names):
            raise Trouble(f"A row has {len(cells)} values for {len(names)} columns: {l[:200]}")
        out.append(dict(zip(names, map(cell, cells))))
    return out


def same(a, b, ordered):
    """Equal answers, allowing for floating point and, without ORDER BY, for any order."""
    def tidy(r):
        seen = {k: cell(v) if isinstance(v, str) else v for k, v in r.items()}  # the print-out does not say which numbers were text
        return tuple((k, round(float(v), 6) if isinstance(v, (int, float)) else "" if v is None else str(v)) for k, v in sorted(seen.items()))
    a, b = [tidy(r) for r in a], [tidy(r) for r in b]
    return a == b if ordered else sorted(a, key=repr) == sorted(b, key=repr)


def note(con, name, sql, what, mine, theirs):
    key = hashlib.sha1(f"{name}|{sql if name == 'Your query' else ''}".encode()).hexdigest()[:12]
    short = lambda x: json.dumps(x, default=str)[:1500]
    con.execute("""insert into engine_issues values(?,?,?,?,?,?,?,?,1) on conflict(id) do update set
        last=excluded.last, times=times+1, what=excluded.what, sql=excluded.sql, labukdb=excluded.labukdb, sqlite=excluded.sqlite""",
                (key, name, sql, what[:600], short(mine), short(theirs), time.time(), time.time()))


def both(con, c, name, uses, sql, other=None):
    """One question put to both engines. Returns (rows, report)."""
    truth = rows(con, other or sql)
    if c is None:
        return truth, {"name": name, "uses": uses, "sql": sql, "ok": None, "rows": len(truth), "ms": None}
    t, mine, what = time.perf_counter(), None, ""
    try:
        mine = ask(c, sql)
        if not same(mine, truth, "order by" in sql.lower().rsplit(")", 1)[-1]):
            what = f"Different answers: {len(mine)} rows from labukDB, {len(truth)} from SQLite"
    except Trouble as e:
        what = str(e)
    ms = round((time.perf_counter() - t) * 1000)
    if what:
        note(con, name, sql, what, mine, truth)
    else:
        con.execute("delete from engine_issues where name=?", (name,))  # it works now
    return truth if what else mine, {"name": name, "uses": uses, "sql": sql, "ok": not what, "what": what, "rows": len(truth), "ms": ms}


# ---------- keeping the tables up to date

def send(con, c, name, items):
    """Send only what changed since last time: MERGE the new and changed rows, delete the ones that are gone."""
    key = TABLES[name][1]
    sums = {str(r[key]): hashlib.sha1(json.dumps(r, sort_keys=True).encode()).hexdigest()[:16] for r in items}
    had = dict(con.execute("select key, hash from lake_rows where tbl=?", (name,)).fetchall())
    new, gone = [r for r in items if had.get(str(r[key])) != sums[str(r[key])]], [k for k in had if k not in sums]
    if new:
        put(c, name, new)
    if gone:
        put(c, name, [{key: k} for k in gone], delete=True)
    con.executemany("insert or replace into lake_rows values(?,?,?)", [(name, str(r[key]), sums[str(r[key])]) for r in new])
    con.executemany("delete from lake_rows where tbl=? and key=?", [(name, k) for k in gone])
    return len(new) + len(gone)


def send_events(con, c):
    """Append the events the table does not hold. Comparing ids means nothing is sent twice, and a lost write is sent again."""
    have = {r["event_id"] for r in ask(c, "SELECT event_id FROM learning_events")}
    new = [e for e in rows(con, "select * from temp.learning_events order by event_id") if e["event_id"] not in have]
    for kind in sorted({e["kind"] for e in new}):
        put(c, "learning_events", [e for e in new if e["kind"] == kind], {"kind": kind})
    con.execute("update events set synced=1 where synced=0")
    return len(new)


def files(name):
    """{partition: number of live files}, read from the table's own log."""
    live = {}
    for f in sorted((LAKE / name / "_delta_log").glob("*.json")):
        for line in f.read_text("utf8").splitlines():
            a = json.loads(line) if line.strip() else {}
            if a.get("add"):
                live[a["add"]["path"]] = json.dumps(a["add"].get("partitionValues") or {}, sort_keys=True)
            elif a.get("remove"):
                live.pop(a["remove"]["path"], None)
    out = {}
    for p in live.values():
        out[p] = out.get(p, 0) + 1
    return out


def tidy_up(c):
    """Join small files, and remove ones no version from the last month needs."""
    done = []
    for name in TABLES:
        for part, n in files(name).items():
            if n >= SMALL_FILES:
                act(c, "compact", table=str(LAKE / name), partition=json.loads(part))
                done.append({"table": name, "joined": n})
    stamp = DATA / "lake" / ".vacuumed"
    if not stamp.exists() or time.time() - stamp.stat().st_mtime > 86400:
        for name in TABLES:
            removed = int(act(c, "vacuum", table=str(LAKE / name), days=KEEP_DAYS))
            if removed:
                done.append({"table": name, "removed": removed})
        stamp.write_text("", "utf8")
    return done


def version_at(name, when):
    """The last version of a table written before a moment, or None."""
    best = None
    for f in sorted((LAKE / name / "_delta_log").glob("*.json")):
        first = next((i for l in f.read_text("utf8").splitlines() if l.strip() and (i := json.loads(l).get("commitInfo"))), {})
        at = first.get("timestamp") or f.stat().st_mtime * 1000
        if at / 1000 <= when and int(f.stem) > 0:
            best = int(f.stem)
    return best


def log_of(name, most=8):
    out = []
    for f in sorted((LAKE / name / "_delta_log").glob("*.json"), reverse=True)[:most]:
        acts = [json.loads(l) for l in f.read_text("utf8").splitlines() if l.strip()]
        info = next((a["commitInfo"] for a in acts if a.get("commitInfo")), {})
        out.append({"version": int(f.stem), "operation": info.get("operation", "WRITE"), "added": sum(bool(a.get("add")) for a in acts),
                    "removed": sum(bool(a.get("remove")) for a in acts), "at": f.stat().st_mtime})
    return out


def mirror(con, name, items):
    """SQLite's copy of one table, for as long as the connection lasts."""
    names = [n for n, _ in TABLES[name][0]]
    con.execute(f"drop table if exists temp.{name}")
    con.execute(f"create temp table {name}({', '.join(names)})")
    con.executemany(f"insert into temp.{name} values({','.join('?' * len(names))})", [[r[n] for n in names] for r in items])


def free_query(con, sql, compare):
    """A question typed by the person. labukDB answers it alone, or SQLite does too so the two can be compared."""
    sql = sql.strip().rstrip(";")
    if not re.match(r"(?i)(select|with)\b", sql):
        raise ValueError("Only SELECT queries can be run here.")

    def answer(run):
        t, items, trouble = time.perf_counter(), None, ""
        try:
            items = run()
        except Exception as e:
            trouble = str(e)
        return items, {"rows": (items or [])[:200], "total": len(items or []), "ms": round((time.perf_counter() - t) * 1000, 1), "error": trouble}

    with _lock:
        c = client()  # started first, so its time is only the query's
        mine, left = answer(lambda: ask(c, sql))
    if not compare:
        return {"labukdb": left}
    con.execute("pragma query_only=1")
    stop = time.monotonic() + 10
    con.set_progress_handler(lambda: time.monotonic() > stop, 100_000)
    truth, right = answer(lambda: rows(con, sql))
    con.set_progress_handler(None, 0)
    con.execute("pragma query_only=0")
    equal = mine is not None and truth is not None and same(mine, truth, "order by" in sql.lower().rsplit(")", 1)[-1])
    if truth is not None and not equal:  # a query both refuse is simply a mistake in the query
        note(con, "Your query", sql, left["error"] or f"Different answers: {len(mine)} rows from labukDB, {len(truth)} from SQLite", mine, truth)
    return {"labukdb": left, "sqlite": right, "same": equal}
