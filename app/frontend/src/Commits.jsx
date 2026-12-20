import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, go, html, Pick, plural, Status, useApi } from './lib'
import { useJob } from './Study'
import { QuizMe } from './Review'

export const gh = (repo, sha, file, line) => `https://github.com/${repo}/blob/${sha}/${file.split('/').map(encodeURIComponent).join('/')}${line ? '#L' + line : ''}`
const Out = ({ href, children, ...rest }) => <a href={href} target="_blank" rel="noreferrer" {...rest}>{children}</a>

/** Articles found on the web, each with what it teaches. */
export const ArticleList = ({ items }) => <ul className="reads">{items.map(a => <li key={a.url}><Out href={a.url}>{a.title}</Out>
  <small>{[a.site, a.year].filter(Boolean).join(', ')}</small><p>{a.why}</p></li>)}</ul>

/** Papers or books you do not have yet. `path` is where a download is asked for. */
export function Finds({ items, kind, path, get }) {
  return <ul className="finds">{items.map(x => { const mine = get.job?.item === path + kind + x.n
    return <li key={x.title}><div><b>{x.title}</b><small>{[x.authors, x.year].filter(Boolean).join(', ')}</small><p>{x.why}</p>
      {mine && get.job.state === 'failed' && <p className="bad" role="alert">{get.job.step}</p>}</div>
      <div className="acts">{x.state === 'ready' ? <a className="button" href={`#/book/${x.book}`}>Read it</a>
        : x.state === 'adding' ? <span role="status">Adding to your library…</span>
          : x.pdf ? <button className="main" disabled={get.busy} onClick={() => get.run(path, { kind, n: x.n }, { item: path + kind + x.n })}>{mine && get.busy ? 'Downloading…' : 'Add to library'}</button>
            : <span>No free copy found</span>}
        {x.link && <Out href={x.link}>About it</Out>}</div></li> })}</ul>
}

export const Refs = ({ list, r, open, says = {} }) => list.length > 0 && <ul className="refs">{list.map(n => r.refs.find(x => x.n === n)).filter(Boolean).map(x =>
  <li key={x.n}><button onClick={() => open(x, says[x.n] || x.topic)}>{x.title}, p. {x.page}</button>{says[x.n] && <span>{says[x.n]}</span>}</li>)}</ul>

/** Choose one commit, or the first and last of several. */
export function Commits({ id, d, busy, work }) {
  const [range, setRange] = useState(false), [a, setA] = useState(null), [b, setB] = useState(null), [find, setFind] = useState(''), [more, setMore] = useState(40)
  const log = d.log || [], made = Object.fromEntries((d.reports || []).map(r => [r.id, r]))
  const load = () => work.run(`/repos/${id}/log`)
  if (!log.length) return <section><div className="draft"><p>Read the list of commits, then pick one to study.</p><button className="main" disabled={busy} onClick={load}>Show the commits</button></div></section>
  const pick = (i) => { if (!range || a == null || b != null) { setA(i); setB(null) } else setB(i) }
  const top = a == null ? -1 : Math.min(a, b ?? a), end = a == null ? -1 : Math.max(a, b ?? a), many = end - top + 1
  const ready = a != null && (!range || b != null), words = find.trim().toLowerCase()
  const list = log.map((c, i) => [c, i]).filter(([c]) => !words || c.subject.toLowerCase().includes(words) || c.sha.startsWith(words))
  return <section>
    {d.reports.length > 0 && <><h2>Your reports</h2><ul className="made">{d.reports.map(r => <li key={r.id}><a href={`#/repos/${id}/commits/${r.id}`}><b>{r.title}</b>
      <small>{[r.day, r.count > 1 && plural(r.count, 'commit'), plural(r.risks, 'risk')].filter(Boolean).join(', ')}</small></a></li>)}</ul></>}
    <h2>Pick a change to study</h2>
    <div className="choose">
      <Pick label="How many commits" value={range} set={v => { setRange(v); setB(null) }} options={[[false, 'One commit'], [true, 'Several in a row']]} />
      <input aria-label="Find a commit" placeholder="Find a commit" value={find} onChange={e => setFind(e.target.value)} />
      <button disabled={busy} onClick={load}>Check for new commits</button></div>
    <div className="go-bar"><p role="status">{a == null ? (range ? 'Click the first and the last commit.' : 'Click a commit.')
      : !ready ? 'Now click the other end.' : many > 1 ? <><b>{many} commits</b>, {log[end].day} to {log[top].day}</> : <b>{log[a].subject}</b>}</p>
      <button className="main" disabled={busy || !ready} onClick={() => work.run(`/repos/${id}/commits`, { first: log[end].sha, sha: log[top].sha })}>{many > 1 ? 'Study these commits' : 'Study this commit'}</button></div>
    <ol className="changes">{list.slice(0, more).map(([c, i]) => { const r = made[c.sha.slice(0, 12)]
      return <li key={c.sha}><button aria-pressed={i >= top && i <= end} onClick={() => pick(i)}><span>{c.day}</span><b>{c.subject || 'No message'}</b>
        <small>{c.code ? plural(c.code, 'code file') : 'No code'}</small></button>{r && <a href={`#/repos/${id}/commits/${r.id}`}>Report</a>}</li> })}</ol>
    {!list.length && <p>No commit matches “{find}”.</p>}
    {list.length > more && <button onClick={() => setMore(more + 100)}>Show more</button>}
    <p className="meta small">A report takes a few minutes. The change is sent to Claude on your plan. Nothing in the project is ever run.</p>
  </section>
}

export function Report({ id, item, open, busy, work }) {
  const { data: r, error, reload } = useApi(`/repos/${id}/commits/${item}`)
  const [sure, setSure] = useState(false), [bad, setBad] = useState('')
  const get = useJob(reload), path = `/repos/${id}/commits/${item}/download`, seen = useRef(null)
  const waiting = r && [...r.papers, ...r.books].some(x => x.state === 'adding')
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(reload, 4000)
    return () => clearTimeout(t)
  }, [r, waiting])
  useEffect(() => { if (r && seen.current !== r.at) { seen.current = r.at; const p = r.refs[0]; if (p) open(p, p.topic) } }, [r])
  const was = useRef(busy)
  useEffect(() => { if (was.current && !busy) reload(); was.current = busy }, [busy])
  if (!r) return <section><p><a href={`#/repos/${id}/commits`}>All commits</a></p><Status error={error} /></section>
  const drop = () => api(`/repos/${id}/commits/${item}`, 'DELETE').then(() => go(`/repos/${id}/commits`), e => setBad(e.message))
  const papers = r.papers.map((x, n) => ({ ...x, n })), books = r.books.map((x, n) => ({ ...x, n }))
  const names = r.ideas.map(i => i.title), stray = (x) => !names.includes(x.topic)
  const web = r.count > 1 && r.base ? `https://github.com/${id}/compare/${r.base}...${r.sha}` : `https://github.com/${id}/commit/${r.sha}`
  const sum = (k) => r.files.reduce((t, f) => t + f[k], 0)
  return <section className="report">
    <div className="head-row"><a href={`#/repos/${id}/commits`}>All commits</a>
      {sure ? <><span>Delete this report?</span><button className="main" onClick={drop}>Yes, delete</button><button onClick={() => setSure(false)}>Cancel</button></>
        : <><button disabled={busy} onClick={() => work.run(`/repos/${id}/commits`, { first: r.first, sha: r.sha })}>Study again</button><button onClick={() => setSure(true)}>Delete…</button></>}</div>
    {bad && <p className="bad" role="alert">{bad}</p>}
    <h2>{r.title}</h2>
    <p className="meta"><Out href={web}>{r.count > 1 ? `${r.count} commits` : r.sha.slice(0, 7)} on GitHub</Out>, {r.day}, {plural(r.files.length, 'file')}, +{sum('plus')} −{sum('minus')}{r.count === 1 && <><br />Message: {r.subject}</>}</p>
    <div className="prose" dangerouslySetInnerHTML={html(r.changed)} />
    <div className="sides"><div><h3>Before</h3><div className="prose" dangerouslySetInnerHTML={html(r.before)} /></div><div><h3>After</h3><div className="prose" dangerouslySetInnerHTML={html(r.after)} /></div></div>
    <h3>{r.stated ? 'Why it was made' : 'Why it was probably made'}</h3><div className="prose" dangerouslySetInnerHTML={html(r.why)} />
    <h3>What else it touches</h3><div className="prose" dangerouslySetInnerHTML={html(r.reach)} />
    {r.mentions.length > 0 && <details className="unfold"><summary>Where the changed code is used</summary><ul>{r.mentions.map(m => <li key={m.file + m.line}><span className="file">{m.file}:{m.line}</span><code>{m.text}</code></li>)}</ul></details>}

    {r.ideas.length > 0 && <h2>The ideas behind it</h2>}
    {r.ideas.map(x => { const own = (l) => l.filter(y => y.topic === x.title), art = own(r.articles), p = own(papers), b = own(books)
      return <article className="finding idea" key={x.title}><h3>{x.title}</h3><div className="prose" dangerouslySetInnerHTML={html(x.problem)} />
        {x.files.length > 0 && <p className="tags">{x.files.map(f => <Out key={f} className="file" title={f} href={gh(id, r.sha, f)}>{f.split('/').pop()}</Out>)}</p>}
        {x.refs.length > 0 && <><h4>In your books</h4><Refs list={x.refs} r={r} open={open} says={x.says} /></>}
        {x.talks.length > 0 && <><h4>In your videos</h4><ul className="reads">{x.talks.map(t => <li key={t.slug + t.at}><a href={`#/study/${t.slug}/${t.at}`}>{t.section}</a><small>{t.title}</small></li>)}</ul></>}
        {art.length > 0 && <><h4>Articles</h4><ArticleList items={art} /></>}
        {p.length > 0 && <><h4>Papers</h4><Finds items={p} kind="paper" path={path} get={get} /></>}
        {b.length > 0 && <><h4>Books you do not have</h4><Finds items={b} kind="book" path={path} get={get} /></>}
        {!x.refs.length && !x.talks.length && !art.length && !p.length && !b.length && <p className="meta small">Nothing was found that really teaches this one.</p>}</article> })}
    {[...papers, ...books].some(stray) && <><h3>Also worth reading</h3><Finds items={papers.filter(stray)} kind="paper" path={path} get={get} /><Finds items={books.filter(stray)} kind="book" path={path} get={get} /></>}

    <h2>What could go wrong</h2>
    {r.risks.map((f, i) => <article className="finding" key={i}><h3><em className={f.severity}>{f.severity}</em>{f.title}</h3>
      <Out className="file" href={gh(id, f.gone ? r.base : r.sha, f.file, f.line)}>{f.file}:{f.line}{f.gone && ' (removed)'}</Out>
      <pre>{f.rows.map((l, k) => <span key={k} className={[k === f.hit && 'hit-line', l.m === '+' && 'plus', l.m === '-' && 'minus'].filter(Boolean).join(' ')}><i>{l.n}</i>{l.m + ' ' + l.t.replaceAll('\t', '    ') + '\n'}</span>)}</pre>
      <div className="prose" dangerouslySetInnerHTML={html(f.problem)} /><div className="prose" dangerouslySetInnerHTML={html('**Fix.** ' + f.fix)} />
      <Refs list={f.refs} r={r} open={open} says={f.says} /></article>)}
    {!r.risks.length && <p>No problems were found in this change.</p>}

    <h2>Tests</h2>
    <div className="prose" dangerouslySetInnerHTML={html(r.tests.covered + (r.tests.missing.length ? '\n\n**Still worth testing**\n\n' + r.tests.missing.map(t => '- ' + t).join('\n') : ''))} />
    {r.questions.length > 0 && <><h2>Can you explain it?</h2><p>Answer out loud first, then open the hint.</p>
      {r.questions.map(q => <details className="unfold" key={q.q}><summary>{q.q}</summary><div className="prose" dangerouslySetInnerHTML={html(q.hint)} /></details>)}</>}
    <QuizMe kind="repo" of={`${id}#${item}`} what="change" />
    <p className="meta small">The code was read, not run, so check each point before acting on it.
      {r.cut.length > 0 && ` Only part of ${r.cut.join(', ')} was read.`}{r.unread.length > 0 && ` Not read: ${r.unread.join(', ')}.`}
      {r.lost > 0 && ` ${plural(r.lost, 'point')} did not match a real line of the change and ${r.lost === 1 ? 'was' : 'were'} left out.`}
      {r.dropped.unknown > 0 && ` ${plural(r.dropped.unknown, 'title')} could not be confirmed in a public catalogue and ${r.dropped.unknown === 1 ? 'was' : 'were'} left out.`}
      {r.missed.length > 0 && ` Could not look for ${r.missed.join(' and ')} this time; study it again to retry.`}</p>
  </section>
}

const FOUND = { partly: 'Only partly answered by the commits that were read.', no: 'Not found in this project’s history.' }

/** Questions about how the project came to be. */
export function Past({ id, d, busy, work }) {
  const { data, error, reload } = useApi(`/repos/${id}/questions`)
  const [q, setQ] = useState(''), [bad, setBad] = useState(''), was = useRef(busy)
  useEffect(() => { if (was.current && !busy) reload(); was.current = busy }, [busy])
  const ask = (text) => { setQ(text); work.run(`/repos/${id}/questions`, { q: text }) }
  const drop = (key) => api(`/repos/${id}/questions/${key}`, 'DELETE').then(reload, e => setBad(e.message))
  const made = Object.fromEntries((d.reports || []).map(r => [r.id, r]))
  const [one, two] = d.topics.map(t => t.name.toLowerCase())
  const ideas = [one && `When did ${one} first appear?`, two && `How did ${two} change over time?`, 'What were the biggest changes in design?'].filter(Boolean)
  return <section className="asks">
    <h2>Ask how this project came to be</h2>
    <form className="add past" onSubmit={e => { e.preventDefault(); ask(q) }}><label htmlFor="past">When was something introduced, or how did it change?</label>
      <div><input id="past" value={q} onChange={e => setQ(e.target.value)} placeholder="When was predicate pushdown introduced?" required minLength={6} maxLength={300} disabled={busy} />
        <button className="main" disabled={busy}>Ask</button></div></form>
    <p className="try">{ideas.map(t => <button key={t} disabled={busy} onClick={() => ask(t)}>{t}</button>)}</p>
    {bad && <p className="bad" role="alert">{bad}</p>}
    {!data ? <Status error={error} /> : data.map(a => <article className="finding" key={a.id}>
      <div className="head-row"><h3>{a.q}</h3><button aria-label={`Delete the answer to ${a.q}`} onClick={() => drop(a.id)}>Delete</button></div>
      {FOUND[a.found] && <p className="weak">{FOUND[a.found]}</p>}
      <div className="prose" dangerouslySetInnerHTML={html(a.answer)} />
      {a.steps.length > 0 && <ol className="steps">{a.steps.map((s, i) => { const r = made[s.commit.slice(0, 12)]
        return <li key={i}><span>{s.day}</span><div><b>{s.subject}</b><p>{s.what}</p>
          <Out className="file" href={gh(id, s.sha, s.file, s.line)} title={s.file}>{s.file.split('/').pop()}:{s.line}</Out><code>{s.mark} {s.code}</code>
          <p className="meta small"><Out href={`https://github.com/${id}/commit/${s.commit}`}>Commit {s.commit.slice(0, 7)}</Out>{r ? <a href={`#/repos/${id}/commits/${r.id}`}>Open its report</a>
            : <button disabled={busy} onClick={() => work.run(`/repos/${id}/commits`, { first: s.commit, sha: s.commit })}>Study this commit</button>}</p></div></li> })}</ol>}
      <p className="meta small">Looked through {plural(a.of, 'commit')} since {a.since} and read {a.read} of them in full or in part.{a.older && ' Older commits exist but were not loaded.'}
        {a.lost > 0 && ` ${plural(a.lost, 'step')} could not be matched to a real line and ${a.lost === 1 ? 'was' : 'were'} left out.`}</p></article>)}
  </section>
}

// ---------- the map

const COLUMNS = [['commit', 'Changes'], ['file', 'Files'], ['idea', 'Ideas'], ['source', 'Where to learn it']]
const KIND = { commit: 'Change', file: 'File', idea: 'Idea', page: 'Book page', video: 'Your video', article: 'Article', paper: 'Paper', book: 'Book' }
const column = (n) => ['commit', 'file', 'idea'].includes(n.kind) ? n.kind : 'source'

export function Map_({ id, sha }) {
  const { data, error } = useApi(`/repos/${id}/map`)
  const [at, setAt] = useState(undefined), [lines, setLines] = useState([]), box = useRef()
  const byId = useMemo(() => Object.fromEntries((data?.nodes || []).map(n => [n.id, n])), [data])
  const on = at === undefined ? data?.nodes.find(n => n.kind === 'commit')?.id : at
  const links = useMemo(() => {
    if (!data || on == null) return data?.links || []
    if (byId[on].kind === 'commit') return data.links.filter(l => l.via.includes(on))
    const follow = (from, to) => { // everything reachable in one direction
      const out = [], seen = new Set([on]), todo = [on]
      while (todo.length) { const x = todo.pop(); for (const l of data.links) if (l[from] === x) { out.push(l); if (!seen.has(l[to])) { seen.add(l[to]); todo.push(l[to]) } } }
      return out
    }
    return [...new Set([...follow('a', 'b'), ...follow('b', 'a')])]
  }, [data, on, byId])
  const shown = useMemo(() => {
    const ids = new Set(links.flatMap(l => [l.a, l.b])); if (on) ids.add(on)
    const ideas = (data?.nodes || []).filter(n => n.kind === 'idea' && ids.has(n.id)), rank = Object.fromEntries(ideas.map((n, i) => [n.id, i]))
    const place = (n) => { const near = links.flatMap(l => l.a === n.id && l.b in rank ? [rank[l.b]] : l.b === n.id && l.a in rank ? [rank[l.a]] : []); return near.length ? near.reduce((a, b) => a + b) / near.length : 0 }
    return COLUMNS.map(([k]) => k === 'idea' ? ideas : (data?.nodes || []).filter(n => column(n) === k && ids.has(n.id)).map(n => [place(n), n]).sort((a, b) => a[0] - b[0]).map(x => x[1]))
  }, [data, links, on])
  useLayoutEffect(() => {
    if (!box.current) return
    const draw = () => {
      const o = box.current.getBoundingClientRect(), spot = {}
      box.current.querySelectorAll('[data-id]').forEach(e => { const r = e.getBoundingClientRect(); spot[e.dataset.id] = [r.left - o.left, r.right - o.left, r.top - o.top + r.height / 2] })
      setLines(links.filter(l => spot[l.a] && spot[l.b]).map(l => { const [, x, y] = spot[l.a], [u, , v] = spot[l.b], m = (x + u) / 2; return { k: l.a + l.b, hot: l.a === on || l.b === on, d: `M${x} ${y}C${m} ${y} ${m} ${v} ${u} ${v}` } }))
    }
    draw()
    const ro = new ResizeObserver(draw); ro.observe(box.current)
    return () => ro.disconnect()
  }, [shown, links, on])
  if (!data) return <Status error={error} />
  if (!data.nodes.length) return <Status>Analyse the project or study a commit first.</Status>
  const n = byId[on], said = n ? data.links.filter(l => l.b === on && l.says) : []
  return <section className="map-view">
    <div className="map-about" aria-live="polite">{n ? <><small>{KIND[n.kind]}{n.day && `, ${n.day}`}</small><h2>{n.name}</h2>{n.about && <div dangerouslySetInnerHTML={html(n.about)} />}
      {said.map(l => <p key={l.a}><b>{byId[l.a].name}.</b> {l.says}</p>)}
      <p className="map-do">{n.report && <a className="button" href={`#/repos/${id}/commits/${n.report}`}>Open the report</a>}
        {n.kind === 'file' && <Out className="button" href={gh(id, sha, n.name)}>Open on GitHub</Out>}
        {n.kind === 'page' && <a className="button" href={`#/book/${n.book}/${n.page}`}>Read the page</a>}
        {n.kind === 'video' && <a className="button" href={`#/study/${n.slug}/${n.at}`}>Open the topic</a>}
        {n.link && <Out className="button" href={n.link}>{n.kind === 'article' ? 'Read the article' : 'About it'}</Out>}
        <button onClick={() => setAt(null)}>Show everything</button></p></>
      : <><h2>Everything studied so far</h2><p>Click anything to see only what it is connected to.</p></>}</div>
    <div className="scroll"><div className="web" ref={box}>
      <svg aria-hidden="true">{lines.map(l => <path key={l.k} d={l.d} className={l.hot ? 'hot' : ''} />)}</svg>
      {COLUMNS.map(([k, label], i) => <div key={k}><h3>{label} <span>{shown[i].length}</span></h3>{shown[i].map(x =>
        <button key={x.id} data-id={x.id} aria-pressed={x.id === on} title={x.name} onClick={() => setAt(x.id)}>{k === 'source' && <small>{KIND[x.kind]}</small>}
          {x.kind === 'file' ? x.name.split('/').pop() : x.name}</button>)}</div>)}
    </div></div>
    <p className="meta small">Every line comes from a report you made or from the project analysis. Study more commits and it grows.</p>
  </section>
}
