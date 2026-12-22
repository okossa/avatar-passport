// Puts passport.js and the avatar check into starter-world/index.html, so that world stays one file.
//   node inline.mjs          write it
//   node inline.mjs --check  only say whether it is up to date
import fs from 'fs'

const at = p => new URL(p, import.meta.url)
const page = at('./starter-world/index.html')
const START = '// >>> passport (written by inline.mjs, do not edit here)\n'
const END = '// <<< passport\n'
const plain = file => fs.readFileSync(at(file), 'utf8').replace(/^export (?=(async )?function|const|let)/gm, '')
const passport = plain('./passport.js')
const check = plain('./avatar-check.js')
// the parts of the avatar check that need no worker: the budget, reading a file's description, judging it
const budget = check.slice(check.indexOf('// what a visitor'), check.indexOf('// 12-byte GLB header'))
const inspect = check.slice(check.indexOf('function inspectAvatar'), check.indexOf('// resolves { ok, problems, report }'))
const block = START + passport + '\n// ---------- what an avatar may cost, read from the file before anything is drawn (SPEC 7) ----------\n' + budget + inspect + END

const html = fs.readFileSync(page, 'utf8')
const [a, b] = [html.indexOf(START), html.indexOf(END)]
if (a < 0 || b < 0) throw new Error('markers not found in the starter world')
const next = html.slice(0, a) + block + html.slice(b + END.length)
if (process.argv.includes('--check')) {
  console.log(next === html ? 'up to date' : 'out of date: run node inline.mjs')
  process.exit(next === html ? 0 : 1)
}
fs.writeFileSync(page, next)
console.log('written')
