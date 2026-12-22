/**
 * Avatar checks (SPEC 7). License: MIT.
 *
 * A visitor's own .vrm is a file from a stranger that every other visitor's browser will download,
 * parse and draw. These checks keep one oversized or broken file from hurting everyone in the room:
 *
 * - checkGlbHeader(bytes): the cheap container check, used by the server on upload (it does not look
 *   at the 3D content) and by the client
 * - inspectAvatar(arrayBuffer): reads the file's JSON chunk and image headers (nothing is decoded or
 *   drawn) and reports size, triangles, bones, meshes, materials and texture sizes
 * - judgeAvatar(report, budget): lists what is over budget
 * - checkAvatar(arrayBuffer): the two above, run in a Web Worker when there is one, so a huge or
 *   hostile file cannot freeze the page
 *
 * The client runs checkAvatar before uploading a visitor's file and again before showing any player's
 * avatar; a file that fails is not shown and the default avatar is used instead.
 */

// what a visitor's avatar may cost. Roughly the top of VRChat's "Poor" range on mobile: generous enough
// for a typical VRoid export, small enough for a phone with twenty avatars in the room.
export const AVATAR_BUDGET = {
  fileBytes: 10 * 1024 * 1024, // also enforced by the server (AVATAR_MAX_MB)
  triangles: 70000,
  bones: 256, // joints in the largest skin
  meshes: 32, // mesh primitives, about one draw call each
  materials: 32,
  textures: 32,
  textureSize: 4096, // widest side of any texture, in pixels
  texturePixels: 20 * 1000 * 1000, // all textures together (decoded, 4 bytes a pixel: about 80 MB)
}

// 12-byte GLB header: "glTF", version 2, total length equal to the file's length
export function checkGlbHeader(bytes) {
  if (!bytes || bytes.length < 20) return 'the file is too small to be a VRM'
  if (bytes[0] !== 0x67 || bytes[1] !== 0x6c || bytes[2] !== 0x54 || bytes[3] !== 0x46) return 'this is not a VRM/GLB file'
  const u32 = o => (bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0
  if (u32(4) !== 2) return 'unsupported GLB version'
  if (u32(8) !== bytes.length) return 'the file is cut short or has extra data'
  return null
}

// NOTE: inspectAvatar is also run inside a Web Worker by turning it into source text, so it must stay
// self-contained: no imports, no references to anything outside its own body.
export function inspectAvatar(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer)
  const view = new DataView(arrayBuffer)
  const fail = error => ({ ok: false, error })
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67) return fail('this is not a VRM/GLB file')
  if (view.getUint32(4, true) !== 2) return fail('unsupported GLB version')
  if (view.getUint32(8, true) !== bytes.length) return fail('the file is cut short or has extra data')
  // chunks: JSON first, then (optionally) one binary chunk
  const jsonLength = view.getUint32(12, true)
  if (view.getUint32(16, true) !== 0x4e4f534a) return fail('the file has no JSON chunk')
  if (jsonLength > 8 * 1024 * 1024 || 20 + jsonLength > bytes.length) return fail('the file description is too large')
  let json
  try {
    json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)))
  } catch (err) {
    return fail('the file description cannot be read')
  }
  let bin = null
  const binStart = 20 + jsonLength
  if (binStart + 8 <= bytes.length && view.getUint32(binStart + 4, true) === 0x004e4942) {
    const binLength = view.getUint32(binStart, true)
    if (binStart + 8 + binLength > bytes.length) return fail('the file is cut short')
    bin = bytes.subarray(binStart + 8, binStart + 8 + binLength)
  }
  const list = v => (Array.isArray(v) ? v : [])
  const ext = json.extensions || {}
  const isVrm = !!(ext.VRM || ext.VRMC_vrm)
  // anything that makes the browser fetch something else is refused: the avatar must be one file
  for (const b of list(json.buffers)) if (b && b.uri) return fail('the file points to data outside itself')
  for (const i of list(json.images)) if (i && i.uri && !/^data:/.test(i.uri)) return fail('the file points to an image outside itself')

  const accessors = list(json.accessors)
  let triangles = 0
  let meshes = 0
  for (const mesh of list(json.meshes)) {
    for (const prim of list(mesh && mesh.primitives)) {
      meshes++
      const mode = prim.mode === undefined ? 4 : prim.mode
      const acc = accessors[prim.indices !== undefined ? prim.indices : prim.attributes && prim.attributes.POSITION]
      const count = acc && Number.isFinite(acc.count) ? acc.count : 0
      if (mode === 4) triangles += Math.floor(count / 3)
      else if (mode === 5 || mode === 6) triangles += Math.max(0, count - 2)
    }
  }
  let bones = 0
  for (const skin of list(json.skins)) bones = Math.max(bones, list(skin && skin.joints).length)

  // texture sizes from the image headers (PNG, JPEG, WebP); nothing is decoded
  const views = list(json.bufferViews)
  const sizeOf = d => {
    const dv = new DataView(d.buffer, d.byteOffset, d.byteLength)
    if (d.length > 24 && d[0] === 0x89 && d[1] === 0x50) return [dv.getUint32(16), dv.getUint32(20)] // PNG IHDR
    if (d.length > 4 && d[0] === 0xff && d[1] === 0xd8) {
      let o = 2
      while (o + 9 < d.length) {
        if (d[o] !== 0xff) return null
        const marker = d[o + 1]
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [dv.getUint16(o + 7), dv.getUint16(o + 5)]
        o += 2 + dv.getUint16(o + 2)
      }
      return null
    }
    if (d.length > 30 && d[0] === 0x52 && d[1] === 0x49 && d[8] === 0x57 && d[9] === 0x45) {
      const kind = String.fromCharCode(d[12], d[13], d[14], d[15])
      if (kind === 'VP8X') return [1 + (d[24] | (d[25] << 8) | (d[26] << 16)), 1 + (d[27] | (d[28] << 8) | (d[29] << 16))]
      if (kind === 'VP8 ') return [dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff]
      if (kind === 'VP8L') return [1 + (((d[22] & 0x3f) << 8) | d[21]), 1 + (((d[24] & 0x0f) << 10) | (d[23] << 2) | ((d[22] & 0xc0) >> 6))]
    }
    return null
  }
  let textureSize = 0
  let texturePixels = 0
  let textures = 0
  for (const image of list(json.images)) {
    textures++
    let data = null
    if (image && image.bufferView !== undefined && bin) {
      const bv = views[image.bufferView]
      if (bv && Number.isFinite(bv.byteLength)) data = bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength)
    }
    const size = data ? sizeOf(data) : null
    if (!size || !(size[0] > 0) || !(size[1] > 0)) return fail('a texture is in a format that cannot be checked (use PNG, JPEG or WebP inside the file)')
    textureSize = Math.max(textureSize, size[0], size[1])
    texturePixels += size[0] * size[1]
  }
  return { ok: true, isVrm, fileBytes: bytes.length, triangles, bones, meshes, materials: list(json.materials).length, textures, textureSize, texturePixels }
}

// returns a list of problems (empty: within budget)
export function judgeAvatar(report, budget = AVATAR_BUDGET) {
  if (!report.ok) return [report.error]
  const problems = []
  if (!report.isVrm) problems.push('it is a plain GLB, not a VRM avatar')
  const over = (key, text, show = v => v.toLocaleString('en-US')) => {
    if (report[key] > budget[key]) problems.push(`${text}: ${show(report[key])} (limit ${show(budget[key])})`)
  }
  over('fileBytes', 'file size', v => (v / 1048576).toFixed(1) + ' MB')
  over('triangles', 'triangles')
  over('bones', 'bones')
  over('meshes', 'meshes')
  over('materials', 'materials')
  over('textures', 'textures')
  over('textureSize', 'largest texture side', v => v + ' px')
  over('texturePixels', 'texture pixels in total', v => (v / 1e6).toFixed(1) + ' million')
  return problems
}

// resolves { ok, problems, report }. Runs in a Web Worker when available (and gives up after 10 s).
let worker = null
let nextId = 0
const waiting = new Map()
function getWorker() {
  if (worker || typeof Worker === 'undefined' || typeof Blob === 'undefined') return worker
  try {
    const source = `const inspectAvatar = ${inspectAvatar.toString()}
      onmessage = e => {
        let report
        try { report = inspectAvatar(e.data.buffer) } catch (err) { report = { ok: false, error: 'the file cannot be read' } }
        postMessage({ id: e.data.id, report })
      }`
    worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'application/javascript' })))
    worker.onmessage = e => {
      waiting.get(e.data.id)?.(e.data.report)
      waiting.delete(e.data.id)
    }
    worker.onerror = () => {
      for (const done of waiting.values()) done({ ok: false, error: 'the file could not be checked' })
      waiting.clear()
      worker = null
    }
  } catch (err) {
    worker = null
  }
  return worker
}

export async function checkAvatar(arrayBuffer, budget = AVATAR_BUDGET) {
  // the size limit first, so nothing oversized is even handed to the parser
  if (arrayBuffer.byteLength > budget.fileBytes) {
    return { ok: false, problems: [`file size: ${(arrayBuffer.byteLength / 1048576).toFixed(1)} MB (limit ${(budget.fileBytes / 1048576).toFixed(1)} MB)`], report: null }
  }
  const w = getWorker()
  let report
  if (w) {
    report = await new Promise(resolve => {
      const id = ++nextId
      const timer = setTimeout(() => {
        waiting.delete(id)
        resolve({ ok: false, error: 'checking the file took too long' })
      }, 10000)
      waiting.set(id, r => {
        clearTimeout(timer)
        resolve(r)
      })
      w.postMessage({ id, buffer: arrayBuffer }) // structured clone: the caller keeps its copy
    })
  } else {
    try {
      report = inspectAvatar(arrayBuffer)
    } catch (err) {
      report = { ok: false, error: 'the file cannot be read' }
    }
  }
  const problems = judgeAvatar(report, budget)
  return { ok: problems.length === 0, problems, report }
}
