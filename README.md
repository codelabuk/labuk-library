# Labuk Library

Turn the talks you watch and the code you read into study pages, explained by the technical books you already own.

Labuk Library is a web app that runs on your own computer. You bring a folder of PDFs. It finds the pages that explain
what you are watching or reading, and opens them beside it.

> The books, papers and notes I use with it are private and are not in this repository.

## What it does

**Learn from a video.** Paste a YouTube link. The app reads the captions, splits the talk into topics and finds the best
pages in your books for each one. You get a study page with explanations, page citations and a quiz. While the video
plays, the explanation, book page and transcript follow along. Drag the bar between them to give the video or the book page more
room. It also finds articles worth reading next.

**Learn from code.** Paste a public GitHub link. The app works out which engineering ideas the project depends on and shows:
- the pages you already own that explain them
- papers and books worth adding, each confirmed in a public catalogue, with one-click download when a free copy is offered openly
- a code review where every finding points to a real line, with book pages that explain the idea when your library has them
- a report on any commit, or several in a row: what changed and why, risks tied to lines of that change, tests that are missing, and
  questions to practise explaining it
- answers to questions such as "when was predicate pushdown introduced?", with a line of code from each commit as evidence
- a map linking commits, files and ideas to the pages, papers, articles and talks that explain them

**Search by meaning.** Ask "how to avoid processing the same message twice" and find pages about idempotence, even when
they use different words.

**Read with context.** A scrolling PDF reader with chapters, bookmarks, notes and night pages. Beside each chapter it shows the articles,
talks and study topics you already have on the same subject, and can look for more on request. All articles live in one reading list.

**Remember it.** Ask for a quiz on a video, book chapter, paper, article, commit or whole repository. Every question carries a quote from
its source. Choose an answer, or write your own and have Claude mark it. Questions come back at growing intervals.

**See where you stand.** Progress shows weak concepts, coverage of 125 concepts in 16 subjects, pages read per week and what to study next.
Mark anything finished, or "Not now" to set it aside without losing your place.

## labukDB inside

[labukDB](https://github.com/codelabuk/labukDB) is my own Delta Lake and Iceberg engine, written from scratch in Java. This app keeps its
learning history in seven Delta tables through labukDB, and asks labukDB and SQLite the same questions on every visit to Progress. When
the answers differ, the issue is written down, so daily use keeps testing the engine.

Deeper testing, with DuckDB comparisons, benchmarks, 83 SQL checks and a graph of how each query runs, lives in a separate project,
labukDB Lab. It reads this app's tables read-only.

## How it works

```mermaid
flowchart LR
  V[YouTube captions] --> T[Topics]
  G[GitHub code and commits] --> T
  P[Your PDFs] --> I[Word index and meaning index]
  T --> S[Search]
  I --> S
  S --> C[Claude writes or reviews]
  C --> K[Checks on citations and quotes]
  K --> U[Study page or code review]
```

| Part | Built with |
|---|---|
| Web app | React, Vite, PDF.js |
| Server | Python, FastAPI |
| Word search | SQLite FTS5 with BM25 ranking |
| Meaning search | Two small models running locally on the CPU with ONNX Runtime |
| Writing and reviews | Claude, through the Claude Code command line |
| Learning data | Seven Delta tables kept by [labukDB](https://github.com/codelabuk/labukDB): append, MERGE, compaction, vacuum, time travel and SQL |

### Design choices

- **Search in three steps.** Word search and meaning search each suggest pages, their rankings are merged, and a second
  model reads the best 24 against the question. On 30 everyday-language questions, on-topic results in the top 10 rose from
  122 to 151 out of 300, compared with word search alone.
- **No vector database.** About 57,000 passages fit in memory, where comparing against all of them takes milliseconds.
- **The model's output is checked.** Citations can only point to pages that were supplied. A review finding is dropped if the
  line it quotes is not in the file. A suggested title is dropped if no catalogue knows it.
  Articles are opened first, and Claude chooses only from pages whose text was really there.
- **Two engines answer the same SQL.** Progress asks labukDB and SQLite the same questions and compares. If they differ, the page shows
  SQLite's answer and records an issue, so daily use also tests labukDB.
- **Outside text is treated as data.** Claude gets no tools when it reads transcripts or repositories, and repository code is
  never installed or run.

## Running it

It runs on Windows, macOS and Linux, though only Windows is tested so far. You need Python 3.13 with [uv](https://docs.astral.sh/uv/), Node.js and Git. Claude Code is needed for written
pages and everything under Repos. Java 17 and Maven are needed only for labukDB, in Progress.

1. Put your PDFs in `resources/<shelf name>/`.
2. Follow the setup steps in [app/README.md](app/README.md).
3. Run `python app/start.py`. It opens http://127.0.0.1:8321 when it is ready.

Reading, notes, quizzes and quick drafts work without Claude.

## What leaves your computer

| When | What is sent | To |
|---|---|---|
| Building a page, playing a video or showing its thumbnail | The video address | YouTube |
| A page written by Claude, or finding articles for it | The transcript, the study page and matching book pages | Claude |
| Writing a quiz, or finding articles for a chapter | The chapter, article, code or report it is about, with its title | Claude |
| Checking an answer you wrote | The question, its source quote and your answer | Claude |
| Linking questions to concepts | The questions and their right answers | Claude |
| Analysing or reviewing a repository | Parts of the code, commit messages, matching book pages and, when analysing or studying commits, the titles of your books | Claude |
| Checking suggestions | Suggested titles and authors | OpenAlex, Open Library |
| Finding articles | Names of ideas, such as "hash join" | Hacker News search |
| Checking articles | A normal page request, without anything about you or your library | The sites that host them |

Books, notes and history are otherwise kept on your computer. `resources/`, `notes/` and `data/` are ignored by git.

## Limits

- Videos need English captions, and repositories must be public.
- Scanned PDFs without a text layer cannot be searched.
- Answers are only as good as your shelves. If your books do not cover a topic, the app says so.
- Pages count as read after eight seconds on screen, so Progress is an estimate.
- Code reviews cover up to eight important files. Treat the findings as leads to check.


## Licence

The code is Apache 2.0, see [LICENSE](LICENSE). It covers this repository only, not the books, papers or notes you use with it.
