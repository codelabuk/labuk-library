"""Study pages are plain Markdown in notes/studies, readable without the app."""
import re

from .config import MY_NOTES, STUDIES
from .search import slugify

CITE = re.compile(r"^\[\^(\d+)\]:[ \t]*\[(.+?), PDF p\. (\d+)\]\((.+?)#page=\d+>?\)[ \t]*(?:[-—:][ \t]*(.*))?$", re.M)
HEAD = re.compile(r"^## \[(?:(\d+):)?(\d+):(\d\d)\] (.+)$", re.M)
ARCHIVE = STUDIES.parent / "archive"  # beside studies, so the links to the books keep working
_cache = {}


def clock(s):
    s = int(s)
    return f"{s // 3600}:{s % 3600 // 60:02}:{s % 60:02}" if s >= 3600 else f"{s // 60:02}:{s % 60:02}"


def parse(slug, text):
    text = text.replace("\r\n", "\n")
    meta, body = {}, text
    if text.startswith("---\n"):
        head, body = text[4:].split("\n---\n", 1)
        meta = {k.strip(): v.strip() for k, v in (l.split(":", 1) for l in head.splitlines() if ":" in l)}
    cites = [{"n": int(n), "title": t, "page": int(p), "path": re.sub(r"%20", " ", path.strip("<>")).removeprefix("../../resources/"),
              "why": why or ""} for n, t, p, path, why in CITE.findall(body)]
    body = CITE.sub("", body)
    quiz = []
    if "\n## Quiz" in body:
        body, qtext = body.split("\n## Quiz", 1)
        for block in re.split(r"^### ", qtext, flags=re.M)[1:]:
            lines = block.strip().splitlines()
            opts = [(m[1].lower() == "x", m[2].strip()) for l in lines if (m := re.match(r"- \[([ xX])\] (.+)", l))]
            why = " ".join(l[1:].strip() for l in lines if l.startswith(">"))
            if len(opts) > 1 and any(o[0] for o in opts):
                quiz.append({"q": lines[0].strip(), "options": [o[1] for o in opts],
                             "answer": [o[0] for o in opts].index(True), "why": why})
    marks = list(HEAD.finditer(body))
    summary = re.sub(r"^# .+\n", "", body[:marks[0].start()] if marks else body, flags=re.M).strip()
    sections = []
    for i, m in enumerate(marks):
        part = body[m.end():marks[i + 1].start() if i + 1 < len(marks) else len(body)]
        tags = re.search(r"<!--\s*concepts:\s*(.*?)\s*-->", part)
        sections.append({
            "title": m[4].strip(), "start": int(m[1] or 0) * 3600 + int(m[2]) * 60 + int(m[3]),
            "concepts": [slugify(c) for c in tags[1].split(",") if c.strip()] if tags else [],
            "body": re.sub(r"<!--.*?-->", "", part, flags=re.S).strip()})
    return {"slug": slug, "title": meta.get("title", slug), "video": meta.get("video", ""),
            "channel": meta.get("channel", ""), "shelf": meta.get("shelf", ""), "writer": meta.get("writer", "draft"),
            "summary": summary, "sections": sections, "citations": cites, "quiz": quiz}


def load(slug):
    path = STUDIES / f"{slug}.md"
    if not re.fullmatch(r"[a-z0-9-]+", slug) or not path.exists():
        return None
    stamp = path.stat().st_mtime_ns
    if _cache.get(slug, (0,))[0] != stamp:
        _cache[slug] = (stamp, parse(slug, path.read_text("utf8")))
    return _cache[slug][1]


def all_studies():
    files = sorted(STUDIES.glob("*.md"), key=lambda p: -p.stat().st_mtime)
    return [s for p in files if (s := load(p.stem))]


def path_of(vid, folder=STUDIES):
    """The page about a video in one folder, if there is one."""
    return next((p for p in folder.glob("*.md") if parse(p.stem, p.read_text("utf8"))["video"] == vid), None)


def understood(con, s):
    """Topics ticked off on a page. Matched by title too, so a rebuilt page does not inherit ticks for other topics."""
    ticks = {(int(r[0]), r[1]) for r in con.execute("select value, title from events where kind='section_read' and ref=?", (s["slug"],))}
    titles = [x["title"] for x in s["sections"]]
    names = {t for _, t in ticks}
    return [i for i, t in enumerate(titles) if (i, t) in ticks or (t in names and titles.count(t) == 1)]


def my_note(kind, slug, text=None):
    if kind not in ("study", "concept", "book") or not re.fullmatch(r"[a-z0-9-]+", slug):
        return ""
    path = MY_NOTES / f"{kind}-{slug}.md"
    if text is None:
        return path.read_text("utf8") if path.exists() else ""
    if text.strip():
        path.write_text(text, "utf8", newline="\n")
    else:
        path.unlink(missing_ok=True)
    return text
