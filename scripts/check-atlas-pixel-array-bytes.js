#!/usr/bin/env node
//
// AtlasDataStore.pixelArrayBytes() — the bytes of the pixel arrays the stored
// atlases hold, which an embedder subtracts when it measures its own script
// heap (the atlas cache stays until atlases are deleted).
//
// Asserts, each in a clean child process (BitmapText._atlasFormat is set once,
// before the first loadFont):
//   1. 'imageData' path: an empty store reads 0; one atlas reads exactly its
//      data array's byteLength, which is width × height × 4; two atlases read
//      the sum; unloading one atlas leaves the other's; unloading all reads 0.
//   2. Default 'imageElement' path with a canvas that keeps its pixels in a
//      `data` typed array (the Node stand-in): the same bytes as path 1 for
//      the same atlas.
//   3. Default path with an ELEMENT-like canvas, which keeps no pixel array the
//      script can reach: the atlas is stored and valid, and reads 0.
//
// Run: node scripts/check-atlas-pixel-array-bytes.js
//      (or npm run test-atlas-pixel-array-bytes; also part of test-embedder)
// Exits non-zero on any failed assertion.

'use strict';

const path = require('path');
const child_process = require('child_process');
const PROJECT_ROOT = path.resolve(__dirname, '..');

// Fonts known to be in font-assets/ (Arial at density 1, as the demos use).
const ID_A = 'density-1-0-Arial-style-normal-weight-normal-size-19-0';
const ID_B = 'density-1-0-Arial-style-normal-weight-normal-size-20-0';

// Each child prints one JSON line (its last stdout line) with the readings
// the parent asserts on.
const child = `
'use strict';

// Keeps its pixels in a data typed array, as canvas-mock does.
class ArrayCanvas {
  constructor() { this.width = 0; this.height = 0; this.data = null; }
  getContext() { return new ArrayCtx(this); }
}
class ArrayCtx {
  constructor(c) { this.c = c; }
  createImageData(w, h) {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }
  putImageData(imgData) {
    this.c.data = imgData.data;
    this.c.width = imgData.width;
    this.c.height = imgData.height;
  }
}
// Stands for a canvas or image ELEMENT: its pixels live where the script
// cannot reach them, so nothing is kept on the object but its size.
class ElementCanvas {
  constructor() { this.width = 0; this.height = 0; }
  getContext() { return new ElementCtx(this); }
}
class ElementCtx {
  constructor(c) { this.c = c; }
  createImageData(w, h) {
    return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
  }
  putImageData(imgData) {
    this.c.width = imgData.width;
    this.c.height = imgData.height;
  }
}

require('${path.join(PROJECT_ROOT, 'dist/bitmaptext-node.min.js').replace(/\\\\/g, '\\\\\\\\')}');

const mode = process.env.ATLAS_BYTES_MODE;
BitmapText.setCanvasFactory(() => mode === 'element' ? new ElementCanvas() : new ArrayCanvas());
if (mode === 'imageData') BitmapText.setAtlasFormat('imageData');
BitmapText.setFontDirectory('${path.join(PROJECT_ROOT, 'font-assets/').replace(/\\\\/g, '\\\\\\\\')}');

function atlasFacts(id) {
  const a = AtlasDataStore.getAtlasData(FontProperties.fromIDString(id));
  if (!a) return null;
  const pixels = a.atlasImage.image.data;
  return {
    width: a.width,
    height: a.height,
    valid: AtlasDataStore.isValidAtlas(a),
    dataBytes: ArrayBuffer.isView(pixels) ? pixels.byteLength : null
  };
}

(async () => {
  const r = { mode };
  r.empty = AtlasDataStore.pixelArrayBytes();
  await BitmapText.loadFont('${ID_A}');
  r.a = atlasFacts('${ID_A}');
  r.afterA = AtlasDataStore.pixelArrayBytes();
  if (mode === 'imageData') {
    await BitmapText.loadFont('${ID_B}');
    r.b = atlasFacts('${ID_B}');
    r.afterAB = AtlasDataStore.pixelArrayBytes();
    BitmapText.unloadAtlas('${ID_A}');
    r.afterUnloadA = AtlasDataStore.pixelArrayBytes();
    BitmapText.unloadAllAtlases();
    r.afterUnloadAll = AtlasDataStore.pixelArrayBytes();
  }
  console.log(JSON.stringify(r));
})().catch(e => {
  console.log(JSON.stringify({ error: String(e && e.message || e) }));
  process.exit(2);
});
`;

function runChild(mode) {
  const out = child_process.spawnSync('node', ['-e', child], {
    encoding: 'utf8',
    cwd: PROJECT_ROOT,
    env: { ...process.env, ATLAS_BYTES_MODE: mode },
  });
  const lines = (out.stdout || '').split('\n').filter(s => s.trim());
  const last = lines[lines.length - 1];
  try {
    return JSON.parse(last);
  } catch (e) {
    return { error: `child (mode=${mode}) status ${out.status}, no JSON report; stderr: ${out.stderr}` };
  }
}

let failures = 0;
function check(label, holds, detail) {
  if (holds) { console.log(`  ✓ ${label}`); return; }
  failures++;
  console.error(`  ✗ ${label}`);
  if (detail) console.error(`     ${detail}`);
}
const isPositiveInt = n => Number.isInteger(n) && n > 0;

console.log("1. 'imageData' path: the store reads its atlases' pixel arrays");
const d = runChild('imageData');
if (d.error) {
  check('imageData path loaded both atlases', false, d.error);
} else {
  check('an empty store reads 0', d.empty === 0, `read: ${d.empty}`);
  check('atlas A has a pixel array of width × height × 4 bytes',
    d.a && isPositiveInt(d.a.dataBytes) && d.a.dataBytes === d.a.width * d.a.height * 4,
    `atlas A: ${JSON.stringify(d.a)}`);
  check('one atlas reads exactly its pixel array', d.afterA === (d.a && d.a.dataBytes),
    `read: ${d.afterA}, atlas A's array: ${d.a && d.a.dataBytes}`);
  check('two atlases read the sum',
    d.b && isPositiveInt(d.b.dataBytes) && d.afterAB === d.a.dataBytes + d.b.dataBytes,
    `read: ${d.afterAB}, A + B: ${d.a && d.a.dataBytes} + ${d.b && d.b.dataBytes}`);
  check("unloading atlas A leaves atlas B's bytes", d.afterUnloadA === (d.b && d.b.dataBytes),
    `read: ${d.afterUnloadA}, atlas B's array: ${d.b && d.b.dataBytes}`);
  check('unloading all atlases reads 0', d.afterUnloadAll === 0, `read: ${d.afterUnloadAll}`);
}

console.log('\n2. A canvas keeping its pixels in a data array: the same bytes');
const c = runChild('array');
if (c.error) {
  check('array-canvas path loaded the atlas', false, c.error);
} else {
  check('an empty store reads 0', c.empty === 0, `read: ${c.empty}`);
  check("one atlas reads its canvas's pixel array",
    c.a && isPositiveInt(c.a.dataBytes) && c.afterA === c.a.dataBytes,
    `read: ${c.afterA}, atlas: ${JSON.stringify(c.a)}`);
  check("the same bytes as the 'imageData' path for the same atlas",
    !d.error && c.afterA === d.afterA, `canvas: ${c.afterA}, imageData: ${d.afterA}`);
}

console.log('\n3. An element-like canvas, holding no pixel array: reads 0');
const e = runChild('element');
if (e.error) {
  check('element path loaded the atlas', false, e.error);
} else {
  check('the atlas is stored and valid', e.a && e.a.valid === true && e.a.dataBytes === null,
    `atlas: ${JSON.stringify(e.a)}`);
  check('the store reads 0', e.afterA === 0, `read: ${e.afterA}`);
}

console.log('');
if (failures === 0) {
  console.log('✅ All atlas pixel-array-bytes assertions passed.');
  process.exit(0);
} else {
  console.error(`❌ ${failures} assertion(s) failed.`);
  process.exit(1);
}
