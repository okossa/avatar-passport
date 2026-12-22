// Avatar Passport v0.4: the home page side. Runs only in the visitor's browser, on their home page.
// Keeps the visitor's key, signs their tickets, and holds their stamps. License: MIT.
//
// - the key (K0) is an Ed25519 WebCrypto key made here and marked non-extractable: no script, server or
//   world can read it out. It sits in IndexedDB, which only pages of this origin can open
// - the visitor id is the SHA-256 of its public half
// - with a passkey, another browser can be allowed to speak for the same id for 30 days at a time
import {
  VERSION, TTL, BROWSER_CERT_TTL, MAX_FRAGMENT, PER_WORLD,
  b64u, packBody, sha256, visitorIdOf, originOf, cleanName,
  checkPasskeyCert, checkBrowserCert, checkStamp, checkLook, readStamp, withFragment,
} from './passport.js'

const enc = new TextEncoder()
const RENEW_BEFORE = 3 * 24 * 60 * 60 * 1000

// The visitor's own clock may be wrong, so pages set the time from their web host (hostNow) first.
let offset = 0
export const setClock = (now) => (offset = now - Date.now())
export const clock = () => Date.now() + offset

// ---------- storage ----------
let opened = null
function db() {
  return (opened ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('avatar-passport', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('kv')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      opened = null
      reject(req.error)
    }
  }))
}
// change one value in a single transaction, so two tabs cannot undo each other
async function update(key, change) {
  const d = await db()
  return new Promise((resolve, reject) => {
    const tx = d.transaction('kv', 'readwrite')
    const store = tx.objectStore('kv')
    let result
    const req = store.get(key)
    req.onsuccess = () => {
      result = change(req.result)
      if (result !== undefined && result !== req.result) store.put(result, key)
    }
    tx.oncomplete = () => resolve(result)
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}
const read = (key) => update(key, (v) => v)

// ---------- who the visitor is ----------
export const supported = async () => {
  try {
    await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
    return typeof indexedDB !== 'undefined'
  } catch {
    return false
  }
}

async function newKey() {
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
  return { privateKey: pair.privateKey, pub }
}
const sign = async (privateKey, body) => b64u(await crypto.subtle.sign({ name: 'Ed25519' }, privateKey, enc.encode(body)))

// this browser's identity here: { sub, key, privateKey, passkey?, browser?, exp? }, or null
export async function identity({ create = false } = {}) {
  const had = await read('identity')
  if (had || !create) return had || null
  const { privateKey, pub } = await newKey()
  const fresh = { sub: await visitorIdOf(pub), key: b64u(pub), privateKey, passkey: null, browser: null, exp: null }
  return update('identity', (now) => now || fresh) // another tab may have been quicker
}
export const expired = (me, now = clock()) => !!me?.exp && me.exp <= now
export const expiresSoon = (me, now = clock()) => !!me?.exp && me.exp - now < RENEW_BEFORE

// ---------- name and avatar ----------
// look: { name, avatar (hash), holder (origin that holds the file), at }
export const look = async () => (await read('look')) || null
export const setLook = (changes) => update('look', (was) => ({ name: null, avatar: null, holder: null, ...was, ...changes, at: changes.at ?? clock() }))

// ---------- tickets ----------
export async function signTicket(me, { aud, now = clock(), name, avatar, holder }) {
  if (expired(me, now)) throw new Error('this browser needs your passkey again')
  const body = packBody({
    v: VERSION, typ: 'ticket', sub: me.sub, home: location.origin, aud,
    name: cleanName(name), avatar: avatar || null, holder: avatar && holder !== location.origin ? holder : null,
    iat: now, exp: now + TTL, jti: b64u(crypto.getRandomValues(new Uint8Array(12))),
    ...(me.browser ? { passkey: me.passkey, browser: me.browser } : { key: me.key }),
  })
  return body + '.' + (await sign(me.privateKey, body))
}

// ---------- stamps ----------
// kept as [{ token, iss, id, text, iat, hidden }], newest first
export const stamps = async () => (await read('stamps')) || []
export const hideStamp = (iss, id, hidden) => update('stamps', (all) => (all || []).map((s) => (s.iss === iss && s.id === id ? { ...s, hidden: !!hidden } : s)))

function mergeStamps(all, fresh) {
  const by = new Map((all || []).map((s) => [s.iss + ' ' + s.id, s]))
  for (const s of fresh) {
    const had = by.get(s.iss + ' ' + s.id)
    if (!had || had.iat < s.iat) by.set(s.iss + ' ' + s.id, { ...s, hidden: had?.hidden || false })
  }
  const per = new Map()
  return [...by.values()].sort((a, b) => b.iat - a.iat).filter((s) => (per.set(s.iss, (per.get(s.iss) || 0) + 1), per.get(s.iss) <= PER_WORLD))
}

// What to carry to `dest`: every stamp not hidden, newest first, as long as it fits. `hide` tells a world
// which of its own stamps the visitor would rather not show there; the home page itself is told all of them.
export async function stampsFor(dest, { room = MAX_FRAGMENT, now = clock() } = {}) {
  const all = await stamps()
  const out = { stamps: [], hide: all.filter((s) => s.hidden && (s.iss === dest || dest === location.origin)).map((s) => (s.iss === dest ? s.id : s.iss + ' ' + s.id)) }
  let left = room - out.hide.join('*').length
  for (const s of all) {
    if (s.hidden) continue
    try {
      readStamp(s.token, now)
    } catch {
      continue // expired
    }
    left -= s.token.length + 1
    if (left < 0) break
    out.stamps.push(s.token)
  }
  return out
}

// ---------- worlds the visitor has been to or agreed to ----------
export const visited = async () => (await read('visited')) || {}
export const rememberWorld = (origin, asked) => update('visited', (all) => ({ ...all, [origin]: { at: clock(), approved: !!asked || !!all?.[origin]?.approved } }))
export const forgetWorld = (origin) => update('visited', (all) => Object.fromEntries(Object.entries(all || {}).filter(([o]) => o !== origin)))

// What a world hands back when the visitor comes home or passes through: new stamps, and the name and
// avatar they now wear. Taken only from worlds this visitor has travelled to or the home page lists.
export async function takeNews(tokens, { worlds = [], now = clock() } = {}) {
  const me = await identity()
  if (!me || !tokens?.length) return { stamps: 0, look: false }
  const been = await visited()
  const listed = (o) => o === location.origin || worlds.includes(o) || !!been[o]
  const fresh = []
  let newest = null
  await Promise.all(tokens.slice(0, 100).map(async (token) => {
    const s = await checkStamp(token, me.sub, { now, listed })
    if (s.ok) return fresh.push({ token, iss: s.stamp.iss, id: s.stamp.id, text: s.stamp.text, iat: s.stamp.iat, hidden: false })
    const l = await checkLook(token, me.sub, { now, listed })
    if (l.ok && !(newest?.at > l.look.at)) newest = l.look
  }))
  if (fresh.length) await update('stamps', (all) => mergeStamps(all, fresh))
  let changed = false
  if (newest) {
    await update('look', (was) => {
      if (was?.at >= newest.at) return was
      changed = true
      // a world that shows no avatar of the visitor's own does not take theirs away
      return { name: newest.name || was?.name || null, avatar: newest.avatar || was?.avatar || null, holder: newest.avatar ? newest.holder : was?.holder || null, at: newest.at }
    })
  }
  return { stamps: fresh.length, look: changed }
}

// ---------- a trip ----------
// The address to go to: `to` with a fresh ticket and the visitor's stamps in the fragment.
export async function trip(to, { now = clock() } = {}) {
  const me = await identity()
  if (!me) throw new Error('no passport in this browser')
  const aud = originOf(to)
  if (!aud) throw new Error('that is not a web world')
  const l = await look()
  const ticket = await signTicket(me, { aud, now, name: l?.name, avatar: l?.avatar, holder: l?.holder })
  return withFragment(to, { ticket, ...(await stampsFor(aud, { now, room: MAX_FRAGMENT - ticket.length - 100 })) })
}

// What this home page's own server is shown when the visitor opens it: the same thing a trip carries.
export async function hello({ now = clock() } = {}) {
  const me = await identity({ create: true })
  if (expired(me, now)) return null
  const l = await look()
  const ticket = await signTicket(me, { aud: location.origin, now, name: l?.name, avatar: l?.avatar, holder: l?.holder })
  return { ticket, ...(await stampsFor(location.origin, { now, room: 48 * 1024 })) }
}

// ---------- passkey: the same passport on another device, or after clearing this browser ----------
export const passkeys = async () => {
  try {
    return typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials
  } catch {
    return false
  }
}
const rpId = () => location.hostname
const hexBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16))

// ES256 signatures come as DER; WebCrypto wants the two numbers side by side
export function derToRaw(der) {
  const d = new Uint8Array(der)
  let o = 2
  const out = new Uint8Array(64)
  for (const at of [0, 32]) {
    if (d[o] !== 2) throw new Error('unexpected signature')
    let n = d.subarray(o + 2, o + 2 + d[o + 1])
    o += 2 + d[o + 1]
    while (n.length > 32 && n[0] === 0) n = n.subarray(1)
    if (n.length > 32) throw new Error('unexpected signature')
    out.set(n, at + 32 - n.length)
  }
  return out
}

// Makes a passkey and lets it speak for this visitor. Only the first browser, which holds K0, can.
// save({ id, cert }) keeps the certificate where a new browser can find it: it is public.
export async function addPasskey({ save, now = clock() }) {
  const me = await identity()
  if (!me) throw new Error('no passport in this browser')
  if (me.browser) throw new Error('add passkeys from the browser where this passport was made')
  const l = await look()
  const label = l?.name || 'Visitor ' + me.sub.slice(0, 6)
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: document.title || rpId(), id: rpId() },
      user: { id: hexBytes(me.sub), name: label, displayName: label },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      attestation: 'none',
    },
  })
  const spki = await crypto.subtle.importKey('spki', cred.response.getPublicKey(), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])
  const key = b64u(await crypto.subtle.exportKey('raw', spki))
  const body = packBody({ v: VERSION, typ: 'passkey', k0: me.key, key, rp: rpId(), iat: now })
  const cert = body + '.' + (await sign(me.privateKey, body))
  await checkPasskeyCert(cert)
  await save({ id: b64u(cred.rawId), cert })
  await update('identity', (was) => ({ ...was, hasPasskey: true }))
}
// Asks for the passkey, and lets a key of this browser speak for that visitor for 30 days.
// find(id) returns the certificate saved for that passkey. replace: go ahead although another passport
// is kept here. Must be called from a click.
export async function usePasskey({ find, now = clock(), replace = false }) {
  const had = await identity()
  const { privateKey, pub } = await newKey()
  const body = packBody({ v: VERSION, typ: 'browser', key: b64u(pub), iat: now, exp: now + BROWSER_CERT_TTL })
  const cred = await navigator.credentials.get({ publicKey: { challenge: await sha256(enc.encode(body)), rpId: rpId(), userVerification: 'required' } })
  const r = cred.response
  const cert = await find(b64u(cred.rawId))
  if (!cert) throw new Error('nothing is kept here for that passkey')
  const passkey = await checkPasskeyCert(cert)
  // the passkey itself remembers whose it is, so a wrong certificate from the server is noticed
  if (!r.userHandle || b64u(r.userHandle) !== b64u(hexBytes(passkey.sub))) throw new Error('the certificate kept here is for someone else')
  if (had && had.sub !== passkey.sub && !replace) throw Object.assign(new Error('another passport is kept in this browser'), { other: true })
  if (had?.sub === passkey.sub && !had.browser) return had // the first browser needs no permission
  const browser = [body, b64u(r.authenticatorData), b64u(r.clientDataJSON), b64u(derToRaw(r.signature))].join('.')
  await checkBrowserCert(browser, passkey, { home: location.origin, now })
  const me = { sub: passkey.sub, key: b64u(pub), privateKey, passkey: cert, browser, exp: now + BROWSER_CERT_TTL }
  const switched = had?.sub !== passkey.sub
  await update('identity', () => me)
  if (switched) {
    await update('stamps', () => [])
    await update('look', () => ({ name: null, avatar: null, holder: null, at: 0 }))
  }
  return me
}

// The two above with the certificates kept by this home page's own server (SPEC 6).
const storeUrl = '/api/passport/passkey'
export const makePasskey = (authToken) => addPasskey({
  save: async (kept) => {
    const res = await fetch(storeUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authToken }, body: JSON.stringify(kept) })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'the passkey could not be saved here')
  },
})
export async function recover({ replace = false } = {}) {
  let kept = null
  const me = await usePasskey({
    replace,
    find: async (id) => {
      const res = await fetch(storeUrl + '?id=' + encodeURIComponent(id))
      kept = res.ok ? await res.json() : null
      return kept?.cert
    },
  })
  const l = await look()
  if (!l?.name && !l?.avatar && (kept.name || kept.avatar)) await setLook({ name: kept.name, avatar: kept.avatar, holder: kept.avatar ? location.origin : null })
  return me
}
