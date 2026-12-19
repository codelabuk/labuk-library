import { useEffect, useRef, useState } from 'react'
import { Status } from './lib'

// The last entry that starts on or before this page.
export function currentChapter(list, page) {
  let at = -1
  list.forEach((c, i) => { if (c.page <= page && (at < 0 || c.page >= list[at].page)) at = i })
  return at
}

const parents = (list, i) => {
  const out = []
  for (let level = list[i]?.level, j = i - 1; j >= 0 && level > 0; j--) if (list[j].level < level) { out.push(j); level = list[j].level }
  return out
}

// "Summary" means little alone, so a section is named together with the chapter it belongs to.
export function trail(list, i) {
  if (i < 0) return ''
  const numbered = (t) => /^(chapter\b|\d+\.?\s)/i.test(t)
  if (numbered(list[i].title)) return list[i].title
  const up = parents(list, i).map(j => list[j].title), chapter = up.find(numbered) || up[0]
  return chapter ? `${chapter}: ${list[i].title}` : list[i].title
}

export function Contents({ list, source, current, open }) {
  const [shown, setShown] = useState(() => new Set())
  const box = useRef()
  // Open the branch being read, then bring it into view inside the side panel only.
  useEffect(() => { if (current >= 0) setShown(s => new Set([...s, current, ...parents(list, current)])) }, [list, current])
  useEffect(() => {
    const row = box.current?.querySelector('[aria-current]'), panel = box.current?.closest('aside')
    if (!row || !panel) return
    const r = row.getBoundingClientRect(), p = panel.getBoundingClientRect()
    if (r.top < p.top + 60 || r.bottom > p.bottom) panel.scrollTop += r.top - p.top - p.height / 3
  }, [current, shown])
  if (!list.length) return <Status>This file has no chapter list, and none could be worked out from its pages. Bookmarks still work.</Status>
  const flip = (i) => setShown(s => { const n = new Set(s); n.has(i) ? n.delete(i) : n.add(i); return n })
  const rows = []
  for (let i = 0, hidden = Infinity; i < list.length; i++) {
    const c = list[i]
    if (c.level > hidden) continue
    hidden = Infinity
    const more = list[i + 1]?.level > c.level, isOpen = shown.has(i)
    if (more && !isOpen) hidden = c.level
    rows.push(<li key={i} style={{ paddingLeft: Math.min(c.level, 4) * 14 }}>
      {more ? <button className="fold" aria-expanded={isOpen} aria-label={`Sections of ${c.title}`} onClick={() => flip(i)}>{isOpen ? '−' : '+'}</button> : <i />}
      <button className="entry" aria-current={i === current || undefined} onClick={() => open(c.page)}><span>{c.title}</span><small>{c.page}</small></button></li>)
  }
  return <><ol className="contents" ref={box}>{rows}</ol>
    {source !== 'outline' && <p className="meta small">This PDF has no chapter list of its own, so this one was worked out from its {source === 'headings' ? 'headings' : 'contents page'}. Some entries may be missing.</p>}</>
}

export function Bookmarks({ list, page, open, save, drop }) {
  if (!list.length) return <Status>No bookmarks yet. Press B, or the Bookmark button above the page, to keep your place.</Status>
  return <ul className="marks">{list.map(m => <li key={m.page} className={m.page === page ? 'on' : ''}>
    <button className="go" onClick={() => open(m.page)}>p. {m.page}</button>
    <input aria-label={`Name of the bookmark on page ${m.page}`} defaultValue={m.label} placeholder="Why keep this page?" maxLength={200}
      onKeyDown={e => e.key === 'Enter' && e.target.blur()} onBlur={e => e.target.value.trim() !== m.label && save(m.page, e.target.value)} />
    <button className="drop" aria-label={`Remove the bookmark on page ${m.page}`} onClick={() => drop(m.page)}>×</button></li>)}</ul>
}
