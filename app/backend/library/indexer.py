"""Extract every PDF page into the search index. Only new or changed files are read."""
import hashlib
import json
import os
import re
import socket
import time
from concurrent.futures import ProcessPoolExecutor, as_completed

from . import chapters, semantic
from .config import COVERS, RESOURCES
from .db import connect, init

CHUNK = 150
def nice():
    """Better titles for awkward file names, kept beside the books: {"file name without .pdf": "Title"}."""
    path = RESOURCES / "titles.json"
    return json.loads(path.read_text("utf8")) if path.exists() else {}


NICE = nice()


def title_of(stem):
    if stem in NICE:
        return NICE[stem]
    t = re.sub(r"\((Z-Library|\s*PDFDrive\s*|BookFi|\d+|[A-Z][^()]*etc\.)\)", "", stem)
    t = re.sub(r"^\[[^\]]*\][_ ]*", "", t)
    t = re.sub(r"[-_ ]*(978\d{10}|1nbsped|compress|copy|\d{6,}).*$", "", t)
    if " " not in t.strip():
        t = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", t.replace("-", " ").replace("_", " "))
    t = re.sub(r"\s+", " ", t.replace("_", " ")).strip(" .-")
    return t[:1].upper() + t[1:]


def page_kind(text):
    """Index and contents pages match everything and explain nothing, so flag them."""
    lines = [l for l in text.splitlines() if l.strip()]
    if len(lines) < 8:
        return "thin" if len(text.split()) < 40 else "body"
    if len(re.findall(r"^\s*\[\d+\] ", text, re.M)) >= 5:
        return "index"  # a page of references
    words = len(text.split())
    if words > 100 and len(re.findall(r"[.!?:](?:\s|$)", text)) / words < 0.012 and text.count(",") / words > 0.06:
        return "index"  # e-book indexes: long comma lists, no sentences
    if len(re.findall(r"[(){}=_;<>'\"]", text)) / max(1, len(text)) > 0.06:
        return "code"
    numbered = sum(bool(re.search(r"(\d+|[\s.]{4,}\w+)\s*$", l)) for l in lines)
    return "index" if numbered / len(lines) > 0.45 else "body"


def reclassify():
    """Apply page_kind again to stored text, without reading the PDFs."""
    with connect() as con:
        new = [(page_kind(r["body"]), r["rowid"]) for r in con.execute("select rowid, body from pages")]
        con.executemany("update pages set kind=? where rowid=?", new)


def extract(path, start, end, cover):
    import pypdfium2 as pdfium
    out = []
    pdf = pdfium.PdfDocument(path)
    try:
        for i in range(start, min(end, len(pdf))):
            try:
                tp = pdf[i].get_textpage()
                text = tp.get_text_range()
                tp.close()
            except pdfium.PdfiumError:
                text = ""
            text = re.sub(r"[\ufffe\u00ad]\s*", "", text).replace("\x00", "").replace("\r\n", "\n")
            out.append((i + 1, text))
        if cover:
            page = pdf[0]
            img = page.render(scale=360 / page.get_width()).to_pil().convert("RGB")
            img.save(cover, quality=82)
    finally:
        pdf.close()
    return out


def page_count(path):
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(path)
    n = len(pdf)
    pdf.close()
    return n


def scan():
    for p in sorted(RESOURCES.rglob("*.pdf")):
        yield p, p.relative_to(RESOURCES)


def same(row, st):
    return row and row["size"] == st.st_size and abs(row["mtime"] - st.st_mtime) < 1


def waiting():
    """PDFs on disk that the library has not read yet."""
    with connect() as con:
        known = {r["path"]: r for q in ("copies", "books") for r in con.execute(f"select path, size, mtime from {q}")}
    return sum(not same(known.get(rel.as_posix()), p.stat()) for p, rel in scan())


def run(report=print):
    """One run at a time, whether it was started by the app or by index-books.cmd."""
    with socket.socket() as only:
        try:
            only.bind(("127.0.0.1", 8320))  # released by Windows even if this process is killed
        except OSError:
            report("Books are already being added. Wait for that to finish.")
            return
        work(report)


def work(report):
    init()
    t0 = time.time()
    with connect() as con:
        known = {r["path"]: r for r in con.execute("select * from books")}
        shas = {r["sha"]: r["path"] for r in known.values()}
        files = list(scan())
        if known and not files:
            report(f"No PDFs found in {RESOURCES}, so nothing was changed")
            return
        if set(known) - {rel.as_posix() for _, rel in files}:
            con.execute("delete from copies")  # an original has gone, so a copy may need to take its place
        copies = {r["path"]: r for r in con.execute("select * from copies")}
        todo, found = [], set()
        for p, rel in files:
            key, st = rel.as_posix(), p.stat()
            found.add(key)
            old = known.get(key)
            if same(old, st) or same(copies.get(key), st):
                continue
            sha = hashlib.file_digest(p.open("rb"), "sha1").hexdigest()
            shelf = rel.parts[0] if len(rel.parts) > 1 else "Papers"
            was = shas.get(sha, key)
            if was != key:
                if not old and was in known and not (RESOURCES / was).exists():
                    # Moved or renamed: keep its pages, notes and reading position.
                    con.execute("update books set path=?,shelf=?,title=?,mtime=? where id=?",
                                (key, shelf, title_of(p.stem), st.st_mtime if known[was]["mtime"] else 0, known[was]["id"]))
                    known[key] = known.pop(was)
                    shas[sha] = key
                    report(f"Moved: {was} -> {key}")
                elif not old:
                    con.execute("insert or replace into copies values(?,?,?)", (key, st.st_size, st.st_mtime))
                continue  # otherwise the same file on another shelf
            shas[sha] = key
            if old:
                book_id = old["id"]
                con.execute("delete from pages where book_id=?", (book_id,))
                con.execute("update or ignore bookmarks set sha=? where sha=?", (sha, old["sha"]))
            else:
                book_id = con.execute("insert into books(path) values(?)", (key,)).lastrowid
            # mtime stays 0 until the pages are in, so an interrupted run is retried
            con.execute("update books set title=?,shelf=?,size=?,mtime=0,sha=?,toc=null,vec=null where id=?",
                        (title_of(p.stem), shelf, st.st_size, sha, book_id))
            todo.append((book_id, p, st.st_mtime))
        for gone in set(known) - found:
            con.execute("delete from pages where book_id=?", (known[gone]["id"],))
            con.execute("delete from chapters where book_id=?", (known[gone]["id"],))
            con.execute("delete from vectors where book_id=?", (known[gone]["id"],))
            con.execute("delete from books where id=?", (known[gone]["id"],))
    if not todo:
        report("Index is up to date")
        chapters.run(report)
        semantic.run(report)
        return
    workers = max(1, (os.cpu_count() or 2) - 1)
    left, got = {}, {}
    with ProcessPoolExecutor(workers) as pool, connect() as con:
        jobs = {}
        for book_id, p, mtime in todo:
            n = page_count(str(p))
            starts = range(0, max(n, 1), CHUNK)
            left[book_id], got[book_id] = len(starts), []
            for s in starts:
                cover = str(COVERS / f"{book_id}.jpg") if s == 0 else None
                jobs[pool.submit(extract, str(p), s, s + CHUNK, cover)] = (book_id, mtime, n, p.name)
        done = 0
        for job in as_completed(jobs):
            book_id, mtime, n, name = jobs[job]
            got[book_id] += job.result()
            left[book_id] -= 1
            if left[book_id]:
                continue
            pages = got.pop(book_id)
            con.executemany("insert into pages(body,book_id,page,kind) values(?,?,?,?)",
                            [(t, book_id, i, page_kind(t)) for i, t in pages])
            con.execute("update books set page_count=?,words=?,mtime=? where id=?",
                        (n, sum(len(t.split()) for _, t in pages), mtime, book_id))
            con.commit()
            done += 1
            report(f"{done}/{len(todo)} {name}")
    report(f"Indexed {len(todo)} books in {time.time() - t0:.0f}s")
    chapters.run(report)
    semantic.run(report)


if __name__ == "__main__":
    run()
