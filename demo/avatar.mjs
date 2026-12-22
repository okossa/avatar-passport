// Builds a small VRM 1.0 avatar out of boxes, so the demo and the tests need no model files.
const BONES = {
  // name: [parent, x, y, z of the joint, then the box around it: centre x, y, z and size x, y, z]
  hips: [null, 0, 0.9, 0, 0, 0.02, 0, 0.32, 0.2, 0.2],
  spine: ['hips', 0, 1.05, 0, 0, 0.2, 0, 0.38, 0.42, 0.22],
  head: ['spine', 0, 1.5, 0, 0, 0.16, 0, 0.32, 0.32, 0.3],
}
for (const [side, s] of [['left', 1], ['right', -1]]) {
  Object.assign(BONES, {
    [side + 'UpperLeg']: ['hips', 0.09 * s, 0.86, 0, 0, -0.2, 0, 0.14, 0.4, 0.16],
    [side + 'LowerLeg']: [side + 'UpperLeg', 0.09 * s, 0.46, 0, 0, -0.18, 0, 0.12, 0.36, 0.14],
    [side + 'Foot']: [side + 'LowerLeg', 0.09 * s, 0.08, 0, 0, -0.04, 0.05, 0.13, 0.08, 0.26],
    [side + 'UpperArm']: ['spine', 0.22 * s, 1.4, 0, 0.13 * s, 0, 0, 0.26, 0.12, 0.12],
    [side + 'LowerArm']: [side + 'UpperArm', 0.48 * s, 1.4, 0, 0.12 * s, 0, 0, 0.24, 0.1, 0.1],
    [side + 'Hand']: [side + 'LowerArm', 0.72 * s, 1.4, 0, 0.05 * s, 0, 0, 0.1, 0.08, 0.1],
  })
}

const FACES = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
]

// color: [r, g, b], each 0 to 1. Returns the bytes of a .vrm file.
export function boxAvatar(color = [0.55, 0.35, 0.9]) {
  const names = Object.keys(BONES)
  const pos = [], nor = [], idx = []
  for (const [n, u, v] of FACES) {
    const at = pos.length / 3
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(...n.map((x, i) => (x + a * u[i] + b * v[i]) / 2))
      nor.push(...n)
    }
    idx.push(at, at + 1, at + 2, at, at + 2, at + 3)
  }
  const bin = Buffer.concat([Buffer.from(new Float32Array(pos).buffer), Buffer.from(new Float32Array(nor).buffer), Buffer.from(new Uint16Array(idx).buffer)])
  const nodes = names.map((name) => {
    const [parent, x, y, z] = BONES[name]
    const p = parent ? BONES[parent].slice(1, 4) : [0, 0, 0]
    return { name, translation: [x - p[0], y - p[1], z - p[2]], children: names.map((c, i) => (BONES[c][0] === name ? i : -1)).filter((i) => i >= 0) }
  })
  names.forEach((name, i) => {
    const b = BONES[name]
    nodes[i].children.push(nodes.length)
    nodes.push({ name: name + 'Box', mesh: name === 'head' || name.endsWith('Hand') ? 1 : 0, translation: b.slice(4, 7), scale: b.slice(7, 10) })
  })
  const mesh = (material) => ({ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material }] })
  const json = {
    asset: { version: '2.0', generator: 'avatar-passport demo' },
    extensionsUsed: ['VRMC_vrm'],
    extensions: {
      VRMC_vrm: {
        specVersion: '1.0',
        meta: { name: 'Box person', version: '1', authors: ['Avatar Passport demo'], licenseUrl: 'https://vrm.dev/licenses/1.0/', avatarPermission: 'everyone', allowRedistribution: true, modification: 'allowModificationRedistribution', commercialUsage: 'corporation', creditNotation: 'unnecessary' },
        humanoid: { humanBones: Object.fromEntries(names.map((n, i) => [n, { node: i }])) },
      },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes: [mesh(0), mesh(1)],
    materials: [color, [0.78, 0.55, 0.38]].map((c) => ({ pbrMetallicRoughness: { baseColorFactor: [...c, 1], metallicFactor: 0, roughnessFactor: 0.9 } })),
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 36, type: 'SCALAR' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 288 }, { buffer: 0, byteOffset: 288, byteLength: 288 }, { buffer: 0, byteOffset: 576, byteLength: 72 }],
    buffers: [{ byteLength: bin.length }],
  }
  for (const n of nodes) if (!n.children?.length) delete n.children
  let text = JSON.stringify(json)
  while (text.length % 4) text += ' '
  const head = Buffer.alloc(20)
  head.write('glTF', 0)
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(28 + text.length + bin.length, 8)
  head.writeUInt32LE(text.length, 12)
  head.write('JSON', 16)
  const binHead = Buffer.alloc(8)
  binHead.writeUInt32LE(bin.length, 0)
  binHead.write('BIN\0', 4)
  return Buffer.concat([head, Buffer.from(text), binHead, bin])
}
