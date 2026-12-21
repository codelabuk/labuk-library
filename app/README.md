# Labuk Library

Paste a YouTube link and get a study page that explains the talk using the books in `resources/`, with clickable page
citations, quizzes and notes. Everything runs on this computer at http://127.0.0.1:8321.

**Start:** double-click `start.cmd`. Close its window to stop.
**Added, moved or renamed PDFs?** Open Books and click "Add them". Running `index-books.cmd` does the same.

## Where things live
- `resources/<shelf>/*.pdf` are the books and papers. Each folder is a shelf. Study pages link to these paths, so if you
  move a book that a study cites, update the path in that study's Markdown file too.
- `resources/titles.json` (optional) gives books with awkward file names a better title.
- `resources/`, `notes/` and `data/` are private: git ignores them, so back them up yourself.
- `notes/studies/*.md` are the study pages and `notes/mine/*.md` are your own notes. Plain Markdown; edit them freely.
- Reader keys: arrows turn pages, B bookmarks, F hides the menus. Video keys: arrows skip 10 seconds, K plays or pauses.
- In Watch mode, drag the bar beside the video to resize it. Double-click the bar for the usual size. The browser remembers it.
- Repos: paste a public GitHub link. The code is read as text and never run. Parts of it, and matching book pages, go to Claude on
  your plan. Suggested titles are checked in OpenAlex or Open Library, and only openly free PDFs can be added (to `resources/Papers` or
  `resources/Free Books`). Results are kept in `data/library.db` and a copy of the code and recent commits in `data/repos/`.
- Commit reports (`commits.py`) use git for the exact change, so every risk quotes a line of it. A very large range is read in part, and the
  report lists what was left out. The Map shows only links made by those reports and the project analysis.
- History questions (`timeline.py`) cover the latest 300 commits. Claude picks up to six from the list, reads those changes, and must quote a
  line from each commit it names.
- Articles (`articles.py`) come from Hacker News search and from Claude's suggestions. Each page is opened before it can be chosen.
- The reading list (`links.py`) is filled from `vault-data.js` of Engineering Vault, from articles found for videos, repos and chapters, and
  from links you add. "Related" in the reader matches titles on this computer; only "Find articles on the web" uses Claude.
- Every book, video and repo is not started, in progress or finished (`status.py`). You set it; a book also joins Keep reading by itself
  after three pages stayed open for eight seconds. "Not now" keeps your place and notes, and holds back its questions.
- Questions (`quiz.py`) about books, articles and repos are in `data/library.db`; those about videos are in their study page. One that cannot
  quote its source is dropped.
- Progress (`progress.py`, `lake.py`) keeps seven Delta tables in `data/lake/` through labukDB.
- labukDB Lab (`lab.py`) runs your SQL on labukDB, DuckDB and SQLite, times all three on up to a million rows, and lists what labukDB gets wrong.
  labukDB and DuckDB read the same Parquet files. Its sample and benchmark tables are in `data/lab/`; delete that folder to have them made again.
  "Show how it runs" draws the steps of a query (`flow.py`, `Flow.jsx`). `app/lake-server/src/main/java/Watch.java` records them as a Java agent,
  so labukDB needs no change for it.
  Add queries to `CHECKS` or `BENCH`; take a line out of `KNOWN` once you have fixed it.
- `notes/archive/*.md` are the study pages you archived. Restore them from Videos, Archived.
  Deleted pages leave a copy in `data/deleted-studies/`, and rebuilt ones in `data/replaced-studies/`.
- `data/` holds the search index, covers and learning history. The index can be rebuilt; the quiz schedule, bookmarks and history cannot.
- Chapters come from each PDF's own outline. If it has none, `chapters.py` works one out from the contents page or headings.
- Bookmarks are in `data/library.db`, stored by file content, so moving or renaming a book keeps them.
- Search blends exact words (SQLite) with meaning (`semantic.py`). Two 23 MB models run on this computer (one finds
  candidates, one reads the best 24 against your question) and are downloaded once to `data/models/`. Put a phrase in "quotes" to search for those exact words only.
- `app/backend/library/search.py` has the `CONCEPTS` list. Add a line (name, subject, search words) to add a concept.

## Setting up on another machine
1. `cd app/backend`, `uv venv --python 3.13 .venv`, `uv pip install --python .venv/Scripts/python.exe -r requirements.txt`
2. `cd app/frontend`, `npm install`, `npm run build`
3. Run `index-books.cmd` (two minutes for text, then about half an hour for meaning; you can use the app meanwhile), then `start.cmd`
4. For labukDB in Progress and the Lab (optional, needs Java 17 and Maven):
   - In your labukDB checkout: `mvn install -DskipTests -pl labukdb-flight,labukdb-cli -am` puts labukDB in your local Maven cache
   - In `app/lake-server`: `mvn package` collects it and its dependencies (about 100 MB) into `target/`

   After changing labukDB, stop the app, run both again, then start it. The version used is `labukdb.version` in
   `app/lake-server/pom.xml`.

"Written by Claude" uses the Claude Code command line and your Claude plan. It sends the transcript and the matched
pages (about five per topic) to Claude. Quick drafts stay entirely local, apart from fetching the captions.

Keep any repository containing these PDFs private.
