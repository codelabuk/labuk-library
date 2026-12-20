"""Where you are with each book, video and repository: none, reading or done. You decide; opening something does not count.
A book joins by itself only after a few pages were really read. Articles keep their own saved and read marks (links.py)."""
import json
import time

from . import studies
from .db import log_event, rows

PAGES = 3  # different pages read before a book counts as being read


def every(con):
    """{(kind, ref): state} as set by you or by reading. ref is a book's sha, a video's id or a repository's name in lower case."""
    return {(r["kind"], r["ref"]): r["state"] for r in con.execute("select kind, ref, state from states")}


def of(known, kind, ref, has_page=True):
    """The state of one thing. A study page or repository you made counts as in progress until you say otherwise."""
    if kind == "repo":
        ref = ref.lower()
    return known.get((kind, ref)) or ("reading" if kind != "book" and has_page else "none")


def put(con, kind, ref, state, title="", to=""):
    ref = ref.lower() if kind == "repo" else ref
    was = con.execute("select state from states where kind=? and ref=?", (kind, ref)).fetchone()
    con.execute("insert or replace into states values(?,?,?,?)", (kind, ref, state, time.time()))
    if state == "done" and (not was or was[0] != "done"):
        log_event(con, "finished", to or ref, title)


def resume(con, kind, ref):
    """Working on something again takes it off the pile of things set aside. Finished things stay finished."""
    ref = ref.lower() if kind == "repo" else ref
    con.execute("update states set state='reading', at=? where kind=? and ref=? and state='none'", (time.time(), kind, ref))


def page_read(con, sha):
    """Called after a page was read: enough of them, since the book was last set aside, and it is being read."""
    r = con.execute("select state, at from states where kind='book' and ref=?", (sha,)).fetchone()
    if r and r["state"] != "none":
        return
    n = con.execute("select count(distinct page) from reading where sha=? and at>?", (sha, r["at"] if r else 0)).fetchone()[0]
    if n >= PAGES:
        con.execute("insert or replace into states values('book',?,'reading',?)", (sha, time.time()))


def paused(con, cards):
    """Questions about things you set aside. They wait, and come back with the thing itself."""
    aside = {k for k, state in every(con).items() if state == "none"}
    if not aside:
        return set()
    video = {s["slug"]: s["video"] for s in studies.all_studies()}

    def key(c):
        return {"book": c["ref"].rpartition(":")[0], "repo": c["ref"].partition("#")[0].lower(), "video": video.get(c["ref"])}.get(c["kind"])
    return {i for i, c in cards.items() if (c["kind"], key(c)) in aside}


def finished(con):
    """Everything you finished, newest first."""
    done = {(r["kind"], r["ref"]): r["at"] for r in con.execute("select kind, ref, at from states where state='done'")}
    pages = {s["video"]: s["slug"] for s in studies.all_studies()}
    out = [{"kind": "book", "title": b["title"], "to": f"#/book/{b['id']}", "at": done["book", b["sha"]]}
           for b in rows(con, "select id, title, sha from books") if ("book", b["sha"]) in done]
    out += [{"kind": "video", "title": v["title"], "to": f"#/study/{pages[v['id']]}" if v["id"] in pages else f"https://www.youtube.com/watch?v={v['id']}", "at": done["video", v["id"]]}
            for v in rows(con, "select id, title from videos where hidden is null") if ("video", v["id"]) in done]
    for r in con.execute("select data from repos").fetchall():
        name = json.loads(r["data"])["id"]
        if ("repo", name.lower()) in done:
            out.append({"kind": "repo", "title": name, "to": f"#/repos/{name}", "at": done["repo", name.lower()]})
    out += [{"kind": "article", "title": x["title"], "to": x["url"], "at": x["state_at"]} for x in rows(con, "select url, title, state_at from links where state='read'")]
    return sorted(out, key=lambda x: -x["at"])
