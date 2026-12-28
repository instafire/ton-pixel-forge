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
    ' clearAiArt: typeof clearAiArt !== "undefined" ? clearAiArt : undefined,' +
    ' reroll: typeof reroll !== "undefined" ? reroll : undefined,' +
    ' aiAttributes: typeof aiAttributes !== "undefined" ? aiAttributes : undefined,' +
    ' forgeAttributes: typeof forgeAttributes !== "undefined" ? forgeAttributes : undefined,' +
    ' aiBuildBody: typeof aiBuildBody !== "undefined" ? aiBuildBody : undefined,' +
    ' escapeJsonString: typeof escapeJsonString !== "undefined" ? escapeJsonString : undefined,' +
    ' aiPickImageValue: typeof aiPickImageValue !== "undefined" ? aiPickImageValue : undefined,' +
    ' startPreview: typeof startPreview !== "undefined" ? startPreview : undefined,' +
    ' stopPreview: typeof stopPreview !== "undefined" ? stopPreview : undefined,' +
    ' getPreviewTimer: function () { return previewTimer; },' +
    ' getAiState: function () { return aiState; },' +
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

test('clearAiArt disarms the AI GIF and hides the indicator', () => {
  const { api, elements } = loadApp();
  api.getAiState().gifB64 = 'R0lGODlh';
  api.clearAiArt();
  assert.strictEqual(api.getAiState().gifB64, null);
  assert.strictEqual(elements['ai-armed'].style.display, 'none');
});

test('reroll clears a stale AI GIF (new forge art must not reuse it)', () => {
  const { api } = loadApp();
  api.getAiState().gifB64 = 'R0lGODlh';
  api.reroll();
  assert.strictEqual(api.getAiState().gifB64, null);
});

test('aiAttributes describe the AI piece, forgeAttributes the traits', () => {
  const { api } = loadApp();
  api.getAiState().name = 'a neon crown';
  const ai = api.aiAttributes();
  // vm-realm objects: compare via JSON, not deepStrictEqual prototypes.
  assert.strictEqual(JSON.stringify(ai[0]), JSON.stringify({ trait_type: 'Source', value: 'AI Studio' }));
  assert.ok(ai.some((a) => a.trait_type === 'Prompt' && a.value === 'a neon crown'));
  const traits = { item: 'gem', backdrop: 'black', model: 'nebula', symbol: 'star', anim: 'float', effect: 'none' };
  const forge = api.forgeAttributes(traits);
  assert.strictEqual(forge.length, 6);
  assert.ok(forge.some((a) => a.trait_type === 'Item'));
});

test('uploadPiece uses caller-supplied (AI) attributes when given', async () => {
  const { api, sandbox } = loadApp();
  let sent = null;
  sandbox.fetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const traits = { item: 'gem', backdrop: 'black', model: 'nebula', symbol: 'star', anim: 'float', effect: 'none' };
  const coll = { id: 'abc123xyz0', name: 'C', desc: 'D', royalty: 5 };
  const attrs = [{ trait_type: 'Source', value: 'AI Studio' }];
  await api.uploadPiece(coll, 0, traits, 'AI piece #0', 'R0lGODlh', 'EQowner', attrs);
  assert.strictEqual(JSON.stringify(sent.body.attributes), JSON.stringify(attrs));
});

test('aiBuildBody JSON-escapes prompt and key inside the template', () => {
  const { api } = loadApp();
  const tpl = '{"model": "gpt-image-1", "prompt": "{{PROMPT}}", "key": "{{KEY}}"}';
  const body = api.aiBuildBody(tpl, 'a "quoted" \\ crown\nline2', 'sk-"x"\\y');
  const parsed = JSON.parse(body); // must be valid JSON
  assert.strictEqual(parsed.prompt, 'a "quoted" \\ crown\nline2');
  assert.strictEqual(parsed.key, 'sk-"x"\\y');
  assert.strictEqual(api.escapeJsonString('a"b\\c'), 'a\\"b\\\\c');
});

test('aiPickImageValue accepts both data[0].url and data[0].b64_json', () => {
  const { api } = loadApp();
  assert.strictEqual(api.aiPickImageValue({ data: [{ url: 'https://x/i.png' }] }, 'data[0].url'), 'https://x/i.png');
  // gpt-image-1 shape: configured path says .url, payload carries b64_json
  assert.strictEqual(api.aiPickImageValue({ data: [{ b64_json: 'QUJD' }] }, 'data[0].url'), 'QUJD');
  assert.strictEqual(api.aiPickImageValue({ data: [{ url: 'https://x/i.png' }] }, 'data[0].b64_json'), 'https://x/i.png');
  assert.strictEqual(api.aiPickImageValue({ data: [{}] }, 'data[0].url'), null);
});

test('preview timer starts and stops (tab switching pauses it)', () => {
  const { api, sandbox, elements } = loadApp();
  sandbox.setInterval = setInterval;
  sandbox.clearInterval = clearInterval;
  elements['preview-canvas'] = {
    getContext: () => ({ save() {}, setTransform() {}, clearRect() {}, restore() {} }),
  };
  assert.strictEqual(api.getPreviewTimer(), null);
  api.startPreview();
  assert.notStrictEqual(api.getPreviewTimer(), null);
  api.stopPreview();
  assert.strictEqual(api.getPreviewTimer(), null);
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
