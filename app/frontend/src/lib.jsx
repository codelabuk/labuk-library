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
