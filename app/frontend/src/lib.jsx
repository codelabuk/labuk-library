import { useCallback, useEffect, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

export async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `The library returned an error (${r.status}).`)
  return data
}

export function useApi(path) {
  const [state, set] = useState({ path: null })
  const load = useCallback(() => {
    if (!path) return
    let live = true
    api(path).then(data => live && set({ path, data }), e => live && set({ path, error: e.message }))
    return () => { live = false }
  }, [path])
  useEffect(load, [load])
  const fresh = state.path === path
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload: load }
}

/** A choice remembered in this browser. */
export function useKept(key, initial) {
  const [v, set] = useState(() => { try { return JSON.parse(localStorage.getItem(key)) ?? initial } catch { return initial } })
  useEffect(() => localStorage.setItem(key, JSON.stringify(v)), [key, v])
  return [v, set]
}

export const go = (to) => { location.hash = to }
export const clock = (s) => {
  const m = Math.floor(s / 60), h = Math.floor(m / 60), p = (n) => String(n).padStart(2, '0')
  return h ? `${h}:${p(m % 60)}:${p(s % 60)}` : `${p(m)}:${p(s % 60)}`
}
export const num = (n) => Number(n || 0).toLocaleString()
export const two = (n) => String(n).padStart(2, '0')
// Folder names stay as they are on disk; these are only how the shelves read on screen.
const SHELVES = { DataEngineering: 'Data Engineering', Database: 'Databases', Deltalake: 'Delta Lake', Devops: 'DevOps', SoftSkills: 'Soft Skills', 'Machinelearing & Deeplearning': 'Machine Learning & Deep Learning' }
export const shelfName = (s) => SHELVES[s] || s
// One hue per subject, shared by shelves, video categories and concept groups. Red is kept for the main buttons.
const HUES = { Airflow: 195, Orchestration: 195, 'Artificial Intelligence': 300, 'AI & ML': 300, 'GenAI & NLP': 330, 'Machinelearing & Deeplearning': 285,
  DataEngineering: 255, 'Data Engineering': 255, Database: 155, Databases: 155, Databricks: 50, Deltalake: 220, 'Delta & lakehouse': 220, Devops: 240,
  'Infra, Orchestration & Observability': 240, 'Cloud, CI/CD & Platform Engineering': 210, Flink: 350, Streaming: 350, Hadoop: 95, Kafka: 320, Linux: 130, Python: 85,
  Spark: 62, SoftSkills: 10, 'Akka & Reactive Systems': 180, 'System Design': 270, 'Distributed systems': 270, 'Performance Engineering': 40, Programming: 110, 'Computer Science': 140, 'Query engines': 170, 'System design': 270, 'Data engineering': 255,
  'DevOps & Kubernetes': 240, 'Machine learning': 285, 'Generative AI': 330, MLOps: 25, 'AI/ML': 300, 'Books & Reading Priorities': 75 }
const GREY = ['Other', 'Open Source Notes', 'Interview Questions', 'Papers', 'Free Books', 'Videos']
/** Put on an element as its style; everything inside can then use var(--c). */
export const hue = (s) => {
  if (!s || GREY.includes(s)) return { '--c': 'oklch(62% .02 60)' }
  const h = HUES[s] ?? [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7)
  return { '--c': `oklch(63% .12 ${h})` }
}
export const Dot = ({ of }) => <i className="dot" style={hue(of)} aria-hidden="true" />
export const plural = (n, one, many = one + 's') => `${num(n)} ${n === 1 ? one : many}`

export function html(md, cites) {
  let out = marked.parse(md)
  out = out.replace(/<table>/g, '<div class="scroll"><table>').replace(/<\/table>/g, '</table></div>')
  if (cites) out = out.replace(/\s*\[\^(\d+)\]([.,;:)]*)/g, (_, n, end) =>
    `<span class="keep"><button class="cite" data-n="${n}" aria-label="Open source ${n}">${n}</button>${end}</span>`)
  return { __html: DOMPurify.sanitize(out) }
}

// Search snippets mark hits with control characters, so the text itself is never treated as markup.
export const Snippet = ({ text }) => text.split(/(\x01[^\x02]*\x02)/).map((part, i) =>
  part[0] === '\x01' ? <mark key={i}>{part.slice(1, -1)}</mark> : part)

export const Cover = ({ id, title }) => {
  const [bad, setBad] = useState(false)
  return bad ? <div className="cover blank">{title}</div>
    : <img className="cover" src={`/api/books/${id}/cover`} alt="" loading="lazy" onError={() => setBad(true)} />
}

export const Bar = ({ done, of, thick }) => <div className={thick ? 'meter thick' : 'meter'} aria-hidden="true"><i style={{ width: `${of ? done / of * 100 : 0}%` }} /></div>
export const Pick = ({ label, value, set, options }) => <div className="pick" role="group" aria-label={label}>{options.map(([v, text]) =>
  <button key={v} type="button" aria-pressed={v === value} onClick={() => set(v)}>{text}</button>)}</div>

/** The "…" menu of one video: build its page again, archive it or delete it. */
export function Manage({ video, title, page, build, busy, done }) {
  const box = useRef(), [sure, setSure] = useState(false), [fail, setFail] = useState('')
  const close = () => { if (box.current) box.current.open = false; setSure(false); setFail('') }
  useEffect(() => {
    const away = (e) => { if (box.current?.open && (e.key === 'Escape' || (e.type === 'pointerdown' && !box.current.contains(e.target)))) close() }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', away)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', away) }
  }, [])
  const set = (state) => api(`/videos/${video}/state`, 'PUT', { state }).then(() => { close(); done(state) }, e => setFail(e.message))
  const again = (writer) => { close(); build(writer) }
  return <details className="more" ref={box} onToggle={e => !e.currentTarget.open && setSure(false)}>
    <summary aria-label={`Options for ${title}`} title="Options">…</summary>
    <div>{sure ? <>
      <p>Delete {page ? 'this page, its transcript and its quiz' : 'this video from your list'}? Your own notes are kept. To only hide it, archive it.</p>
      <button className="main" onClick={() => set('deleted')}>Yes, delete</button><button onClick={() => setSure(false)}>Cancel</button></>
      : <>{page && <><button disabled={busy} onClick={() => again('claude')}>Build again with Claude</button>
        <button disabled={busy} onClick={() => again('draft')}>Build again as a quick draft</button></>}
      <button onClick={() => set('archived')}>Archive</button><button onClick={() => setSure(true)}>Delete…</button></>}
      {fail && <p className="bad" role="alert">{fail}</p>}</div>
  </details>
}

const DOING = { book: 'Reading', video: 'Watching', repo: 'Studying' }
/** Where you are with one thing, and the buttons that change it. `of` is a book's id, a video's id or a repository's name. */
export function Standing({ kind, of, state, done }) {
  const [busy, setBusy] = useState(false), [fail, setFail] = useState('')
  const set = (s) => { setBusy(true); api('/status', 'PUT', { kind, ref: String(of), state: s }).then(() => { setFail(''); done(s) }, e => setFail(e.message)).finally(() => setBusy(false)) }
  return <div className="standing"><span>{state === 'done' ? '✓ Finished' : state === 'reading' ? DOING[kind] : 'Not started'}</span>
    {state !== 'reading' && <button disabled={busy} onClick={() => set('reading')}>{state === 'done' ? 'Do it again' : 'Start'}</button>}
    {state !== 'done' && <button disabled={busy} onClick={() => set('done')}>Mark finished</button>}
    {state === 'reading' && <button disabled={busy} onClick={() => set('none')} title="Takes it off your current list. Your place, notes and bookmarks stay, and its questions wait.">Not now</button>}
    {fail && <em className="bad" role="alert">{fail}</em>}</div>
}

export const Status = ({ error, children = 'Loading…' }) =>
  <p className={error ? 'status bad' : 'status'} role="status">{error || children}</p>

export function Note({ kind, slug, initial, placeholder, onText }) {
  const [text, setText] = useState(initial || '')
  const [state, setState] = useState('')
  const timer = useRef(), latest = useRef(null)
  const save = useCallback(() => {
    clearTimeout(timer.current)
    if (latest.current === null) return
    const value = latest.current
    latest.current = null
    api(`/notes/${kind}/${slug}`, 'PUT', { text: value })
      .then(() => setState('Saved'), e => { latest.current ??= value; setState('Not saved: ' + e.message) })
  }, [kind, slug])
  useEffect(() => {
    const leave = () => { if (latest.current !== null) save() }
    window.addEventListener('beforeunload', leave)
    return () => { window.removeEventListener('beforeunload', leave); leave() }
  }, [save])
  return <div className="note">
    <label htmlFor={`note-${kind}`}>My notes <span role="status">{state}</span></label>
    <textarea id={`note-${kind}`} value={text} placeholder={placeholder} onBlur={save} onChange={e => {
      setText(e.target.value); onText?.(e.target.value); latest.current = e.target.value; setState('Saving…')
      clearTimeout(timer.current); timer.current = setTimeout(save, 700)
    }} />
  </div>
}

// Drawn covers for studies: the same study always gets the same picture.
const INKS = [['#0f9d8a', '#1b4fbf'], ['#7a3fd1', '#d9467a'], ['#e8722c', '#c0306b'], ['#1877c9', '#16a0a8']]
const five = [0, 1, 2, 3, 4]
const SHAPES = [
  <><path d="M40 40h240l-90 70v50l-60 20v-70z" fill="none" stroke="#fff" strokeWidth="3" />{[0, 1, 2, 3, 4, 5].map(i => <circle key={i} cx={70 + i * 36} cy="22" r={5 + i % 3 * 2} fill="#fff" opacity=".7" />)}</>,
  five.map(i => <g key={i}><path d={`M0 ${40 + i * 28}C80 ${10 + i * 28} 150 ${80 + i * 28} 320 ${30 + i * 28}`} fill="none" stroke="#fff" strokeWidth="3" opacity={.25 + i * .15} /><circle cx={50 + i * 55} cy={46 + i * 24} r="7" fill="#fff" /></g>),
  five.map(i => { const y = 35 + i * 36, to = 35 + (i * 3 + 1) % 5 * 36; return <g key={i} fill="#fff"><path d={`M60 ${y}C160 ${y} 160 ${to} 260 ${to}`} fill="none" stroke="#fff" strokeWidth="2.5" opacity=".65" /><rect x="34" y={y - 11} width="26" height="22" rx="5" /><rect x="260" y={y - 11} width="26" height="22" rx="5" opacity=".8" /></g> }),
  [0, 1, 2, 3, 4, 5].map(i => <rect key={i} x={30 + i * 44} y={130 - i * 18} width="36" height={30 + i * 18} rx="6" fill="#fff" opacity={.35 + i * .11} />),
]
export const Art = ({ seed }) => {
  const n = [...seed].reduce((h, c) => (h * 33 + c.charCodeAt(0)) >>> 0, 5381), [a, b] = INKS[(n >>> 2) % 4]
  return <svg className="art" viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true" style={{ background: `linear-gradient(135deg, ${a}, ${b})` }}>{SHAPES[n % 4]}</svg>
}

/** After 25 minutes of studying with the page in view, offer a short break. */
export function Breather({ on }) {
  const [off, setOff] = useKept('breaks-off', false), [due, setDue] = useState(false), seen = useRef(0)
  useEffect(() => {
    if (off) return
    const t = setInterval(() => { if (!document.hidden && on && ++seen.current >= 25 * 6) { seen.current = 0; setDue(true) } }, 10000)
    return () => clearInterval(t)
  }, [on, off])
  return due && !off && <div className="breather" role="status"><p><b>25 minutes in.</b> Stand up for five?</p>
    <button className="main" onClick={() => setDue(false)}>OK</button><button onClick={() => setOff(true)}>Turn these off</button></div>
}
