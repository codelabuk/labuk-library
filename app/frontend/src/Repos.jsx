import { useEffect, useState } from 'react'
import { api, go, html, Pick, plural, Snippet, Status, useApi } from './lib'
import PdfPage from './Pdf'
import { useJob } from './Study'

const gh = (d, file, line) => `https://github.com/${d.id}/blob/${d.sha}/${file.split('/').map(encodeURIComponent).join('/')}${line ? '#L' + line : ''}`

export function Repos() {
  const { data, error, reload } = useApi('/repos')
  const [url, setUrl] = useState(''), [bad, setBad] = useState('')
  const { job, run, busy } = useJob(j => { reload(); if (j.state === 'done') go(`/repos/${j.repo}`) })
  const add = (e) => {
    e.preventDefault(); setBad('')
    api('/repos', 'POST', { url }).then(r => r.known ? go(`/repos/${r.id}`) : run(`/repos/${r.id}/analyse`), e => setBad(e.message))
  }
  if (!data) return <main className="page"><Status error={error} /></main>
  return <main>
    <section className="hero"><div>
      <h1>Learn from any code, with your books open.</h1>
      <p className="lead">See which of your pages explain a GitHub project, what else is worth reading, and a code review that cites them.</p>
      <form className="add" onSubmit={add}>
        <label htmlFor="repo">Paste a public GitHub link.</label>
        <div><input id="repo" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://github.com/owner/project" required disabled={busy} />
          <button className="main" disabled={busy}>{busy ? 'Working…' : 'Analyse'}</button></div>
        <p className="meta">Takes a few minutes. Parts of the code are sent to Claude on your plan. Nothing in the project is ever run.</p>
        {job && job.state !== 'done' && <p role="status" className={job.state === 'failed' ? 'bad' : ''}>{job.step}{busy && '…'}</p>}
        {bad && <p className="bad" role="alert">{bad}</p>}
      </form></div></section>
    <div className="page"><h2>Your repositories <span>{data.length}</span></h2>
      {data.length ? <div className="tiles">{data.map(r => <a key={r.id} href={`#/repos/${r.id}`}><b>{r.id}</b>
        <p className="three">{r.about || r.error || 'Not analysed yet.'}</p>
        <small><span>{(r.languages || []).slice(0, 2).join(', ')}</span><span>{r.sha ? `${plural(r.topics, 'topic')}, ${r.papers + r.books} to read` : ''}{r.findings != null && `, ${plural(r.findings, 'finding')}`}</span></small></a>)}</div>
        : <p>None yet. Try a project you use at work, or one from a company you want to join.</p>}</div>
  </main>
}

export function Repo({ id, first }) {
  const { data: d, error, reload } = useApi(`/repos/${id}`)
  const [tab, setTab] = useState(first || 'topics'), [src, setSrc] = useState(null), [sure, setSure] = useState(false), [bad, setBad] = useState('')
  const work = useJob(reload), get = useJob(reload)
  const all = d ? [...(d.papers || []), ...(d.books || [])] : [], waiting = all.some(x => x.state === 'adding')
  useEffect(() => { // new books appear here as soon as they have been indexed
    if (!waiting) return
    const t = setTimeout(reload, 4000)
    return () => clearTimeout(t)
  }, [d, waiting])
  useEffect(() => {
    if (d?.topics && !src) { const p = d.topics.flatMap(t => t.pages)[0]; if (p) setSrc({ book: p.book_id, page: p.page, title: p.title, why: 'Best match for the first topic' }) }
  }, [d])
  if (!d) return <main className="page"><Status error={error} /></main>
  const busy = work.busy || !!d.working, step = work.busy ? work.job.step : d.working
  const drop = () => api(`/repos/${id}`, 'DELETE').then(() => go('/repos'), e => setBad(e.message))
  const open = (p, why) => setSrc({ book: p.book_id ?? p.book, page: p.page, title: p.title, why })
  const r = d.review
  return <div className="study repo">
    <main>
      <header className="study-head">
        <div className="head-row"><a href="#/repos">Repos</a>
          {sure ? <><span>Delete this analysis? Books you added stay.</span><button className="main" onClick={drop}>Yes, delete</button><button onClick={() => setSure(false)}>Cancel</button></>
            : <><button disabled={busy} onClick={() => work.run(`/repos/${id}/analyse`)}>Analyse again</button><button onClick={() => setSure(true)}>Delete…</button></>}</div>
        <h1>{d.id}</h1>
        <p className="meta"><a href={`https://github.com/${d.id}`} target="_blank" rel="noreferrer">Open on GitHub</a>
          {d.sha && `, ${d.languages.join(', ')}, ${plural(d.commits, 'commit')} read since ${d.since}`}</p>
        {busy && <Watch step={step} own={work.busy} reload={reload} />}
        {work.job?.state === 'failed' && <p className="bad" role="alert">{work.job.step}</p>}{bad && <p className="bad" role="alert">{bad}</p>}
        {!d.sha && !busy && <p className="bad">{d.error || 'This repository has not been analysed yet.'}</p>}
      </header>
      {d.sha && <>
        <div className="prose" dangerouslySetInnerHTML={html(`${d.about}\n\n**What the commits show.** ${d.history}`)} />
        <Pick label="Section" value={tab} set={setTab} options={[['topics', 'In your library'], ['new', `New to read (${all.length})`], ['review', 'Code review']]} />

        {tab === 'topics' && d.topics.map(t => <section key={t.name}><h2>{t.name}</h2><div dangerouslySetInnerHTML={html(t.why)} />
          {t.files.length > 0 && <p className="tags">{t.files.map(f => <a key={f} className="file" href={gh(d, f)} target="_blank" rel="noreferrer">{f}</a>)}</p>}
          <ol className="sources">{t.pages.map(p => <li key={p.book_id + '-' + p.page}><button aria-current={src?.book === p.book_id && src?.page === p.page || undefined} onClick={() => open(p, t.name)}>
            <span><b>{p.title}</b> p. {p.page}<small><Snippet text={p.snippet} /></small></span></button></li>)}</ol>
          {!t.pages.length && <p className="weak">Your library does not cover this yet. {all.some(x => x.topic === t.name)
            ? <button onClick={() => setTab('new')}>See what to read</button> : 'No reading was found for it either.'}</p>}</section>)}

        {tab === 'new' && <>
          {[['papers', 'Papers', 'paper'], ['books', 'Books', 'book']].map(([key, name, kind]) => d[key].length > 0 && <section key={key}><h2>{name}</h2>
            <ul className="finds">{d[key].map((x, n) => { const path = `/repos/${id}/download`, mine = get.job?.item === kind + n
              return <li key={x.title}><div><b>{x.title}</b><small>{[x.authors, x.year].filter(Boolean).join(', ')}</small><p>{x.why}</p>
                {mine && get.job.state === 'failed' && <p className="bad" role="alert">{get.job.step}</p>}</div>
                <div className="acts">{x.state === 'ready' ? <a className="button" href={`#/book/${x.book}`}>Read it</a>
                  : x.state === 'adding' ? <span role="status">Adding to your library…</span>
                    : x.pdf ? <button className="main" disabled={get.busy} onClick={() => get.run(path, { kind, n }, { item: kind + n })}>{mine && get.busy ? 'Downloading…' : 'Add to library'}</button>
                      : <span>No free copy found</span>}
                  {x.link && <a href={x.link} target="_blank" rel="noreferrer">About it</a>}</div></li> })}</ul></section>)}
          {!all.length && <Status>No new reading was confirmed for this project.</Status>}
          <p className="meta small">Every title here was found in a public catalogue. {d.dropped.unknown > 0 && `${plural(d.dropped.unknown, 'suggestion')} could not be confirmed and ${d.dropped.unknown === 1 ? 'was' : 'were'} left out. `}
            {d.dropped.offline > 0 && `${d.dropped.offline} could not be checked because the catalogue did not answer; analyse again to retry. `}
            “Add to library” appears only where a free copy is offered openly.</p></>}

        {tab === 'review' && <section>
          <div className="draft"><p>{r ? `Reviewed ${new Date(r.at * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Added new books since? Review again to use them.`
            : `Claude reads ${plural(d.review_files.length, 'important file')} and cites pages from your library, including anything you just added.`}</p>
            <button className="main" disabled={busy} onClick={() => work.run(`/repos/${id}/review`)}>{r ? 'Review again' : 'Review the code'}</button></div>
          {r && <>
            <div className="prose" dangerouslySetInnerHTML={html(r.summary)} />
            {r.findings.map((f, i) => <article className="finding" key={i}><h3><em className={f.severity}>{f.severity}</em>{f.title}</h3>
              <a className="file" href={gh(d, f.file, f.line)} target="_blank" rel="noreferrer">{f.file}:{f.line}</a>
              <pre>{f.code.split('\n').map((l, k) => <span key={k} className={f.from + k === f.line ? 'hit-line' : ''}><i>{f.from + k}</i>{l.replaceAll('\t', '    ') + '\n'}</span>)}</pre>
              <div className="prose" dangerouslySetInnerHTML={html(f.problem)} />
              <div className="prose" dangerouslySetInnerHTML={html('**Fix.** ' + f.fix)} /><Refs list={f.refs} r={r} open={open} says={f.says} />
              {!f.refs.length && <p className="meta small">No page in your library explains this one.</p>}</article>)}
            {!r.findings.length && <p>No problems were found in the files that were read.</p>}
            {r.good.length > 0 && <><h3>Done well</h3>{r.good.map((g, i) => <div key={i} className="good"><div className="prose" dangerouslySetInnerHTML={html(g.text)} /><Refs list={g.refs} r={r} open={open} /></div>)}</>}
            <p className="meta small">Files read: {r.files.join(', ')}. {r.cut.length > 0 && `Only the first part of ${r.cut.join(', ')} was read. `}The code was read, not run, so check each point before acting on it.
              {r.lost > 0 && ` ${plural(r.lost, 'point')} did not match a real line of code and ${r.lost === 1 ? 'was' : 'were'} left out.`}</p></>}
        </section>}
      </>}
    </main>
    <aside>{src ? <><div className="src"><div><a href={`#/book/${src.book}/${src.page}`}>{src.title}</a><small>{src.why}</small></div>
      <div className="turn"><button aria-label="Previous page" disabled={src.page <= 1} onClick={() => setSrc({ ...src, page: src.page - 1 })}>‹</button><span>p. {src.page}</span>
        <button aria-label="Next page" onClick={() => setSrc({ ...src, page: src.page + 1 })}>›</button></div></div>
      <PdfPage book={src.book} page={src.page} /></> : <Status>Pages from your books open here.</Status>}</aside>
  </div>
}

const Refs = ({ list, r, open, says = {} }) => list.length > 0 && <ul className="refs">{list.map(n => r.refs.find(x => x.n === n)).filter(Boolean).map(x =>
  <li key={x.n}><button onClick={() => open(x, says[x.n] || x.topic)}>{x.title}, p. {x.page}</button>{says[x.n] && <span>{says[x.n]}</span>}</li>)}</ul>

// Work started in another tab, or before the page was reloaded, is still followed.
function Watch({ step, own, reload }) {
  useEffect(() => { if (own) return; const t = setInterval(reload, 3000); return () => clearInterval(t) }, [own, reload])
  return <p role="status" className="building">{step}… This takes a few minutes. You can leave this page.</p>
}
