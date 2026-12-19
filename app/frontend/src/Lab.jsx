import { useState } from 'react'

const start = { version: 0, next: 2, files: [{ id: 1, rows: ['PC 1200', 'Desk 340', 'Lamp 45'], live: true, on: true }], log: [{ v: 0, op: 'CREATE', add: [1], remove: [] }] }

function commit(s, op) {
  const files = s.files.map(f => ({ ...f })), live = files.filter(f => f.live)
  const add = [], remove = []
  let next = s.next
  const write = (rows) => { files.push({ id: next, rows, live: true, on: true }); add.push(next++) }
  const drop = (f) => { f.live = false; remove.push(f.id) }
  if (op === 'UPDATE') { const f = live[0]; drop(f); const [name, price] = f.rows[0].split(' '); write([`${name} ${+price + 100}`, ...f.rows.slice(1)]) }
  if (op === 'DELETE') { const f = live[0]; drop(f); if (f.rows.length > 1) write(f.rows.slice(1)) }
  if (op === 'INSERT') write([['Chair 120', 'Mouse 25', 'Screen 210', 'Cable 9'][next % 4]])
  if (op === 'OPTIMIZE') { const rows = live.flatMap(f => f.rows); live.forEach(drop); write(rows) }
  if (op === 'VACUUM') files.forEach(f => { if (!f.live && f.on) { f.on = false; remove.push(f.id) } })
  return { version: s.version + 1, next, files, log: [...s.log, { v: s.version + 1, op, add, remove }] }
}

export default function DeltaLab() {
  const [s, set] = useState(start)
  const live = s.files.filter(f => f.live), disk = s.files.filter(f => f.on), dead = disk.length - live.length
  const can = { UPDATE: live.length > 0, DELETE: live.length > 0, INSERT: s.files.length < 14, OPTIMIZE: live.length > 1, VACUUM: dead > 0 }
  const name = (id) => `part-${String(id).padStart(2, '0')}`
  return <figure className="lab">
    <div className="lab-bar">
      {Object.keys(can).map(op => <button key={op} disabled={!can[op]} onClick={() => set(commit(s, op))}>{op}</button>)}
      <button className="quiet" onClick={() => set(start)}>Reset</button>
    </div>
    <div className="lab-grid">
      <div><h4>Files on disk</h4>
        <div className="parts">{disk.map(f => <div key={f.id} className={f.live ? 'part' : 'part dead'}>
          <b>{name(f.id)}</b>{f.rows.map((r, i) => <span key={i}>{r}</span>)}{!f.live && <em>not in table</em>}</div>)}</div>
      </div>
      <div><h4>_delta_log</h4>
        <ol className="log">{[...s.log].reverse().map(l => <li key={l.v}><b>{String(l.v).padStart(5, '0')}.json</b> {l.op}
          {l.op === 'VACUUM' ? <i> deleted {l.remove.map(name).join(', ')}</i> : <>
            {l.remove.length > 0 && <i className="rm"> − {l.remove.map(name).join(', ')}</i>}
            {l.add.length > 0 && <i className="ad"> + {l.add.map(name).join(', ')}</i>}</>}</li>)}</ol>
      </div>
    </div>
    <figcaption role="status">Version {s.version}. The table reads {live.length} of {disk.length} files on disk{dead ? `; ${dead} ${dead === 1 ? 'is' : 'are'} kept for time travel until you VACUUM (real tables wait 7 days).` : '.'}</figcaption>
  </figure>
}
