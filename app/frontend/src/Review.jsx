import { useEffect, useRef, useState } from 'react'
import { api, go, num, Pick, plural, Status, useApi, useKept } from './lib'
import { useJob } from './Study'

const enc = encodeURIComponent
const KIND = { video: 'Videos', book: 'Books and papers', article: 'Articles', repo: 'Repos' }
const outside = (to) => /^https?:/.test(to) ? { href: to, target: '_blank', rel: 'noreferrer' } : { href: to }

/** "Quiz me on this", for a book chapter, an article, a commit report or a repository. */
export function QuizMe({ kind, of, page, what }) {
  const { data: q, reload } = useApi(`/quiz?kind=${kind}&ref=${enc(of)}${page ? `&page=${page}` : ''}`)
  const work = useJob(j => { reload(); if (j.state === 'done') go(`/review/${kind}/${enc(j.ref)}`) })
  const busy = work.busy || !!q?.working
  useEffect(() => { // questions being written since before this page was opened
    if (!q?.working || work.busy) return
    const t = setTimeout(reload, 3000)
    return () => clearTimeout(t)
  }, [q, work.busy])
  const make = () => work.run('/quiz', { kind, ref: of, page })
  return <div className="draft quiz-me"><div><b>Quiz me on this {what}</b>
    <p role="status" className={work.job?.state === 'failed' ? 'bad' : ''}>{busy ? (work.job?.step || q.working) + '…' : work.job?.state === 'failed' ? work.job.step
      : q?.questions ? `${plural(q.questions, 'question')}, ${q.due} due now.` : 'Claude writes about six questions from the text, in under a minute.'}</p></div>
    <div className="pair">{q?.questions > 0 && <a className="button main" href={`#/review/${kind}/${enc(q.ref)}`}>Start</a>}
      <button className={q?.questions ? '' : 'main'} disabled={busy} onClick={make}>{q?.questions ? 'Write more' : 'Write questions'}</button></div></div>
}

export function Review({ kind, of }) {
  const [only, setOnly] = useState(''), [now, setNow] = useKept('review-now', false), [how, setHow] = useKept('review-how', 'choose')
  const [again, setAgain] = useState(0)
  const path = of ? `/review?kind=${kind}&ref=${enc(of)}` : `/review?kind=${only}&now=${now}`
  return <main className="quiz">
    {!of && <Filters only={only} setOnly={setOnly} now={now} setNow={setNow} path={path} key={path + again} />}
    <div className="how"><Pick label="How to answer" value={how} set={setHow} options={[['choose', 'Choose an answer'], ['write', 'Write my own']]} /></div>
    <Round key={path + '#' + again} path={path} of={of} how={how} more={() => setAgain(n => n + 1)} />
  </main>
}

function Filters({ only, setOnly, now, setNow, path }) {
  const { data } = useApi(path)
  const total = data ? Object.values(data.due).reduce((a, b) => a + b, 0) : 0
  return <div className="review-top">
    <div className="chips" role="group" aria-label="Source">{[['', 'Everything', total], ...Object.entries(KIND).map(([k, name]) => [k, name, data?.due[k] || 0])].map(([k, name, n]) =>
      <button key={k} aria-pressed={only === k} onClick={() => setOnly(k)}>{name} <small>{data && num(n)}</small></button>)}</div>
    <label className="check"><input type="checkbox" checked={now} onChange={e => setNow(e.target.checked)} /> Only what I am reading, watching or studying now</label>
    {data?.paused > 0 && <p className="meta small">{plural(data.paused, 'question')} waiting, because you set {data.paused === 1 ? 'its' : 'their'} source aside.</p>}
  </div>
}

const VERDICT = { right: 'Right.', partly: 'Partly right.', wrong: 'Not quite.' }

function Round({ path, of, how, more }) {
  const { data, error } = useApi(path)
  const [i, setI] = useState(0), [pick, setPick] = useState(null), [result, setResult] = useState(null), [text, setText] = useState('')
  const [score, setScore] = useState(0), [marks, setMarks] = useState([]), [fail, setFail] = useState(''), [waiting, setWaiting] = useState(false), [list, setList] = useState(false)
  const next = useRef()
  useEffect(() => { if (result) next.current?.focus({ preventScroll: true }) }, [result])
  if (!data) return <Status error={error} />
  const card = data.cards[i], total = data.cards.length
  const told = (r) => { setWaiting(false); setResult(r); setMarks(m => [...m, r.verdict]); if (r.right) setScore(s => s + 1) }
  const wrong = (e) => { setWaiting(false); setPick(null); setFail(e.message) }
  const choose = (n) => { setPick(n); setFail(''); api(`/review/${card.id}`, 'POST', { choice: n }).then(told, wrong) }
  const check = (e) => { e.preventDefault(); setFail(''); setWaiting(true); api(`/review/${card.id}/write`, 'POST', { text }).then(told, wrong) }
  const on = () => { setI(i + 1); setPick(null); setResult(null); setText(''); setList(false); window.scrollTo(0, 0) }
  if (!card) return <><h1>{total ? `${score} of ${total} right` : 'Nothing to review here today'}</h1>
    <p>{total ? 'Missed questions come back in ten minutes, partly right ones tomorrow. The rest come back after a longer gap each time.'
      : data.next ? `Your next question is due ${new Date(data.next * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.`
        : 'Open a book chapter, an article or a repository and press “Quiz me on this” to add questions.'}</p>
    <p className="pair">{total > 0 && <button onClick={more}>{of ? 'Go again' : 'Look for more'}</button>}
      {of && total > 0 && <a className="button" {...outside(data.cards[0].to)}>Back to the source</a>}<a className="button" href="#/progress">See your progress</a></p></>
  const writing = how === 'write' && !list && pick === null
  return <>
    <header className="ask">
      <div className="dots" aria-hidden="true">{data.cards.map((c, n) => <i key={c.id} className={marks[n] || (n === i ? 'now' : '')} />)}</div>
      <p>Question {i + 1} of {total}, from <a {...outside(card.to)}>{card.title}</a></p>
      <h1>{card.q}</h1></header>
    {writing ? <form onSubmit={check} className="write">
      <textarea aria-label="Your answer" value={text} disabled={waiting || !!result} onChange={e => setText(e.target.value)} maxLength={4000} placeholder="Explain it as you would in an interview" />
      {!result && <div className="pair"><button className="main" disabled={waiting || text.trim().length < 3}>{waiting ? 'Claude is reading your answer…' : 'Check my answer'}</button>
        <button type="button" disabled={waiting} onClick={() => setList(true)}>Show the options</button></div>}</form>
      : <div className="options">{card.options.map((o, n) => <button key={n} disabled={pick !== null || waiting || !!result} onClick={() => choose(n)}
        className={result ? (n === result.answer ? 'right' : n === pick ? 'wrong' : '') : ''}>{o}</button>)}</div>}
    {fail && <p className="bad" role="alert">{fail}</p>}
    {result && <div className="verdict" role="status">
      <p><b className={'is-' + result.verdict}>{VERDICT[result.verdict]}</b> {result.missing ? result.good : result.why}</p>
      {result.missing?.length > 0 && <><p><b>To add or correct</b></p><ul>{result.missing.map(m => <li key={m}>{m}</li>)}</ul></>}
      {result.missing && <p><b>A good answer.</b> {card.options[result.answer].replace(/\.$/, '')}. {result.why}</p>}
      {result.quote && <blockquote>{result.quote}<footer>{result.source?.to ? <a {...outside(result.source.to)}>{result.source.name}</a> : result.source?.name}</footer></blockquote>}
      <p className="meta">{result.days ? `Back in ${plural(result.days, 'day')}.` : 'Back in ten minutes.'}</p>
      <button className="main" ref={next} onClick={on}>{i + 1 < total ? 'Next question' : 'See the result'}</button></div>}
  </>
}
