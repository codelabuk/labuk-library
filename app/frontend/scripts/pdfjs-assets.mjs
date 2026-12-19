// PDF.js loads fonts, character maps and image decoders at run time; serve them locally.
import { cpSync, existsSync } from 'node:fs'
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  const from = `node_modules/pdfjs-dist/${dir}`
  if (existsSync(from)) cpSync(from, `public/pdfjs/${dir}`, { recursive: true })
}
