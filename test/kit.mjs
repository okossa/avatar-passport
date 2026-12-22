// A visitor's browser, played by Node: keys, tickets, passkeys and stamps for the passport tests. The real
// browser code (home.js) is tested in Chrome by browser.test.mjs.
import crypto from 'crypto'
import { VERSION, TTL, BROWSER_CERT_TTL, b64u, packBody } from '../passport.js'

export const sha = buf => crypto.createHash('sha256').update(buf).digest('hex')
const shaRaw = buf => crypto.createHash('sha256').update(buf).digest()
export const newKey = () => {
  const k = crypto.generateKeyPairSync('ed25519')
  const pub = k.publicKey.export({ format: 'der', type: 'spki' }).subarray(12)
  return { privateKey: k.privateKey, pub: b64u(pub), id: sha(pub) }
}
export const signed = (fields, key) => {
  const body = packBody(fields)
  return body + '.' + b64u(crypto.sign(null, Buffer.from(body), key.privateKey))
}
export const bodyOf = token => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString())

// a ticket by `me` (newKey()) from home page `home` for `aud`; `fields` overrides anything
export function ticket(me, home, aud, fields = {}, signer = me) {
  const now = Date.now()
  return signed({ v: VERSION, typ: 'ticket', sub: me.id, home, aud, name: 'Traveller', avatar: null, holder: null, iat: now, exp: now + TTL, jti: b64u(crypto.randomBytes(12)), key: me.pub, ...fields }, signer)
}

// a passkey for one site, and what it does
export function newPasskey(rp) {
  const k = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = k.publicKey.export({ format: 'jwk' })
  return { rp, privateKey: k.privateKey, pub: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])) }
}
export const passkeyCert = (me, passkey, fields = {}, signer = me) => signed({ v: VERSION, typ: 'passkey', k0: me.pub, key: passkey.pub, rp: passkey.rp, iat: Date.now(), ...fields }, signer)
export function browserCert(passkey, k1, origin, { fields = {}, client = {}, flags = 5, rp = passkey.rp } = {}) {
  const now = Date.now()
  const body = packBody({ v: VERSION, typ: 'browser', key: k1.pub, iat: now, exp: now + BROWSER_CERT_TTL, ...fields })
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: b64u(shaRaw(body)), origin, crossOrigin: false, ...client }))
  const auth = Buffer.concat([shaRaw(rp), Buffer.from([flags]), Buffer.alloc(4)])
  const sig = crypto.sign('sha256', Buffer.concat([auth, shaRaw(clientData)]), { key: passkey.privateKey, dsaEncoding: 'ieee-p1363' })
  return [body, b64u(auth), b64u(clientData), b64u(sig)].join('.')
}
