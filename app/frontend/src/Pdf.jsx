import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'pdfjs-dist/web/pdf_viewer.css'

pdfjs.GlobalWorkerOptions.workerSrc = worker
const open = new Map()

function load(book) {
  if (!open.has(book)) {
    // Only the parts of the file a page needs are read, so large books open quickly.
    const task = pdfjs.getDocument({
      url: `/api/books/${book}/file`, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144,
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/',
    })
    open.set(book, task)
    task.promise.catch(() => open.delete(book))
    if (open.size > 4) { const [k, t] = open.entries().next().value; open.delete(k); t.destroy() }
  }
  return open.get(book).promise
}

/** Draw one page into a holder. `job.live` turns false when the result is no longer wanted. */
async function draw(job, holder, { book, page, width, terms, phrases }) {
  const p = await (await load(book)).getPage(page)
  if (!job.live) return
  const scale = width / p.getViewport({ scale: 1 }).width
  const view = p.getViewport({ scale }), dpr = Math.min(window.devicePixelRatio || 1, 2)
  const sheet = document.createElement('div'), canvas = document.createElement('canvas'), text = document.createElement('div')
  sheet.className = 'sheet'; text.className = 'textLayer'
  sheet.style.cssText = `width:${view.width}px;height:${view.height}px`
  sheet.style.setProperty('--scale-factor', scale); sheet.style.setProperty('--total-scale-factor', scale)
  canvas.width = view.width * dpr; canvas.height = view.height * dpr
  sheet.append(canvas, text)
  job.render = p.render({ canvas, viewport: p.getViewport({ scale: scale * dpr }) })
  await job.render.promise
  if (!job.live) return
  holder.replaceChildren(sheet)
  job.shown?.(view.height / view.width)
  await new pdfjs.TextLayer({ textContentSource: p.streamTextContent(), container: text, viewport: view }).render()
  mark(text, patterns(terms, phrases))
}

const cancelled = (e) => e?.name === 'RenderingCancelledException'
const sorry = (e) => 'This page could not be opened. ' + (e?.message || '')

function useWidth(box) {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    let timer
    const ro = new ResizeObserver(([e]) => { clearTimeout(timer); timer = setTimeout(() => e.contentRect.width && setWidth(Math.floor(e.contentRect.width)), 80) })
    ro.observe(box.current)
    return () => { clearTimeout(timer); ro.disconnect() }
  }, [box])
  return width
}

export default function PdfPage({ book, page, phrases = '' }) {
  const box = useRef(), width = useWidth(box), [error, setError] = useState(''), [busy, setBusy] = useState(true)
  useEffect(() => {
    if (!width) return
    const job = { live: true, shown: () => setBusy(false) }
    setBusy(true); setError('')
    draw(job, box.current.querySelector('.hold'), { book, page, width, terms: '', phrases })
      .catch(e => { if (job.live && !cancelled(e)) { setBusy(false); setError(sorry(e)) } })
    return () => { job.live = false; job.render?.cancel() }
  }, [book, page, width, phrases])
  return <div className="pdf" ref={box} aria-busy={busy}>
    {busy && <p className="pdf-wait">Opening page {page}…</p>}{error && <p className="status bad">{error}</p>}
    <div className="hold" />
  </div>
}

// One page of the scrolling reader. It holds its place when it is far away and is drawn when it comes near.
const Leaf = memo(function Leaf({ book, page, width, ratio, terms, grew }) {
  const box = useRef(), [near, setNear] = useState(false), [own, setOwn] = useState(0), [error, setError] = useState('')
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: '1200px 0px' })
    io.observe(box.current)
    return () => io.disconnect()
  }, [])
  useLayoutEffect(() => { if (own) grew.current(page) }, [own, grew, page])
  useEffect(() => {
    const hold = box.current.querySelector('.hold')
    if (!near) { hold.replaceChildren(); return }
    const job = { live: true, shown: setOwn }
    setError('')
    // The short wait means pages flying past during a fast scroll are never drawn.
    const t = setTimeout(() => draw(job, hold, { book, page, width, terms, phrases: '' })
      .catch(e => job.live && !cancelled(e) && setError(sorry(e))), 90)
    return () => { job.live = false; clearTimeout(t); job.render?.cancel() }
  }, [near, book, page, width, terms])
  return <div className="leaf" ref={box} data-page={page} style={{ width, height: Math.round(width * (own || ratio)) }}>
    <span>{page}</span><div className="hold" />{error && <p className="status bad">{error}</p>}</div>
})

/** The whole book as one scroll. `to` is {page}: a new object moves there. `seen` hears which page is being read. */
export function PdfBook({ book, count, to, zoom, terms, seen, paused }) {
  const box = useRef(), full = useWidth(box), [ratio, setRatio] = useState(0), [error, setError] = useState('')
  const spot = useRef({ page: to.page, part: 0 }), hush = useRef(0), first = useRef(to.page), grew = useRef()
  const width = Math.round(Math.min(full, 900) * zoom)
  useEffect(() => {
    let live = true
    load(book).then(d => d.getPage(first.current)).then(p => { const v = p.getViewport({ scale: 1 }); if (live) setRatio(v.height / v.width) })
      .catch(e => live && setError(sorry(e)))
    return () => { live = false }
  }, [book])
  const top = () => (document.querySelector('.tools')?.getBoundingClientRect().bottom || 0) + 8
  const place = () => {
    const leaf = box.current?.querySelector(`[data-page="${spot.current.page}"]`)
    if (!leaf) return
    const r = leaf.getBoundingClientRect()
    hush.current = Date.now() + 100 // our own scrolling is not reading
    window.scrollBy({ top: r.top + r.height * spot.current.part - top(), behavior: 'instant' })
  }
  // A page above that turns out taller or shorter than expected must not push the text being read.
  grew.current = (page) => { if (page < spot.current.page && !paused) place() }
  useLayoutEffect(() => { spot.current = { page: to.page, part: 0 }; if (!paused) place() }, [to])
  // Zooming or resizing keeps the line being read where it was.
  useLayoutEffect(() => { if (ratio && full && !paused) place() }, [ratio, width, paused])
  useEffect(() => {
    if (paused || !ratio || !full) return
    let frame = 0
    const look = () => {
      frame = 0
      if (Date.now() < hush.current || !box.current) return
      const line = top(), eye = line + (innerHeight - line) / 3
      const leaves = box.current.querySelectorAll('.leaf')
      let lo = 0, hi = leaves.length - 1
      while (lo < hi) { const mid = (lo + hi) >> 1; if (leaves[mid].getBoundingClientRect().bottom < eye) lo = mid + 1; else hi = mid }
      const r = leaves[lo].getBoundingClientRect()
      spot.current = { page: lo + 1, part: (line - r.top) / r.height }
      seen(lo + 1)
    }
    const on = () => { frame ||= requestAnimationFrame(look) }
    window.addEventListener('scroll', on, { passive: true })
    return () => { window.removeEventListener('scroll', on); cancelAnimationFrame(frame) }
  }, [paused, ratio, full, seen])
  return <div className="pdf whole" ref={box}>
    {error ? <p className="status bad">{error}</p> : !ratio || !full ? <p className="pdf-wait">Opening the book…</p>
      : Array.from({ length: count }, (_, i) => <Leaf key={i} book={book} page={i + 1} width={width} ratio={ratio} terms={terms} grew={grew} />)}
  </div>
}

// Quoted phrases from a citation must match as a whole; search terms match word by word.
function patterns(terms, phrases) {
  const words = (s) => s.match(/[\p{L}\p{N}]+/gu) || []
  const quoted = [...phrases.matchAll(/“([^”]+)”/g)].map(m => words(m[1]).join('[^\\p{L}\\p{N}]*'))
  const single = words(terms).filter(w => w.length > 2).map(w => `(?<![\\p{L}\\p{N}])${w.slice(0, Math.max(4, w.length - 2))}[\\p{L}\\p{N}]*`)
  return [...quoted, ...single].filter(Boolean).map(p => new RegExp(p, 'giu'))
}

function mark(layer, list) {
  if (!list.length) return
  const nodes = [], walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  let all = ''
  while (walk.nextNode()) { nodes.push({ node: walk.currentNode, from: all.length }); all += walk.currentNode.data }
  const hits = list.flatMap(re => [...all.matchAll(re)].map(m => [m.index, m.index + m[0].length])).filter(([a, b]) => b > a)
  for (const { node, from } of nodes) {
    const on = new Array(node.length).fill(false)
    for (const [a, b] of hits) for (let i = Math.max(a - from, 0); i < Math.min(b - from, node.length); i++) on[i] = true
    if (!on.includes(true)) continue
    const out = []
    for (let i = 0, j; i < node.length; i = j) {
      for (j = i + 1; j < node.length && on[j] === on[i]; j++);
      const piece = node.data.slice(i, j)
      if (on[i]) { const m = document.createElement('mark'); m.textContent = piece; out.push(m) } else out.push(piece)
    }
    node.replaceWith(...out)
  }
}
