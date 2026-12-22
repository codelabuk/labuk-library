"""Search by meaning. Each passage becomes 384 numbers from a small model that runs on this computer."""
import ctypes
import hashlib
import os
import re
import sys
import threading
import time
import urllib.request

from .config import DATA
from .db import connect, rows

MODEL = "arctic-embed-xs-int8"
HOME = DATA / "models"
HUB = "https://huggingface.co/"
# Both are Apache 2.0, about 23 MB each, and pinned: folder -> (source, model file, checksums)
FILES = {
    "arctic-embed-xs": ("Snowflake/snowflake-arctic-embed-xs/resolve/d8c86521100d3556476a063fc2342036d45c106f/", "onnx/model_int8.onnx",
                        "e6aa5e656466a73d7c3111e9a3378bd13e5b93af30eaac2b3f13fd56692589a1",
                        "91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854"),
    "ms-marco-minilm-l6": ("cross-encoder/ms-marco-MiniLM-L6-v2/resolve/233902d25c440f23af6f7d6e94d2946bac0bee0a/", "onnx/model_qint8_avx512_vnni.onnx",
                           "3573b6b9593cb2f75987a31815d409ca3dd8808629118fd20451bb1a5d90cec7",
                           "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66"),
}
ASK = "Represent this sentence for searching relevant passages: "  # the model was trained with this in front of questions
PASSAGE, OVERLAP = 190, 30  # words
_lock = threading.Lock()
_models = {}
_index = {}


def fetch(name):
    source, model, *sums = FILES[name]
    (HOME / name).mkdir(parents=True, exist_ok=True)
    for file, path, sha in (("model.onnx", model, sums[0]), ("tokenizer.json", "tokenizer.json", sums[1])):
        if not (HOME / name / file).exists():
            data = urllib.request.urlopen(HUB + source + path, timeout=120).read()
            if hashlib.sha256(data).hexdigest() != sha:
                raise RuntimeError(f"The {name} model did not download correctly. Try again.")
            (HOME / name / file).write_bytes(data)


def think(name, texts, limit=512):
    """Run one of the models over a batch of texts, or of (question, passage) pairs."""
    import numpy as np
    with _lock:
        if name not in _models:
            import onnxruntime as ort
            from tokenizers import Tokenizer
            fetch(name)
            options = ort.SessionOptions()
            options.intra_op_num_threads = os.cpu_count() or 2
            tokens = Tokenizer.from_file(str(HOME / name / "tokenizer.json"))
            tokens.enable_truncation(limit)
            tokens.enable_padding()
            _models[name] = tokens, ort.InferenceSession(str(HOME / name / "model.onnx"), options, providers=["CPUExecutionProvider"])
        tokens, session = _models[name]
        encoded = tokens.encode_batch(texts)
        feed = {"input_ids": [e.ids for e in encoded], "attention_mask": [e.attention_mask for e in encoded],
                "token_type_ids": [e.type_ids for e in encoded]}
        return session.run(None, {i.name: np.array(feed[i.name], dtype=np.int64) for i in session.get_inputs()})[0]


def embed(texts):
    """One unit-length row per text."""
    import numpy as np
    out = think("arctic-embed-xs", texts)[:, 0]
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def judge(question, texts):
    """How well each passage answers the question, read together. Slower than comparing vectors, and better."""
    return [float(s) for s in think("ms-marco-minilm-l6", [(question, t) for t in texts], 400)[:, 0]]


def passages(body):
    words = body.split()
    if len(words) <= PASSAGE * 1.4:
        return [" ".join(words)]
    step = PASSAGE - OVERLAP
    starts = list(range(0, len(words) - OVERLAP, step))
    if len(words) - starts[-1] < PASSAGE / 2:
        starts.pop()  # too short to stand alone, so the passage before it runs to the end
    return [" ".join(words[s:s + PASSAGE] if s != starts[-1] else words[s:]) for s in starts]


def labels(con, book_id, title):
    """Page -> book and chapter. The same word means different things in different chapters."""
    marks = rows(con, "select title, page from chapters where book_id=? and level<=1 order by page, n", book_id)

    def label(page):
        here = next((m["title"] for m in reversed(marks) if m["page"] <= page), "")
        return f"{title}. {here}" if here else title
    return label


def usable(con):
    """False until the first book is embedded; search then falls back to words alone."""
    return bool(con.execute("select 1 from books where vec is not null limit 1").fetchone())


def warm():
    """Load the model and the vectors before the first search needs them."""
    with connect() as con:
        if usable(con):
            nearest(con, question("warm up"), 1)
            judge("warm up", ["warm up"])


def run(report=print):
    """Embed books that have not been done yet. Safe to stop: finished books are kept."""
    import numpy as np
    with connect() as con:
        todo = rows(con, "select id, title, sha from books where vec is not ? order by id", MODEL)
        total = con.execute("select count(*) from pages p join books b on b.id=p.book_id where b.vec is not ? and p.kind in ('body','code')",
                            (MODEL,)).fetchone()[0]
    if not todo:
        return
    if sys.platform == "win32":  # stay out of the way of whatever else is open
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), 0x4000)
    elif hasattr(os, "nice"):
        os.nice(10)
    report(f"Reading {total} pages for meaning. This is the slow part, once per book")
    t0, done = time.time(), 0
    for b in todo:
        with connect() as con:
            label = labels(con, b["id"], b["title"])
            pages = rows(con, "select page, body from pages where book_id=? and kind in ('body','code') order by page", b["id"])
        items = [(p["page"], n, f"{label(p['page'])}\n{text}") for p in pages for n, text in enumerate(passages(p["body"]))]
        items.sort(key=lambda i: len(i[2]))  # similar lengths together waste less work
        made = []
        for i in range(0, len(items), 16):
            part = items[i:i + 16]
            for (page, n, _), v in zip(part, embed([t for *_, t in part])):
                made.append((b["id"], page, n, v.astype(np.float16).tobytes()))
        with connect() as con:
            if con.execute("select sha from books where id=?", (b["id"],)).fetchone()[0] != b["sha"]:
                continue  # the file changed meanwhile; next run picks it up
            con.execute("delete from vectors where book_id=?", (b["id"],))
            con.executemany("insert into vectors values(?,?,?,?)", made)
            con.execute("update books set vec=? where id=?", (MODEL, b["id"]))
        done += len(pages)
        left = (time.time() - t0) / max(done, 1) * (total - done) / 60
        report(f"{done}/{total} pages, about {left:.0f} min left: {b['title'][:60]}")
    report(f"Meaning index ready in {(time.time() - t0) / 60:.0f} min")


def index(con):
    """All vectors in memory (about 100 MB), reloaded when a book is added or removed."""
    import numpy as np
    stamp = con.execute("select count(*), group_concat(id || sha || vec) from books where vec is not null").fetchone()
    if _index.get("stamp") != tuple(stamp):
        found = con.execute("select v.book_id, v.page, v.part, v.v, p.shelf from vectors v join books p on p.id=v.book_id").fetchall()
        _index.update(stamp=tuple(stamp), row={(r[0], r[1]): r[2] for r in con.execute("select book_id, page, rowid from pages")}, key=[(r[0], r[1], r[2]) for r in found],
                      book=np.array([r[0] for r in found]), shelf=np.array([r[4] for r in found]),
                      m=np.frombuffer(b"".join(r[3] for r in found), dtype=np.float16).reshape(-1, 384).astype(np.float32))
    return _index


def nearest(con, vector, limit=60, book=None, shelf=None, skip=()):
    """[(book_id, page, part, similarity)], best passage of each page, closest first."""
    import numpy as np
    ix = index(con)
    if not ix["key"]:
        return []
    score = ix["m"] @ vector
    if book:
        score = np.where(ix["book"] == book, score, -1)
    if shelf:
        score = np.where(ix["shelf"] == shelf, score, -1)
    if skip:
        score = np.where(np.isin(ix["shelf"], list(skip)), -1, score)
    out, seen = [], set()
    top = np.argpartition(-score, min(limit * 4, len(score) - 1))[:limit * 4]
    for i in top[np.argsort(-score[top])]:
        b, page, part = ix["key"][i]
        if score[i] > 0 and (b, page) not in seen:
            seen.add((b, page))
            out.append((b, page, part, float(score[i])))
    return out[:limit]


def page_of(con, key):
    """One page by (book, number). The full-text table has no index on those, so its row number is looked up here."""
    return rows(con, """select p.book_id, p.page, p.kind, p.body, b.title, b.shelf from pages p
        join books b on b.id=p.book_id where p.rowid=?""", index(con)["row"][key])[0]


def question(text):
    return embed([ASK + re.sub(r'["\s]+', " ", text).strip()])[0]


def gist(text):
    """One vector for a long stretch of speech: the average of its passages."""
    import numpy as np
    parts = embed([p for p in passages(text)][:12])
    v = parts.mean(axis=0)
    return v / np.linalg.norm(v)


if __name__ == "__main__":
    run()
