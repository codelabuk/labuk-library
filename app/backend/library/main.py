"""Labuk Library: local API and web app. Listens on 127.0.0.1 only."""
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

from . import articles, commits, indexer, lab, lake, links, progress, quiz, repos, search, semantic, status, studies, timeline, videos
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
    threading.Thread(target=warm, daemon=True).start()
    yield
    worker.shutdown(wait=False, cancel_futures=True)
    if adding["process"] and adding["process"].poll() is None:
        adding["process"].terminate()  # finished books are kept; the rest continue next time
    lake.stop()


def warm():
    semantic.warm()
    links.sync()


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


Kind = Literal["book", "article", "repo"]


class WordsIn(BaseModel):
    text: str


class QuizIn(BaseModel):
    kind: Kind
    ref: str
    page: int | None = None


class LinkIn(BaseModel):
    url: str
    state: Literal["saved", "read", "hidden"] | None = None


class SizeIn(BaseModel):
    size: Literal["10k", "100k", "1m"]


class QueryIn(BaseModel):
    sql: str
    compare: bool = False


class StatusIn(BaseModel):
    kind: Literal["book", "video", "repo"]
    ref: str
    state: Literal["none", "reading", "done"]


def found(x, what):
    if not x:
        raise HTTPException(404, f"{what} not found")
    return x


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
        cards = quiz.every(con)
        rest, known = status.paused(con, cards), status.every(con)
        due = sum(r["id"] in cards and r["id"] not in rest for r in rows(con, "select id from cards where due<=?", time.time()))
        n = con.execute("select count(*), sum(page_count) from books").fetchone()
        return {"books": n[0], "pages": n[1] or 0, "archived": len(list(studies.ARCHIVE.glob("*.md"))),
                "videos": con.execute("select count(*) from videos where hidden is null").fetchone()[0],
                "articles": con.execute("select count(*) from links where state is not 'hidden'").fetchone()[0],
                "studies": [brief(s) | {"read": len(studies.understood(con, s)), "state": status.of(known, "video", s["video"])} for s in studies.all_studies()],
                "shelves": rows(con, """select shelf, count(*) books, count(case when state='reading' then 1 end) reading, count(case when state='done' then 1 end) done, group_concat(title, '; ') titles
                    from (select * from books left join states on kind='book' and ref=sha order by words desc) group by shelf order by shelf"""),
                "bookmarks": rows(con, """select b.id, b.title, m.page, m.label from bookmarks m join books b on b.sha=m.sha
                    order by m.added desc limit 9"""), "due": due, "cards": len(cards),
                "reading": rows(con, """select id,title,shelf,page_count,last_page,state from books join states on kind='book' and ref=sha
                    and state='reading' order by opened desc limit 12""")}


@app.get("/api/books")
def books():
    with connect() as con:
        return rows(con, """select id,title,shelf,page_count,last_page,coalesce(state,'none') state from books
            left join states on kind='book' and ref=sha order by shelf,title""")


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
        b["bookmarks"] = rows(con, "select page,label from bookmarks where sha=? order by page", b["sha"])
        b["state"] = status.of(status.every(con), "book", b.pop("sha"))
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
        known = status.every(con)
    for v in out:
        s = done.get(v["id"])
        v["study"] = s["slug"] if s else None
        v["writer"] = s["writer"] if s else None
        v["state"] = status.of(known, "video", v["id"], bool(s))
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
        with connect() as con:
            status.resume(con, "video", vid)
        if body.writer == "claude" and not out["warning"]:
            find_articles(vid)  # tasks of their own, so the page can be read meanwhile
            sort_questions()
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
    return busy_with("articles:" + vid) or enqueue("articles:" + vid, lambda report: listed(articles.for_video(vid, report)))


def listed(out):
    """Articles a task has just found belong in the reading list too."""
    links.sync()
    return out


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
    with connect() as con:
        known = status.every(con)
    return [r | {"state": status.of(known, "repo", r["id"])} for r in repos.listing()]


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
    with connect() as con:
        state = status.of(status.every(con), "repo", d["id"])
    return d | {"state": state, "working": job["step"] if job else None, "reports": commits.listing(d["id"])}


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
    return busy_with("repo:" + rid) or enqueue("repo:" + rid, lambda report: listed(commits.review(rid, body.first, body.sha, report)))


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
        s["state"] = status.of(status.every(con), "video", s["video"])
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
def review(kind: str = "", ref: str = "", now: bool = False):
    """Questions due now, or every question about one source."""
    return quiz.review(kind, ref, now)


@app.post("/api/review/{card_id}")
def answer(card_id: str, body: AnswerIn):
    return found(quiz.choose(card_id, body.choice), "Question")


@app.post("/api/review/{card_id}/write")
def answer_in_words(card_id: str, body: WordsIn):
    """Marked by Claude while the person waits, outside the queue of slow tasks."""
    text = body.text.strip()
    if not 3 <= len(text) <= 4000:
        raise HTTPException(422, "Write an answer of up to 4,000 characters.")
    try:
        return found(quiz.write(card_id, text), "Question")
    except RuntimeError as e:
        raise HTTPException(502, f"Claude could not check this answer: {str(e)[:200]}")


@app.get("/api/quiz")
def quiz_standing(kind: Kind, ref: str, page: int | None = None):
    looking = busy_with("quiz:" + quiz_key(kind, ref, page))
    return found(quiz.standing(kind, ref, page), "Source") | {"working": looking["step"] if looking else None}


@app.post("/api/quiz")
def make_quiz(body: QuizIn):
    key = "quiz:" + quiz_key(body.kind, body.ref, body.page)
    return busy_with(key) or enqueue(key, lambda report: quiz.make(body.kind, body.ref, body.page, report))


@app.delete("/api/quiz")
def delete_quiz(kind: Kind, ref: str):
    quiz.forget(kind, ref)
    return {"ok": True}


def quiz_key(kind, ref, page):
    with connect() as con:
        return kind + ":" + found(quiz.about(con, kind, ref, page), "Source")["ref"]


@app.post("/api/quiz/sort")
def sort_questions():
    return busy_with("quiz:sort") or enqueue("quiz:sort", quiz.label)


@app.get("/api/articles")
def all_articles():
    return links.listing()


@app.post("/api/articles")
def add_article(body: VideoIn):
    try:
        return links.add_mine(body.url.strip())
    except RuntimeError as e:
        raise HTTPException(422, str(e))


@app.put("/api/articles/state")
def article_state(body: LinkIn):
    found(links.mark(body.url, body.state), "Article")
    return {"ok": True}


@app.put("/api/status")
def set_status(body: StatusIn):
    """Start, finish or set aside a book (by id), a video or a repository."""
    with connect() as con:
        if body.kind == "book":
            b = found(con.execute("select sha, title from books where id=?", (int(body.ref) if body.ref.isdigit() else 0,)).fetchone(), "Book")
            ref, title, to = b["sha"], b["title"], f"#/book/{body.ref}"
        elif body.kind == "video":
            v = found(con.execute("select title from videos where id=?", (body.ref,)).fetchone(), "Video")
            page = next((s["slug"] for s in studies.all_studies() if s["video"] == body.ref), None)
            ref, title, to = body.ref, v["title"], f"#/study/{page}" if page else f"https://www.youtube.com/watch?v={body.ref}"
        else:
            ref = title = found(repos.load(body.ref), "Repository")["id"]
            to = f"#/repos/{ref}"
        status.put(con, body.kind, ref, body.state, title, to)
    return {"ok": True}


@app.get("/api/books/{book_id}/related")
def related(book_id: int, page: int = 1):
    out = found(links.related(book_id, page), "Book")
    looking = busy_with("related:" + out["ref"])
    return out | {"working": looking["step"] if looking else None}


@app.post("/api/books/{book_id}/related")
def find_related(book_id: int, body: PageIn):
    with connect() as con:
        key = "related:" + found(links.span(con, book_id, body.page), "Book")["ref"]
    return busy_with(key) or enqueue(key, lambda report: links.find_more(book_id, body.page, report))


@app.post("/api/books/{book_id}/read")
def page_read(book_id: int, body: PageIn):
    found(progress.log_page(book_id, body.page), "Page")
    return {"ok": True}


@app.get("/api/progress")
def my_progress(engine: bool = True):
    """Without `engine`, answered by SQLite alone, which is instant."""
    return progress.report(engine)


@app.get("/api/lab")
def lab_page():
    return lab.look()


@app.post("/api/lab/check")
def lab_check():
    try:
        return lab.check()
    except lake.Trouble as e:
        raise HTTPException(503, f"labukDB is not available: {e}")


@app.post("/api/lab/bench")
def lab_bench(body: SizeIn):
    return busy_with("lab") or enqueue("lab", lambda report: lab.bench(body.size, report))


@app.post("/api/lab/query")
def try_query(body: QueryIn):
    if not 8 <= len(body.sql) <= 4000:
        raise HTTPException(422, "Write a SELECT query of up to 4,000 characters.")
    try:
        return lab.query(body.sql, body.compare)
    except lake.Trouble as e:
        raise HTTPException(503, f"labukDB is not available: {e}")
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.post("/api/lab/trace")
def trace_query(body: QueryIn):
    if not 8 <= len(body.sql) <= 4000:
        raise HTTPException(422, "Write a SELECT query of up to 4,000 characters.")
    try:
        return lab.trace(body.sql)
    except lake.Trouble as e:
        raise HTTPException(503, f"labukDB is not available: {e}")
    except ValueError as e:
        raise HTTPException(422, str(e))


@app.delete("/api/lab/issues/{key}")
def clear_issue(key: str):
    lab.clear_issue(key)
    return {"ok": True}


@app.exception_handler(sqlite3.OperationalError)
async def db_busy(_, e):
    from fastapi.responses import JSONResponse
    return JSONResponse({"detail": f"Database error: {e}"}, 500)


if UI.exists():
    app.mount("/", StaticFiles(directory=UI, html=True), name="ui")
