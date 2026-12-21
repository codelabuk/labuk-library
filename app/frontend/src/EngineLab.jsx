import { useState } from 'react'
import { api, num, Pick, plural, Status, useApi, useKept } from './lib'
import { useJob } from './Study'

const ENGINES = [['labukdb', 'labukDB'], ['duckdb', 'DuckDB'], ['sqlite', 'SQLite']]
const NAME = Object.fromEntries(ENGINES)
const ABOUT = { yours: 'Your learning data', sample: 'Sample, never changes', benchmark: 'Benchmark, your pages repeated' }
const when = (s) => new Date(s * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
const ms = (x) => x == null ? '–' : `${x < 10 ? x.toFixed(1) : num(Math.round(x))} ms`

export function EngineLab() {
  const { data: d, error, reload } = useApi('/lab')
  return <main className="page lab-page"><h1>labukDB Lab</h1>
    <p className="lede">Test labukDB on your library's own data, next to DuckDB and SQLite, and see what to improve.</p>
    {!d ? <Status error={error} /> : <>
      <p className="meta">labukDB built {d.build ? when(d.build) : 'never'}{d.duckdb ? `, DuckDB ${d.duckdb}` : ', DuckDB not installed'}.</p>
      <h2>Query</h2><Query tables={d.tables} done={reload} />
      <h2>Benchmark</h2><Bench d={d} reload={reload} />
      <h2>Harder SQL</h2><Checks done={reload} />
      <h2>Issues <span>{num(d.issues.length)} found by queries, {num(d.known.length)} by hand</span></h2><Issues d={d} reload={reload} />
      <h2>Under the hood</h2><Hood /></>}
  </main>
}

function Query({ tables, done }) {
  const [sql, setSql] = useKept('lab-sql', 'SELECT grp, COUNT(slug) AS concepts, SUM(pages) AS pages FROM concepts GROUP BY grp ORDER BY grp')
  const [r, setR] = useState(null), [busy, setBusy] = useState(''), [fail, setFail] = useState('')
  const ask = (compare) => {
    setBusy(compare ? 'all' : 'one'); setFail(''); setR(null)
    api('/lab/query', 'POST', { sql, compare }).then(x => { setR(x); if (x.wrong) done() }, x => setFail(x.message)).finally(() => setBusy(''))
  }
  return <form onSubmit={e => { e.preventDefault(); ask(false) }} className="write">
    <textarea className="sql" aria-label="SQL" spellCheck={false} value={sql} onChange={e => setSql(e.target.value)} />
    <p className="pair"><button className="main" disabled={!!busy}>{busy === 'one' ? 'Running…' : 'Run on labukDB'}</button>
      <button type="button" disabled={!!busy} onClick={() => ask(true)}>{busy === 'all' ? 'Running all three…' : 'Compare all three'}</button></p>
    {fail && <p className="bad" role="alert">{fail}</p>}
    {r?.answers.sqlite && <Verdict r={r} />}
    {r && <div className={r.answers.sqlite ? 'two' : ''}>{ENGINES.filter(([k]) => r.answers[k]).map(([k, name]) => <Answer key={k} name={name} a={r.answers[k]} />)}</div>}
    <details className="unfold"><summary>Tables you can use</summary>{Object.entries(ABOUT).map(([k, name]) => { const list = tables.filter(t => t.about === k); return list.length > 0 && <div key={k}><h3>{name}</h3>
      <ul className="names">{list.map(t => <li key={t.name}><code>{t.name}</code> {t.columns.join(', ')}</li>)}</ul></div> })}
      <p className="meta small">Only SELECT works here. The benchmark tables appear after you run a benchmark of that size.</p></details></form>
}

function Verdict({ r }) {
  const others = Object.entries(r.same), agree = others.filter(([, ok]) => ok).map(([k]) => NAME[k]), not = others.filter(([, ok]) => !ok).map(([k]) => NAME[k])
  const [mark, text] = !others.length ? ['', r.answers.labukdb.error ? 'No engine could run it, so the query probably has a mistake.' : 'Only labukDB could run it, so there is nothing to compare with.']
    : !agree.length ? ['is-wrong', r.answers.labukdb.error ? `✗ ${not.join(' and ')} can run this and labukDB cannot. Added to the issues below.` : `✗ labukDB's answer differs from ${not.join(' and ')}. Added to the issues below.`]
      : not.length ? ['is-right', `✓ labukDB agrees with ${agree[0]}. ${not[0]} gives a different answer, so the two read this SQL differently.`]
        : ['is-right', agree.length > 1 ? '✓ All three gave the same answer.' : `✓ labukDB and ${agree[0]} gave the same answer.`]
  return <p role="status"><b className={mark}>{text}</b></p>
}

function Answer({ name, a }) {
  const cols = a.rows[0] ? Object.keys(a.rows[0]) : []
  return <section aria-label={`Answer from ${name}`}><h3>{name} <small>{a.error ? 'no answer' : `${plural(a.total, 'row')} in ${a.ms} ms`}</small></h3>
    {a.error && <p className="bad">{a.error}</p>}{!a.error && !a.total && <p>No rows matched.</p>}
    {cols.length > 0 && <div className="scroll prose"><table><thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{a.rows.map((x, i) => <tr key={i}>{cols.map(c => <td key={c}>{x[c] == null ? '–' : String(x[c])}</td>)}</tr>)}</tbody></table></div>}
    {a.total > a.rows.length && <p className="meta small">Showing the first {a.rows.length}.</p>}</section>
}

function Bench({ d, reload }) {
  const [size, setSize] = useKept('lab-size', '100k'), job = useJob(reload)
  const [now, before] = d.runs[size] || []
  return <>
    <p>Times seven typical queries on your book pages, repeated up to the size you pick. labukDB and DuckDB read the same Parquet files with the same memory limit; SQLite has its own copy.</p>
    <div className="pair"><Pick label="Rows" value={size} set={setSize} options={Object.entries(d.sizes).map(([k, n]) => [k, `${num(n)} rows`])} />
      <button className="main" disabled={job.busy} onClick={() => job.run('/lab/bench', { size })}>{job.busy ? 'Running…' : 'Run benchmark'}</button>
      <span role="status">{job.busy && job.job.step}{job.job?.state === 'failed' && <span className="bad">{job.job.step}</span>}</span></div>
    {now ? <><div className="scroll prose"><table className="bench"><thead><tr><th>Query</th>{ENGINES.map(([k, n]) => <th key={k}>{n}</th>)}<th>labukDB before</th></tr></thead>
      <tbody>{now.results.map(q => { const best = Math.min(...Object.values(q.ms).filter(x => x != null)), was = before?.results.find(x => x.name === q.name)?.ms.labukdb
        return <tr key={q.name}><th scope="row" title={q.sql}>{q.name}<small>{q.uses}{q.what && !q.error.labukdb && <b className="is-wrong"> ✗ wrong answer</b>}</small></th>
          {ENGINES.map(([k]) => <td key={k}>{q.error[k] ? <b className="is-wrong" title={q.error[k]}>✗ failed</b> : q.ms[k] === best ? <b>{ms(q.ms[k])}</b> : ms(q.ms[k])}</td>)}
          <td>{ms(was)}</td></tr> })}</tbody></table></div>
      {now.results.filter(q => q.error.labukdb).map(q => <p className="bad" key={q.name}>{q.name}: {q.error.labukdb}</p>)}
      <p className="meta small">Run {when(now.at)}. The fastest is in bold. Each time is the middle of several runs after one warm-up, and includes sending the rows to this app; labukDB runs as a separate program, which costs it a few milliseconds each time.
        {before && ` "Before" is the run of ${when(before.at)}${before.build !== now.build ? ', with an earlier build of labukDB' : ', with the same build'}.`}</p></>
      : <p className="meta">No run at this size yet. A million rows takes about half a minute.</p>}</>
}

function Checks({ done }) {
  const [run, setRun] = useState(null), [busy, setBusy] = useState(false), [fail, setFail] = useState('')
  const test = () => { setBusy(true); setFail(''); api('/lab/check', 'POST', {}).then(r => { setRun(r); done() }, x => setFail(x.message)).finally(() => setBusy(false)) }
  return <><p>Runs a fixed set of queries on small sample tables that never change, so an issue goes away only when labukDB really answers it correctly.</p>
    <p><button className="main" disabled={busy} onClick={test}>{busy ? 'Running…' : 'Test labukDB'}</button></p>
    {fail && <p className="bad" role="alert">{fail}</p>}
    {run && <><p role="status"><b>{run.questions.filter(q => q.ok).length} of {run.questions.length} passed.</b> {run.leaked ? `${num(run.leaked)} bytes of memory were not given back.` : 'No memory was left behind.'}</p>
      <details className="unfold"><summary>Every query and its result</summary><Asked list={run.questions} /></details></>}</>
}

function Issues({ d, reload }) {
  const [fail, setFail] = useState('')
  const clear = (x) => api(`/lab/issues/${x.id}`, 'DELETE').then(reload, y => setFail(y.message))
  return <>{fail && <p className="bad" role="alert">{fail}</p>}
    {d.issues.length > 0 ? <ul className="issues">{d.issues.map(x => <li key={x.id}><b>{x.name}</b><p>{x.what}</p>{x.sql && <code>{x.sql}</code>}
      <small>{x.what.startsWith('Different') && `labukDB: ${x.labukdb.slice(0, 160)} Expected: ${x.sqlite.slice(0, 160)}. `}Seen {plural(x.times, 'time')}, last {when(x.last)}. <button onClick={() => clear(x)}>Clear</button></small></li>)}</ul>
      : <p>No query has failed. Run the test above to look for some.</p>}
    <details className="unfold"><summary>Written down by hand ({d.known.length})</summary><ul className="issues">{d.known.map(x => <li key={x.name}><b>{x.name}</b><p>{x.what}</p></li>)}</ul></details></>
}

function Hood() {
  const [open, setOpen] = useState(false)
  return <details className="unfold" onToggle={e => e.currentTarget.open && setOpen(true)}><summary>The queries behind Progress, and the Delta logs</summary>{open && <Engine />}</details>
}

function Engine() {
  const { data, error, reload } = useApi('/progress'), e = data?.engine
  if (!e) return <Status error={error}>Bringing labukDB's tables up to date…</Status>
  if (!e.on) return <div className="draft"><p>labukDB did not start: {e.trouble}</p><button onClick={reload}>Try again</button></div>
  return <><Asked list={e.questions} />
    <div className="logs">{e.tables.map(t => <div key={t.name}><h3>{t.name} <small>{plural(t.rows, 'row')}</small></h3>
      <ol className="log">{t.log.map(v => <li key={v.version}><b>{String(v.version).padStart(5, '0')}.json</b> {v.operation}{v.added > 0 && <i className="ad"> + {plural(v.added, 'file')}</i>}{v.removed > 0 && <i className="rm"> − {plural(v.removed, 'file')}</i>}</li>)}</ol></div>)}</div></>
}

const Asked = ({ list }) => <ul className="issues">{list.map(q => <li key={q.name}><b><em className={q.ok ? 'is-right' : 'is-wrong'}>{q.ok ? '✓ Same' : '✗ Failed'}</em> {q.name}</b>
  <small>{q.uses}, {plural(q.rows, 'row')}, {q.ms} ms</small>{q.what && <p>{q.what}</p>}<code>{q.sql}</code></li>)}</ul>
