"""What you know, what you have read, and what to study next. The sums are SQL over the learning tables: labukDB answers them, and
SQLite answers the same ones, so the page works without labukDB and labukDB is tested by every visit."""
import hashlib
import time
from datetime import date, timedelta

from . import lake, quiz, search, status, studies
from .db import connect, rows

# name, the parts of labukDB it uses, SQL
QUESTIONS = {
    "answers": ("How you do per concept", "join, average", """SELECT t.slug, COUNT(e.event_id) AS answers, AVG(e.value) AS score
        FROM learning_events e JOIN card_topics t ON e.ref = t.card_id WHERE e.kind = 'quiz_answer' GROUP BY t.slug"""),
    "latest": ("Your latest answer to each question", "window function", """SELECT ref, value, ROW_NUMBER() OVER (PARTITION BY ref ORDER BY event_id DESC) AS nth
        FROM learning_events WHERE kind = 'quiz_answer'"""),
    "read": ("Pages read per concept", "join on two columns", """SELECT p.slug, COUNT(r.row_key) AS pages
        FROM reading_log r JOIN page_concepts p ON r.book_id = p.book_id AND r.page = p.page GROUP BY p.slug"""),
    "groups": ("Coverage per subject", "join, sums", """SELECT c.grp, COUNT(m.slug) AS concepts, SUM(m.touched) AS touched, SUM(m.pages_read) AS pages, SUM(m.answers) AS answers
        FROM concepts c JOIN mastery m ON c.slug = m.slug GROUP BY c.grp"""),
    "untouched": ("Concepts not started", "NOT EXISTS", """SELECT c.slug, c.grp, c.pages FROM concepts c
        WHERE NOT EXISTS (SELECT m.slug FROM mastery m WHERE m.slug = c.slug AND m.touched = 1)"""),
    "days": ("Pages per day with a running total", "window sum", "SELECT day, pages, answers, correct, SUM(pages) OVER (ORDER BY day) AS total FROM daily ORDER BY day"),
    "kinds": ("Activity by kind, with a grand total", "ROLLUP", "SELECT kind, COUNT(event_id) AS events FROM learning_events GROUP BY ROLLUP(kind)"),
}
OTHERWISE = {"kinds": "select kind, count(*) events from learning_events group by kind union all select null, count(*) from learning_events"}

# Harder SQL on the same data. Nothing on the page depends on it; it is here to find what labukDB still has to learn.
CHECKS = [
    ("Days you read, without repeats", "SELECT DISTINCT", "SELECT DISTINCT day FROM reading_log"),
    ("Number of different books read", "COUNT(DISTINCT)", "SELECT COUNT(DISTINCT book_id) AS books FROM reading_log"),
    ("Concepts with a low average", "HAVING after a join", """SELECT t.slug, AVG(e.value) AS score FROM learning_events e JOIN card_topics t ON e.ref = t.card_id
        GROUP BY t.slug HAVING AVG(e.value) < 0.6"""),
    ("Subjects with many concepts", "HAVING", "SELECT grp, COUNT(slug) AS n FROM concepts GROUP BY grp HAVING COUNT(slug) > 9"),
    ("Only the latest answer", "window in a derived table", """SELECT ref, value FROM (SELECT ref, value, ROW_NUMBER() OVER (PARTITION BY ref ORDER BY event_id DESC) AS nth
        FROM learning_events WHERE kind = 'quiz_answer') AS x WHERE nth = 1"""),
    ("Different pages per concept", "DISTINCT over a join", """SELECT slug, COUNT(page) AS pages FROM (SELECT DISTINCT p.slug, p.book_id, p.page FROM reading_log r
        JOIN page_concepts p ON r.book_id = p.book_id AND r.page = p.page) AS x GROUP BY slug"""),
    ("Weak or fine", "CASE", "SELECT slug, CASE WHEN score < 0.6 THEN 'weak' ELSE 'fine' END AS state FROM mastery WHERE answers > 0"),
    ("Change from the day before", "LAG", "SELECT day, pages, LAG(pages) OVER (ORDER BY day) AS earlier FROM daily"),
    ("Counting no rows", "COUNT of nothing", "SELECT COUNT(event_id) AS n FROM learning_events WHERE event_id < 0"),
    ("Concepts without a question", "LEFT JOIN, IS NULL", "SELECT c.slug FROM concepts c LEFT JOIN card_topics t ON t.slug = c.slug WHERE t.card_id IS NULL"),
    ("Counting every row", "COUNT(*)", "SELECT COUNT(*) AS n FROM page_concepts"),
    ("Names that start with a word", "LIKE", "SELECT slug FROM concepts WHERE name LIKE 'Kube%'"),
    ("Not one of these subjects", "NOT IN", "SELECT slug FROM concepts WHERE grp NOT IN ('Spark', 'Hadoop')"),
    ("Read or asked about", "UNION", "SELECT slug FROM mastery WHERE pages_read > 0 UNION SELECT slug FROM card_topics"),
    ("Concepts that share pages", "large self join", """SELECT a.slug, COUNT(b.row_key) AS shared FROM page_concepts a JOIN page_concepts b ON a.book_id = b.book_id AND a.page = b.page
        WHERE a.slug = 'transaction-log' GROUP BY a.slug"""),
    ("Most read days", "ORDER BY an average", "SELECT book_id, COUNT(page) AS pages FROM reading_log GROUP BY book_id ORDER BY pages DESC, book_id LIMIT 5"),
    ("Named steps", "WITH", "WITH busy AS (SELECT day, pages FROM daily WHERE pages > 1) SELECT day FROM busy"),
]
WEAK = 0.7


def log_page(book_id, page):
    """A page that stayed open long enough to be read. Counted once a day."""
    with connect() as con:
        b = con.execute("select sha, page_count from books where id=?", (book_id,)).fetchone()
        if not b or not 1 <= page <= b["page_count"]:
            return False
        con.execute("insert or ignore into reading values(?,?,?,?)", (b["sha"], page, date.today().isoformat(), time.time()))
        status.page_read(con, b["sha"])
    return True


def map_pages(con):
    """Which pages are about which concept. Worked out again only when the books or the concepts change."""
    stamp = hashlib.sha1(repr((sorted(search.CONCEPTS.items()), con.execute("select count(*), max(id), sum(words) from books").fetchone()[:])).encode()).hexdigest()
    if con.execute("select 1 from lake_rows where tbl='_map' and hash=?", (stamp,)).fetchone():
        return
    con.execute("delete from page_concepts")
    for name, (_, q) in search.CONCEPTS.items():
        con.execute("insert or ignore into page_concepts select ?, book_id, page from pages where pages match ? and kind='body'",
                    (search.slugify(name), search.fts_query(q)))
    con.execute("insert or replace into lake_rows values('_map','stamp',?)", (stamp,))
    con.commit()


def gather(con):
    """The rows of every learning table, as they should be now."""
    map_pages(con)
    cards = quiz.every(con)
    topics = quiz.concepts(con, cards)
    out = {
        "learning_events": rows(con, """select id event_id, cast(ts*1000 as integer) ts, strftime('%Y-%m-%d', ts, 'unixepoch', 'localtime') day, ref,
            replace(replace(coalesce(title,''),'|','/'),char(10),' ') title, cast(value as real) value, kind from events"""),
        "reading_log": rows(con, "select b.id || ':' || r.page || ':' || r.day row_key, r.day, b.id book_id, r.page from reading r join books b on b.sha=r.sha"),
        "page_concepts": rows(con, "select slug || ':' || book_id || ':' || page row_key, slug, book_id, page from main.page_concepts"),
        "card_topics": [{"card_id": i, "slug": topics.get(i, ""), "source": c["kind"]} for i, c in cards.items()]}
    count = dict(con.execute("select slug, count(*) from main.page_concepts group by slug").fetchall())
    out["concepts"] = [{"slug": search.slugify(n), "name": n, "grp": g, "pages": count.get(search.slugify(n), 0)} for n, (g, _) in search.CONCEPTS.items()]
    for name, items in out.items():
        lake.mirror(con, name, items)
    con.execute("create index temp.pc on page_concepts(book_id, page)")

    days = {}
    for r in out["reading_log"]:
        days.setdefault(r["day"], [0, 0, 0.0])[0] += 1
    for e in out["learning_events"]:
        if e["kind"] == "quiz_answer":
            d = days.setdefault(e["day"], [0, 0, 0.0])
            d[1], d[2] = d[1] + 1, d[2] + e["value"]
    out["daily"] = [{"day": d, "pages": p, "answers": a, "correct": c} for d, (p, a, c) in sorted(days.items())]

    read = {r["slug"]: r["pages"] for r in rows(con, QUESTIONS["read"][2])}
    asked = {r["slug"]: r["answers"] for r in rows(con, QUESTIONS["answers"][2])}
    score = standing(rows(con, QUESTIONS["latest"][2]), topics)
    ticked = set()
    for s in studies.all_studies():
        for i in studies.understood(con, s):
            ticked.update(s["sections"][i]["concepts"])
    out["mastery"] = [{"slug": c["slug"], "pages_read": read.get(c["slug"], 0), "answers": asked.get(c["slug"], 0), "score": score.get(c["slug"]),
                       "touched": int(c["slug"] in read or c["slug"] in asked or c["slug"] in ticked)} for c in out["concepts"]]
    for name in ("daily", "mastery"):
        lake.mirror(con, name, out[name])
    return out, cards, topics


def standing(latest, topics):
    """{concept: 0 to 1}, from the last answer to each question."""
    per = {}
    for r in latest:
        if r["nth"] == 1 and topics.get(r["ref"]):
            per.setdefault(topics[r["ref"]], []).append(r["value"])
    return {s: round(sum(v) / len(v), 4) for s, v in per.items()}


def flat(sql):
    return " ".join(sql.split())


def report(engine=True):
    with lake._lock, connect() as con:
        data, cards, topics = gather(con)
        c, trouble, sent, upkeep = None, "", 0, []
        if engine:
            try:
                c = lake.client()
                sent = lake.send_events(con, c)
                con.commit()
                for name, (_, key, _) in lake.TABLES.items():
                    if key:
                        sent += lake.send(con, c, name, data[name])
                        con.commit()
                upkeep = lake.tidy_up(c)
            except Exception as e:  # the page must not depend on labukDB
                c, trouble = None, str(e)[:400]
        got, asked = {}, []
        for key, (name, uses, sql) in QUESTIONS.items():
            got[key], line = lake.both(con, c, name, uses, flat(sql), OTHERWISE.get(key))
            asked.append(line)
        before = earlier(c) if c else None
        con.commit()
        return page(con, data, cards, topics, got, before) | {
            "engine": {"on": c is not None, "asked": engine, "trouble": trouble, "sent": sent, "upkeep": upkeep, "questions": asked,
                       "issues": rows(con, "select * from engine_issues order by last desc"),
                       "tables": [{"name": n, "rows": len(data[n]), "log": lake.log_of(n)} for n in lake.TABLES] if c else []}}


def earlier(c):
    """The mastery table as it was a week ago, read from that version of it."""
    version = lake.version_at("mastery", time.time() - 7 * 86400)
    if version is None:
        return None
    try:
        return {r["slug"]: r for r in lake.ask(c, "SELECT slug, pages_read, answers, score, touched FROM mastery", version)}
    except lake.Trouble:
        return None


def page(con, data, cards, topics, got, before):
    names = {c["slug"]: c for c in data["concepts"]}
    score, answers = standing(got["latest"], topics), {r["slug"]: r["answers"] for r in got["answers"]}
    weak = sorted(({"slug": s, "name": names[s]["name"], "group": names[s]["grp"], "score": v, "answers": answers.get(s, 0),
                    "was": (before or {}).get(s, {}).get("score")} for s, v in score.items() if s in names), key=lambda x: (x["score"], -x["answers"]))
    order = list(dict.fromkeys(g for g, _ in search.CONCEPTS.values()))
    missing = {}
    for r in sorted(got["untouched"], key=lambda r: -r["pages"]):
        missing.setdefault(r["grp"], []).append({"slug": r["slug"], "name": names[r["slug"]]["name"], "pages": r["pages"]})
    held = {}
    for s, v in score.items():
        if s in names:
            held.setdefault(names[s]["grp"], []).append(v)
    # labukDB gives every SUM as a decimal number
    groups = sorted(({"name": g["grp"], "concepts": g["concepts"], "touched": int(g["touched"]), "pages": int(g["pages"]), "answers": int(g["answers"]),
                      "score": sum(held[g["grp"]]) / len(held[g["grp"]]) if g["grp"] in held else None, "missing": missing.get(g["grp"], [])}
                     for g in got["groups"]), key=lambda g: order.index(g["name"]))
    days = {d["day"]: d for d in got["days"]}
    monday = date.today() - timedelta(days=date.today().weekday())
    weeks = []
    for back in range(11, -1, -1):
        first = monday - timedelta(weeks=back)
        inside = [days[k] for i in range(7) if (k := (first + timedelta(days=i)).isoformat()) in days]
        weeks.append({"week": first.isoformat(), "pages": sum(d["pages"] for d in inside), "answers": sum(d["answers"] for d in inside),
                      "correct": sum(d["correct"] for d in inside), "days": sum(1 for d in inside if d["pages"] or d["answers"])})
    due = con.execute("select id from cards where due<=?", (time.time(),)).fetchall()
    rest = status.paused(con, cards)
    due = sum(r[0] in cards and r[0] not in rest for r in due)
    finished = status.finished(con)
    recent = rows(con, "select id, ts, kind, ref, title, value from events order by id desc limit 8")
    for r in recent:
        r["to"] = place(r, cards)
    return {"weak": [w for w in weak if w["score"] < WEAK], "strong": [w for w in reversed(weak) if w["score"] >= WEAK], "groups": groups, "weeks": weeks,
            "due": due, "cards": len(cards), "paused": len(rest), "finished": finished[:30], "done": {k: sum(x["kind"] == k for x in finished) for k in ("book", "video", "repo", "article")}, "unsorted": sum(i not in topics for i in cards),
            "pages": int(got["days"][-1]["total"]) if got["days"] else 0, "since": "week" if before else None,
            "new": sum(m["touched"] and not (before.get(m["slug"]) or {}).get("touched") for m in data["mastery"]) if before else None,
            "kinds": [k for k in got["kinds"] if k["kind"]], "recent": recent, "next": suggest(con, weak, groups, due)}


def place(r, cards):
    if r["kind"] == "quiz_answer" and r["ref"] in cards:
        return cards[r["ref"]]["to"]
    return {"book_read": f"#/book/{r['ref']}/{int(r['value'] or 1)}", "study_built": f"#/study/{r['ref']}", "section_read": f"#/study/{r['ref']}", "finished": r["ref"],
            "article_read": r["ref"] if str(r["ref"]).startswith("http") else None}.get(r["kind"])


def suggest(con, weak, groups, due):
    """Up to five things to do, most useful first."""
    out = []
    if due:
        out.append({"do": f"Answer {due} question{'s' if due > 1 else ''}", "why": "They are due today. Recalling an answer just before you forget it is what makes it stay.", "to": "#/review"})
    for w in [w for w in weak if w["score"] < WEAK][:2]:
        out.append({"do": f"Go back to {w['name']}", "why": f"{round(w['score'] * 100)}% right in your latest answers. Read the best pages on it, then try again.", "to": f"#/concept/{w['slug']}"})
    b = rows(con, "select id, title, last_page, page_count from books join states on kind='book' and ref=sha and state='reading' order by opened desc limit 1")
    if b and b[0]["last_page"] < b[0]["page_count"]:
        out.append({"do": f"Continue {b[0]['title']}", "why": f"You are at page {b[0]['last_page']} of {b[0]['page_count']}.", "to": f"#/book/{b[0]['id']}/{b[0]['last_page']}"})
    for g in groups:  # in the order of the concept list, which starts with what a data engineer is asked most
        if g["touched"] * 2 < g["concepts"] and g["missing"]:
            m = g["missing"][0]
            out.append({"do": f"Start on {m['name']}", "why": f"{g['touched']} of {g['concepts']} concepts in {g['name']} started. Your library has {m['pages']} pages on this one.",
                        "to": f"#/concept/{m['slug']}"})
        if len(out) >= 5:
            break
    return out[:5]


def check():
    """Run the harder queries on both engines and write down what differs."""
    with lake._lock, connect() as con:
        gather(con)
        c = lake.client()
        out = [lake.both(con, c, name, uses, flat(sql))[1] for name, uses, sql in CHECKS]
        leaked = int(lake.act(c, "memory"))
        if leaked:
            lake.note(con, "Memory still held after the queries", "", "Arrow memory was not given back when the queries finished", {"bytes": leaked}, {"bytes": 0})
        return {"questions": out, "leaked": leaked}


def query(sql, compare):
    with connect() as con:
        if compare:
            gather(con)
        return lake.free_query(con, sql, compare)


def clear_issue(key):
    with connect() as con:
        con.execute("delete from engine_issues where id=?", (key,))
