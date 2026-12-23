const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { UserFacingError, commandError, externalError, dashboardError } = require('../packages/node/userErrors.cjs');

test('public errors classify known failures without reflecting exception content', () => {
  const secret = 'Bearer private-token https://private.example/';
  for (const error of [Error(secret), { message: secret }, { code: 'private-token' }, null]) {
    assert.ok(!commandError(error, 'daily').includes('private-token'));
    assert.match(commandError(error, 'daily'), /balance or history before retrying/);
  }
  assert.match(commandError({ code: 50013 }), /permission/);
  assert.match(commandError({ code: 10062 }), /expired/);
  assert.equal(commandError(new UserFacingError('Approved explanation')), 'Approved explanation');
  assert.match(externalError({ code: 'ETIMEDOUT' }, 'fortune').message, /too long/);
  assert.match(externalError({ response: { status: 500 } }, 'fortune').message, /returned an error/);
  assert.match(externalError({ code: 'ENOTFOUND' }, 'fortune').message, /connect/);
  assert.ok(!dashboardError(Error(secret), 'history').includes(secret));
  assert.match(dashboardError(Error(secret), 'purchase', true), /affected history/);
  assert.equal(dashboardError({ data: { code: 'BAD_REQUEST' }, message: 'Sold out.' }, 'shop'), 'Sold out.');
});

function load(file, dependencies, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, Buffer, Error, ...globals, require(id) {
    if (id === '@bbc-bot/node/userErrors.cjs') return require('../packages/node/userErrors.cjs');
    if (Object.hasOwn(dependencies, id)) return dependencies[id];
    throw Error('Unexpected test dependency: ' + id);
  } });
  return exports;
}

test('tsujiura distinguishes website status, changed HTML, image failure and Discord delivery failure', async () => {
  for (const scenario of ['http', 'missing', 'image', 'permission', 'success']) {
    let sends = 0, images = 0;
    const { TsujiuraCommand } = load('packages/bot/src/commands/fun/tsujiura.ts', {
      '../../lib/commandContext': { messageContext: x => x },
      '@sapphire/decorators': { ApplyOptions: () => x => x },
      '@sapphire/framework': { Command: class {} },
      'discord.js': { AttachmentBuilder: class {} },
      'node-fetch': { default: async () => ({ ok: scenario !== 'http', text: async () => '<html />' }) },
      'node-html-parser': { parse: () => ({ querySelector: selector => selector === '#fortuneText' && scenario !== 'missing' ? { text: 'A fortune' } : null }) },
      sharp: { default: () => { images++; return { composite: () => ({ png: () => ({ toBuffer: async () => {
        if (scenario === 'image') throw Error('private path');
        return Buffer.from('png');
      } }) }) }; } },
    });
    const command = new TsujiuraCommand();
    const promise = command.messageRun({ author: { id: 'test' }, channel: { send: async () => {
      sends++;
      if (scenario === 'permission') throw { code: 50013 };
    } } });
    if (scenario === 'success') { await promise; assert.equal(sends, 1); }
    else await assert.rejects(promise, error => {
      assert.ok(!error.message.includes('private path'));
      return { http: /website returned an error/, missing: /page format may have changed/, image: /could not create the cookie image/, permission: /permission/ }[scenario].test(error.message);
    });
    if (scenario === 'http' || scenario === 'missing') { assert.equal(images, 0); assert.equal(sends, 0); }
  }
});

test('API formatter removes raw exceptions and stacks, preserves intentional validation messages', () => {
  let formatter;
  load('packages/api/src/trpc.ts', {
    '@trpc/server': { initTRPC: { context: () => ({ create: options => {
      formatter = options.errorFormatter;
      return { procedure: { use: () => ({}) } };
    } }) } },
    superjson: {},
  });
  const shape = { message: 'private-token', data: { stack: 'private-token', code: 'INTERNAL_SERVER_ERROR' } };
  const result = formatter({ shape, error: { code: 'INTERNAL_SERVER_ERROR', message: 'private-token', cause: Error('private-token') } });
  assert.ok(!JSON.stringify(result).includes('private-token'));
  assert.equal(formatter({ shape, error: { code: 'BAD_REQUEST', message: 'This item is sold out.' } }).message, 'This item is sold out.');
});
