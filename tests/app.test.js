'use strict';
/* Regression tests for app.js mint-flow helpers.
   app.js is a browser script, so load it in a vm with DOM stubs
   (readyState 'loading' keeps init() deferred) and test the pure
   helpers directly. Run: node --test tests/app.test.js */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadApp() {
  const elements = {};
  function el(id) {
    if (!elements[id]) {
      elements[id] = {
        id, value: '', textContent: '', innerHTML: '', className: '',
        style: {}, disabled: false,
        querySelectorAll: () => [],
        addEventListener: () => {},
      };
    }
    return elements[id];
  }
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, BigInt, Math, JSON,
    art: require('../art.js'),
    document: {
      readyState: 'loading',
      getElementById: el,
      addEventListener: () => {},
      querySelectorAll: () => [],
      createElement: () => el('created-' + Math.random()),
    },
    window: {},
    localStorage: { getItem: () => null, setItem: () => {} },
    location: { origin: 'https://example.test' },
    fetch: async () => { throw new Error('fetch not stubbed'); },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  // Expose the helpers under test (typeof guards keep this loadable
  // against a version where one of them is missing).
  const shim = '\n;globalThis.__api = {' +
    ' sleep: typeof sleep !== "undefined" ? sleep : undefined,' +
    ' setStatus: setStatus, generateSet: generateSet,' +
    ' uploadPiece: uploadPiece,' +
    ' getSet: function () { return generatedSet; } };';
  vm.runInContext(src + shim, sandbox);
  return { api: sandbox.__api, elements, sandbox };
}

test('sleep exists and resolves (first-mint flow awaited an undefined sleep)', async () => {
  const { api } = loadApp();
  assert.strictEqual(typeof api.sleep, 'function');
  const t0 = Date.now();
  await api.sleep(20);
  assert.ok(Date.now() - t0 >= 15);
});

test('generateSet dedupes on all six traits (was t.palette, which is undefined)', () => {
  const { api, elements } = loadApp();
  // Pre-create via a first call path: elements are created on demand,
  // so set values through the same stub the app reads.
  api.generateSet(); // creates gen-size/gen-seed stubs with empty values
  elements['gen-size'].value = '250';
  elements['gen-seed'].value = 'sweep-seed';
  api.generateSet();
  const set = api.getSet();
  assert.strictEqual(set.length, 250);
  const keys = new Set(set.map((g) => {
    const t = g.traits;
    return [t.item, t.backdrop, t.model, t.symbol, t.anim, t.effect].join('/');
  }));
  assert.strictEqual(keys.size, 250);
  for (const g of set) {
    assert.ok(!('palette' in g.traits), 'traits have no palette field');
    assert.ok(g.traits.item && g.traits.model);
  }
});

test('setStatus renders links only when html=true, text otherwise', () => {
  const { api, elements } = loadApp();
  api.setStatus('Mint sent! <a href="https://x.test">tonviewer</a>', 'ok', true);
  assert.match(elements['mint-status'].innerHTML, /<a href=/);
  api.setStatus('<b>error text</b>', 'err');
  assert.strictEqual(elements['mint-status'].textContent, '<b>error text</b>');
});

test('uploadPiece sends the owner so royalty_address is not empty', async () => {
  const { api, sandbox } = loadApp();
  let sent = null;
  sandbox.fetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const traits = { item: 'gem', backdrop: 'black', model: 'nebula', symbol: 'star', anim: 'float', effect: 'none' };
  const coll = { id: 'abc123xyz0', name: 'C', desc: 'D', royalty: 5 };
  await api.uploadPiece(coll, 0, traits, 'Nebula Gem #0', 'R0lGODlh', 'EQowner-address');
  assert.strictEqual(sent.body.owner, 'EQowner-address');
  assert.strictEqual(sent.body.royalty, 5);
  assert.strictEqual(sent.body.attributes.length, 6);
});
