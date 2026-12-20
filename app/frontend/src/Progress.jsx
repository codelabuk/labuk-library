import { useState } from 'react'
import { api, Bar, Dot, hue, num, Pick, plural, Status, useApi } from './lib'
import { useJob } from './Study'

const KINDS = { section_read: 'Topic understood', quiz_answer: 'Question answered', book_read: 'Book opened', study_built: 'Study page built', article_read: 'Article read', quiz_made: 'Questions written', finished: 'Finished' }
const THINGS = { book: 'Books and papers', video: 'Videos', repo: 'Repos', article: 'Articles' }
const pct = (x) => `${Math.round(x * 100)}%`
const day = (s) => new Date(s + 'T12:00').toLocaleDateString([], { day: 'numeric', month: 'short' })
const when = (s) => new Date(s * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

export function Progress() {
  const quick = useApi('/progress?engine=false'), full = useApi('/progress') // SQLite answers at once, labukDB a moment later
  const sort = useJob(() => { quick.reload(); full.reload() })
  const p = full.data || quick.data
  if (!p) return <main className="page"><h1>Progress</h1><Status error={quick.error || full.error} /></main>
  const week = p.weeks.at(-1), started = p.groups.reduce((n, g) => n + g.touched, 0), all = p.groups.reduce((n, g) => n + g.concepts, 0)
  return <main className="page progress"><h1>Progress</h1>
    <h2>What to study next</h2>
    <ol className="todo">{p.next.map(x => <li key={x.do}><a href={x.to}><b>{x.do}</b><span>{x.why}</span></a></li>)}</ol>
    {!p.next.length && <p>Nothing is waiting. Pick any book or video.</p>}

    <h2>This week</h2>
    <dl className="kinds">
      <div><dt>Pages read</dt><dd>{num(week.pages)}</dd></div>
      <div><dt>Questions answered</dt><dd>{num(week.answers)}</dd>{week.answers > 0 && <small>{pct(week.correct / week.answers)} right</small>}</div>
      <div><dt>Days with study</dt><dd>{week.days}<em> of 7</em></dd></div>
      <div><dt>Concepts started</dt><dd>{started}<em> of {all}</em></dd>{p.new > 0 && <small>{p.new} new in seven days</small>}</div></dl>
    <Weeks list={p.weeks} />

    <h2>Finished</h2>
    <dl className="kinds">{Object.entries(THINGS).map(([k, name]) => <div key={k}><dt>{name}</dt><dd>{num(p.done[k])}</dd></div>)}</dl>
    {p.finished.length > 0 && <details className="unfold"><summary>What you finished</summary>{p.finished.map(x => <a className="line" key={x.to} href={x.to} {...(x.to.startsWith('http') && { target: '_blank', rel: 'noreferrer' })}><b>{x.title}</b><span>{when(x.at)}</span></a>)}</details>}

    <h2>Weak spots <span>from your latest answer to each question</span></h2>
    {p.unsorted > 0 && <div className="draft"><p>{sort.busy ? sort.job.step + '…' : `${plural(p.unsorted, 'question')} not linked to a concept yet, so those answers do not count here.`}
      {sort.job?.state === 'failed' && <span className="bad"> {sort.job.step}</span>}</p><button disabled={sort.busy} onClick={() => sort.run('/quiz/sort')}>Link them with Claude</button></div>}
    {p.weak.length ? <div className="scores">{p.weak.slice(0, 8).map(w => <Score key={w.slug} w={w} />)}</div>
      : <p>{p.strong.length ? 'None right now. Every concept you were asked about is at 70% or more.' : 'Answer some questions in Review and the concepts you miss show up here.'}</p>}
    {p.strong.length > 0 && <details className="unfold"><summary>{plural(p.strong.length, 'concept')} you know well</summary><div className="scores">{p.strong.map(w => <Score key={w.slug} w={w} />)}</div></details>}

    <h2>Coverage by subject</h2>
    <p className="meta">A concept is started once you read a page on it, finish a topic or answer a question. Open a subject to see what is left.</p>
    <div className="cover-list">{p.groups.map(g => <details key={g.name} style={hue(g.name)}><summary><b><Dot of={g.name} />{g.name}</b><Bar thick done={g.touched} of={g.concepts} />
      <span>{g.touched} of {g.concepts}</span><span>{plural(g.pages, 'page')}</span><span>{g.score == null ? 'no answers' : pct(g.score) + ' right'}</span></summary>
      {g.missing.length ? <p className="left">Not started: {g.missing.map(m => <a key={m.slug} className="button" href={`#/concept/${m.slug}`}>{m.name}</a>)}</p> : <p>You have started every concept here.</p>}</details>)}</div>

    <h2>Recent</h2>
    {p.recent.map(r => {
      const line = <><b>{r.title || r.ref}</b><span>{KINDS[r.kind] || r.kind}{r.kind === 'quiz_answer' && (r.value === 1 ? ', right' : r.value ? ', partly right' : ', missed')}, {when(r.ts)}</span></>
      return r.to ? <a className="line" key={r.id} href={r.to}>{line}</a> : <p className="line" key={r.id}>{line}</p>
    })}

    <h2>labukDB <span>the engine behind this page</span></h2>
    {full.data ? <Engine e={full.data.engine} reload={full.reload} /> : <Status error={full.error}>Starting labukDB and bringing its tables up to date…</Status>}
  </main>
}

const Score = ({ w }) => <a href={`#/concept/${w.slug}`} style={hue(w.group)}><b><Dot of={w.group} />{w.name}</b><Bar done={w.score} of={1} />
  <span>{pct(w.score)}, {plural(w.answers, 'answer')}{w.was != null && w.was !== w.score && `, was ${pct(w.was)} a week ago`}</span></a>

function Weeks({ list }) {
  const [what, setWhat] = useState('pages'), [on, setOn] = useState(null)
  const max = Math.max(...list.map(w => w[what]), 1), w = list[on ?? list.length - 1]
  const name = { pages: ['page', 'pages'], answers: ['question', 'questions'] }[what]
  return <figure className="weeks">
    <figcaption><Pick label="Show" value={what} set={setWhat} options={[['pages', 'Pages read'], ['answers', 'Questions answered']]} />
      <p role="status"><b>{plural(w[what], ...name)}</b> in the week of {day(w.week)}{what === 'answers' && w.answers > 0 && `, ${pct(w.correct / w.answers)} right`}</p></figcaption>
    <div className="days" onMouseLeave={() => setOn(null)}>{list.map((w, i) => <button key={w.week} className={i === on ? 'on' : ''} aria-label={`Week of ${day(w.week)}: ${plural(w[what], ...name)}`}
      onMouseEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>{w[what] === max && <span>{num(max)}</span>}<i style={{ height: `${w[what] / max * 84}%` }} /></button>)}</div>
    <p className="ends"><span>{day(list[0].week)}</span><span>This week</span></p>
  </figure>
}

function Engine({ e, reload }) {
  const [run, setRun] = useState(null), [busy, setBusy] = useState(false), [fail, setFail] = useState('')
  if (!e.on) return <div className="draft"><p>Everything above still works; SQLite answered it. labukDB did not: {e.trouble}</p><button onClick={reload}>Try again</button></div>
  const ok = e.questions.filter(q => q.ok).length
  const test = () => { setBusy(true); setFail(''); api('/progress/check', 'POST', {}).then(r => { setRun(r); reload() }, x => setFail(x.message)).finally(() => setBusy(false)) }
  const clear = (x) => api(`/progress/issues/${x.id}`, 'DELETE').then(reload, y => setFail(y.message))
  return <div className="engine">
    <p>It keeps your learning data in {plural(e.tables.length, 'Delta table')} and answered the {e.questions.length} queries above in {num(e.questions.reduce((n, q) => n + q.ms, 0))} ms.
      SQLite answers the same queries, and {ok === e.questions.length ? 'every answer matched' : `${e.questions.length - ok} did not match, so this page shows SQLite's answer for those`}.</p>
    {fail && <p className="bad" role="alert">{fail}</p>}
    <details className="unfold"><summary>The queries on this page</summary><Asked list={e.questions} /></details>
    <details className="unfold"><summary>Try harder SQL on your data</summary>
      <p>Runs a fixed set of queries that labukDB may not support yet, and compares each with SQLite. Anything that fails goes into the list of issues below until it passes.</p>
      <p><button className="main" disabled={busy} onClick={test}>{busy ? 'Running…' : 'Test labukDB'}</button></p>
      {run && <><p role="status"><b>{run.questions.filter(q => q.ok).length} of {run.questions.length} passed.</b> {run.leaked ? `${num(run.leaked)} bytes of memory were not given back.` : 'No memory was left behind.'}</p><Asked list={run.questions} /></>}</details>
    <details className="unfold"><summary>Write a query</summary><Query names={e.tables.map(t => t.name)} done={reload} /></details>
    <details className="unfold"><summary>Issues found in labukDB ({e.issues.length})</summary>
      {e.issues.length ? <ul className="issues">{e.issues.map(x => <li key={x.id}><b>{x.name}</b><p>{x.what}</p>{x.sql && <code>{x.sql}</code>}
        <small>{x.what.startsWith('Different') && `labukDB: ${x.labukdb.slice(0, 160)} SQLite: ${x.sqlite.slice(0, 160)}. `}Seen {plural(x.times, 'time')}, last {when(x.last)}. <button onClick={() => clear(x)}>Clear</button></small></li>)}</ul>
        : <p>None so far. Run the test above to look for some.</p>}</details>
    <details className="unfold"><summary>Its tables and their logs</summary><div className="logs">{e.tables.map(t => <div key={t.name}><h3>{t.name} <small>{plural(t.rows, 'row')}</small></h3>
      <ol className="log">{t.log.map(v => <li key={v.version}><b>{String(v.version).padStart(5, '0')}.json</b> {v.operation}{v.added > 0 && <i className="ad"> + {plural(v.added, 'file')}</i>}{v.removed > 0 && <i className="rm"> − {plural(v.removed, 'file')}</i>}</li>)}</ol></div>)}</div></details>
  </div>
}

const Asked = ({ list }) => <ul className="issues">{list.map(q => <li key={q.name}><b><em className={q.ok ? 'is-right' : 'is-wrong'}>{q.ok ? '✓ Same' : '✗ Failed'}</em> {q.name}</b>
  <small>{q.uses}, {plural(q.rows, 'row')}, {q.ms} ms</small>{q.what && <p>{q.what}</p>}<code>{q.sql}</code></li>)}</ul>

function Query({ names, done }) {
  const [sql, setSql] = useState('SELECT grp, COUNT(slug) AS concepts, SUM(pages) AS pages FROM concepts GROUP BY grp ORDER BY grp')
  const [r, setR] = useState(null), [busy, setBusy] = useState(''), [fail, setFail] = useState('')
  const ask = (compare) => {
    setBusy(compare ? 'both' : 'one'); setFail(''); setR(null)
    api('/progress/query', 'POST', { sql, compare }).then(x => { setR(x); if (compare && !x.same) done() }, x => setFail(x.message)).finally(() => setBusy(''))
  }
  const said = r?.sqlite && (r.same ? ['is-right', '✓ Both gave the same answer.'] : r.sqlite.error ? ['', r.labukdb.error ? 'Both refused it, so the query probably has a mistake.' : 'SQLite could not run this one, so there is nothing to compare with.']
    : ['is-wrong', r.labukdb.error ? '✗ SQLite can run this and labukDB cannot. Added to the issues below.' : '✗ The answers differ. Added to the issues below.'])
  return <form onSubmit={e => { e.preventDefault(); ask(false) }} className="write"><p>Tables: {names.join(', ')}. Only SELECT works here.</p>
    <textarea className="sql" aria-label="SQL" spellCheck={false} value={sql} onChange={e => setSql(e.target.value)} />
    <p className="pair"><button className="main" disabled={!!busy}>{busy === 'one' ? 'Running…' : 'Run on labukDB'}</button>
      <button type="button" disabled={!!busy} onClick={() => ask(true)}>{busy === 'both' ? 'Running both…' : 'Compare with SQLite'}</button></p>
    {fail && <p className="bad" role="alert">{fail}</p>}
    {said && <p role="status"><b className={said[0]}>{said[1]}</b></p>}
    {r && <div className={r.sqlite ? 'two' : ''}><Answer name="labukDB" a={r.labukdb} />{r.sqlite && <Answer name="SQLite" a={r.sqlite} />}</div>}</form>
}

function Answer({ name, a }) {
  const cols = a.rows[0] ? Object.keys(a.rows[0]) : []
  return <section aria-label={`Answer from ${name}`}><h3>{name} <small>{a.error ? 'no answer' : `${plural(a.total, 'row')} in ${a.ms} ms`}</small></h3>
    {a.error && <p className="bad">{a.error}</p>}{!a.error && !a.total && <p>No rows matched.</p>}
    {cols.length > 0 && <div className="scroll prose"><table><thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{a.rows.map((x, i) => <tr key={i}>{cols.map(c => <td key={c}>{x[c] == null ? '–' : String(x[c])}</td>)}</tr>)}</tbody></table></div>}
    {a.total > a.rows.length && <p className="meta small">Showing the first {a.rows.length}.</p>}</section>
}
