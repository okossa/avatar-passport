// The whole trip in real Chrome, against the demo network:   npm run test:browser
// Needs `npm install` and, once, `npx playwright install chromium` (or CHROME=<path to a Chrome>).
// SHOTS=<folder> keeps screenshots.
import fs from 'node:fs'
import { chromium } from 'playwright'
import { startDemo } from '../demo/serve.mjs'
import { newKey, ticket } from './kit.mjs'

let failed = 0
const expect = (ok, what, got = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && got !== '' ? '  -> ' + JSON.stringify(got) : ''}`)
}
const demo = await startDemo(4100)
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const modules = new URL('../node_modules', import.meta.url).pathname

async function person({ clock = 0 } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 560 } })
  if (clock) await ctx.addInitScript((ms) => { const now = Date.now.bind(Date); Date.now = () => now() + ms }, clock)
  // three.js comes from node_modules instead of the CDN
  await ctx.route('https://cdn.jsdelivr.net/**', (route) => {
    const f = new URL(route.request().url()).pathname.replace(/^\/npm\/(three|@pixiv\/three-vrm)@[^/]+/, modules + '/$1')
    return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f), headers: { 'access-control-allow-origin': '*' } })
  })
  const p = await ctx.newPage()
  p.on('pageerror', (e) => expect(false, 'no errors on the page', e.message))
  return p
}
const shot = (p, name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png` })
const arrived = async (p, world) => {
  await p.waitForFunction((o) => location.origin === o && window.__ovp && document.getElementById('status').textContent && !/loading avatar/.test(document.getElementById('status').textContent), world, { timeout: 30000 })
  return p.evaluate(() => ({ visit: window.__ovp.visit, avatar: !!window.__ovp.vrm, status: document.getElementById('status').textContent, stamps: document.getElementById('stamps').textContent, url: location.href }))
}
const atHome = async (p) => {
  await p.goto(demo.home)
  await p.waitForFunction(() => document.querySelectorAll('.swatch').length === 3)
  return p.locator('#sub').innerText()
}
const yes = (p) => p.getByRole('button', { name: 'Yes, travel as myself' })

try {
  const p = await person()
  const sub = await atHome(p)
  expect(/^[a-f0-9]{64}$/.test(sub), 'the home page makes a passport')
  expect((await p.evaluate(async () => (await (await import('/passport/home.js')).identity()).privateKey.extractable)) === false, 'whose key cannot be read out')
  await p.locator('#name').fill('Grace')
  await p.locator('.swatch').nth(1).click()
  await p.getByRole('button', { name: 'Get a stamp' }).click()
  await p.locator('text=Stamped').waitFor()
  await shot(p, 'home')

  await p.getByRole('button', { name: 'Go to World A' }).click()
  let at = await arrived(p, demo.a)
  expect(at.visit.ok && at.visit.ticket.sub === sub && at.visit.ticket.name === 'Grace', 'World A: the same person, without a question', at)
  expect(at.avatar, 'wearing her avatar', at.status)
  expect(/Took the demo tour/.test(at.stamps) && at.visit.stamps[0]?.trust === 'count', 'with her stamp')
  expect(at.url === demo.a + '/', 'and nothing left in the address bar', at.url)
  await p.waitForTimeout(1500)
  await shot(p, 'world-a')

  await p.evaluate(() => window.__ovp.travel(window.__ovp.portals[0]))
  await yes(p).waitFor()
  expect(/localhost:4102/.test(await p.locator('#box').innerText()), 'World B is not listed: her home page asks first')
  await shot(p, 'hop')
  await yes(p).click()
  at = await arrived(p, demo.b)
  expect(at.visit.ok && at.visit.ticket.sub === sub && at.avatar, 'World B: the same person, the same avatar', at)
  expect(demo.seen.every((u) => !/handoff/.test(u)), 'no world\'s web host ever saw a ticket')

  // what must not work
  const eve = newKey()
  const q = await person()
  const open = async (token) => {
    await q.goto('about:blank')
    await q.goto(demo.a + '/#handoff=' + token)
    const r = await arrived(q, demo.a)
    await q.evaluate(() => sessionStorage.clear())
    return r.visit
  }
  expect((await open(ticket(eve, demo.home, demo.a))).ok, 'a ticket works in the world it is for')
  expect(!(await open(ticket(eve, demo.home, demo.b))).ok, 'and not in another')
  expect(!(await open(ticket(eve, demo.home, demo.a, { sub }))).ok, 'nobody can use her visitor id')
  await q.goto(demo.home + '/hop.html#to=' + encodeURIComponent('javascript:alert(1)'))
  await q.locator('text=nowhere to travel').waitFor()
  expect(true, 'the hop goes only to web addresses')

  for (const hour of [36e5, -36e5]) {
    const late = await person({ clock: hour })
    await atHome(late)
    await late.getByRole('button', { name: 'Go to World A' }).click()
    at = await arrived(late, demo.a)
    expect(at.visit.ok, `a clock that is an hour ${hour > 0 ? 'fast' : 'slow'} does not matter`, at.visit.why)
  }

  // the same passport in another browser
  const authenticator = async (page) => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
    return { cdp, authenticatorId }
  }
  await p.goto(demo.home + '/passport.html')
  const one = await authenticator(p)
  await p.getByRole('button', { name: 'Add a passkey' }).click()
  await p.locator('text=can bring this passport to another device').waitFor()
  const { credentials } = await one.cdp.send('WebAuthn.getCredentials', { authenticatorId: one.authenticatorId })
  const n = await person()
  await n.goto(demo.home + '/passport.html')
  const two = await authenticator(n)
  await two.cdp.send('WebAuthn.addCredential', { authenticatorId: two.authenticatorId, credential: credentials[0] })
  await n.getByRole('button', { name: 'Get my passport with a passkey' }).click()
  await n.waitForURL(demo.home + '/')
  expect((await atHome(n)) === sub, 'a passkey brings the passport to another browser')
  await n.getByRole('button', { name: 'Go to World A' }).click()
  at = await arrived(n, demo.a)
  expect(at.visit.ok && at.visit.ticket.sub === sub, 'which can travel as the same visitor', at.visit)
} catch (err) {
  expect(false, 'the test ran to the end', err.message)
} finally {
  await browser.close()
  demo.stop()
}
console.log(failed ? `${failed} failed` : 'all good')
process.exit(failed ? 1 : 0)
