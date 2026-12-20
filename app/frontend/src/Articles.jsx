import { useEffect, useRef, useState } from 'react'
import { api, Bar, Dot, Pick, Status, useApi } from './lib'
import { QuizMe } from './Review'
import { useJob } from './Study'

const FROM = { vault: 'Engineering Vault', mine: 'Added by you', video: 'Found for a video', repo: 'Found for a repo', book: 'Found for a chapter' }

export function Articles() {
  const { data, error, reload } = useApi('/articles')
  const [q, setQ] = useState(''), [subject, setSubject] = useState(''), [state, setState] = useState('all'), [source, setSource] = useState('')
  const [most, setMost] = useState(60), [quiz, setQuiz] = useState(''), [fail, setFail] = useState('')
  const [url, setUrl] = useState(''), [adding, setAdding] = useState(false), [added, setAdded] = useState('')
  if (!data) return <main className="page"><Status error={error} /></main>
  const set = (x, s) => api('/articles/state', 'PUT', { url: x.url, state: s }).then(() => { setFail(''); reload() }, e => setFail(e.message))
  const add = (e) => {
    e.preventDefault(); setAdding(true); setAdded(''); setFail('')
    api('/articles', 'POST', { url }).then(r => { setAdded(r.new ? `Added “${r.title}”.` : `“${r.title}” was already in the list.`); setUrl(''); reload() }, e => setFail(e.message))
      .finally(() => setAdding(false))
  }
  const subjects = [...new Set(data.map(x => x.subject))].sort(), words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = data.filter(x => (!subject || x.subject === subject) && (!source || x.source === source)
    && (state === 'all' || (state === 'todo' ? x.state !== 'read' : x.state === state)) && words.every(w => `${x.title} ${x.site} ${x.topic} ${x.why}`.toLowerCase().includes(w)))
  const read = data.filter(x => x.state === 'read').length
  return <main>
    <header className="top"><div><h1>Articles</h1>
      <p className="lead">Your Engineering Vault links, the articles found for your videos, repos and chapters, and any you add. They open on their own site.</p>
      <div className="part-way"><Bar thick done={read} of={data.length} /><span>{read} / {data.length} read</span></div></div></header>
    <div className="page">
      <form className="add" onSubmit={add}><label htmlFor="al">Add an article</label>
        <div><input id="al" type="url" required value={url} disabled={adding} onChange={e => setUrl(e.target.value)} placeholder="Paste a link" /><button className="main" disabled={adding}>{adding ? 'Opening it…' : 'Add'}</button></div>
        {added && <p role="status">{added}</p>}</form>
      {fail && <p className="bad" role="alert">{fail}</p>}
      <div className="filters"><input aria-label="Filter articles" value={q} onChange={e => { setQ(e.target.value); setMost(60) }} placeholder="Filter by title, site or topic" />
        <select aria-label="Where it came from" value={source} onChange={e => setSource(e.target.value)}><option value="">From anywhere</option>{Object.entries(FROM).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
        <Pick label="State" value={state} set={setState} options={[['all', 'All'], ['todo', 'Unread'], ['saved', 'Saved'], ['read', 'Read']]} /></div>
      <div className="chips" role="group" aria-label="Subject">{['', ...subjects].map(s => <button key={s} aria-pressed={s === subject} onClick={() => { setSubject(s); setMost(60) }}>{s && <Dot of={s} />}{s || 'All'}</button>)}</div>
      <h2>{subject || 'All articles'} <span>{shown.length}</span></h2>
      <ul className="videos articles">{shown.slice(0, most).map(x => <li key={x.url} className={x.state === 'read' ? 'seen' : ''}>
        <div><a href={x.url} target="_blank" rel="noreferrer"><b>{x.title}</b></a>
          <span><Dot of={x.subject} />{[x.site, x.topic].filter(Boolean).join(', ')}</span>{x.why && <p>{x.why}</p>}
          {x.from && <span>{FROM[x.source]}: <a href={x.from.to}>{x.from.text}</a></span>}
          {quiz === x.url && <QuizMe kind="article" of={x.url} what="article" />}</div>
        <div className="pair"><button aria-expanded={quiz === x.url} onClick={() => setQuiz(quiz === x.url ? '' : x.url)}>Quiz{x.questions > 0 && ` (${x.questions})`}</button>
          {x.state !== 'read' && <button aria-pressed={x.state === 'saved'} onClick={() => set(x, x.state === 'saved' ? null : 'saved')}>{x.state === 'saved' ? 'Saved' : 'Save'}</button>}
          <button aria-pressed={x.state === 'read'} onClick={() => set(x, x.state === 'read' ? null : 'read')}>{x.state === 'read' ? 'Read ✓' : 'Mark read'}</button>
          {x.source !== 'vault' && <button aria-label={`Remove ${x.title}`} title="Remove from the list" onClick={() => set(x, 'hidden')}>×</button>}</div></li>)}</ul>
      {shown.length > most && <p><button onClick={() => setMost(most + 100)}>Show more</button></p>}
      {!shown.length && <Status>No article matches.</Status>}
    </div>
  </main>
}

const Links = ({ list }) => <ul className="reads">{list.map(a => <li key={a.url}><a href={a.url} target="_blank" rel="noreferrer">{a.title}</a>
  <small>{[a.site, a.state === 'read' && 'read'].filter(Boolean).join(', ')}</small>{a.why && <p>{a.why}</p>}</li>)}</ul>

/** What else you have on the chapter being read. `part` is that chapter's number, so turning a page inside it asks nothing. */
export function Related({ book, page, part }) {
  const [from, setFrom] = useState(page), was = useRef(part)
  useEffect(() => {
    if (was.current === part) return
    const t = setTimeout(() => { was.current = part; setFrom(page) }, 500)
    return () => clearTimeout(t)
  }, [part, page])
  const { data: r, error, reload } = useApi(`/books/${book}/related?page=${from}`), find = useJob(reload)
  useEffect(() => {
    if (!r?.working || find.busy) return
    const t = setTimeout(reload, 3000)
    return () => clearTimeout(t)
  }, [r, find.busy])
  if (!r) return <Status error={error}>Looking through your articles and videos…</Status>
  const busy = find.busy || !!r.working, none = !r.articles.length && !r.videos.length && !r.topics.length && !r.found.length
  const way = (v) => v.slug ? { href: `#/study/${v.slug}` } : { href: `https://www.youtube.com/watch?v=${v.id}`, target: '_blank', rel: 'noreferrer' }
  return <div className="related">
    <p className="meta">For <b>{r.chapter}</b>, pages {r.first} to {r.last}</p>
    <QuizMe key={r.ref} kind="book" of={String(book)} page={from} what="chapter" />
    {r.topics.length > 0 && <><h3>In your studies</h3>{r.topics.map(t => <a className="line" key={t.slug + t.at} href={`#/study/${t.slug}/${t.at}`}><b>{t.title}</b><span>{t.topic}</span></a>)}</>}
    {r.videos.length > 0 && <><h3>Videos</h3>{r.videos.map(v => <a className="line" key={v.id} {...way(v)}><b>{v.title}</b><span>{v.slug ? 'Has a study page' : 'Opens on YouTube'}</span></a>)}</>}
    {r.found.length > 0 && <><h3>Found for this chapter</h3><Links list={r.found} /></>}
    {r.articles.length > 0 && <><h3>From your articles</h3><Links list={r.articles} /></>}
    {none && <p>Nothing in your articles or videos matches this chapter closely.</p>}
    <p><button disabled={busy} onClick={() => find.run(`/books/${book}/related`, { page: from })}>{busy ? 'Looking…' : r.found.length ? 'Look again' : 'Find articles on the web'}</button></p>
    <p className={find.job?.state === 'failed' ? 'bad' : 'meta small'} role="status">{busy ? (find.job?.step || r.working) + '…' : find.job?.state === 'failed' ? find.job.step
      : find.job?.state === 'done' && !find.job.count ? 'No article good enough was found.' : 'This asks Claude, takes a minute or two, and keeps only pages that open.'}</p>
  </div>
}
