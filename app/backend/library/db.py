import re
import sqlite3
import time
from contextlib import contextmanager

from .config import DB

SCHEMA = """
create table if not exists books(
  id integer primary key, path text unique, title text, shelf text, page_count int,
  words int, size int, mtime real, sha text, last_page int default 1, opened real);
create virtual table if not exists pages using fts5(
  body, book_id unindexed, page unindexed, kind unindexed, tokenize='porter unicode61');
create table if not exists chapters(book_id int, n int, level int, title text, page int, primary key(book_id, n));
-- Kept by file content, so they survive a book being moved, or removed and added again.
create table if not exists bookmarks(sha text, page int, label text, added real, primary key(sha, page));
-- The same file on a second shelf, remembered so it is not read again or reported as new.
create table if not exists copies(path text primary key, size int, mtime real);
create table if not exists vectors(book_id int, page int, part int, v blob, primary key(book_id, page, part)) without rowid;
create table if not exists videos(
  id text primary key, title text, channel text, duration int, shelf text,
  source text, status text default 'new', error text, added real);
create virtual table if not exists transcript using fts5(
  body, video_id unindexed, start unindexed, tokenize='porter unicode61');
create table if not exists cards(
  id text primary key, study text, idx int, due real, days real default 0,
  ease real default 2.3, reps int default 0, lapses int default 0);
create table if not exists events(
  id integer primary key, ts real, kind text, ref text, title text, value real,
  synced int default 0);
create table if not exists repos(id text primary key collate nocase, data text, added real);
create table if not exists reports(repo text, id text, data text, at real, primary key(repo, id));
create table if not exists questions(repo text, id text, data text, at real, primary key(repo, id));
create table if not exists articles(video_id text primary key, data text, added real);
-- Articles to read. `source` says where a link came from: vault, video, repo, book or mine. `ref` names that place.
create table if not exists links(url text primary key, title text, site text, subject text, topic text, why text,
  source text, ref text, added real, state text, state_at real);
-- Questions made from a book chapter, an article or a repository. The ones about videos stay in their study pages.
create table if not exists quiz(id text primary key, kind text, ref text, title text, data text, at real);
-- Where the person is with a book (by sha), a video or a repository: none (set aside), reading or done.
create table if not exists states(kind text, ref text, state text, at real, primary key(kind, ref)) without rowid;
create table if not exists card_concepts(id text primary key, slug text);
create table if not exists reading(sha text, page int, day text, at real, primary key(sha, page, day)) without rowid;
create table if not exists page_concepts(slug text, book_id int, page int, primary key(slug, book_id, page)) without rowid;
-- Vectors of short texts, so each is worked out once.
create table if not exists gists(text text primary key, v blob);
-- What labukDB has been sent, and where its answers differed from SQLite's.
create table if not exists lake_rows(tbl text, key text, hash text, primary key(tbl, key)) without rowid;
create table if not exists engine_issues(id text primary key, name text, sql text, what text, labukdb text, sqlite text, first real, last real, times int);
create table if not exists lab_runs(id integer primary key, at real, size text, build real, results text);
create virtual table if not exists vocab using fts5vocab(pages, 'row');
"""


@contextmanager
def connect():
    con = sqlite3.connect(DB, timeout=30)
    con.row_factory = sqlite3.Row
    try:
        with con:
            yield con
    finally:
        con.close()


def init():
    with connect() as con:
        con.execute("pragma journal_mode=wal")
        first = not con.execute("select 1 from sqlite_master where name='states'").fetchone()
        con.executescript(SCHEMA)
        if "toc" not in {r["name"] for r in con.execute("pragma table_info(books)")}:
            con.execute("alter table books add column toc text")  # where the chapter list came from
        if "vec" not in {r["name"] for r in con.execute("pragma table_info(books)")}:
            con.execute("alter table books add column vec text")  # the model that embedded it
        if "hidden" not in {r["name"] for r in con.execute("pragma table_info(videos)")}:
            con.execute("alter table videos add column hidden text")  # null, 'archived' or 'deleted'
        if first:  # until now, opening a book was enough to call it read
            con.execute("insert or ignore into states select 'book', sha, 'reading', opened from books where opened is not null and last_page>1")
            con.execute("delete from reading where at in (select ts from events where kind='book_read')")


def rows(con, sql, *args):
    return [dict(r) for r in con.execute(sql, args)]


def log_event(con, kind, ref, title="", value=1.0):
    con.execute("insert into events(ts,kind,ref,title,value) values(?,?,?,?,?)",
                (time.time(), kind, str(ref), title, value))


def fts_query(text, joiner=" "):
    """Turn free text into a safe FTS5 query; "quoted phrases" stay phrases."""
    parts = []
    for phrase, word in re.findall(r'"([^"]+)"|([\w]+)', text):
        clean = " ".join(re.findall(r"\w+", phrase or word))
        if clean:
            parts.append(f'"{clean}"')
    return joiner.join(parts[:24])
