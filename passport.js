// Avatar Passport v0.4: checking tickets and stamps. Used by every world, with or without a server.
// One ES module, no dependencies; runs in browsers and in Node 20+. Spec: SPEC.md. License: MIT.
//
//   import * as Passport from './passport.js'
//   const visit = await Passport.arrive()
//   // visit.ok: true  -> visit.ticket = { sub, name, avatar, holder, home, ... }, checked
//   // visit.ok: false -> a guest; visit.why says why a ticket was refused (null when there was none)
//   const vrmBytes = await Passport.fetchAvatar(visit.ticket)          // hash-checked
//   location.href = Passport.portalUrl('https://next.example/', visit) // through the visitor's home page
//
// The visitor's key lives in their browser, on their home page (home.js). A visitor id is the SHA-256 of
// that key, so a ticket proves by itself whose it is: no list of trusted worlds, no key to look up.
// Stamps are different: a world signs them, and each reader decides whose stamps it believes.

export const VERSION = 2 // of the wire format
export const MAX_TICKET = 6000 // characters
export const MAX_FRAGMENT = 16 * 1024
export const MAX_AVATAR_BYTES = 10 * 1024 * 1024
export const TTL = 3 * 60 * 1000
export const SKEW = 60 * 1000
export const BROWSER_CERT_TTL = 30 * 24 * 60 * 60 * 1000
export const PER_WORLD = 20 // stamps kept from one world
const HASH = /^[a-f0-9]{64}$/
const SID = /^[a-z0-9][a-z0-9._-]{0,39}$/
const KEEP = 'ovp.visit'
const enc = new TextEncoder()
const dec = new TextDecoder()

// ---------- small tools ----------
export function b64uBytes(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('not base64url')
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}
export function b64u(bytes) {
  let bin = ''
  for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const packBody = (fields) => b64u(enc.encode(JSON.stringify(fields)))
export const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const visitorIdOf = async (rawPublicKey) => hex(await sha256(rawPublicKey))
export const originOf = (u) => {
  try {
    const url = new URL(u)
    if (url.protocol === 'https:' || (url.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(url.hostname))) return url.origin
  } catch {}
  return null
}

// No control, invisible or text-direction characters.
export function cleanName(name, max = 60) {
  if (typeof name !== 'string') return null
  const out = name
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex, no-misleading-character-class
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
  return out || null
}

function split(token, parts) {
  const p = token.split('.')
  if (p.length !== parts || p.some((x) => !x)) throw new Error('not a ' + (parts === 2 ? 'signed note' : 'certificate'))
  return p
}
const unpack = (body) => {
  const o = JSON.parse(dec.decode(b64uBytes(body)))
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not an object')
  return o
}
async function edVerify(rawKey, body, sig) {
  if (rawKey.length !== 32) return false
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'Ed25519' }, false, ['verify'])
  return crypto.subtle.verify({ name: 'Ed25519' }, key, b64uBytes(sig), enc.encode(body))
}

// The time according to this world's web host, not the visitor's clock (which is often wrong): the Date
// header of our own page. Falls back to the visitor's clock.
export async function hostNow(url = location.origin + location.pathname) {
  try {
    const res = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(3000) })
    const at = Date.parse(res.headers.get('date'))
    if (at > 0) return at + (Number(res.headers.get('age')) || 0) * 1000
  } catch {}
  return Date.now()
}

// ---------- tickets (SPEC 3 to 5) ----------

// "Passkey P may speak for this visitor", signed by the visitor's first key K0.
export async function checkPasskeyCert(token) {
  if (typeof token !== 'string' || token.length > 1500) throw new Error('not a passkey certificate')
  const [body, sig] = split(token, 2)
  const c = unpack(body)
  if (c.v !== VERSION || c.typ !== 'passkey') throw new Error('not a passkey certificate')
  const k0 = b64uBytes(c.k0)
  if (typeof c.rp !== 'string' || !c.rp || c.rp.length > 253) throw new Error('passkey certificate without a site')
  if (b64uBytes(c.key).length !== 65) throw new Error('passkey certificate without a key')
  if (!(await edVerify(k0, body, sig))) throw new Error('passkey certificate does not match the visitor id')
  return { sub: await visitorIdOf(k0), k0: c.k0, key: c.key, rp: c.rp, iat: c.iat }
}

// "Browser key K1 may speak for 30 days", signed by the passkey (a WebAuthn assertion whose challenge is
// the hash of the statement). passkey = what checkPasskeyCert returned.
export async function checkBrowserCert(token, passkey, { home, now }) {
  if (typeof token !== 'string' || token.length > 3000) throw new Error('not a browser certificate')
  const [body, authB64, clientB64, sig] = split(token, 4)
  const c = unpack(body)
  if (c.v !== VERSION || c.typ !== 'browser') throw new Error('not a browser certificate')
  if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp) || c.exp - c.iat > BROWSER_CERT_TTL || c.iat > now + SKEW) throw new Error('browser certificate with bad dates')
  if (!(c.exp > now)) throw new Error('browser certificate has run out')
  const auth = b64uBytes(authB64)
  const clientBytes = b64uBytes(clientB64)
  const client = JSON.parse(dec.decode(clientBytes))
  if (client.type !== 'webauthn.get' || client.challenge !== b64u(await sha256(enc.encode(body)))) throw new Error('the passkey signed something else')
  if (client.origin !== home || client.crossOrigin === true) throw new Error('the passkey was used on another site')
  if (auth.length < 37 || hex(auth.subarray(0, 32)) !== hex(await sha256(enc.encode(passkey.rp)))) throw new Error('the passkey belongs to another site')
  if ((auth[32] & 5) !== 5) throw new Error('the passkey was used without checking the person') // present and verified
  const signed = new Uint8Array(auth.length + 32)
  signed.set(auth)
  signed.set(await sha256(clientBytes), auth.length)
  const key = await crypto.subtle.importKey('raw', b64uBytes(passkey.key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64uBytes(sig), signed))) throw new Error('browser certificate does not match the passkey')
  return { key: c.key, exp: c.exp }
}

// Checks a ticket: { ok: true, ticket } or { ok: false, why }. Asks nobody.
// It does not know whether the ticket was used before: a world with a server must remember `jti` (SPEC 5).
export async function checkTicket(token, { audience, now = Date.now() }) {
  try {
    if (typeof token !== 'string' || token.length > MAX_TICKET) return { ok: false, why: 'not a ticket' }
    const [body, sig] = split(token, 2)
    const t = unpack(body)
    if (t.v !== VERSION || t.typ !== 'ticket') return { ok: false, why: 'not a ticket' }
    if (t.aud !== audience) return { ok: false, why: 'addressed to another world' }
    if (!Number.isInteger(t.iat) || !Number.isInteger(t.exp) || !(t.exp > now) || t.iat > now + SKEW || t.exp - t.iat > TTL) return { ok: false, why: 'expired' }
    if (!HASH.test(t.sub || '')) return { ok: false, why: 'no visitor id' }
    if (typeof t.jti !== 'string' || !t.jti || t.jti.length > 64) return { ok: false, why: 'not a ticket' }
    if (originOf(t.home) !== t.home || (t.holder != null && originOf(t.holder) !== t.holder)) return { ok: false, why: 'no home page' }
    // whose key signed it? the visitor's first key (its hash is the id), or a browser key their passkey allowed
    let key
    if (t.passkey === undefined && t.browser === undefined) {
      key = b64uBytes(t.key)
      if ((await visitorIdOf(key)) !== t.sub) return { ok: false, why: 'the key does not match the visitor id' }
    } else {
      const passkey = await checkPasskeyCert(t.passkey)
      if (passkey.sub !== t.sub) return { ok: false, why: 'the passkey does not match the visitor id' }
      key = b64uBytes((await checkBrowserCert(t.browser, passkey, { home: t.home, now })).key)
    }
    if (!(await edVerify(key, body, sig))) return { ok: false, why: 'signature does not match' }
    return {
      ok: true,
      ticket: {
        sub: t.sub,
        home: t.home,
        name: cleanName(t.name),
        avatar: HASH.test(t.avatar || '') ? t.avatar : null,
        holder: t.holder || t.home,
        exp: t.exp,
        jti: t.jti,
      },
    }
  } catch (err) {
    return { ok: false, why: 'could not be checked (' + err.message + ')' }
  }
}

// ---------- what worlds sign: stamps and looks (SPEC 8) ----------

// The keys a world publishes, current and retired, kept for 10 minutes. `fresh` asks again, at most every
// 30 seconds, so a pile of made-up stamps cannot be used to flood that world with requests. Only ever
// called for worlds the reader has listed itself.
const keySets = new Map()
function keysOf(origin, fresh) {
  const had = keySets.get(origin)
  if (had && Date.now() - had.at < (fresh ? 30 * 1000 : 10 * 60 * 1000)) return had.keys
  const keys = (async () => {
    const res = await fetch(origin + '/api/passport', { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(5000) })
    if (!res.ok) throw new Error(origin + ' publishes no keys')
    const list = (await res.json()).keys
    return (Array.isArray(list) ? list : []).slice(0, 50).filter((k) => k && k.alg === 'Ed25519' && typeof k.kid === 'string')
  })()
  keySets.set(origin, { keys, at: Date.now() })
  // a world that did not answer is asked again after 30 seconds
  keys.catch(() => keySets.set(origin, { keys, at: Date.now() - 9.5 * 60 * 1000 }))
  return keys
}

// Was `body` signed by `origin` with the key it names? refuseKey lets a reader turn down known bad keys.
async function worldSigned(origin, body, sig, { kid, iat }, { keys, refuseKey } = {}) {
  const find = (list) => list.find((k) => k.kid === kid)
  const get = keys || keysOf
  const key = find(await get(origin)) || find(await get(origin, true))
  if (!key || key.revoked) return false
  if (key.validFrom && iat < key.validFrom - SKEW) return false
  if (key.retiredAt && iat > key.retiredAt) return false
  if (refuseKey?.(key.key)) return false
  return edVerify(b64uBytes(key.key), body, sig)
}

// Reads a stamp without checking its signature. Throws when it is not one.
export function readStamp(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 3000) throw new Error('not a stamp')
  const [body, sig] = split(token, 2)
  const s = unpack(body)
  if (s.v !== VERSION || s.typ !== 'stamp') throw new Error('not a stamp')
  if (!s.iss || originOf(s.iss) !== s.iss) throw new Error('no awarding world')
  if (!HASH.test(s.sub || '')) throw new Error('no visitor')
  if (typeof s.id !== 'string' || !SID.test(s.id)) throw new Error('bad stamp id')
  const text = cleanName(s.text, 140)
  if (!text) throw new Error('no text')
  if (s.data != null && enc.encode(JSON.stringify(s.data)).length > 1024) throw new Error('data too large')
  if (!Number.isInteger(s.iat) || s.iat > now + SKEW) throw new Error('bad date')
  if (s.exp != null && (!Number.isInteger(s.exp) || s.exp < now)) throw new Error('expired')
  return { stamp: { iss: s.iss, sub: s.sub, id: s.id, text, data: s.data ?? null, iat: s.iat, exp: s.exp ?? null, kid: s.kid }, body, sig }
}
export async function checkStamp(token, sub, opts = {}) {
  try {
    const { stamp, body, sig } = readStamp(token, opts.now)
    if (stamp.sub !== sub) return { ok: false, why: 'for another visitor' }
    if (opts.listed && !opts.listed(stamp.iss)) return { ok: false, why: 'from a world that is not listed here' }
    if (!(await worldSigned(stamp.iss, body, sig, stamp, opts))) return { ok: false, why: 'signature does not match' }
    return { ok: true, stamp }
  } catch (err) {
    return { ok: false, why: err.message }
  }
}

// A "look": a world's note to the visitor's home page that they now go by this name and avatar.
export async function checkLook(token, sub, opts = {}) {
  try {
    if (typeof token !== 'string' || token.length > 2000) throw new Error('not a look')
    const [body, sig] = split(token, 2)
    const l = unpack(body)
    const now = opts.now ?? Date.now()
    if (l.v !== VERSION || l.typ !== 'look') throw new Error('not a look')
    if (!l.iss || originOf(l.iss) !== l.iss) throw new Error('no world')
    if (l.sub !== sub) throw new Error('for another visitor')
    if (!Number.isInteger(l.iat) || !Number.isInteger(l.exp) || l.iat > now + SKEW || !(l.exp > now) || l.exp - l.iat > TTL) throw new Error('expired')
    if (opts.listed && !opts.listed(l.iss)) throw new Error('from a world that is not listed here')
    if (!(await worldSigned(l.iss, body, sig, l, opts))) throw new Error('signature does not match')
    return { ok: true, look: { name: cleanName(l.name), avatar: HASH.test(l.avatar || '') ? l.avatar : null, holder: l.iss, at: l.iat } }
  } catch (err) {
    return { ok: false, why: err.message }
  }
}

// ---------- the address (SPEC 4) ----------

// What a trip carries in the #fragment. Lists are joined with "*", which no token contains.
const PARTS = ['handoff', 'stamps', 'hide', 'news']
export function takeFragment() {
  const frag = new URLSearchParams(location.hash.slice(1))
  if (!PARTS.some((p) => frag.has(p))) return null
  const list = (p) => (frag.get(p) || '').split('*').filter(Boolean).slice(0, 100)
  const out = location.hash.length > MAX_FRAGMENT + 2000
    ? { ticket: null, stamps: [], hide: [], news: [] }
    : { ticket: frag.get('handoff') || null, stamps: list('stamps'), hide: list('hide'), news: list('news') }
  for (const p of PARTS) frag.delete(p)
  const rest = frag.toString()
  history.replaceState(history.state, '', location.pathname + location.search + (rest ? '#' + rest : ''))
  return out
}
export function withFragment(url, { ticket, stamps = [], hide = [], news = [] }) {
  const dest = new URL(url)
  const frag = new URLSearchParams(dest.hash.slice(1))
  for (const p of PARTS) frag.delete(p)
  if (ticket) frag.set('handoff', ticket)
  if (stamps.length) frag.set('stamps', stamps.join('*'))
  if (hide.length) frag.set('hide', hide.join('*'))
  if (news.length) frag.set('news', news.join('*'))
  dest.hash = frag.toString()
  return dest.href
}

// Where a portal sends the visitor. With a checked ticket the trip goes through the visitor's home page,
// which signs a fresh ticket for the destination. Guests go direct.
export function portalUrl(target, visit) {
  const dest = new URL(target)
  if (!originOf(dest.href)) throw new Error('portal target must be https')
  const home = visit?.ok ? visit.ticket.home : null
  if (!home || dest.origin === home) return dest.href
  return home + '/hop.html#' + new URLSearchParams({ to: dest.href }).toString()
}

// ---------- a world without a server ----------

// Everything a one-page world does on load: takes the ticket out of the address (so it is not kept, shared
// or bookmarked), checks it, and keeps the result for this tab so a reload keeps the visitor.
// stampTrust: { origin: 'count' | 'show' | 'ignore', '*': ... }
export async function arrive({ stampTrust = {} } = {}) {
  const came = takeFragment()
  if (!came?.ticket) {
    try {
      const kept = JSON.parse(sessionStorage.getItem(KEEP) || 'null')
      if (kept?.ok && kept.ticket?.sub) return kept
    } catch {}
    return { ok: false, why: null }
  }
  const now = await hostNow()
  const visit = await checkTicket(came.ticket, { audience: location.origin, now })
  if (visit.ok) visit.stamps = await goodStamps(came.stamps, visit.ticket.sub, { stampTrust, now })
  try {
    if (visit.ok) sessionStorage.setItem(KEEP, JSON.stringify(visit))
    else sessionStorage.removeItem(KEEP)
  } catch {}
  return visit
}

// The stamps that check out: signed by the world they name, for this visitor, not ignored here, at most 20
// a world. Returns [{ iss, id, text, data, at, trust }], newest first.
export async function goodStamps(tokens, sub, { stampTrust = {}, now = Date.now() } = {}) {
  const levels = new Map(Object.entries(stampTrust).filter(([k]) => k !== '*').map(([k, v]) => [originOf(k), v]))
  const trustOf = (o) => levels.get(o) || stampTrust['*'] || 'ignore'
  const got = await Promise.all(tokens.slice(0, 100).map((t) => checkStamp(t, sub, { now, listed: (o) => trustOf(o) !== 'ignore' })))
  const seen = new Set()
  const per = new Map()
  return got
    .filter((c) => c.ok)
    .map(({ stamp: s }) => ({ iss: s.iss, id: s.id, text: s.text, data: s.data, at: s.iat, trust: trustOf(s.iss) }))
    .sort((a, b) => b.at - a.at)
    .filter((s) => !seen.has(s.iss + ' ' + s.id) && seen.add(s.iss + ' ' + s.id))
    .filter((s) => (per.set(s.iss, (per.get(s.iss) || 0) + 1), per.get(s.iss) <= PER_WORLD))
}

// The avatar named in a ticket, from the world that holds it: size-capped, GLB, hash-checked. Always run
// by the visitor's browser, never by a world's server. Check it against a budget before parsing it.
export async function fetchAvatar(ticket, { maxBytes = MAX_AVATAR_BYTES, timeoutMs = 20000 } = {}) {
  if (!ticket?.avatar || !HASH.test(ticket.avatar)) throw new Error('no avatar')
  const res = await fetch(`${ticket.holder || ticket.home}/assets/${ticket.avatar}.vrm`, { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error('the world that holds it did not hand it over (' + res.status + ')')
  if (Number(res.headers.get('content-length') || 0) > maxBytes) throw new Error('it is over the size limit')
  const reader = res.body.getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      reader.cancel()
      throw new Error('it is over the size limit')
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let o = 0
  for (const p of parts) {
    bytes.set(p, o)
    o += p.byteLength
  }
  if (dec.decode(bytes.subarray(0, 4)) !== 'glTF') throw new Error('this is not a VRM/GLB file')
  if (hex(await sha256(bytes)) !== ticket.avatar) throw new Error('the file is not the one named in the ticket')
  return bytes.buffer
}
