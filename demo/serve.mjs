// A tiny network on your own computer, to see the passport work:   npm run demo
//
//   http://localhost:4000   a home page: makes the passport, signs tickets, awards a stamp
//   http://localhost:4001   World A, one HTML page. The home page lists it, so trips are silent
//   http://localhost:4002   World B, one HTML page. Not listed, so the home page asks once
//
// For local use only: anyone who can reach port 4000 can store files and passkey certificates in it.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { VERSION, b64u, packBody, checkPasskeyCert } from '../passport.js'
import { checkGlbHeader } from '../avatar-check.js'
import { boxAvatar } from './avatar.mjs'

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url))
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const MAX = 10 * 1024 * 1024

async function body(req) {
  const parts = []
  let size = 0
  for await (const p of req) {
    if ((size += p.length) > MAX) throw new Error('too large')
    parts.push(p)
  }
  return Buffer.concat(parts)
}
const listen = (port, handler) =>
  new Promise((resolve, reject) => {
    const server = http.createServer((req, res) =>
      Promise.resolve(handler(req, res)).catch((err) => {
        res.statusCode = 400
        res.end(JSON.stringify({ error: err.message }))
      })
    )
    server.on('error', reject)
    server.listen(port, 'localhost', () => resolve(server))
  })

function homePage(self, worlds) {
  // this world's own signing key. A real world keeps it; the demo makes a new one each time it starts
  const pair = crypto.generateKeyPairSync('ed25519')
  const pub = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  const kid = sha(pub).slice(0, 16)
  const files = new Map([[0.55, 0.35, 0.9], [0.95, 0.45, 0.35], [0.2, 0.65, 0.6]].map((c) => boxAvatar(c)).map((b) => [sha(b), b]))
  const ready = [...files.keys()]
  const certs = new Map()
  const pages = { '/': 'demo/home.html', '/hop.html': 'home/hop.html', '/passport.html': 'home/passport.html', '/passport/passport.js': 'passport.js', '/passport/home.js': 'home.js', '/passport/avatar-check.js': 'avatar-check.js' }
  return async (req, res) => {
    const url = new URL(req.url, self)
    const json = (o, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-cache' })
      res.end(JSON.stringify(o))
    }
    // only this page itself may write here
    if (req.method === 'POST' && req.headers.origin !== self) return json({ error: 'not from here' }, 403)
    if (pages[url.pathname]) {
      const file = pages[url.pathname]
      res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html', 'cache-control': 'no-cache', 'content-security-policy': "frame-ancestors 'none'" })
      return res.end(read(file))
    }
    // what a home page publishes (SPEC 8.2)
    if (url.pathname === '/api/passport') return json({ v: VERSION, keys: [{ kid, alg: 'Ed25519', key: b64u(pub), validFrom: null, retiredAt: null, revoked: false }], worlds })
    if (url.pathname === '/api/passport/passkey') {
      if (req.method === 'POST') {
        const { id, cert } = JSON.parse(await body(req))
        await checkPasskeyCert(cert)
        certs.set(String(id), cert)
        return json({ ok: true })
      }
      const cert = certs.get(url.searchParams.get('id'))
      return cert ? json({ cert }) : json({ error: 'not found' }, 404)
    }
    if (url.pathname === '/demo/avatars') return json(ready)
    if (url.pathname === '/demo/upload' && req.method === 'POST') {
      const file = await body(req)
      const wrong = checkGlbHeader(file)
      if (wrong) return json({ error: wrong }, 400)
      files.set(sha(file), file)
      return json({ hash: sha(file) })
    }
    // a real world awards a stamp for something the visitor did, and to a visitor whose ticket it checked
    if (url.pathname === '/demo/stamp' && req.method === 'POST') {
      const { sub } = JSON.parse(await body(req))
      const b = packBody({ v: VERSION, typ: 'stamp', iss: self, kid, sub, id: 'first-trip', text: 'Took the demo tour', data: null, iat: Date.now(), exp: null })
      return json({ stamp: b + '.' + b64u(crypto.sign(null, Buffer.from(b), pair.privateKey)) })
    }
    const file = files.get(/^\/assets\/([a-f0-9]{64})\.vrm$/.exec(url.pathname)?.[1])
    if (file) {
      res.writeHead(200, { 'content-type': 'model/gltf-binary', 'access-control-allow-origin': '*' })
      return res.end(file)
    }
    res.statusCode = 404
    res.end('not found')
  }
}

// a copy of the starter world with its own name and portals
function onePage(name, home, portals, seen) {
  const html = read('starter-world/index.html').toString()
    .replaceAll('Starter Island', name)
    .replace(/const STAMP_TRUST = \{[^}]*\};/, () => `const STAMP_TRUST = { '${home}': 'count', '*': 'ignore' };`)
    .replace(/const MAKE_AN_AVATAR = '[^']*';/, () => `const MAKE_AN_AVATAR = '${home}/';`)
    .replace(/const PORTALS = \[[\s\S]*?\n\];/, () => `const PORTALS = ${JSON.stringify(portals)};`)
  return (req, res) => {
    seen.push(req.url)
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-cache' })
    res.end(html)
  }
}

export async function startDemo(port = 4000) {
  const [home, a, b] = [0, 1, 2].map((i) => `http://localhost:${port + i}`)
  const seen = [] // every address the one-page worlds' hosts were asked for
  const servers = [
    await listen(port, homePage(home, [a])),
    await listen(port + 1, onePage('World A', home, [{ name: 'World B', url: b + '/', color: '#ff8fb1', at: [-7, -6] }], seen)),
    await listen(port + 2, onePage('World B', home, [{ name: 'World A', url: a + '/', color: '#8fd1ff', at: [-7, -6] }], seen)),
  ]
  return { home, a, b, seen, stop: () => servers.forEach((s) => (s.closeAllConnections(), s.close())) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { home, a, b } = await startDemo(Number(process.env.PORT) || 4000)
  console.log(`Start here:  ${home}\nWorld A:     ${a}\nWorld B:     ${b}\n\nCtrl+C stops all three.`)
}
