"""The reading list: links from Engineering Vault, articles found for videos, repositories and chapters, and your own.
It also finds which of them, and which talks, go with the chapter being read."""
import json
import re
import threading
import time
from collections import Counter

from . import articles, commits, repos, semantic, studies
from .config import VAULT
from .db import connect, log_event, rows

_lock = threading.Lock()
# Measured on ten chapters: real matches pass both, and a chapter the links do not cover gets none.
STANDS_OUT, FITS = 2.4, -9.2


def add(con, items, source, ref="", subject=None):
    """items: [{url, title, site?, topic?, why?}]. A link that is already listed keeps its place and its marks."""
    n = 0
    for x in items:
        url = (x.get("url") or "").strip()
        if not re.match(r"https?://", url):
            continue
        n += con.execute("insert or ignore into links values(?,?,?,?,?,?,?,?,?,null,null)",
                         (url, x["title"].strip(), x.get("site") or articles.site_of(url), x.get("subject") or subject,
                          x.get("topic") or "", x.get("why") or "", source, ref, time.time())).rowcount
    return n


def sync():
    """Bring in what the vault, the videos and the repositories already hold. Safe to run again."""
    with connect() as con:
        if VAULT.exists():
            text = VAULT.read_text("utf8")
            for cat in json.loads(text[text.index("["):text.rindex("]") + 1]):
                for group in cat["subgroups"]:
                    add(con, [{"url": i["url"], "title": i["text"]} | {"topic": group.get("subtitle") or ""} for i in group["items"]
                              if i.get("url") and "youtu" not in i["url"]], "vault", subject=cat["title"].split("—")[0].strip())
        pages = {s["video"]: s["slug"] for s in studies.all_studies()}
        for r in con.execute("select video_id, data from articles").fetchall():
            if r["video_id"] in pages:
                add(con, json.loads(r["data"])["items"], "video", pages[r["video_id"]])
        for r in con.execute("select repo, id, data from reports").fetchall():
            add(con, json.loads(r["data"]).get("articles") or [], "repo", f"{r['repo']}#{r['id']}")
        place(con)


def place(con):
    """Give links without a subject the one most of their nearest neighbours in the vault have."""
    import numpy as np
    new = rows(con, "select url, title, topic from links where subject is null")
    known = rows(con, "select title, topic, subject from links where source='vault'")
    if not new:
        return
    if not known or not semantic.usable(con):
        con.execute("update links set subject='Other' where subject is null")
        return
    there, here = vectors(con, [label(x) for x in known]), vectors(con, [label(x) for x in new])
    for x, v in zip(new, here):
        near = np.argsort(-(there @ v))[:7]
        con.execute("update links set subject=? where url=?", (Counter(known[i]["subject"] for i in near).most_common(1)[0][0], x["url"]))


def label(x):
    return f"{x['title']}. {x['topic']}" if x.get("topic") else x["title"]


def vectors(con, texts):
    """One row per text. Each text is worked out once and then kept."""
    import numpy as np
    with _lock:
        have = {}
        for i in range(0, len(texts), 400):
            part = texts[i:i + 400]
            have |= {r[0]: r[1] for r in con.execute(f"select text, v from gists where text in ({','.join('?' * len(part))})", part)}
        todo = sorted({t for t in texts if t not in have}, key=len)
        for i in range(0, len(todo), 32):
            for t, v in zip(todo[i:i + 32], semantic.embed(todo[i:i + 32])):
                have[t] = v.astype(np.float16).tobytes()
                con.execute("insert or ignore into gists values(?,?)", (t, have[t]))
    return np.frombuffer(b"".join(have[t] for t in texts), dtype=np.float16).reshape(-1, 384).astype(np.float32)


def listing():
    with connect() as con:
        out = rows(con, "select * from links where state is not 'hidden' order by added desc, rowid")
        asked = {r["ref"]: r["n"] for r in con.execute("select ref, count(*) n from quiz where kind='article' group by ref")}
    titles = {s["slug"]: s["title"] for s in studies.all_studies()}
    for x in out:
        x["from"], x["questions"] = origin(x, titles), asked.get(x["url"], 0)
    return out


def origin(x, titles):
    """Where a link was found, as words and a place in the app."""
    if x["source"] == "video" and x["ref"] in titles:
        return {"text": titles[x["ref"]], "to": f"#/study/{x['ref']}"}
    if x["source"] == "repo":
        repo, _, key = x["ref"].partition("#")
        return {"text": repo, "to": f"#/repos/{repo}/commits/{key}"}
    return None


def mark(url, state):
    with connect() as con:
        r = con.execute("select title, state from links where url=?", (url,)).fetchone()
        if not r:
            return False
        con.execute("update links set state=?, state_at=? where url=?", (state, time.time(), url))
        if state == "read" and r["state"] != "read":
            log_event(con, "article_read", url, r["title"])
    return True


def add_mine(url):
    page = articles.read(url)
    if not page:
        raise RuntimeError("That page could not be read as an article. It may need a login, or be a video or a code repository.")
    with connect() as con:
        new = add(con, [page], "mine")
        con.execute("update links set state=null where url=? and state='hidden'", (page["url"],))
        place(con)
    return {"url": page["url"], "title": page["title"], "new": bool(new)}


# ---------- the chapter being read

def span(con, book_id, page, least=4, most=24):
    """The part of a book around a page that is long enough to be worth a question: its section, or the chapter holding it."""
    b = rows(con, "select id, title, shelf, sha, page_count from books where id=?", book_id)
    if not b:
        return None
    b, marks = b[0], rows(con, "select level, title, page from chapters where book_id=? order by n", book_id)
    first, last, title = None, None, ""
    inside = [i for i, m in enumerate(marks) if m["page"] <= page]
    at = inside[-1] if inside else None
    while at is not None:
        m = marks[at]
        end = next((n["page"] - 1 for n in marks[at + 1:] if n["level"] <= m["level"]), b["page_count"])
        first, last, title = m["page"], max(end, m["page"]), m["title"]
        if last - first + 1 >= least:
            break
        at = next((i for i in range(at - 1, -1, -1) if marks[i]["level"] < m["level"]), None)
    if first is None or page > last:
        first, last, title = max(1, page - 4), min(b["page_count"], page + 5), ""
    if last - first + 1 > most:  # a very long chapter: the stretch around this page
        start = max(first, min(page - most // 3, last - most + 1))
        first, last = start, start + most - 1
        title = f"{title}, pages {first} to {last}" if title else ""
    return {"book": b["id"], "name": b["title"], "shelf": b["shelf"], "ref": f"{b['sha']}:{first}", "first": first, "last": last,
            "title": title or f"Pages {first} to {last}"}


def text_of_span(con, s):
    ix = semantic.index(con)["row"] if semantic.usable(con) else None
    if ix:
        keys = [ix[s["book"], p] for p in range(s["first"], s["last"] + 1) if (s["book"], p) in ix]
        return [(r["page"], r["body"]) for k in keys for r in con.execute("select page, body from pages where rowid=?", (k,))]
    return [(r["page"], r["body"]) for r in con.execute("select page, body from pages where book_id=? and page between ? and ? order by page",
                                                        (s["book"], s["first"], s["last"]))]


def related(book_id, page):
    """Articles, talks and study topics you already have that go with this chapter. Works on titles, so it is quick and local."""
    import numpy as np
    with connect() as con:
        s = span(con, book_id, page)
        if not s:
            return None
        saved = rows(con, "select url, title, site, why, topic, source, state from links where source='book' and ref=? and state is not 'hidden'", s["ref"])
        out = {"chapter": s["title"], "first": s["first"], "last": s["last"], "ref": s["ref"], "found": saved, "articles": [], "videos": [], "topics": []}
        if not semantic.usable(con):
            return out
        have = {x["url"] for x in saved}
        links = [x for x in rows(con, "select url, title, site, why, topic, source, state from links where state is not 'hidden'") if x["url"] not in have]
        pages = {p["video"]: p["slug"] for p in studies.all_studies()}
        clips = [x | {"topic": x["shelf"], "slug": pages.get(x["id"])} for x in rows(con, "select id, title, shelf, duration from videos where hidden is null")]
        topics = [{"title": t["title"], "topic": p["title"], "slug": p["slug"], "at": i, "start": t["start"]}
                  for p in studies.all_studies() for i, t in enumerate(p["sections"])]
        words = " ".join(body for _, body in text_of_span(con, s))[:9000]
        asked = semantic.question(f"{s['title']}. {s['name']}")
        about = semantic.gist(f"{s['name']}. {s['title']}. {words}") if words.strip() else asked
        items = [("articles", x) for x in links] + [("videos", x) for x in clips] + [("topics", x) for x in topics]
        if not items:
            return out
        m = vectors(con, [label(x) for _, x in items])
        near = m @ asked + m @ about
        near = (near - near.mean()) / (near.std() or 1)  # how far above the crowd, since every title is a little similar
        top = [i for i in np.argsort(-near)[:30] if near[i] > STANDS_OUT]
        scores = semantic.judge(f"{s['title']} ({s['name']})", [label(items[i][1]) for i in top]) if top else []
        for _, i in sorted(((near[i] + fit * .15, i) for fit, i in zip(scores, top) if fit > FITS), reverse=True):
            key, x = items[i]
            if len(out[key]) < (6 if key == "articles" else 4):
                out[key].append(x)
    return out


def find_more(book_id, page, report):
    """Look on the web for articles about this chapter. Uses Claude, so only when asked."""
    with connect() as con:
        s = span(con, book_id, page)
        text = "\n".join(body for _, body in text_of_span(con, s))[:30_000]
    if len(text) < 400:
        raise RuntimeError("These pages hold too little text to search from.")
    report("Working out what to look for")
    found = articles.around(f"Book: {s['name']}\nChapter: {s['title']}\n\n{text}", f"the chapter “{s['title']}” of {s['name']}", report)
    with connect() as con:
        add(con, found, "book", s["ref"])
        place(con)
    return {"count": len(found)}
