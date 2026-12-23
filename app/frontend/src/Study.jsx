import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, Bar, clock, go, html, Manage, Note, Pick, plural, Standing, Status, useApi, useKept } from './lib'
import { ArticleList } from './Commits'
import PdfPage from './Pdf'
import DeltaLab from './Lab'

const YT = 'https://www.youtube-nocookie.com'

function Player({ id, title, api: handle, onInfo }) {
  const frame = useRef()
  // Carry on from where this video was left.
  const [start] = useState(() => Math.max(0, Number(localStorage.getItem('at:' + id)) || 0))
  useEffect(() => {
    const send = (msg) => frame.current?.contentWindow?.postMessage(JSON.stringify(msg), YT)
    let ready = false
    const waiting = []
    // YouTube ignores messages until its player is up, so keep knocking and hold early clicks.
    const knock = setInterval(() => send({ event: 'listening', id: 1, channel: 'widget' }), 500)
    handle.current = (func, ...args) => ready ? send({ event: 'command', func, args }) : waiting.push([func, args])
    const hear = (e) => {
      if (e.origin !== YT || e.source !== frame.current?.contentWindow) return
      if (!ready) {
        ready = true
        clearInterval(knock)
        waiting.splice(0).forEach(([func, args]) => send({ event: 'command', func, args }))
      }
      try { const info = JSON.parse(e.data)?.info; if (info && typeof info === 'object') onInfo(info) } catch { /* not ours */ }
    }
    window.addEventListener('message', hear)
    return () => { clearInterval(knock); window.removeEventListener('message', hear) }
  }, [handle, onInfo])
  return <iframe ref={frame} className="player" title={title} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen
    referrerPolicy="strict-origin-when-cross-origin" src={`${YT}/embed/${id}?enablejsapi=1&rel=0&start=${start}&origin=${encodeURIComponent(location.origin)}`} />
}

function Body({ text }) {
  return text.split(/```lab\n[\s\S]*?```/).map((part, i) => <div key={i}>
    {i > 0 && <DeltaLab />}<div className="prose" dangerouslySetInnerHTML={html(part, true)} /></div>)
}

/** The bar between the video and the panel. Drag it, use the arrow keys, or double-click for the usual size. */
const SPLIT = 62, LEAST = 40, MOST = 82
function Divider({ value, set }) {
  const fit = (x) => set(Math.round(Math.min(MOST, Math.max(LEAST, x)) * 10) / 10)
  const drag = (e) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const box = e.currentTarget.parentElement.getBoundingClientRect()
    fit((e.clientX - box.left) / box.width * 100)
  }
  const key = (e) => {
    const to = { ArrowLeft: value - 3, ArrowRight: value + 3, Home: LEAST, End: MOST }[e.key]
    if (to != null) { e.preventDefault(); e.stopPropagation(); fit(to) }
  }
  return <div className="divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Size of the video" aria-valuenow={Math.round(value)} aria-valuemin={LEAST} aria-valuemax={MOST}
    title="Drag to resize the video. Double-click for the usual size." onPointerDown={e => { e.preventDefault(); e.currentTarget.focus({ focusVisible: false }); e.currentTarget.setPointerCapture(e.pointerId) }}
    onPointerMove={drag} onDoubleClick={() => set(SPLIT)} onKeyDown={key} />
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2]

export default function Study({ slug, at }) {
  const { data: s, error, reload } = useApi(`/studies/${slug}`)
  const [view, setView] = useKept('study-view', 'watch'), [linked, setLinked] = useState(at != null)
  const mode = linked ? 'read' : view // a link to one topic opens the written page at that topic
  const [cite, setCite] = useState(null), [turn, setTurn] = useState(0), [tab, setTab] = useState('now')
  const [now, setNow] = useState(-1), [playing, setPlaying] = useState(false), [rate, setRate] = useKept('speed', 1)
  const [split, setSplit] = useKept('watch-split', SPLIT)
  const [read, setRead] = useState([]), [away, setAway] = useState(false), [shut, setShut] = useState(false)
  const [tone, setTone] = useKept('read-tone', ''), [size, setSize] = useKept('read-size', 18), [focus, setFocus] = useState(false)
  const yt = useRef(), stage = useRef(), side = useRef(), touched = useRef(0), note = useRef(null)
  const { job, start, busy } = useBuild(j => { if (j.state === 'done') { reload(); more.reload() } })
  const video = s?.video, more = useApi(video && `/videos/${video}/articles`), find = useJob(more.reload)
  const length = s?.duration || 0
  useEffect(() => { // articles are looked for after the page is written, so ask again until they are there
    if (!more.data?.looking) return
    const t = setTimeout(more.reload, 3000)
    return () => clearTimeout(t)
  }, [more.data])
  const onInfo = useCallback((i) => {
    if (typeof i.currentTime === 'number') setNow(Math.floor(i.currentTime))
    if (typeof i.playerState === 'number') setPlaying(i.playerState === 1 || i.playerState === 3) // 3 is loading, on its way to playing
  }, [])
  useEffect(() => { if (s) { setRead(s.read); setCite(s.citations[0] || null); setTurn(0) } }, [s])
  useEffect(() => { if (s && at != null) document.getElementById(`s${at}`)?.scrollIntoView() }, [s, at])
  useEffect(() => { if (video && playing && now > 0 && now % 5 === 0) localStorage.setItem('at:' + video, length && now > length - 30 ? 0 : now) }, [video, length, playing, now])
  useEffect(() => { if (playing) { setShut(false); yt.current?.('setPlaybackRate', rate) } }, [playing, rate])
  useEffect(() => { // the written page keeps a small player in the corner once the big one is out of sight
    if (!stage.current) return
    const io = new IntersectionObserver(([e]) => setAway(!e.isIntersecting), { rootMargin: '-64px 0px 0px' })
    io.observe(stage.current)
    return () => io.disconnect()
  }, [video])
  const body = useMemo(() => s?.sections.map(x => <Body key={x.start} text={x.body} />), [s])
  const reading = mode === 'read', [spot, setSpot] = useState(0)
  useEffect(() => { // which topic is being read, kept so the page reopens there
    if (!reading || !s) return
    const see = () => {
      const i = Math.max(0, s.sections.findLastIndex((_, i) => document.getElementById(`s${i}`)?.getBoundingClientRect().top < window.innerHeight / 3))
      setSpot(i); localStorage.setItem('read-at:' + slug, i)
    }
    const i = at == null ? Number(localStorage.getItem('read-at:' + slug)) || 0 : 0
    if (i > 0) document.getElementById(`s${i}`)?.scrollIntoView()
    const t = setTimeout(() => window.addEventListener('scroll', see, { passive: true }), 300)
    setSpot(i)
    return () => { clearTimeout(t); window.removeEventListener('scroll', see) }
  }, [s?.slug, reading])
  useEffect(() => {
    document.documentElement.toggleAttribute('data-focus', focus && reading)
    return () => document.documentElement.removeAttribute('data-focus')
  }, [focus, reading])
  const current = s ? s.sections.findLastIndex(x => now >= x.start) : -1
  const seek = (t) => { yt.current?.('seekTo', Math.max(0, t), true); yt.current?.('playVideo'); setNow(Math.max(0, t)) }
  const play = () => yt.current?.(playing ? 'pauseVideo' : 'playVideo')
  useEffect(() => { // while watching, the book page follows the talk
    const n = mode === 'watch' && current >= 0 && s.sections[current].body.match(/\[\^(\d+)\]/)
    const c = n && s.citations.find(c => c.n === +n[1])
    if (c) { setCite(c); setTurn(0) }
  }, [s, mode, current])
  const said = s ? s.transcript.findLastIndex(t => now >= t.start) : -1
  useEffect(() => { // so does the transcript, unless it is being scrolled by hand
    const panel = side.current, row = tab === 'talk' && panel?.querySelector('.talk .on')
    if (!row || Date.now() - touched.current < 6000 || getComputedStyle(panel).position !== 'sticky') return
    panel.scrollTo({ top: panel.scrollTop + row.getBoundingClientRect().top - panel.getBoundingClientRect().top - panel.clientHeight / 3, behavior: 'smooth' })
  }, [said, tab])
  useEffect(() => {
    const key = (e) => {
      if (!s || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return
      const step = { ArrowLeft: -10, ArrowRight: 10 }[e.key]
      if (step && now >= 0) { e.preventDefault(); seek(now + step) }
      if (e.key === 'Escape') setFocus(false)
      if (e.key === 'k' || (e.key === ' ' && mode === 'watch' && !/BUTTON|SUMMARY|^A$/.test(e.target.tagName))) { e.preventDefault(); play() }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  if (!s) return <main className="page"><Status error={error} /></main>
  if (!s.sections.length) return <main className="page"><h1>{s.title}</h1><Status>This page has no topics yet.</Status></main>

  const watching = mode === 'watch', shown = Math.max(current, 0), topic = s.sections[shown]
  const tabs = [...(watching ? [['now', 'Explained'], ['topics', 'Topics']] : []), ['source', 'Book'], ...(watching ? [['more', 'Articles']] : []),
    ['all', watching ? 'Sources' : `Sources (${s.citations.length})`], ['talk', 'Transcript'], ...(watching ? [['notes', 'Notes']] : [])]
  const open = tabs.some(x => x[0] === tab) ? tab : 'source'
  const show = (n) => { const c = s.citations.find(c => c.n === n); if (c) { setCite(c); setTurn(0); setTab('source') } }
  const tick = (i) => { setRead(r => [...new Set([...r, i])]); api(`/studies/${slug}/read`, 'POST', { section: i }).catch(() => setRead(r => r.filter(x => x !== i))) }
  const change = (m) => { setLinked(false); setView(m); setTab(m === 'watch' ? 'now' : 'source'); window.scrollTo(0, 0) }
  const page = cite ? cite.page + turn : 0, end = length || s.sections.at(-1).start + 300
  const mini = !watching && away && now > 0 && !shut
  const tags = (x) => <p className="tags"><button className="time" onClick={() => seek(x.start)}>▶ {clock(x.start)}</button>
    {x.concepts.map(c => s.concept_names[c] && <a key={c} href={`#/concept/${c}`}>{s.concept_names[c]}</a>)}</p>
  const ticker = (i) => <button className={read.includes(i) ? 'tick done' : 'tick'} onClick={() => tick(i)} disabled={read.includes(i)}>{read.includes(i) ? '✓ Understood' : 'Mark as understood'}</button>
  const quiz = s.quiz.length > 0 && <section className="cta"><h2>Check what stuck</h2>
    <p>{plural(s.quiz.length, 'question')} on this page. Missed ones come back sooner.</p>
    <button className="main" onClick={() => go(`/review/video/${slug}`)}>Start the quiz</button></section>
  const looking = find.busy ? find.job.step : more.data?.looking, found = more.data?.items
  const reads = <div className="further">{found?.length > 0 && <ArticleList items={found} />}
    {looking ? <p role="status" className="building">{looking}…</p> : <>{found && !found.length && <p>No article was found that really teaches these topics.</p>}
      {!found && <p>Find good articles about the ideas in this talk. It takes a minute or two and uses your Claude plan.</p>}
      <button onClick={() => find.run(`/videos/${video}/articles`)}>{found ? 'Look again' : 'Find articles'}</button></>}
    {find.job?.state === 'failed' && <p className="bad" role="alert">{find.job.step}</p>}</div>
  const notes = <Note key={slug} kind="study" slug={slug} initial={note.current ?? s.note} onText={t => { note.current = t }} placeholder="What would you tell a colleague about this?" />

  const words = s.sections.reduce((n, x, i) => read.includes(i) ? n : n + x.body.split(/\s+/).length, 0)
  return <div className={watching ? 'study watching' : `study reading ${tone}`} style={{ '--split': `${split}%`, '--read': `${size}px` }} onClick={e => { const b = e.target.closest('button.cite'); if (b) show(+b.dataset.n) }}>
    {!watching && <nav className="toc" aria-label="Contents">
      <p>{read.length} of {s.sections.length} understood{words > 0 && ` · about ${Math.max(1, Math.round(words / 200))} min left`}</p>
      {s.sections.map((x, i) => <button key={x.start} className={i === spot ? 'on' : ''} aria-current={i === spot || undefined}
        onClick={() => document.getElementById(`s${i}`).scrollIntoView({ behavior: 'smooth' })}><i aria-hidden="true">{read.includes(i) ? '✓' : ''}</i>{x.title}</button>)}</nav>}
    {!watching && focus && <button className="unfocus" onClick={() => setFocus(false)}>Show menus</button>}
    <main>
      <header className="study-head">
        <div className="head-row"><a href="#/">Studies</a>
          <Pick label="View" value={mode} set={(m) => m === 'practice' ? go(`/review/video/${slug}`) : change(m)}
            options={[['watch', 'Watch'], ['read', 'Read'], ...(s.quiz.length ? [['practice', 'Practice']] : [])]} />
          <Manage video={s.video} title={s.title} page busy={busy} build={w => start(s.video, w, true)} done={() => go('/')} /></div>
        <h1>{s.title}</h1>
        <p className="meta">{[s.channel, s.duration && clock(s.duration), plural(s.citations.length, 'citation'), plural(new Set(s.citations.map(c => c.path)).size, 'book')].filter(Boolean).join(', ')}</p>
        <Standing kind="video" of={s.video} state={s.state} done={(x) => x === 'reading' ? reload() : go('/')} />
        {s.writer === 'draft' && <div className="draft"><p><b>Draft.</b> Transcript extracts beside your closest book pages. Nothing has been explained yet.</p>
          <button className="main" disabled={busy} onClick={() => start(s.video, 'claude')}>Write with Claude</button></div>}
        {busy && <p role="status" className="building">{job.step}… You can keep going; the new page appears here when it is ready.</p>}
        {job?.warning && <p className="bad">{job.warning}</p>}{job?.state === 'failed' && <p className="bad" role="alert">{job.step}</p>}
      </header>
      <div className="watch">
        <div className={mini ? 'stage mini' : 'stage'} ref={stage}><div className="screen">
          <Player key={s.video} id={s.video} title={s.title} api={yt} onInfo={onInfo} />
          {mini && <button className="shut" aria-label="Close the small player" onClick={() => { yt.current?.('pauseVideo'); setShut(true) }}>×</button>}</div></div>
      </div>
      {watching && <div className="deck">
        <div className="line-of" role="group" aria-label="Topics in this video">{s.sections.map((x, i) => {
          const stop = s.sections[i + 1]?.start ?? end, part = i === current ? (now - x.start) / Math.max(1, stop - x.start) : i < current ? 1 : 0
          return <button key={x.start} title={`${clock(x.start)}  ${x.title}`} aria-label={`Go to ${x.title}`} aria-current={i === current || undefined}
            style={{ flexGrow: Math.max(stop - x.start, end / 60) }} onClick={() => seek(x.start)}><i style={{ width: `${Math.min(part, 1) * 100}%` }} /></button>
        })}</div>
        <div className="keys">
          <button aria-label="Previous topic" title="Previous topic" disabled={current < 1} onClick={() => seek(s.sections[current - 1].start)}>‹</button>
          <button title="Back 10 seconds (←)" onClick={() => seek(now - 10)}>−10s</button>
          <button className="main" title="Play or pause (k)" onClick={play}>{playing ? 'Pause' : 'Play'}</button>
          <button title="Forward 10 seconds (→)" onClick={() => seek(now + 10)}>+10s</button>
          <button aria-label="Next topic" title="Next topic" disabled={current >= s.sections.length - 1} onClick={() => seek(s.sections[current + 1].start)}>›</button>
          <select aria-label="Speed" value={rate} onChange={e => setRate(+e.target.value)}>{SPEEDS.map(x => <option key={x} value={x}>{x}×</option>)}</select>
          <p><b>{current < 0 ? 'Introduction' : topic.title}</b><span>{clock(Math.max(now, 0))}{length > 0 && ` / ${clock(length)}`}, {read.length} of {s.sections.length} understood</span></p>
        </div></div>}
      {!watching && <>
        <div className="summary prose" dangerouslySetInnerHTML={html(s.summary)} />
        {s.sections.map((x, i) => <section key={x.start} id={`s${i}`}><h2>{x.title}</h2>{tags(x)}{body[i]}{ticker(i)}</section>)}
        <section><h2>Articles to read next</h2>{reads}</section>{quiz}{notes}</>}
    </main>
    {watching && <Divider value={split} set={setSplit} />}
    <aside ref={side} onWheel={() => { touched.current = Date.now() }} onTouchMove={() => { touched.current = Date.now() }}>
      {!watching && <div className="comfort">
        <Pick label="Page colour" value={tone} set={setTone} options={[['', 'Auto'], ['paper', 'Paper'], ['soft', 'Soft'], ['night', 'Night']]} />
        <div className="pair"><button aria-label="Smaller text" disabled={size <= 16} onClick={() => setSize(size - 1)}>A−</button>
          <button aria-label="Larger text" disabled={size >= 24} onClick={() => setSize(size + 1)}>A+</button>
          <button aria-pressed={focus} onClick={() => setFocus(!focus)}>Focus</button></div></div>}
      <div className="tabs" role="tablist">{tabs.map(([k, label]) =>
        <button key={k} role="tab" aria-selected={open === k} onClick={() => { touched.current = 0; setTab(k) }}>{label}</button>)}</div>
      {open === 'now' && <div className="now" key={current}>
        {current < 0 && <div className="summary prose" dangerouslySetInnerHTML={html(s.summary)} />}
        <h2>{topic.title}</h2>{tags(topic)}{body[shown]}{ticker(shown)}
        {shown === s.sections.length - 1 && quiz}</div>}
      {open === 'topics' && <><Bar thick done={read.length} of={s.sections.length} /><ol className="sources topics">{s.sections.map((x, i) => <li key={x.start}>
        <button aria-current={i === current || undefined} onClick={() => seek(x.start)}><span>{clock(x.start)}</span><b>{x.title}</b>{read.includes(i) && <i aria-label="understood">✓</i>}</button></li>)}</ol></>}
      {open === 'more' && reads}
      {watching && <div hidden={open !== 'notes'}>{notes}</div>}
      {open === 'source' && (cite?.book ? <>
        <div className="src"><span className="cite still">{cite.n}</span><div><a href={`#/book/${cite.book}/${page}`}>{cite.title}</a><small>{cite.why}</small></div>
          <div className="turn"><button aria-label="Previous page" disabled={page <= 1} onClick={() => setTurn(turn - 1)}>‹</button><span>p. {page}</span><button aria-label="Next page" onClick={() => setTurn(turn + 1)}>›</button></div></div>
        <PdfPage book={cite.book} page={page} phrases={turn ? '' : cite.why} /></>
        : <Status>{cite ? 'This book is no longer in the library.' : 'This page has no book sources.'}</Status>)}
      {open === 'all' && <ol className="sources">{s.citations.map(c => <li key={c.n}><button onClick={() => show(c.n)}><span className="cite still">{c.n}</span>
        <span><b>{c.title}</b> p. {c.page}<small>{c.why}</small></span></button></li>)}</ol>}
      {open === 'talk' && <div className="talk">{s.transcript.map((t, i) => <button key={t.start} className={i === said ? 'on' : ''} onClick={() => { touched.current = 0; seek(t.start) }}><span>{clock(t.start)}</span>{t.body}</button>)}
        {!s.transcript.length && <Status>No transcript is stored for this video.</Status>}</div>}
    </aside>
  </div>
}

/** Start slow work on the server and follow it until it ends. `done` hears the finished job. */
export function useJob(done) {
  const [job, setJob] = useState(null)
  const finish = useRef(done); finish.current = done
  useEffect(() => {
    if (!job || !['queued', 'running'].includes(job.state)) return
    const t = setTimeout(() => api(`/jobs/${job.id}`).then(j => { setJob({ ...job, ...j }); if (j.state === 'done' || j.state === 'failed') finish.current?.(j) },
      e => setJob({ ...job, state: 'failed', step: e.message })), 1000)
    return () => clearTimeout(t)
  }, [job])
  const run = (path, body = {}, about = {}) => {
    setJob({ ...about, state: 'starting', step: 'Starting' })
    api(path, 'POST', body).then(j => setJob({ ...about, ...j }), e => setJob({ ...about, state: 'failed', step: e.message }))
  }
  return { job, run, busy: !!job && !['done', 'failed'].includes(job.state) }
}

export function useBuild(done) {
  const { job, run, busy } = useJob(done)
  return { job, busy, start: (video, writer, replace = false) => run(`/videos/${video}/build`, { writer, replace }, { video }) }
}
