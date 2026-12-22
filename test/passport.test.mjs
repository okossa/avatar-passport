// What a world accepts and refuses, in plain Node:   npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkTicket, checkStamp, goodStamps, cleanName, portalUrl, withFragment, TTL } from '../passport.js'
import { inspectAvatar, judgeAvatar, checkGlbHeader } from '../avatar-check.js'
import { boxAvatar } from '../demo/avatar.mjs'
import { newKey, signed, ticket, newPasskey, passkeyCert, browserCert } from './kit.mjs'

const HOME = 'https://home.example'
const B = 'https://world-b.example'
const ada = newKey()
const eve = newKey()
const check = (token, audience = B) => checkTicket(token, { audience })
const refused = async (token, why, audience) => {
  const r = await check(token, audience)
  assert.equal(r.ok, false)
  assert.match(r.why, why)
}

test('a good ticket is accepted, and says who the visitor is', async () => {
  const r = await check(ticket(ada, HOME, B, { name: 'Ada', avatar: 'a'.repeat(64) }))
  assert.equal(r.ok, true, r.why)
  assert.deepEqual([r.ticket.sub, r.ticket.name, r.ticket.home, r.ticket.holder], [ada.id, 'Ada', HOME, HOME])
})
test('T1: an edited ticket', async () => {
  const [body, sig] = ticket(ada, HOME, B).split('.')
  const changed = { ...JSON.parse(Buffer.from(body, 'base64url')), name: 'Admin' }
  await refused(Buffer.from(JSON.stringify(changed)).toString('base64url') + '.' + sig, /signature/)
})
test('T2: an old ticket, one from the future, one that lasts too long', async () => {
  const now = Date.now()
  await refused(ticket(ada, HOME, B, { iat: now - 2 * TTL, exp: now - TTL }), /expired/)
  await refused(ticket(ada, HOME, B, { iat: now + TTL, exp: now + 2 * TTL }), /expired/)
  await refused(ticket(ada, HOME, B, { exp: now + 10 * TTL }), /expired/)
})
test('T3: a ticket for another world', () => refused(ticket(ada, HOME, 'https://world-a.example'), /another world/))
test('T4: another signed thing passed off as a ticket', () => refused(ticket(ada, HOME, B, { typ: 'stamp' }), /not a ticket/))
test('T5: someone else\'s visitor id', async () => {
  await refused(ticket(eve, HOME, B, { sub: ada.id }), /does not match the visitor id/)
  await refused(ticket(eve, HOME, B, { sub: ada.id, key: ada.pub }), /signature/)
})
test('junk is refused, not thrown', async () => {
  for (const junk of [null, 42, '', 'a.b', 'x'.repeat(7000), ticket(ada, 'http://home.example', B), ticket(ada, 'javascript:alert(1)', B)]) assert.equal((await check(junk)).ok, false)
})
test('T7: hidden and reversing characters are cut from names', () => {
  assert.equal(cleanName('Oko\u200bssa\u202e'), 'Okossa')
  assert.equal(cleanName(' \u200b '), null)
  assert.equal(cleanName('x'.repeat(100)).length, 60)
})

test('a passkey lets a second browser speak for the same visitor', async () => {
  const pk = newPasskey('home.example')
  const k1 = newKey()
  const via = (browser, passkey = passkeyCert(ada, pk)) => ticket(ada, HOME, B, { key: undefined, passkey, browser }, k1)
  assert.equal((await check(via(browserCert(pk, k1, HOME)))).ticket?.sub, ada.id)
  await refused(via(browserCert(pk, k1, HOME), passkeyCert(eve, pk)), /passkey does not match/)
  await refused(via(browserCert(newPasskey('home.example'), k1, HOME)), /does not match the passkey/)
  await refused(via(browserCert(pk, k1, 'https://evil.example')), /another site/)
  await refused(via(browserCert(pk, k1, HOME, { flags: 1 })), /without checking the person/)
  await refused(via(browserCert(pk, k1, HOME, { fields: { exp: Date.now() - 1 } })), /run out/)
  await refused(via(browserCert(pk, k1, HOME, { fields: { exp: Date.now() + 31 * 864e5 } })), /bad dates/)
  await refused(via(browserCert(pk, eve, HOME)), /signature/)
})

const world = newKey()
const kid = world.id.slice(0, 16)
const published = (extra = {}) => async () => [{ kid, alg: 'Ed25519', key: world.pub, validFrom: null, retiredAt: null, revoked: false, ...extra }]
const stamp = (fields = {}, signer = world) => signed({ v: 2, typ: 'stamp', iss: 'https://bridge.example', kid, sub: ada.id, id: 'champion', text: 'Crossed the bridge', data: null, iat: Date.now(), exp: null, ...fields }, signer)

test('T9: stamps are for one visitor, signed by the world they name, with a key it still vouches for', async () => {
  const ok = async (token, keys = published(), sub = ada.id) => (await checkStamp(token, sub, { keys })).ok
  assert.equal(await ok(stamp()), true)
  assert.equal(await ok(stamp(), published(), eve.id), false)
  assert.equal(await ok(stamp({}, eve)), false)
  assert.equal(await ok(stamp(), published({ revoked: true })), false)
  assert.equal(await ok(stamp(), published({ retiredAt: Date.now() - 1000 })), false)
  assert.equal(await ok(stamp({ iat: 1000 }), published({ validFrom: Date.now() - 1000 })), false)
  assert.equal(await ok(stamp({ exp: Date.now() - 1 })), false)
  assert.equal(await ok(ticket(ada, HOME, B)), false)
})
test('T11: no key is fetched from a world that is not listed', async () => {
  const real = globalThis.fetch
  let asked = 0
  globalThis.fetch = async () => (asked++, new Response('{}'))
  try {
    assert.deepEqual(await goodStamps([stamp()], ada.id, { stampTrust: { '*': 'ignore' } }), [])
    assert.equal(asked, 0)
  } finally {
    globalThis.fetch = real
  }
})

test('a portal goes through the visitor\'s home page, and a guest goes direct', () => {
  const visit = { ok: true, ticket: { home: HOME } }
  assert.equal(portalUrl(B + '/', visit), HOME + '/hop.html#to=' + encodeURIComponent(B + '/'))
  assert.equal(portalUrl(HOME + '/', visit), HOME + '/')
  assert.equal(portalUrl(B + '/', { ok: false }), B + '/')
  assert.throws(() => portalUrl('javascript:alert(1)', visit))
  assert.equal(new URL(withFragment(B + '/?x=1', { ticket: 't.s' })).search, '?x=1')
})

test('T6: avatars are judged by their description, before they are drawn', () => {
  const file = boxAvatar()
  const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.length)
  assert.equal(checkGlbHeader(file), null)
  assert.deepEqual(judgeAvatar(inspectAvatar(bytes)), [])
  assert.ok(judgeAvatar(inspectAvatar(bytes), { fileBytes: 1e7, triangles: 10, bones: 256, meshes: 32, materials: 32, textures: 32, textureSize: 4096, texturePixels: 2e7 }).length > 0)
  assert.match(checkGlbHeader(file.subarray(0, 100)), /cut short/)
})
