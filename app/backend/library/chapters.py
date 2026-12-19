"""Chapter lists: the PDF's own outline, or one rebuilt from its contents page or headings."""
import ctypes
import os
import re
from collections import Counter
from concurrent.futures import ProcessPoolExecutor

from .config import RESOURCES
from .db import connect, rows


def tidy(text):
    text = re.sub(r"[\ufffe\u00ad\x00-\x1f]+", " ", text)
    return re.sub(r"\s+", " ", re.sub(r"(\s?[.·…]){3,}\s*\d*\s*$", "", text)).strip(" .\u2022")


def readable(title):
    return sum(c.isalpha() for c in title) >= max(3, len(title) * 0.4)


def words(text):
    return " ".join(re.findall(r"\w+", text.lower()))


def unique(items):
    seen, out = set(), []
    for level, title, page in items:
        if readable(title) and (words(title), page) not in seen:
            seen.add((words(title), page))
            out.append((level, title[:160], page))
    return out


def covers(items, pages):
    """A list that only starts late in the book has missed most of it."""
    return len(items) >= 3 and min(p for level, _, p in items if level == min(i[0] for i in items)) <= max(30, pages / 3)


def from_outline(pdf):
    items = []
    for mark in pdf.get_toc(max_depth=6):
        dest = mark.get_dest()
        index = dest.get_index() if dest else None
        items.append([mark.level, tidy(mark.get_title()), None if index is None else index + 1])
    for i in range(len(items) - 2, -1, -1):  # an entry without a page starts where the next one does
        items[i][2] = items[i][2] or items[i + 1][2]
    return [tuple(i) for i in items if i[1] and i[2] and 1 <= i[2] <= len(pdf)]


def page_links(pdf, index):
    import pypdfium2.raw as c
    page, pos, link, out = pdf[index], ctypes.c_int(0), c.FPDF_LINK(), []
    text = page.get_textpage()
    while c.FPDFLink_Enumerate(page, pos, link):
        dest = c.FPDFLink_GetDest(pdf, link)
        if not dest:
            action = c.FPDFLink_GetAction(link)
            if action and c.FPDFAction_GetType(action) == c.PDFACTION_GOTO:
                dest = c.FPDFAction_GetDest(pdf, action)
        rect = c.FS_RECTF()
        if not dest or not c.FPDFLink_GetAnnotRect(link, rect):
            continue
        target = c.FPDFDest_GetDestPageIndex(pdf, dest)
        if target >= 0:
            out.append((target + 1, text.get_text_bounded(rect.left, rect.bottom, rect.right, rect.top), rect.left))
    return out


def from_links(pdf):
    """Contents pages whose lines can be clicked."""
    found, started = [], False
    for i in range(min(40, len(pdf))):
        links = page_links(pdf, i)
        if len({target for target, _, _ in links}) < 4:
            if started:
                break
            continue
        started = started or i + 1
        for target, text, left in links:
            title = re.sub(r"\s+\d{1,4}$", "", tidy(text))
            if found and found[-1][0] == target and not readable(title) and title:
                continue
            title = re.sub(r"^[a-z] (?=[A-Z])", "", title)
            found.append((target, title, left, i + 1))
    edges = []
    for left in sorted({round(x[2]) for x in found if readable(x[1])}):
        if not edges or left - edges[-1] > 5:
            edges.append(left)
    nested = edges and edges[-1] - edges[0] < 130  # wider apart means columns, not indents

    def level(title, left, on):
        if nested:
            return min(3, sum(left > e + 5 for e in edges))
        return 0 if on == started else 1 if title[0].isdigit() else 2  # a short list first, then the full one
    items = sorted(unique((level(title, left, on), title, page) for page, title, left, on in found), key=lambda x: x[2])
    here = {}
    for _, title, page in items:
        here.setdefault(page, []).append(title)
    # Two lines caught by one link, or the tail of a wrapped title.
    return [x for x in items if not any(
        o != x[1] and (x[1][0].islower() or (x[1].endswith(o) and readable(x[1][:-len(o)]))) for o in here[x[2]])]


def from_contents(texts):
    """A printed contents page. Its numbers are turned into PDF pages by finding the titles themselves."""
    lines = []
    for text in texts[:40]:
        here = [m for l in text.splitlines() if (m := re.match(r"\s*(.*?[^\W\d].*?)[\s.·…]+(\d{1,4})\s*$", l))]
        if len(here) >= 6 and len(here) >= 0.4 * len([l for l in text.splitlines() if l.strip()]):
            lines += [(tidy(m[1]), int(m[2])) for m in here]
    lines = [(t, n) for t, n in lines if readable(t) and len(t) < 130 and n <= len(texts)]
    if len(lines) < 5:
        return []
    bodies = [words(t) for t in texts]
    keys = [words(re.sub(r"^(chapter\s+\d+|part\s+\w+|[\dIVX]+(\.\d+)*\.?)[\s:]+", "", t, flags=re.I)) for t, _ in lines]

    def score(shift):
        return sum(0 < n + shift <= len(bodies) and k in bodies[n + shift - 1] for k, (_, n) in zip(keys, lines))
    shift = max(range(-5, 61), key=score)
    if score(shift) < 0.5 * len(lines):
        return []
    starts = r"chapter\s+\d|\d+\s"
    out, last, inside = [], 0, False
    for title, n in lines:
        if n < last:
            continue  # a misread number, or a second list such as figures
        last = n
        number = re.match(r"(\d+(?:\.\d+)*)\s", title)
        inside = inside or bool(re.match(starts, title, re.I))
        if re.match(r"(chapter|part|appendix|[A-Z]|[IVX]+)\b(?!')|(bibliography|index|glossary|references)$", title, re.I if len(title.split()[0]) > 3 else 0):
            level = 0
        else:
            level = number[1].count(".") if number else int(inside)
        if 0 < n + shift <= len(texts):
            out.append((min(level, 3), title, n + shift))
    return unique(out)


def from_headings(pdf):
    """Lines set clearly larger than the body text."""
    import pypdfium2.raw as c
    sizes, seen = Counter(), []
    for i in range(len(pdf)):
        page = pdf[i]
        text, lines = page.get_textpage(), []
        for obj in page.get_objects(filter=[c.FPDF_PAGEOBJ_TEXT], max_depth=3):
            n = c.FPDFTextObj_GetText(obj, text, None, 0) // 2 - 1
            if n < 1:
                continue
            size, m = ctypes.c_float(), obj.get_matrix()
            c.FPDFTextObj_GetFontSize(obj, size)
            size = round(size.value * abs(m.d or m.b), 1)
            left, bottom, right, top = obj.get_bounds()
            sizes[size] += n
            if lines and lines[-1][0] == size and lines[-1][2] - size * 1.6 < top and abs(lines[-1][4] - top) < size * 4:
                _, l, b, r, t = lines[-1]
                lines[-1] = (size, min(l, left), min(b, bottom), max(r, right), max(t, top))
            else:
                lines.append((size, left, bottom, right, top))
        seen.append([(s, tidy(text.get_text_bounded(l - 1, b - 1, r + 1, t + 1))) for s, l, b, r, t in lines if size_ok(s, sizes)])
    if not sizes:
        return []
    body = sizes.most_common(1)[0][0]
    heads = [(size, title, i + 1) for i, page in enumerate(seen) for size, title in page
             if size >= body * 1.15 and 4 <= len(title) <= 110 and readable(title) and "@" not in title]
    repeats = Counter(words(h[1]) for h in heads)
    heads = [h for h in heads if repeats[words(h[1])] <= max(2, len(seen) * 0.08)]  # drop running headers
    common = Counter(h[0] for h in heads if h[2] > 1)
    top = sorted((s for s, n in common.items() if n >= 2), reverse=True)[:3]
    return unique((top.index(s), title, page) for s, title, page in heads if s in top)


def size_ok(size, sizes):
    return size > sizes.most_common(1)[0][0] * 1.05 or sum(sizes.values()) < 3000


def read(path, texts):
    import pypdfium2 as pdfium
    pdf = pdfium.PdfDocument(path)
    try:
        for source, find in (("outline", lambda: from_outline(pdf)), ("links", lambda: from_links(pdf)),
                             ("contents", lambda: from_contents(texts)), ("headings", lambda: from_headings(pdf))):
            items = find()
            if source == "outline" and len(items) >= 3 or covers(items, len(pdf)):
                return source, items
        return "none", []
    finally:
        pdf.close()


def set_aside_back_matter(con, book_id):
    """Pages of an index or bibliography name every subject and explain none, so searches should rank them low."""
    total = con.execute("select page_count from books where id=?", (book_id,)).fetchone()[0]
    marks = rows(con, "select title, page from chapters where book_id=? order by page", book_id)
    for i, m in enumerate(marks):
        if m["page"] > total * 0.7 and re.fullmatch(r"(subject |name )?index|bibliography|references", m["title"].strip(), re.I):
            end = next((n["page"] for n in marks[i + 1:] if n["page"] > m["page"]), total + 1)
            con.execute("update pages set kind='index' where book_id=? and page>=? and page<? and kind<>'index'", (book_id, m["page"], end))
            con.execute("delete from vectors where book_id=? and page>=? and page<?", (book_id, m["page"], end))


def run(report=print):
    """Fill in chapters for books that have not been looked at yet."""
    with connect() as con:
        todo = rows(con, "select id, path, title from books where toc is null")
        for b in todo:
            b["texts"] = [r[0] for r in con.execute("select body from pages where book_id=? order by page", (b["id"],))]
    if not todo:
        return
    with ProcessPoolExecutor(max(1, (os.cpu_count() or 2) - 1)) as pool, connect() as con:
        jobs = [(b, pool.submit(read, str(RESOURCES / b["path"]), b["texts"])) for b in todo]
        got = Counter()
        for b, job in jobs:
            source, items = job.result()
            got[source] += 1
            con.execute("delete from chapters where book_id=?", (b["id"],))
            con.executemany("insert into chapters(book_id,n,level,title,page) values(?,?,?,?,?)",
                            [(b["id"], n, *item) for n, item in enumerate(items)])
            con.execute("update books set toc=? where id=?", (source, b["id"]))
            set_aside_back_matter(con, b["id"])
    report("Chapters: " + ", ".join(f"{n} from {s}" if s != "none" else f"{n} without any" for s, n in got.most_common()))
