const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

test('temporary file names reject traversal in both prefix and postfix', () => {
  const tmp = require('tmp');
  for (const options of [{ prefix: '../escaped' }, { postfix: '../escaped' }]) {
    assert.throws(() => tmp.tmpNameSync(options));
  }
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'botlog-tmp-fixture-'));
  try {
    const file = tmp.fileSync({ dir: directory, prefix: 'ordinary-' });
    assert.equal(fs.realpathSync(path.dirname(file.name)), fs.realpathSync(directory));
    file.removeCallback();
    assert.equal(fs.existsSync(file.name), false);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('YAML nesting limits reject excessive collections without overflowing the stack', () => {
  const yaml = require('yaml');
  assert.throws(() => yaml.parse('['.repeat(2000) + '1' + ']'.repeat(2000)), error =>
    error.name === 'YAMLParseError' && error.code === 'RESOURCE_EXHAUSTION');
  assert.deepEqual(yaml.parse('service:\n  enabled: true\n'), { service: { enabled: true } });
});

test('Windows process launching preserves literal arguments and rejects batch line breaks', () => {
  const escape = require('cross-spawn/lib/util/escape');
  for (const value of ['line\nbreak', 'line\rbreak']) {
    assert.throws(() => escape.batchArgument(value), TypeError);
    assert.throws(() => escape.command(value), TypeError);
  }
  if (process.platform !== 'win32') return;
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'botlog-spawn-fixture-'));
  try {
    const batch = path.join(directory, 'capture args.cmd');
    const capture = path.join(directory, 'capture.cjs');
    fs.writeFileSync(capture, 'console.log(JSON.stringify(process.argv.slice(2)));');
    fs.writeFileSync(batch, `@"${process.execPath}" "${capture}" %*\r\n`);
    const args = ['ordinary value', 'quote"and\\backslash', '\\"&echo INJECTED&rem "', '%PATH%', '&echo INJECTED', '(fixture)'];
    const result = require('cross-spawn').sync(batch, args, { cwd: directory, encoding: 'utf8', timeout: 5000, windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout.trim()), args);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('Sucrase and its patched glob preserve compilation and absolute ignores in braced paths', async () => {
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'botlog-{sucrase}-'));
  try {
    fs.mkdirSync(path.join(directory, 'src'));
    fs.writeFileSync(path.join(directory, 'src/entry.ts'), 'export const amount: number = 42;');
    fs.writeFileSync(path.join(directory, 'src/ignored.ts'), 'ignored fixture');
    const sucraseRequire = createRequire(require.resolve('sucrase'));
    const matches = await sucraseRequire('glob').glob('src/**/*.ts', {
      cwd: directory, ignore: path.join(directory, 'src/ignored.ts').replaceAll('\\', '/'),
    });
    assert.deepEqual(matches.map(file => file.replaceAll('\\', '/')), ['src/entry.ts']);
    const output = {};
    require('node:vm').runInNewContext(require('sucrase').transform('export const amount: number = 42;', {
      transforms: ['typescript', 'imports'],
    }).code, { exports: output });
    assert.equal(output.amount, 42);
    // The project's CLI uses POSIX glob patterns. The packaged Linux build
    // exercises that path too; Windows uses the supported cwd-based API above.
    if (process.platform === 'win32') return;
    fs.unlinkSync(path.join(directory, 'src/ignored.ts'));
    fs.writeFileSync(path.join(directory, 'tsconfig.json'), JSON.stringify({
      include: ['src/**/*.ts'], compilerOptions: { module: 'commonjs', outDir: 'out' },
    }));
    require('node:child_process').execFileSync(process.execPath, [require.resolve('sucrase/bin/sucrase'), '--project', '.', '--quiet'], {
      cwd: directory, timeout: 10000, stdio: 'pipe', windowsHide: true,
    });
    assert.equal(require(path.join(directory, 'out/src/entry.js')).amount, 42);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('CSS selectors reject raw rule syntax and preserve escaped names', () => {
  const selectorRequire = createRequire(require.resolve('css-select'));
  const css = selectorRequire('css-what');
  for (const selector of ['@import', 'foo(bar']) assert.throws(() => css.parse(selector));
  const tokens = [[{ type: css.SelectorType.Tag, name: 'name{with}@delimiters', namespace: null }]];
  assert.deepEqual(css.parse(css.stringify(tokens)), tokens);
  assert.equal(css.stringify(css.parse('#fortuneText')), '#fortuneText');
});

test('CSS parsing and serialization handle deeply nested selectors without stack exhaustion', () => {
  const selectorRequire = createRequire(require.resolve('css-select'));
  const css = selectorRequire('css-what');
  for (const pseudo of ['is', 'not']) {
    const selector = `:${pseudo}(`.repeat(6000) + 'a' + ')'.repeat(6000);
    const parsed = css.parse(selector);
    assert.equal(css.stringify(parsed), selector);
  }
});

test('fortune HTML selectors still extract text and entities after parser updates', () => {
  const { parse } = require('node-html-parser');
  const root = parse('<section><p id="fortuneText">Good &amp; kind</p><span id="hanzi">福</span>' +
    '<span id="meaning">Good fortune</span><span id="numbers">1-2-3</span></section>');
  assert.equal(root.querySelector('#fortuneText').text, 'Good & kind');
  assert.equal(root.querySelector('#hanzi').text, '福');
  assert.equal(root.querySelector('#meaning').text, 'Good fortune');
  assert.equal(root.querySelector('#numbers').text, '1-2-3');
  assert.equal(root.querySelector('#missing'), null);
});

test('multipart field names and filenames cannot inject new part headers', () => {
  const FormData = require('form-data');
  for (const field of ['field"\r\nX-Injected: yes\r\nextra="', 'ordinary']) {
    const form = new FormData();
    form.append(field, Buffer.from('fixture'), { filename: 'name"\r\nX-Filename: yes.txt' });
    const body = form.getBuffer().toString();
    assert.ok(!body.includes('\r\nX-Injected:'));
    assert.ok(!body.includes('\r\nX-Filename:'));
    assert.ok(body.includes('fixture'));
  }
  const normal = new FormData(); normal.append('message', 'ordinary value');
  assert.match(normal.getBuffer().toString(), /name="message"\r\n\r\nordinary value/);
});

test('multipart boundaries do not use the application Math.random stream', () => {
  const FormData = require('form-data'), original = Math.random;
  try {
    Math.random = () => 0.25;
    assert.notEqual(new FormData().getBoundary(), new FormData().getBoundary());
  } finally { Math.random = original; }
});

test('the development runner rejects forged shell operators and preserves ordinary arguments', () => {
  const { quote, parse } = require('shell-quote');
  for (const op of [';\nfixture', ';\rfixture', ';\u2028fixture', 'unrecognized-operator'])
    assert.throws(() => quote([{ op }]), TypeError);
  const args = ['printf', 'ordinary value', 'two\nlines'];
  assert.deepEqual(parse(quote(args)), args);
  assert.deepEqual(parse(quote([{ op: '&&' }])), ['&&']);
});

test('canvas installation no longer includes the vulnerable legacy tar installer', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  const legacy = Object.keys(lock.packages).filter(key => key.endsWith('/node_modules/@mapbox/node-pre-gyp') ||
    key === 'node_modules/@mapbox/node-pre-gyp' || key.endsWith('/node_modules/tar') || key === 'node_modules/tar');
  assert.deepEqual(legacy, []);
});

test('oversized constrained API collections stop before visiting every element', () => {
  const { z } = require('zod');
  let visited = 0;
  const schema = z.array(z.string().refine(() => { visited++; return true; })).max(4);
  assert.equal(schema.safeParse(Array(10000).fill('fixture')).success, false);
  assert.ok(visited <= 4, 'Oversized arrays must be rejected before traversing their contents');
  assert.deepEqual(schema.parse(['ordinary']), ['ordinary']);
  assert.equal(schema.safeParse(Array(10000).fill({ unexpected: true })).success, false);
});

test('bulk validation emits one issue for malformed, oversized and sparse lists', () => {
  const ts = require('typescript'), vm = require('node:vm'), { z } = require('zod');
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, 'packages/api/src/boundedArray.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, require });
  let visited = 0;
  const element = z.string().refine(() => { visited++; return true; });
  const schema = exports.boundedArray(element, 100000);
  for (const value of [Array(100000).fill(null), Array(100001).fill('valid'), Array(100000)]) {
    const result = schema.safeParse(value);
    assert.equal(result.success, false); assert.equal(result.error.issues.length, 1);
  }
  assert.equal(visited, 0);
  assert.deepEqual(schema.parse(['ordinary']), ['ordinary']);
  const uuid = require('node:crypto').randomUUID();
  assert.equal(z.string().uuid().parse(uuid), uuid);
});

test('all Axios consumers resolve the patched compatible release', () => {
  const botRequire = createRequire(path.join(root, 'packages/bot/package.json'));
  const lyricsRequire = createRequire(botRequire.resolve('genius-discord-lyrics'));
  for (const resolver of [botRequire, lyricsRequire]) assert.equal(resolver('axios/package.json').version, '0.36.0');
});

test('the lyrics client still searches and parses ordinary provider responses', async () => {
  const lyricsRequire = createRequire(require.resolve('genius-discord-lyrics'));
  const axios = lyricsRequire('axios'), { GeniusLyrics } = require('genius-discord-lyrics');
  const adapter = axios.defaults.adapter;
  const log = console.log;
  const requests = [];
  let html;
  axios.defaults.adapter = async config => {
    requests.push(config.url);
    return { config, status: 200, statusText: 'OK', headers: {}, data:
      config.url.startsWith('https://api.genius.com/search?')
        ? { response: { hits: [{ result: { url: 'https://genius.com/fixture-lyrics' } }] } }
        : html };
  };
  // The old dependency logs errors. A failed control must not serialize HTTP
  // configuration or credentials into the test output.
  console.log = () => {};
  try {
    for (const [fixture, expected] of [
      ['<div class="lyrics">Ordinary fixture lyrics</div>', 'Ordinary fixture lyrics'],
      ['<div class="Lyrics__Container-sc-1ynbvzw-6">First line<br>Second &amp; kind</div>', 'First line\nSecond & kind'],
    ]) {
      html = fixture; requests.length = 0;
      assert.equal(await new GeniusLyrics('synthetic-test-token').fetchLyrics('Ordinary song'), expected);
      assert.equal(requests.length, 2);
    }
  } finally { axios.defaults.adapter = adapter; console.log = log; }
});

test('lyrics failures do not log request configuration or credentials', async () => {
  const lyricsRequire = createRequire(require.resolve('genius-discord-lyrics'));
  const axios = lyricsRequire('axios'), { GeniusLyrics } = require('genius-discord-lyrics');
  const adapter = axios.defaults.adapter, log = console.log, logged = [];
  axios.defaults.adapter = async config => {
    const error = new Error('Synthetic provider failure'); error.config = config; throw error;
  };
  console.log = (...args) => logged.push(args);
  try {
    await assert.rejects(new GeniusLyrics('synthetic-test-token').fetchLyrics('Ordinary song'));
    assert.equal(logged.length, 0);
  } finally { axios.defaults.adapter = adapter; console.log = log; }
});

test('HTML integrations use fixed selectors and never accept selectors from users or providers', () => {
  const ts = require('typescript');
  const files = [];
  function collect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) collect(file);
      else if (file.endsWith('.ts')) files.push(file);
    }
  }
  collect(path.join(root, 'packages/bot/src'));
  const lyrics = require.resolve('genius-discord-lyrics'); files.push(lyrics);
  let selectors = 0;
  for (const file of files) {
    const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const htmlSelector = ts.isPropertyAccessExpression(callee) && ['querySelector', 'querySelectorAll'].includes(callee.name.text);
        const lyricsSelector = file === lyrics && ((ts.isIdentifier(callee) && callee.text === '$') ||
          (ts.isPropertyAccessExpression(callee) && callee.name.text === 'find'));
        if (htmlSelector || lyricsSelector) {
          selectors++;
          assert.ok(node.arguments.length && ts.isStringLiteral(node.arguments[0]), 'Review untrusted CSS selector use in ' + path.relative(root, file));
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  assert.ok(selectors >= 7, 'Both HTML integrations must be covered');
});
