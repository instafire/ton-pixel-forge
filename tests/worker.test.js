'use strict';
/* Worker /mint validation tests with a mock KV.
   worker.js is an ES module for Cloudflare; load it via a data: URL
   so no package.json / build step is needed.
   Run: node --test tests/worker.test.js */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

async function loadWorker() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'worker', 'worker.js'), 'utf8');
  const mod = await import('data:text/javascript,' + encodeURIComponent(src));
  const kv = new Map();
  const env = {
    FORGE_KV: {
      get: async (k) => (kv.has(k) ? kv.get(k) : null),
      put: async (k, v) => { kv.set(k, v); },
    },
  };
  const post = (body) => mod.default.fetch(new Request('https://forge.test/mint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), env);
  const get = (p) => mod.default.fetch(new Request('https://forge.test' + p), env);
  return { kv, post, get };
}

const GIF_B64 = Buffer.from('GIF89a' + '\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;').toString('base64');
const good = {
  collId: 'abc123xyz0', index: 0, name: 'Nebula Gem #0', gif: GIF_B64,
  collectionName: 'C', collectionDesc: 'D', royalty: 5,
  owner: 'EQowner-address',
  attributes: [{ trait_type: 'Item', value: 'Gem' }],
};

test('valid mint upload stores item + collection metadata', async () => {
  const { kv, post } = await loadWorker();
  const r = await post(good);
  assert.strictEqual(r.status, 200);
  const meta = JSON.parse(kv.get('meta:abc123xyz0:0'));
  assert.strictEqual(meta.name, 'Nebula Gem #0');
  assert.strictEqual(meta.royalty.royalty_percent, 5);
  assert.strictEqual(meta.royalty.royalty_address, 'EQowner-address');
  assert.deepStrictEqual(meta.attributes, [{ trait_type: 'Item', value: 'Gem' }]);
  assert.ok(kv.has('gif:abc123xyz0:0'));
  assert.ok(kv.has('meta:abc123xyz0:collection'));
});

test('non-GIF payload is rejected and nothing is stored', async () => {
  const { kv, post } = await loadWorker();
  const r = await post({ ...good, gif: Buffer.from('not a gif at all').toString('base64') });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(kv.size, 0);
});

test('index must be an integer in range ("1abc" used to land on 1)', async () => {
  const { post } = await loadWorker();
  for (const index of ['1abc', 1.5, -1, 100001, null]) {
    const r = await post({ ...good, index });
    assert.strictEqual(r.status, 400, 'index=' + index);
  }
});

test('collId is validated, not silently stripped into another id', async () => {
  const { post } = await loadWorker();
  for (const collId of ['ABC123xyz0', 'abc-123xyz', 'ab', '', 42]) {
    const r = await post({ ...good, collId });
    assert.strictEqual(r.status, 400, 'collId=' + collId);
  }
});

test('royalty is clamped to the app range 0-30', async () => {
  const { kv, post } = await loadWorker();
  await post({ ...good, royalty: 999 });
  assert.strictEqual(JSON.parse(kv.get('meta:abc123xyz0:0')).royalty.royalty_percent, 30);
  await post({ ...good, index: 1, royalty: 'junk' });
  assert.strictEqual(JSON.parse(kv.get('meta:abc123xyz0:1')).royalty.royalty_percent, 0);
});

test('attributes are sanitized to trait_type/value strings', async () => {
  const { kv, post } = await loadWorker();
  await post({
    ...good,
    attributes: [
      { trait_type: 'Item', value: 'Gem', evil: '<script>' },
      { nope: true },
      'string',
      { trait_type: 'x'.repeat(200), value: 'y'.repeat(200) },
    ],
  });
  const attrs = JSON.parse(kv.get('meta:abc123xyz0:0')).attributes;
  assert.strictEqual(attrs.length, 2);
  assert.deepStrictEqual(attrs[0], { trait_type: 'Item', value: 'Gem' });
  assert.strictEqual(attrs[1].trait_type.length, 64);
  assert.strictEqual(attrs[1].value.length, 128);
});

test('unknown GET path is 404, not 200', async () => {
  const { get } = await loadWorker();
  const r = await get('/nope');
  assert.strictEqual(r.status, 404);
});
