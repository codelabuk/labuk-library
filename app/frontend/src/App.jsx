import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, Bar, clock, Cover, Dot, go, hue, Manage, Note, num, Pick, plural, shelfName, Snippet, Status, useApi, useKept } from './lib'
import { PdfBook } from './Pdf'
import { Bookmarks, Contents, currentChapter, trail } from './Contents'
import Study, { useBuild } from './Study'
import { Repo, Repos } from './Repos'

const NAV = [['', 'Studies'], ['books', 'Books'], ['videos', 'Videos'], ['repos', 'Repos'], ['concepts', 'Concepts'], ['review', 'Review'], ['history', 'History']]

const route = () => location.hash.replace(/^#\/?/, '').split('/').map(p => { try { return decodeURIComponent(p) } catch { return p } })
const ytLink = (id, start) => `https://www.youtube.com/watch?v=${id}&t=${start}s`

export default function App() {
  const [at, setAt] = useState(route)
  const [view, a, b, c, d] = at
  const field = useRef()
  const [dark, setDark] = useState(() => localStorage.getItem('theme') === 'dark')
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; localStorage.setItem('theme', dark ? 'dark' : 'light') }, [dark])
  useEffect(() => {
    let last = route()
    const move = () => {
      const next = route()
      if (!(next[0] === 'book' && last[0] === 'book' && next[1] === last[1])) window.scrollTo(0, 0) // the reader moves itself
      last = next
      setAt(next)
    }
    const key = (e) => {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); field.current.focus() }
    }
    window.addEventListener('hashchange', move)
    window.addEventListener('keydown', key)
    return () => { window.removeEventListener('hashchange', move); window.removeEventListener('keydown', key) }
  }, [])
  // Pages with their own side panel use the full width and keep the menu on top.
  const full = view === 'study' || view === 'book' || (view === 'repos' && a && b)
  const on = { study: '', book: 'books', concept: 'concepts' }[view] ?? view
  const screen = () => {
    switch (view) {
      case '': return <Home />
      case 'study': return <Study key={a} slug={a} at={b} />
      case 'books': return <Books key={a} shelf={a} />
      case 'book': return <Reader key={a} id={+a} at={at} page={b ? +b : null} terms={c || ''} />
      case 'videos': return <Videos key={a} first={a} />
      case 'repos': return a && b ? <Repo key={a + b} id={`${a}/${b}`} first={c} item={d} /> : <Repos />
      case 'concepts': return <Concepts />
      case 'concept': return <Concept key={a} slug={a} />
      case 'review': return <Review key={a || 'due'} study={a} />
      case 'history': return <History />
      case 'search': return <Search key={a} q={a || ''} />
      default: return <main className="page"><h1>Nothing here</h1><p><a href="#/">Back to your studies</a></p></main>
    }
  }
  return <>
    <header className={full ? 'bar' : 'bar plain'}>
      <a className="brand" href="#/"><i />Labuk Library</a>
      <nav>{NAV.map(([k, label]) => <a key={k} href={`#/${k}`} aria-current={on === k ? 'page' : undefined}>{label}</a>)}</nav>
      <form role="search" onSubmit={e => { e.preventDefault(); const q = field.current.value.trim(); if (q) go(`/search/${encodeURIComponent(q)}`) }}>
        <input ref={field} id="search" aria-label="Search books, videos and notes" placeholder="Search everything  ( / )"
          key={view === 'search' ? a : 'q'} defaultValue={view === 'search' ? a : ''} />
      </form>
      <button className="theme" onClick={() => setDark(!dark)} aria-label={dark ? 'Switch to light' : 'Switch to dark'}>{dark ? 'Light' : 'Dark'}</button>
    </header>
    {full ? screen() : <div className="frame"><Side view={view} on={on} shelf={view === 'books' ? a : undefined} />{screen()}</div>}
  </>
}

function AddVideo() {
  const [url, setUrl] = useState(''), [writer, setWriter] = useState('claude'), [error, setError] = useState(''), [have, setHave] = useState(null)
  const { job, start, busy } = useBuild(j => j.state === 'done' && !j.warning && go(`/study/${j.slug}`))
  return <form className="add" onSubmit={e => {
    e.preventDefault()
    setError('')
    setHave(null)
    api('/videos', 'POST', { url }).then(v => v.study ? setHave(v) : start(v.id, writer), e => setError(e.message))
  }}>
    <label htmlFor="url">Add a video</label>
    <div><input id="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="Paste a YouTube link" required disabled={busy} />
      <button className="main" disabled={busy}>{busy ? 'Building…' : 'Build study page'}</button></div>
    <fieldset disabled={busy}><legend className="hide">How to write the page</legend>
      <label><input type="radio" name="w" checked={writer === 'claude'} onChange={() => setWriter('claude')} /> Written by Claude, a few minutes</label>
      <label><input type="radio" name="w" checked={writer === 'draft'} onChange={() => setWriter('draft')} /> Quick draft, matched pages only</label></fieldset>
    {have && <div className="have" role="status"><p>You already have a page for <b>{have.title}</b>.</p>
      <a className="button" href={`#/study/${have.study}`}>Open it</a>
      <button type="button" className="main" onClick={() => { setHave(null); start(have.id, writer, true) }}>Build it again</button></div>}
    {job && job.state !== 'done' && <p role="status" className={job.state === 'failed' ? 'bad' : ''}>{job.step}{busy && '…'}</p>}
    {job?.warning && <p className="bad">{job.warning} <a href={`#/study/${job.slug}`}>Open the draft</a></p>}
    {error && <p className="bad">{error}</p>}
  </form>
}

function Home() {
  const { data: d, error, reload } = useApi('/home')
  const { job, start, busy } = useBuild(reload)
  if (!d) return <main className="page"><Status error={error} /></main>
  const topics = d.studies.reduce((n, s) => n + s.sections, 0), read = d.studies.reduce((n, s) => n + s.read, 0)
  const began = (s) => Number(localStorage.getItem('at:' + s.video)) || 0
  const study = d.studies.find(began) || d.studies.find(s => s.read < s.sections), book = d.reading[0]
  return <main className="page home">
    <h1>{study || book ? 'Continue where you left off' : 'Every video you watch, explained by the books you own'}</h1>
    {!study && !book && <p className="lead">Paste a YouTube link. You get a study page that cites your {num(d.books)} books, with the page open beside it.</p>}
    {(study || book) && <div className="next">
      {study && <a className="card" style={hue(study.shelf)} href={`#/study/${study.slug}`}>
        <img src={`https://i.ytimg.com/vi/${encodeURIComponent(study.video)}/mqdefault.jpg`} alt="" />
        <div><small>{began(study) ? `Watching, at ${clock(began(study))}` : 'Start watching'}</small><b>{study.title}</b><Bar done={study.read} of={study.sections} /><small>{study.read} of {study.sections} topics understood</small></div></a>}
      {book && <a className="card" style={hue(book.shelf)} href={`#/book/${book.id}`}>
        <Cover id={book.id} title="" /><div><small>Reading</small><b>{book.title}</b><Bar done={book.last_page} of={book.page_count} /><small>Page {book.last_page} of {book.page_count}</small></div></a>}
      <a className="card due" href="#/review"><div><strong>{d.due}</strong><b>{d.due === 1 ? 'question' : 'questions'} to review</b>
        <small>{d.due ? 'A few minutes now saves rereading later.' : 'Nothing is due today.'}</small></div></a>
    </div>}
    <AddVideo />
    <h2>Your studies <span>{read} of {topics} topics understood{d.archived > 0 && <>, <a href="#/videos/archived">{d.archived} archived</a></>}</span></h2>
    {d.studies.length ? <div className="tiles studies">{d.studies.map(s => <div className="tile" key={s.slug} style={hue(s.shelf)}><a href={`#/study/${s.slug}`}>
      <img src={`https://i.ytimg.com/vi/${encodeURIComponent(s.video)}/mqdefault.jpg`} alt="" loading="lazy" />
      <small className="tag"><span><Dot of={s.shelf} />{shelfName(s.shelf)}</span>{s.writer === 'draft' && <em>Draft</em>}</small>
      <b>{s.title}</b>
      <p>{plural(s.citations, 'citation')} from {plural(s.books, 'book')}</p>
      <Bar done={s.read} of={s.sections} /><small>{s.read} / {s.sections} topics</small>
      {job?.video === s.video && job.state !== 'done' && <small role="status" className={busy ? '' : 'bad'}>{job.step}{busy && '…'}</small>}</a>
      <Manage video={s.video} title={s.title} page busy={busy} build={w => start(s.video, w, true)} done={reload} /></div>)}</div>
      : <p>No studies yet. Paste a link above, or pick one of your <a href="#/videos">saved videos</a>.</p>}
    {d.reading.length > 0 && <><h2>Keep reading</h2>
      <div className="shelf">{d.reading.map(b => <Book key={b.id} b={b} note={`Page ${b.last_page} of ${b.page_count}`} />)}</div></>}
    {d.bookmarks.length > 0 && <><h2>Latest bookmarks</h2><div className="marks-home">{d.bookmarks.map(m =>
      <a className="line" key={m.id + '-' + m.page} href={`#/book/${m.id}/${m.page}`}><b>{m.label || `Page ${m.page}`}</b><span>{m.title}, p. {m.page}</span></a>)}</div></>}
    <div className="narrow"><h2>Shelves <span>{d.shelves.length}</span></h2>
      <div className="tiles">{d.shelves.map(s => <a key={s.shelf} style={hue(s.shelf)} href={`#/books/${encodeURIComponent(s.shelf)}`}>
        <b><Dot of={s.shelf} />{shelfName(s.shelf)}</b><small><span>{plural(s.books, 'book')}</span><span>{s.opened} opened</span></small></a>)}</div></div>
  </main>
}

/** The menu on the left of the browsing pages: every page, then every shelf. */
function Side({ view, on, shelf }) {
  const { data: d, reload } = useApi('/home')
  useEffect(() => { reload() }, [view])
  const count = d ? { '': d.studies.length, books: d.books, videos: d.videos, review: d.due } : {}
  return <aside className="menu">
    <nav aria-label="Pages">{NAV.map(([k, label]) => <a key={k} href={`#/${k}`} aria-current={on === k && !shelf ? 'page' : undefined}>{label}
      {count[k] > 0 && <span className={k === 'review' ? 'due' : ''}>{num(count[k])}</span>}</a>)}</nav>
    {d?.shelves.length > 0 && <nav aria-label="Shelves"><p>Shelves</p>{d.shelves.map(s => <a key={s.shelf} href={`#/books/${encodeURIComponent(s.shelf)}`}
      aria-current={shelf === s.shelf ? 'page' : undefined}><Dot of={s.shelf} />{shelfName(s.shelf)}<span>{s.books}</span></a>)}</nav>}
  </aside>
}

const Book = ({ b, note }) => <a className="book" style={hue(b.shelf)} href={`#/book/${b.id}`}>
  <Cover id={b.id} title={b.title} />{b.last_page > 1 && <Bar done={b.last_page} of={b.page_count} />}<b>{b.title}</b><span>{note || plural(b.page_count, 'page')}</span></a>

function AddBooks({ done }) {
  const { data: s, error, reload } = useApi('/indexing')
  const [fail, setFail] = useState(''), was = useRef(false)
  useEffect(() => {
    if (!s) return
    if (was.current && !s.running) done()
    was.current = s.running
    if (s.running) { const t = setTimeout(reload, 2000); return () => clearTimeout(t) }
  }, [s])
  if (!s) return error ? <Status error={error} /> : null
  const start = () => api('/indexing', 'POST', {}).then(() => { setFail(''); reload() }, e => setFail(e.message))
  const todo = s.new || s.ready < s.total
  return <div className="adding" role="status">
    <div><b>{s.running ? 'Adding books' : s.new ? `${plural(s.new, 'new or moved PDF')} found` : 'Your library is up to date'}</b>
      <p>{s.running ? `${s.step}. You can keep reading.` : `Meaning search: ${s.ready} of ${s.total} books ready.`}{!s.running && s.step.startsWith('Stopped') && ` ${s.step}`}</p>
      {s.ready < s.total && <Bar done={s.ready} of={s.total} />}{fail && <p className="bad">{fail}</p>}</div>
    {!s.running && <button className={todo ? 'main' : ''} onClick={todo ? start : reload}>{s.new ? 'Add them' : todo ? 'Finish indexing' : 'Check for new books'}</button>}
  </div>
}

function Books({ shelf }) {
  const { data, error, reload } = useApi('/books')
  const [q, setQ] = useState(''), [only, setOnly] = useState('all')
  if (!data) return <main className="page"><Status error={error} /></main>
  const shelves = [...new Set(data.map(b => b.shelf))], mine = data.filter(b => !shelf || b.shelf === shelf)
  const shown = mine.filter(b => (only === 'all' || (only === 'opened') === !!b.opened)
    && (b.title + ' ' + b.shelf + ' ' + shelfName(b.shelf)).toLowerCase().includes(q.toLowerCase()))
  const opened = mine.filter(b => b.opened).length
  return <main>
    <header className="top" style={shelf && hue(shelf)}><div><h1>{shelf && <Dot of={shelf} />}{shelf ? shelfName(shelf) : 'Books'}</h1>
      <div className="part-way"><Bar thick done={opened} of={mine.length} /><span>{opened} / {mine.length} opened</span></div></div></header>
    <div className="page">
      {!shelf && <AddBooks done={reload} />}
      <div className="filters"><input id="filter" aria-label="Filter books" value={q} onChange={e => setQ(e.target.value)} placeholder="Filter by title or shelf" />
        <Pick label="Progress" value={only} set={setOnly} options={[['all', 'All'], ['opened', 'Opened'], ['new', 'Not opened']]} /></div>
      <nav className="chips narrow" aria-label="Shelves"><a href="#/books" aria-current={!shelf || undefined}>All</a>{shelves.map(s =>
        <a key={s} href={`#/books/${encodeURIComponent(s)}`} aria-current={s === shelf || undefined}>{shelfName(s)}</a>)}</nav>
      {[...new Set(shown.map(b => b.shelf))].map(s => { const here = shown.filter(b => b.shelf === s); return <section key={s}>
        <h2><b>{!shelf && <Dot of={s} />}{shelf ? 'On this shelf' : shelfName(s)}</b> <span>{here.length}</span></h2>
        <div className="shelf">{here.map(b => <Book key={b.id} b={b} note={b.opened ? `Page ${b.last_page} of ${b.page_count}` : ''} />)}</div></section> })}
      {!shown.length && <Status>No book matches these filters.</Status>}
    </div>
  </main>
}

const TONES = { white: ['White page', 'warm'], warm: ['Warm page', 'night'], night: ['Night page', 'white'] }

function Reader({ id, at, page: asked, terms }) {
  const { data: b, error, reload } = useApi(`/books/${id}`)
  const [tab, setTab] = useState('chapters'), [side, setSide] = useState(false), [problem, setProblem] = useState('')
  const [zoom, setZoom] = useKept('zoom', 1), [tone, setTone] = useKept('tone', 'white'), [focus, setFocus] = useState(false)
  const [to, setTo] = useState(null), [page, setPage] = useState(1)
  const [q, setQ] = useState(terms), [hits, setHits] = useState(null), [typed, setTyped] = useState('')
  const ready = !!b, count = b?.page_count
  const address = (p) => `#/book/${id}/${p}${q ? '/' + encodeURIComponent(q) : ''}`
  useEffect(() => { // a link, or the browser's Back button
    if (!ready) return
    const p = Math.max(1, Math.min(asked || b.last_page || 1, count))
    setPage(p); setTo({ page: p })
  }, [at, ready])
  const turn = (p) => { if (p >= 1 && p <= count) { setPage(p); setTo({ page: p }) } }
  const jump = (p) => { // leaves a step in the browser's history, so Back returns to where you were
    setSide(false) // on a phone the list covers the page, so close it
    if (location.hash === address(p)) turn(p)
    else go(address(p).slice(1))
  }
  const seen = useCallback((p) => setPage(p), [])
  useEffect(() => { // scrolling keeps the address right without filling the history
    if (!to) return
    const t = setTimeout(() => { if (location.hash.startsWith(`#/book/${id}`)) history.replaceState(null, '', address(page)) }, 250)
    return () => clearTimeout(t)
  }, [page, to])
  useEffect(() => {
    document.documentElement.toggleAttribute('data-focus', focus)
    return () => document.documentElement.removeAttribute('data-focus')
  }, [focus])
  const chapter = b ? currentChapter(b.chapters, page) : -1
  const marked = b?.bookmarks.some(m => m.page === page)
  const save = (p, label) => api(`/books/${id}/bookmarks/${p}`, 'PUT', { label }).then(() => { setProblem(''); reload() }, e => setProblem('Bookmark not saved: ' + e.message))
  const drop = (p) => api(`/books/${id}/bookmarks/${p}`, 'DELETE').then(() => { setProblem(''); reload() }, e => setProblem('Bookmark not removed: ' + e.message))
  const toggle = () => marked ? drop(page) : save(page, trail(b.chapters, chapter))
  const find = (text) => text.trim()
    ? api(`/search?book=${id}&q=${encodeURIComponent(text)}`).then(r => setHits(r.pages), () => setHits([])) : setHits(null)
  useEffect(() => { if (terms) find(terms) }, []) // the search that opened this book
  useEffect(() => setTyped(String(page)), [page])
  useEffect(() => {
    if (!to) return
    const t = setTimeout(() => api(`/books/${id}/page`, 'PUT', { page }).catch(() => {}), 900)
    return () => clearTimeout(t)
  }, [to, id, page])
  useEffect(() => {
    const key = (e) => {
      if (!b || e.altKey || e.ctrlKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return
      if (e.key === 'ArrowRight') turn(page + 1)
      if (e.key === 'ArrowLeft') turn(page - 1)
      if (e.key === 'b' && !e.repeat) toggle()
      if (e.key === 'f' && !e.repeat) setFocus(f => !f)
      if (e.key === 'Escape') setFocus(false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  if (!b || !to) return <main className="page"><Status error={error} /></main>
  const next = chapter < 0 ? null : b.chapters.slice(chapter + 1).find(c => c.page > page)
  const left = next ? next.page - page - 1 : -1
  return <div className={side ? 'reader open' : 'reader'}>
    <aside>
      <div className="about"><Cover id={id} title={b.title} /><div><h1>{b.title}</h1><p className="meta"><a href={`#/books/${encodeURIComponent(b.shelf)}`}>{shelfName(b.shelf)}</a>, {plural(b.page_count, 'page')}</p></div></div>
      <form onSubmit={e => { e.preventDefault(); find(q) }}>
        <input id="inbook" aria-label="Search in this book" value={q} placeholder="Search in this book"
          onChange={e => { setQ(e.target.value); if (!e.target.value) setHits(null) }} /></form>
      {hits && <div className="hits">{hits.map(h => <button key={h.page} className={h.page === page ? 'on' : ''} onClick={() => jump(h.page)}>
        <b>p. {h.page}</b> {h.by === 'meaning' && <em className="near">Similar meaning</em>} <Snippet text={h.snippet} /></button>)}{!hits.length && <Status>Nothing found in this book.</Status>}</div>}
      {!hits && <>
      <div className="tabs" role="tablist">{[['chapters', 'Chapters'], ['marks', `Bookmarks (${b.bookmarks.length})`], ['notes', 'Notes']].map(([k, label]) =>
        <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>)}</div>
      {problem && <p className="bad" role="alert">{problem}</p>}
      {tab === 'chapters' && <Contents list={b.chapters} source={b.toc} current={chapter} open={jump} />}
      {tab === 'marks' && <Bookmarks list={b.bookmarks} page={page} open={jump} save={save} drop={drop} />}
      {tab === 'notes' && <>{b.cited_in.map(s => <p key={s.slug} className="cited">Cited in <a href={`#/study/${s.slug}`}>{s.title}</a>, pages{' '}
        {s.pages.map((p, i) => <span key={p}>{i > 0 && ', '}<a href={`#/book/${id}/${p}`}>{p}</a></span>)}</p>)}
      <BookNote id={id} /></>}</>}
    </aside>
    <main>
      <div className="tools">
        <button className="side" aria-expanded={side} onClick={() => { setSide(!side); window.scrollTo(0, 0) }}>{side ? 'Close' : 'Contents'}</button>
        <button aria-label="Previous page" disabled={page <= 1} onClick={() => turn(page - 1)}>‹</button>
        <form onSubmit={e => { e.preventDefault(); const p = parseInt(typed); document.activeElement.blur(); p >= 1 && p <= count ? jump(p) : setTyped(String(page)) }}>
          <input id="pageno" aria-label="Page" inputMode="numeric" value={typed} onChange={e => setTyped(e.target.value)} /> of {b.page_count}</form>
        <button aria-label="Next page" disabled={page >= b.page_count} onClick={() => turn(page + 1)}>›</button>
        <button className="zoom" aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(z => +(z - 0.1).toFixed(2))}>−</button>
        <button className="zoom pct" title="Back to normal size" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
        <button className="zoom" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(z => +(z + 0.1).toFixed(2))}>+</button>
        <button className={marked ? 'flag on' : 'flag'} aria-pressed={marked} onClick={toggle} title="Bookmark this page (b)">
          <svg viewBox="0 0 12 16" width="12" height="16" aria-hidden="true"><path d="M1 1h10v14l-5-4-5 4z" /></svg><span>{marked ? 'Bookmarked' : 'Bookmark'}</span></button>
        <button className="tone" title="Change the page colour" onClick={() => setTone((TONES[tone] || TONES.white)[1])}>{(TONES[tone] || TONES.white)[0]}</button>
        <button className="focus" aria-pressed={focus} title="Hide the menus (f)" onClick={() => setFocus(!focus)}>{focus ? 'Show menus' : 'Focus'}</button>
        {chapter >= 0 && <p className="where">{trail(b.chapters, chapter)}{left >= 0 && (left ? `, ${plural(left, 'more page')} in this section` : ', last page of this section')}</p>}
      </div>
      <div className={'tone-' + tone}><PdfBook book={id} count={count} to={to} zoom={zoom} terms={hits ? q : ''} seen={seen} paused={side} /></div>
    </main>
  </div>
}

function BookNote({ id }) {
  const { data } = useApi(`/notes/book/${id}`)
  return data ? <Note kind="book" slug={String(id)} initial={data.text} placeholder="Notes on this book" /> : null
}

const Hit = ({ p, q }) => <a className="hit" href={`#/book/${p.book_id}/${p.page}/${encodeURIComponent(q)}`}>
  <Cover id={p.book_id} title="" /><div><b>{p.title}</b> <span>p. {p.page}</span>{p.by === 'meaning' && <em className="near">Similar meaning</em>}<p><Snippet text={p.snippet} /></p></div></a>

const VideoLine = ({ v }) => <a className="line" href={ytLink(v.video_id, v.start)} target="_blank" rel="noreferrer">
  <b>{v.title}, {clock(v.start)}</b><span><Snippet text={v.snippet} /></span></a>

function Search({ q }) {
  const [exact, setExact] = useState(false)
  const { data: r, error } = useApi(`/search?q=${encodeURIComponent(q)}${exact ? '&exact=true' : ''}`)
  return <main className="page"><h1>“{q}”</h1>
    <div className="filters"><Pick label="How to search" value={exact} set={setExact} options={[[false, 'Meaning and words'], [true, 'Exact words']]} /></div>
    {!r ? <Status error={error}>Searching your books…</Status> : <div className="results">
      <div><h2>Books</h2>{r.weak && <p className="weak">Your books don’t seem to cover this. These are the closest pages.</p>}{r.pages.map(p => <Hit key={p.book_id + '-' + p.page} p={p} q={q} />)}
        {!r.pages.length && <Status>No pages found. Try fewer or simpler words.</Status>}</div>
      <div>
        {r.studies.length > 0 && <><h2>Your studies</h2>{r.studies.map(s =>
          <a className="line" key={s.slug + s.index} href={`#/study/${s.slug}/${s.index}`}><b>{s.section}</b><span>{s.study}</span></a>)}</>}
        <h2>Videos</h2>{r.videos.map(v => <VideoLine key={v.video_id + v.start} v={v} />)}
        {!r.videos.length && <Status>No transcript mentions this yet. Build more videos to search them.</Status>}
      </div>
    </div>}
  </main>
}

function Videos({ first }) {
  const { data, error, reload } = useApi('/videos')
  const [q, setQ] = useState(''), [shelf, setShelf] = useState(''), [only, setOnly] = useState(first === 'archived' ? first : 'all')
  const [fail, setFail] = useState('')
  const { job, start, busy } = useBuild(reload)
  if (!data) return <main className="page"><Status error={error} /></main>
  const back = (v) => api(`/videos/${v.id}/state`, 'PUT', { state: null }).then(() => { setFail(''); reload() }, e => setFail(e.message))
  const live = data.filter(v => !v.hidden), shelves = [...new Set(data.map(v => v.shelf).filter(Boolean))]
  const shown = (only === 'archived' ? data.filter(v => v.hidden) : live).filter(v => (!shelf || v.shelf === shelf) && (only === 'all' || only === 'archived' || (only === 'done') === !!v.study)
    && (v.title + (v.channel || '')).toLowerCase().includes(q.toLowerCase()))
  const vault = live.filter(v => v.source === 'vault').length, done = live.filter(v => v.study).length
  return <main>
    <header className="top"><div><h1>Videos</h1>
      <p className="lead">{vault} came from Engineering Vault. A draft takes seconds; a page written by Claude takes a few minutes.</p>
      <div className="part-way"><Bar thick done={done} of={live.length} /><span>{done} / {live.length} have a study page</span></div></div></header>
    <div className="page">
    <div className="filters"><input id="vf" aria-label="Filter videos" value={q} onChange={e => setQ(e.target.value)} placeholder="Filter videos" />
      <Pick label="Progress" value={only} set={setOnly} options={[['all', 'All'], ['done', 'Has a page'], ['todo', 'Not started'], ['archived', `Archived (${data.length - live.length})`]]} /></div>
    <div className="chips" role="group" aria-label="Category">{[['', 'All'], ...shelves.map(s => [s, s])].map(([v, s]) =>
      <button key={v} aria-pressed={v === shelf} onClick={() => setShelf(v)}>{v && <Dot of={v} />}{s}</button>)}</div>
    <h2>{shelf || 'All videos'} <span>{shown.length}</span></h2>
    {fail && <p className="bad" role="alert">{fail}</p>}
    <ul className="videos">{shown.map(v => {
      const mine = job?.video === v.id, failed = mine ? job.state === 'failed' && job.step : v.error
      return <li key={v.id}>
        <a className="thumb" href={ytLink(v.id, 0)} target="_blank" rel="noreferrer" aria-label={`Watch ${v.title} on YouTube`}>
          <img src={`https://i.ytimg.com/vi/${v.id}/default.jpg`} alt="" loading="lazy" /></a>
        <div><b>{v.title}</b><span>{v.shelf && <Dot of={v.shelf} />}{[v.shelf, v.channel, v.duration && clock(v.duration)].filter(Boolean).join(', ')}</span>
          {mine && busy && <span role="status">{job.step}…</span>}
          {mine && job.warning && <span className="bad">{job.warning}</span>}
          {failed && <span className="bad">{failed}</span>}</div>
        {v.hidden ? <button onClick={() => back(v)}>Restore</button> : <>
        {v.study && <a className="button" href={`#/study/${v.study}`}>Open{v.writer === 'draft' && ' draft'}</a>}
        {!v.study && <button disabled={busy} onClick={() => start(v.id, 'draft')}>Draft</button>}
        {v.writer !== 'claude' && <button className="main" disabled={busy} onClick={() => start(v.id, 'claude')}>Write</button>}
        <Manage video={v.id} title={v.title} page={!!v.study} busy={busy} build={w => start(v.id, w, true)} done={reload} /></>}
      </li>
    })}</ul>
    {!shown.length && <Status>{only === 'archived' ? 'Nothing is archived.' : 'No videos match.'}</Status>}
    </div>
  </main>
}

function Concepts() {
  const { data, error } = useApi('/concepts')
  if (!data) return <main className="page"><Status error={error} /></main>
  const top = Math.max(...data.map(c => c.pages), 1)
  const studied = data.filter(c => c.studied).length
  return <main><header className="top"><div><h1>Concepts</h1>
    <p className="lead">Each one gathers the pages, talks and studies that cover it. Longer bars mean your books say more. Coloured ones are in your studies.</p>
    <div className="part-way"><Bar thick done={studied} of={data.length} /><span>{studied} / {data.length} in your studies</span></div></div></header>
    <div className="page groups">{[...new Set(data.map(c => c.group))].map(g => <section key={g} style={hue(g)}><h2><b><Dot of={g} />{g}</b></h2>
      {data.filter(c => c.group === g).map(c => <a key={c.slug} className={c.studied ? 'concept done' : 'concept'} href={`#/concept/${c.slug}`}>
        <b>{c.name}</b><span>{plural(c.pages, 'page')} in {plural(c.books, 'book')}</span>
        <i style={{ width: `${Math.max(1, Math.sqrt(c.pages / top) * 100)}%` }} /></a>)}</section>)}</div>
  </main>
}

function ConceptMap({ c }) {
  const n = c.related.length, max = c.related[0]?.score || 1
  const spots = c.related.map((r, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
    return { ...r, x: 320 + 205 * Math.cos(a), y: 170 + 122 * Math.sin(a) }
  })
  return <svg className="map" viewBox="0 0 640 340" role="img" aria-label={`Concepts related to ${c.name}`}>
    {spots.map(r => <line key={r.slug} x1="320" y1="170" x2={r.x} y2={r.y} strokeWidth={1 + 7 * r.score / max} />)}
    {spots.map(r => <a key={r.slug} href={`#/concept/${r.slug}`}><title>{`${r.shared} shared pages`}</title>
      <circle cx={r.x} cy={r.y} r="9" /><text x={r.x} y={r.y + (r.y < 170 ? -16 : 28)} textAnchor="middle">{r.name}</text></a>)}
    <circle className="me" cx="320" cy="170" r="17" /><text className="me" x="320" y="212" textAnchor="middle">{c.name}</text>
  </svg>
}

function Concept({ slug }) {
  const { data: c, error } = useApi(`/concepts/${slug}`)
  if (!c) return <main className="page"><Status error={error} /></main>
  return <main className="page"><p className="meta"><a href="#/concepts">Concepts</a>, {c.group}</p><h1>{c.name}</h1>
    <div className="results">
      <div><h2>Best pages in your books</h2>{c.pages.map(p => <Hit key={p.book_id + '-' + p.page} p={p} q={c.query.replaceAll('"', '')} />)}</div>
      <div>
        {c.related.length > 0 && <><h2>Discussed together</h2><ConceptMap c={c} /></>}
        {c.studies.length > 0 && <><h2>In your studies</h2>{c.studies.map(s =>
          <a className="line" key={s.slug + s.index} href={`#/study/${s.slug}/${s.index}`}><b>{s.section}</b><span>{s.study}, {clock(s.start)}</span></a>)}</>}
        {c.videos.length > 0 && <><h2>In video transcripts</h2>{c.videos.map(v => <VideoLine key={v.video_id + v.start} v={v} />)}</>}
        <Note kind="concept" slug={slug} initial={c.note} placeholder={`${c.name} in your own words`} />
      </div>
    </div>
  </main>
}

function Review({ study }) {
  const { data, error } = useApi(`/review${study ? `?study=${encodeURIComponent(study)}` : ''}`)
  const [i, setI] = useState(0), [pick, setPick] = useState(null), [result, setResult] = useState(null)
  const [score, setScore] = useState(0), [fail, setFail] = useState('')
  if (!data) return <main className="page"><Status error={error} /></main>
  const card = data.cards[i], total = data.cards.length
  const choose = (n) => {
    setPick(n); setFail('')
    api(`/review/${card.id}`, 'POST', { choice: n }).then(
      r => { setResult(r); if (r.right) setScore(s => s + 1) }, e => { setPick(null); setFail(e.message) })
  }
  if (!card) return <main className="quiz"><h1>{total ? `${score} of ${total} right` : 'Nothing to review today'}</h1>
    <p>{total ? 'Missed questions come back in ten minutes. The rest come back after a longer gap each time.'
      : data.total ? `Your next card is due ${new Date(data.next * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`
        : 'Questions appear here once a study page has a quiz.'}</p>
    <p><a className="button" href={study ? `#/study/${study}` : '#/'}>{study ? 'Back to the page' : 'Back to your studies'}</a></p></main>
  return <main className="quiz">
    <p className="meta">Question {i + 1} of {total}, from <a href={`#/study/${card.study}`}>{card.title}</a></p>
    <h1>{card.q}</h1>
    <div className="options">{card.options.map((o, n) => <button key={n} disabled={pick !== null} onClick={() => choose(n)}
      className={result ? (n === result.answer ? 'right' : n === pick ? 'wrong' : '') : ''}>{o}</button>)}</div>
    {fail && <p className="bad">{fail}</p>}
    {result && <div className="verdict" role="status"><p><b>{result.right ? 'Right.' : 'Not quite.'}</b> {result.why}</p>
      <p className="meta">{result.right ? `Back in ${plural(result.days, 'day')}.` : 'Back in ten minutes.'}</p>
      <button className="main" autoFocus onClick={() => { setI(i + 1); setPick(null); setResult(null) }}>{i + 1 < total ? 'Next question' : 'See the result'}</button></div>}
  </main>
}

const KINDS = { section_read: 'Topics understood', quiz_answer: 'Quiz answers', book_read: 'Books opened', study_built: 'Study pages built' }
const dayKey = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-')

function History() {
  const { data: h, error } = useApi('/history')
  const days = useMemo(() => {
    if (!h) return []
    const by = Object.fromEntries(h.days.map(d => [d.day, d.events]))
    return Array.from({ length: 28 }, (_, i) => {
      const d = new Date()
      d.setDate(d.getDate() - 27 + i)
      return { key: dayKey(d), n: by[dayKey(d)] || 0 }
    })
  }, [h])
  if (!h) return <main className="page"><h1>History</h1><Status error={error}>Starting labukDB and reading your history. The first time takes a few seconds…</Status></main>
  const max = Math.max(...days.map(d => d.n), 1)
  return <main className="page"><h1>History</h1>
    <p className="meta">Stored as a Delta table, written and queried by your own labukDB. {h.written ? `${plural(h.written, 'new event')} just written. ` : ''}Read in {h.ms} ms.</p>
    {!h.kinds.length && <p>Nothing recorded yet. Open a book or answer a quiz question and it will show up here.</p>}
    <dl className="kinds">{h.kinds.map(k => <div key={k.kind}><dt>{KINDS[k.kind] || k.kind}</dt><dd>{num(k.events)}</dd>
      {k.kind === 'quiz_answer' && <small>{Math.round(k.average * 100)}% right</small>}</div>)}</dl>
    <h2>Last 28 days</h2>
    <div className="days" role="img" aria-label={`Activity per day, most in one day ${max}`}>{days.map(d =>
      <div key={d.key} title={`${d.key}: ${plural(d.n, 'event')}`}><i style={{ height: `${d.n / max * 100}%` }} /></div>)}</div>
    <p className="ends"><span>{days[0].key}</span><span>Today</span></p>
    <div className="results">
      <div><h2>Recent</h2>{h.recent.map(r => <p className="line" key={r.event_id}><b>{r.title || r.ref}</b>
        <span>{KINDS[r.kind] || r.kind}{r.kind === 'quiz_answer' && (r.value ? ', right' : ', missed')}, {new Date(Number(r.ts)).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span></p>)}</div>
      <div><h2>The table's own log</h2><p className="meta">The mechanism the Delta Lake study explains, on your data.</p>
        <ol className="log">{h.versions.map(v => <li key={v.version}><b>{String(v.version).padStart(5, '0')}.json</b> {v.operation}
          {v.added > 0 && <i className="ad"> + {plural(v.added, 'file')}</i>}</li>)}</ol><p className="path">{h.table}</p></div>
    </div>
  </main>
}
