// Is worlds.json well formed? Runs with npm test, so a pull request that adds a world is checked too.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { cleanName } from '../passport.js'

const worlds = JSON.parse(fs.readFileSync(new URL('../worlds.json', import.meta.url)))
const FIELDS = ['name', 'url', 'by', 'blurb', 'passport']

test('worlds.json', () => {
  assert.ok(Array.isArray(worlds) && worlds.length > 0)
  assert.equal(new Set(worlds.map((w) => w.url)).size, worlds.length, 'every url is listed once')
  for (const w of worlds) {
    assert.deepEqual(Object.keys(w).sort(), [...FIELDS].sort(), `${w.name}: exactly the fields ${FIELDS.join(', ')}`)
    assert.equal(new URL(w.url).protocol, 'https:', `${w.name}: url is https`)
    for (const [f, max] of [['name', 60], ['by', 60], ['blurb', 140]]) assert.equal(cleanName(w[f], max), w[f], `${w.name}: ${f} is plain text, at most ${max} characters`)
    assert.ok(['home', 'reads', 'planned'].includes(w.passport), `${w.name}: passport is home, reads or planned`)
  }
})
