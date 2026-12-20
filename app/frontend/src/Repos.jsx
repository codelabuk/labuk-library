import { useEffect, useState } from 'react'
import { api, go, html, Pick, plural, Snippet, Standing, Status, useApi } from './lib'
import { Commits, Finds, gh, Map_, Past, Refs, Report } from './Commits'
import PdfPage from './Pdf'
import { useJob } from './Study'
import { QuizMe } from './Review'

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
    <div className="page">{[['reading', 'In progress'], ['done', 'Finished'], ['none', 'Not started']].map(([k, name]) => [name, data.filter(r => r.state === k)]).filter(([, list]) => list.length).map(([name, list]) => <section key={name}>
      <h2>{name} <span>{list.length}</span></h2>
      <div className="tiles">{list.map(r => <div className="tile" key={r.id}><a href={`#/repos/${r.id}`}><b>{r.id}</b>
        <p className="three">{r.about || r.error || 'Not analysed yet.'}</p>
        <small><span>{(r.languages || []).slice(0, 2).join(', ')}</span><span>{r.sha ? `${plural(r.topics, 'topic')}, ${r.papers + r.books} to read` : ''}{r.findings != null && `, ${plural(r.findings, 'finding')}`}</span></small></a>
        <Standing kind="repo" of={r.id} state={r.state} done={reload} /></div>)}</div></section>)}
      {!data.length && <p>None yet. Try a project you use at work, or one from a company you want to join.</p>}</div>
  </main>
}

export function Repo({ id, first, item }) {
  const { data: d, error, reload } = useApi(`/repos/${id}`)
  const [tab, setTab] = useState(first || 'topics'), [src, setSrc] = useState(null), [sure, setSure] = useState(false), [bad, setBad] = useState('')
  const work = useJob(j => { reload(); if (j.state === 'done' && j.report) go(`/repos/${id}/commits/${j.report}`) }), get = useJob(reload)
  useEffect(() => { if (first) setTab(first) }, [first, item])
  const show = (t) => { setTab(t); history.replaceState(null, '', `#/repos/${id}/${t}`); window.dispatchEvent(new HashChangeEvent('hashchange')) }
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
  return <div className={['map', 'past'].includes(tab) ? 'study repo wide' : 'study repo'}>
    <main>
      <header className="study-head">
        <div className="head-row"><a href="#/repos">Repos</a>
          {sure ? <><span>Delete this analysis? Books you added stay.</span><button className="main" onClick={drop}>Yes, delete</button><button onClick={() => setSure(false)}>Cancel</button></>
            : <><button disabled={busy} onClick={() => work.run(`/repos/${id}/analyse`)}>Analyse again</button><button onClick={() => setSure(true)}>Delete…</button></>}</div>
        <h1>{d.id}</h1>
        <p className="meta"><a href={`https://github.com/${d.id}`} target="_blank" rel="noreferrer">Open on GitHub</a>
          {d.sha && `, ${d.languages.join(', ')}, ${plural(d.commits, 'commit')} read since ${d.since}`}</p>
        {d.sha && <Standing kind="repo" of={d.id} state={d.state} done={reload} />}
        {busy && <Watch step={step} own={work.busy} reload={reload} />}
        {work.job?.state === 'failed' && <p className="bad" role="alert">{work.job.step}</p>}{bad && <p className="bad" role="alert">{bad}</p>}
        {!d.sha && !busy && <p className="bad">{d.error || 'This repository has not been analysed yet.'}</p>}
      </header>
      {d.sha && <>
        {!item && !['map', 'past'].includes(tab) && <div className="prose" dangerouslySetInnerHTML={html(`${d.about}\n\n**What the commits show.** ${d.history}`)} />}
        {!item && tab === 'topics' && <QuizMe kind="repo" of={d.id} what="project" />}
        <Pick label="Section" value={tab} set={show} options={[['topics', 'In your library'], ['new', `New to read (${all.length})`], ['review', 'Project review'], ['commits', 'Commits'], ['past', 'History'], ['map', 'Map']]} />

        {tab === 'topics' && d.topics.map(t => <section key={t.name}><h2>{t.name}</h2><div dangerouslySetInnerHTML={html(t.why)} />
          {t.files.length > 0 && <p className="tags">{t.files.map(f => <a key={f} className="file" href={gh(id, d.sha, f)} target="_blank" rel="noreferrer">{f}</a>)}</p>}
          <ol className="sources">{t.pages.map(p => <li key={p.book_id + '-' + p.page}><button aria-current={src?.book === p.book_id && src?.page === p.page || undefined} onClick={() => open(p, t.name)}>
            <span><b>{p.title}</b> p. {p.page}<small><Snippet text={p.snippet} /></small></span></button></li>)}</ol>
          {!t.pages.length && <p className="weak">Your library does not cover this yet. {all.some(x => x.topic === t.name)
            ? <button onClick={() => show('new')}>See what to read</button> : 'No reading was found for it either.'}</p>}</section>)}

        {tab === 'new' && <>
          {[['papers', 'Papers', 'paper'], ['books', 'Books', 'book']].map(([key, name, kind]) => d[key].length > 0 && <section key={key}><h2>{name}</h2>
            <Finds items={d[key].map((x, n) => ({ ...x, n }))} kind={kind} path={`/repos/${id}/download`} get={get} /></section>)}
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
              <a className="file" href={gh(id, d.sha, f.file, f.line)} target="_blank" rel="noreferrer">{f.file}:{f.line}</a>
              <pre>{f.code.split('\n').map((l, k) => <span key={k} className={f.from + k === f.line ? 'hit-line' : ''}><i>{f.from + k}</i>{l.replaceAll('\t', '    ') + '\n'}</span>)}</pre>
              <div className="prose" dangerouslySetInnerHTML={html(f.problem)} />
              <div className="prose" dangerouslySetInnerHTML={html('**Fix.** ' + f.fix)} /><Refs list={f.refs} r={r} open={open} says={f.says} />
              {!f.refs.length && <p className="meta small">No page in your library explains this one.</p>}</article>)}
            {!r.findings.length && <p>No problems were found in the files that were read.</p>}
            {r.good.length > 0 && <><h3>Done well</h3>{r.good.map((g, i) => <div key={i} className="good"><div className="prose" dangerouslySetInnerHTML={html(g.text)} /><Refs list={g.refs} r={r} open={open} /></div>)}</>}
            <p className="meta small">Files read: {r.files.join(', ')}. {r.cut.length > 0 && `Only the first part of ${r.cut.join(', ')} was read. `}The code was read, not run, so check each point before acting on it.
              {r.lost > 0 && ` ${plural(r.lost, 'point')} did not match a real line of code and ${r.lost === 1 ? 'was' : 'were'} left out.`}</p></>}
        </section>}

        {tab === 'commits' && (item ? <Report key={item} id={d.id} item={item} open={open} busy={busy} work={work} /> : <Commits id={d.id} d={d} busy={busy} work={work} />)}
        {tab === 'past' && <Past id={d.id} d={d} busy={busy} work={work} />}
        {tab === 'map' && <Map_ id={d.id} sha={d.sha} />}
      </>}
    </main>
    <aside>{src ? <><div className="src"><div><a href={`#/book/${src.book}/${src.page}`}>{src.title}</a><small>{src.why}</small></div>
      <div className="turn"><button aria-label="Previous page" disabled={src.page <= 1} onClick={() => setSrc({ ...src, page: src.page - 1 })}>‹</button><span>p. {src.page}</span>
        <button aria-label="Next page" onClick={() => setSrc({ ...src, page: src.page + 1 })}>›</button></div></div>
      <PdfPage book={src.book} page={src.page} /></> : <Status>Pages from your books open here.</Status>}</aside>
  </div>
}

// Work started in another tab, or before the page was reloaded, is still followed.
function Watch({ step, own, reload }) {
  useEffect(() => { if (own) return; const t = setInterval(reload, 3000); return () => clearInterval(t) }, [own, reload])
  return <p role="status" className="building">{step}… This takes a few minutes. You can leave this page.</p>
}
