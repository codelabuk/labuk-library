"""Labuk Library: local API and web app. Listens on 127.0.0.1 only."""
import hashlib
import mimetypes
import os
import re
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import articles, commits, indexer, lake, repos, search, semantic, studies, timeline, videos
from .config import COVERS, RESOURCES, ROOT, UI
from .db import connect, init, log_event, rows

# Windows can have wrong types in its registry, and browsers refuse scripts served as text.
for kind, ext in (("text/javascript", ".js"), ("text/javascript", ".mjs"), ("application/wasm", ".wasm"), ("text/css", ".css")):
    mimetypes.add_type(kind, ext)

jobs = {}
worker = ThreadPoolExecutor(1)
_concepts = {}
adding = {"process": None, "step": "", "again": False}


@asynccontextmanager
async def lifespan(_):
    init()
    if videos.VAULT.exists():
        videos.import_vault()
    # Reading the concept counts once here keeps the Concepts page instant.
    threading.Thread(target=concept_counts, daemon=True).start()
    threading.Thread(target=semantic.warm, daemon=True).start()
    yield
    worker.shutdown(wait=False, cancel_futures=True)
    if adding["process"] and adding["process"].poll() is None:
        adding["process"].terminate()  # finished books are kept; the rest continue next time
    lake.stop()


app = FastAPI(title="Labuk Library", lifespan=lifespan)
# Refuses requests that reach this server through another site's DNS name.
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


class VideoIn(BaseModel):
    url: str


class BuildIn(BaseModel):
    writer: str = "draft"
    replace: bool = False


class DownloadIn(BaseModel):
    kind: Literal["paper", "book"]
    n: int


class CommitsIn(BaseModel):
    first: str
    sha: str


class QuestionIn(BaseModel):
    q: str


class StateIn(BaseModel):
    state: Literal["archived", "deleted"] | None = None


class NoteIn(BaseModel):
    text: str


class PageIn(BaseModel):
    page: int


class BookmarkIn(BaseModel):
    label: str = ""


class AnswerIn(BaseModel):
    choice: int


class WatchIn(BaseModel):
    section: int


def found(x, what):
    if not x:
        raise HTTPException(404, f"{what} not found")
    return x


def sync_cards(con):
    """Cards follow the quizzes in the Markdown files; the schedule is kept per question."""
    cards, ids = {}, set()
    for s in studies.all_studies():
        for i, q in enumerate(s["quiz"]):
            cid = hashlib.sha1(f"{s['slug']}|{q['q']}".encode()).hexdigest()[:16]
            ids.add(cid)
            cards[cid] = {"id": cid, "study": s["slug"], "title": s["title"], **q}
            con.execute("insert into cards(id,study,idx,due) values(?,?,?,?) on conflict(id) do update set idx=excluded.idx",
                        (cid, s["slug"], i, time.time()))
    return cards


def concept_counts():
    stamp = tuple((s["slug"], id(s)) for s in studies.all_studies())
    if _concepts.get("stamp") != stamp:
        with connect() as con:
            _concepts.update(list=search.concept_list(con, studies.all_studies()), stamp=stamp)
    return _concepts["list"]


def brief(s):
    return {k: s[k] for k in ("slug", "title", "video", "channel", "shelf", "writer")} | {
        "sections": len(s["sections"]), "citations": len(s["citations"]), "quiz": len(s["quiz"]),
        "books": len({c["path"] for c in s["citations"]})}


@app.get("/api/home")
def home():
    with connect() as con:
        cards = sync_cards(con)
        due = sum(r["id"] in cards for r in rows(con, "select id from cards where due<=?", time.time()))
        n = con.execute("select count(*), sum(page_count) from books").fetchone()
        return {"books": n[0], "pages": n[1] or 0, "archived": len(list(studies.ARCHIVE.glob("*.md"))),
                "videos": con.execute("select count(*) from videos where hidden is null").fetchone()[0],
                "studies": [brief(s) | {"read": len(studies.understood(con, s))} for s in studies.all_studies()],
                "shelves": rows(con, """select shelf, count(*) books, count(opened) opened, group_concat(title, '; ') titles
                    from (select * from books order by words desc) group by shelf order by shelf"""),
                "bookmarks": rows(con, """select b.id, b.title, m.page, m.label from bookmarks m join books b on b.sha=m.sha
                    order by m.added desc limit 9"""), "due": due, "cards": len(cards),
                "reading": rows(con, "select id,title,shelf,page_count,last_page from books where opened is not null order by opened desc limit 6")}


@app.get("/api/books")
def books():
    with connect() as con:
        return rows(con, "select id,title,shelf,page_count,last_page,opened from books order by shelf,title")


@app.get("/api/indexing")
def indexing():
    running = adding["process"] is not None and adding["process"].poll() is None
    with connect() as con:
        total, ready = con.execute("select count(*), count(vec) from books").fetchone()
    return {"running": running, "step": adding["step"], "total": total, "ready": ready,
            "new": 0 if running else indexer.waiting()}


@app.post("/api/indexing")
def add_books():
    """Runs apart from the web server, at low priority, so reading stays smooth."""
    if adding["process"] and adding["process"].poll() is None:
        adding["again"] = True  # this run may have listed the folder already, so look once more after it
        return {"ok": True}
    process = subprocess.Popen([sys.executable, "-u", "-m", "library.indexer"], cwd=ROOT / "app" / "backend",
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                               encoding="utf8", errors="replace", env=os.environ | {"PYTHONIOENCODING": "utf8"})
    adding.update(process=process, step="Looking for new books")

    def follow():
        for line in process.stdout:
            if line.strip():
                adding["step"] = line.strip()[:200]
        if process.wait():
            adding["step"] = "Stopped early: " + adding["step"]
        _concepts.clear()
        semantic.warm()
        if adding["again"]:
            adding["again"] = False
            add_books()
        else:
            worker.submit(repos.rematch)
    threading.Thread(target=follow, daemon=True).start()
    return {"ok": True}


@app.get("/api/books/{book_id}")
def book(book_id: int):
    with connect() as con:
        b = found(rows(con, "select id,path,title,shelf,page_count,last_page,toc,sha from books where id=?", book_id), "Book")[0]
        b["chapters"] = rows(con, "select level,title,page from chapters where book_id=? order by n", book_id)
        b["bookmarks"] = rows(con, "select page,label from bookmarks where sha=? order by page", b.pop("sha"))
    b["cited_in"] = [{"slug": s["slug"], "title": s["title"], "pages": sorted({c["page"] for c in s["citations"] if c["path"] == b["path"]})}
                     for s in studies.all_studies() if any(c["path"] == b["path"] for c in s["citations"])]
    return b


@app.get("/api/books/{book_id}/file")
def book_file(book_id: int):
    with connect() as con:
        r = found(con.execute("select path from books where id=?", (book_id,)).fetchone(), "Book")
    path = RESOURCES / r["path"]
    if not path.exists():
        raise HTTPException(404, "The PDF has moved. Run the indexer again.")
    return FileResponse(path, media_type="application/pdf", content_disposition_type="inline")


@app.get("/api/books/{book_id}/cover")
def cover(book_id: int):
    path = COVERS / f"{book_id}.jpg"
    if not path.exists():
        raise HTTPException(404, "No cover")
    return FileResponse(path, headers={"Cache-Control": "max-age=86400"})


def sha_of(con, book_id, page):
    b = found(con.execute("select sha,page_count from books where id=?", (book_id,)).fetchone(), "Book")
    if not 1 <= page <= b["page_count"]:
        raise HTTPException(422, "No such page")
    return b["sha"]


@app.put("/api/books/{book_id}/bookmarks/{page}")
def save_bookmark(book_id: int, page: int, body: BookmarkIn):
    with connect() as con:
        con.execute("insert into bookmarks values(?,?,?,?) on conflict do update set label=excluded.label",
                    (sha_of(con, book_id, page), page, body.label.strip()[:200], time.time()))
    return {"ok": True}


@app.delete("/api/books/{book_id}/bookmarks/{page}")
def drop_bookmark(book_id: int, page: int):
    with connect() as con:
        con.execute("delete from bookmarks where sha=? and page=?", (sha_of(con, book_id, page), page))
    return {"ok": True}


@app.put("/api/books/{book_id}/page")
def book_page(book_id: int, body: PageIn):
    with connect() as con:
        b = found(con.execute("select title,page_count,last_page,opened from books where id=?", (book_id,)).fetchone(), "Book")
        page = max(1, min(body.page, b["page_count"]))
        if not b["opened"] or time.time() - b["opened"] > 1800:
            log_event(con, "book_read", book_id, b["title"], page)
        con.execute("update books set last_page=?, opened=? where id=?", (page, time.time(), book_id))
    return {"page": page}


@app.get("/api/search")
def do_search(q: str, book: int | None = None, shelf: str | None = None, exact: bool = False):
    with connect() as con:
        t = time.perf_counter()
        pages = (search.search_pages if exact else search.search)(con, q, 30, book, shelf)
        vids = [] if book else search.search_videos(con, q)
        ms = (time.perf_counter() - t) * 1000
        words = [w for w in re.findall(r"\w+", q.lower()) if len(w) > 2 and w not in search.STOP]
        mine = [] if book or not words else [
            {"slug": s["slug"], "study": s["title"], "section": sec["title"], "index": i}
            for s in studies.all_studies() for i, sec in enumerate(s["sections"])
            if all(w in (sec["title"] + sec["body"]).lower() for w in words)][:8]
        best = max((p.get("score") for p in pages if p.get("score") is not None), default=None)
        return {"pages": pages, "weak": best is not None and best < search.WEAK, "videos": vids, "studies": mine, "ms": round(ms, 1)}


@app.get("/api/videos")
def video_list():
    done = {s["video"]: s for s in studies.all_studies()}
    with connect() as con:
        out = rows(con, """select id,title,channel,duration,shelf,source,status,error,hidden from videos
            where hidden is null or hidden<>'deleted' order by added desc, rowid""")
    for v in out:
        s = done.get(v["id"])
        v["study"] = s["slug"] if s else None
        v["writer"] = s["writer"] if s else None
    return sorted(out, key=lambda v: v["study"] is None)


@app.post("/api/videos")
def add_video(body: VideoIn):
    vid = videos.video_id(body.url)
    if not vid:
        raise HTTPException(422, "That does not look like a YouTube link.")
    with connect() as con:
        con.execute("insert or ignore into videos(id,title,source,added) values(?,?,'added',?)",
                    (vid, "New video", time.time()))
        hidden = con.execute("select hidden from videos where id=?", (vid,)).fetchone()[0]
    if hidden:
        videos.put_away(vid, None)  # pasting the link again brings it back
    page = studies.path_of(vid)
    return {"id": vid, "study": page.stem if page else None, "title": studies.load(page.stem)["title"] if page else None}


def busy_with(vid):
    return next((j for j in jobs.values() if j["video"] == vid and j["state"] in ("queued", "running")), None)


@app.put("/api/videos/{vid}/state")
def video_state(vid: str, body: StateIn):
    with connect() as con:
        found(con.execute("select 1 from videos where id=?", (vid,)).fetchone(), "Video")
    if busy_with(vid):
        raise HTTPException(409, "This page is being built. Try again when it is finished.")
    videos.put_away(vid, body.state)
    return {"ok": True}


@app.post("/api/videos/{vid}/build")
def build(vid: str, body: BuildIn):
    if body.writer not in ("draft", "claude"):
        raise HTTPException(422, "Unknown writer")
    with connect() as con:
        hidden = found(con.execute("select hidden from videos where id=?", (vid,)).fetchone(), "Video")["hidden"]
    if running := busy_with(vid):
        return running
    if hidden:
        videos.put_away(vid, None)

    def failed(text):
        if not studies.path_of(vid):  # an existing page is untouched by a failed rebuild
            with connect() as con:
                con.execute("update videos set status='failed', error=? where id=?", (text, vid))

    def task(report):
        out = videos.build(vid, body.writer, report, body.replace)
        if body.writer == "claude" and not out["warning"]:
            find_articles(vid)  # as a task of its own, so the page can be read meanwhile
        return out
    return enqueue(vid, task, failed)


@app.get("/api/videos/{vid}/articles")
def article_list(vid: str):
    looking = busy_with("articles:" + vid)
    return {"items": None} | (articles.load(vid) or {}) | {"looking": looking["step"] if looking else None}


@app.post("/api/videos/{vid}/articles")
def find_articles(vid: str):
    with connect() as con:
        found(con.execute("select 1 from videos where id=?", (vid,)).fetchone(), "Video")
    return busy_with("articles:" + vid) or enqueue("articles:" + vid, lambda report: articles.for_video(vid, report))


def enqueue(key, task, failed=lambda text: None):
    """Run slow work one at a time. `key` says what it is about, so the same thing is not started twice."""
    job = {"id": uuid.uuid4().hex[:12], "video": key, "state": "queued", "step": "Waiting for the previous task", "started": time.time()}
    jobs[job["id"]] = job

    def work():
        job.update(state="running", step="Starting")
        try:
            job.update(**task(lambda s: job.update(step=s)))
            job.update(state="done", step="Ready")
        except Exception as e:  # shown to the person, who can retry
            text = re.sub(r"\x1b\[[0-9;]*m", "", str(e)).removeprefix("ERROR: ")[:400]
            failed(text)
            job.update(state="failed", step=text)
    worker.submit(work)
    return job


@app.get("/api/repos")
def repo_list():
    return repos.listing()


@app.post("/api/repos")
def add_repo(body: VideoIn):
    rid = repos.repo_id(body.url)
    if not rid:
        raise HTTPException(422, "That does not look like a GitHub repository link.")
    old = repos.load(rid)
    if not old:
        repos.save(rid, {"id": rid})
    return {"id": old["id"] if old else rid, "known": bool(old and old.get("sha"))}


def repo_key(owner, name):
    return found(repos.load(f"{owner}/{name}"), "Repository")["id"]


@app.get("/api/repos/{owner}/{name}")
def repo(owner: str, name: str):
    d = found(repos.detail(f"{owner}/{name}"), "Repository")
    job = busy_with("repo:" + d["id"])
    return d | {"working": job["step"] if job else None, "reports": commits.listing(d["id"])}


@app.post("/api/repos/{owner}/{name}/analyse")
def analyse_repo(owner: str, name: str):
    rid = repo_key(owner, name)
    return busy_with("repo:" + rid) or enqueue("repo:" + rid, lambda report: repos.analyse(rid, report), lambda text: repos.change(rid, error=text))


@app.post("/api/repos/{owner}/{name}/review")
def review_repo(owner: str, name: str):
    rid = repo_key(owner, name)
    return busy_with("repo:" + rid) or enqueue("repo:" + rid, lambda report: repos.review(rid, report))


@app.post("/api/repos/{owner}/{name}/log")
def read_commits(owner: str, name: str):
    rid = repo_key(owner, name)
    return busy_with("repo:" + rid) or enqueue("repo:" + rid, lambda report: commits.refresh(rid, report))


@app.post("/api/repos/{owner}/{name}/commits")
def review_commits(owner: str, name: str, body: CommitsIn):
    rid = repo_key(owner, name)
    if not all(re.fullmatch(r"[0-9a-f]{40}", s) for s in (body.first, body.sha)):
        raise HTTPException(422, "That is not a commit.")
    return busy_with("repo:" + rid) or enqueue("repo:" + rid, lambda report: commits.review(rid, body.first, body.sha, report))


@app.get("/api/repos/{owner}/{name}/commits/{key}")
def commit_report(owner: str, name: str, key: str):
    return found(commits.detail(repo_key(owner, name), key), "Report")


@app.delete("/api/repos/{owner}/{name}/commits/{key}")
def delete_report(owner: str, name: str, key: str):
    commits.remove(repo_key(owner, name), key)
    return {"ok": True}


@app.post("/api/repos/{owner}/{name}/commits/{key}/download")
def download_for_report(owner: str, name: str, key: str, body: DownloadIn):
    rid = repo_key(owner, name)

    def task(report):
        out = commits.download(rid, key, body.kind, body.n, report)
        add_books()
        return out
    return enqueue("download:" + rid, task)


@app.get("/api/repos/{owner}/{name}/questions")
def question_list(owner: str, name: str):
    return timeline.listing(repo_key(owner, name))


@app.post("/api/repos/{owner}/{name}/questions")
def ask_history(owner: str, name: str, body: QuestionIn):
    rid, q = repo_key(owner, name), " ".join(body.q.split())
    if not 5 < len(q) <= 300:
        raise HTTPException(422, "Ask a question of up to 300 characters.")
    return busy_with("repo:" + rid) or enqueue("repo:" + rid, lambda report: timeline.ask(rid, q, report))


@app.delete("/api/repos/{owner}/{name}/questions/{key}")
def delete_question(owner: str, name: str, key: str):
    timeline.remove(repo_key(owner, name), key)
    return {"ok": True}


@app.get("/api/repos/{owner}/{name}/map")
def repo_map(owner: str, name: str):
    return commits.graph(repo_key(owner, name))


@app.post("/api/repos/{owner}/{name}/download")
def download_for_repo(owner: str, name: str, body: DownloadIn):
    rid = repo_key(owner, name)

    def task(report):
        out = repos.download(rid, body.kind, body.n, report)
        add_books()
        return out
    return enqueue("download:" + rid, task)


@app.delete("/api/repos/{owner}/{name}")
def delete_repo(owner: str, name: str):
    rid = repo_key(owner, name)
    if busy_with("repo:" + rid):
        raise HTTPException(409, "This repository is being worked on. Try again when it is finished.")
    repos.remove(rid)
    return {"ok": True}


@app.get("/api/jobs/{job_id}")
def job_state(job_id: str):
    return found(jobs.get(job_id), "Job")


@app.get("/api/studies/{slug}")
def study(slug: str):
    s = dict(found(studies.load(slug), "Study page"))
    with connect() as con:
        ids = {r["path"]: r for r in con.execute("select id,path,shelf,page_count from books")}
        s["citations"] = [c | {"book": ids[c["path"]]["id"] if c["path"] in ids else None} for c in s["citations"]]
        s["transcript"] = rows(con, "select start, body from transcript where video_id=? order by start", s["video"])
        v = con.execute("select duration from videos where id=?", (s["video"],)).fetchone()
        s["duration"] = v["duration"] if v else None
        s["read"] = studies.understood(con, s)
    s["note"] = studies.my_note("study", slug)
    s["concept_names"] = {search.slugify(c): c for c in search.CONCEPTS}
    return s


@app.post("/api/studies/{slug}/read")
def section_read(slug: str, body: WatchIn):
    s = found(studies.load(slug), "Study page")
    if not 0 <= body.section < len(s["sections"]):
        raise HTTPException(422, "No such section")
    with connect() as con:
        if body.section not in studies.understood(con, s):
            log_event(con, "section_read", slug, s["sections"][body.section]["title"], body.section)
    return {"ok": True}


@app.get("/api/notes")
def notes():
    out = []
    for p in sorted(studies.MY_NOTES.glob("*.md"), key=lambda p: -p.stat().st_mtime):
        kind, _, slug = p.stem.partition("-")
        out.append({"kind": kind, "slug": slug, "text": p.read_text("utf8"), "at": p.stat().st_mtime})
    return out


@app.get("/api/notes/{kind}/{slug}")
def get_note(kind: str, slug: str):
    return {"text": studies.my_note(kind, slug)}


@app.put("/api/notes/{kind}/{slug}")
def put_note(kind: str, slug: str, body: NoteIn):
    if kind not in ("study", "concept", "book") or not re.fullmatch(r"[a-z0-9-]+", slug):
        raise HTTPException(422, "Bad note name")
    studies.my_note(kind, slug, body.text)
    return {"ok": True}


@app.get("/api/concepts")
def concepts():
    return concept_counts()


@app.get("/api/concepts/{slug}")
def concept(slug: str):
    with connect() as con:
        c = found(search.concept(con, slug, studies.all_studies()), "Concept")
    c["note"] = studies.my_note("concept", slug)
    return c


@app.get("/api/review")
def review(study: str | None = None):
    """Cards due now, or every card of one study page."""
    with connect() as con:
        cards, now = sync_cards(con), time.time()
        state = {r["id"]: r for r in rows(con, "select * from cards order by due") if r["id"] in cards}
        pick = [i for i, r in state.items() if (cards[i]["study"] == study if study else r["due"] <= now)]
        later = sorted(r["due"] for r in state.values() if r["due"] > now)
        # The answer stays on the server until the person has chosen.
        return {"cards": [{k: cards[i][k] for k in ("id", "study", "title", "q", "options")} | {"reps": state[i]["reps"]} for i in pick],
                "next": later[0] if later else None, "total": len(cards)}


@app.post("/api/review/{card_id}")
def answer(card_id: str, body: AnswerIn):
    with connect() as con:
        card = found(sync_cards(con).get(card_id), "Question")
        r = con.execute("select * from cards where id=?", (card_id,)).fetchone()
        right = body.choice == card["answer"]
        if right:
            days = [1, 3][r["reps"]] if r["reps"] < 2 else round(r["days"] * r["ease"], 1)
            ease, reps, due = min(2.8, r["ease"] + 0.05), r["reps"] + 1, time.time() + days * 86400
        else:
            days, ease, reps, due = 0, max(1.3, r["ease"] - 0.2), 0, time.time() + 600
        con.execute("update cards set due=?,days=?,ease=?,reps=?,lapses=lapses+? where id=?",
                    (due, days, ease, reps, 0 if right else 1, card_id))
        log_event(con, "quiz_answer", card["study"], card["q"], 1.0 if right else 0.0)
    return {"right": right, "answer": card["answer"], "why": card["why"], "days": days}


@app.get("/api/history")
def history():
    try:
        return lake.history()
    except Exception as e:
        with connect() as con:
            n = con.execute("select count(*) from events").fetchone()[0]
        raise HTTPException(503, f"labukDB is not available ({str(e)[:200]}). {n} events are safe in the local database.")


@app.exception_handler(sqlite3.OperationalError)
async def db_busy(_, e):
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": f"Database error: {e}"}, 500)


if UI.exists():
    app.mount("/", StaticFiles(directory=UI, html=True), name="ui")
