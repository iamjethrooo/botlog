const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const dns = require('node:dns');
const { EventEmitter } = require('node:events');
const ts = require('typescript');
const { REST } = require('@discordjs/rest');
const root = path.resolve(__dirname, '..');

function load(file, requireModule = require('node:module').createRequire(path.join(root, file))) {
  const exports = {};
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  new Function('exports', 'require', '__dirname', compiled)(exports, requireModule, path.dirname(path.join(root, file)));
  return exports;
}

test('Discord REST selects IPv4 and reuses its connection beyond the default idle window', async () => {
  const { createDiscordRestAgent } = load('packages/bot/src/lib/discordRest.ts');
  const sockets = new Set(); let connections = 0;
  // No Keep-Alive timeout header: exercise the dispatcher's own idle policy.
  const body = JSON.stringify({ url: 'wss://fixture.invalid' });
  const server = net.createServer(socket => {
    connections++; sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    let input = '';
    socket.on('data', data => {
      input += data.toString();
      while (input.includes('\r\n\r\n')) {
        const end = input.indexOf('\r\n\r\n'); input = input.slice(end + 4);
        socket.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: keep-alive\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const agent = createDiscordRestAgent();
  const rest = new REST({ agent, api: 'http://localhost:' + server.address().port, retries: 0 });
  const lookup = dns.lookup, families = [];
  dns.lookup = function(host, options, callback) {
    if (host === 'localhost') families.push(options.family);
    return lookup.call(this, host, options, callback);
  };
  try {
    assert.deepEqual(await rest.get('/gateway', { auth: false }), { url: 'wss://fixture.invalid' });
    await new Promise(resolve => setTimeout(resolve, 4500));
    await rest.get('/gateway', { auth: false });
    assert.equal(connections, 1, 'An idle interaction must reuse the established connection');
    assert.deepEqual(families, [4], 'Discord lookups use IPv4 without changing global DNS defaults');
  } finally {
    dns.lookup = lookup; rest.clearHashSweeper(); rest.clearHandlerSweeper();
    await agent.close(); for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
});

test('the real bot constructor installs the scoped dispatcher on its Discord REST client', () => {
  const originalSecret = process.env.BOT_API_SECRET;
  process.env.BOT_API_SECRET = 'synthetic-ack-regression-secret-123456789';
  try {
    const agent = {}, options = [];
    class SapphireClient extends EventEmitter {
      constructor(value) { super(); options.push(value); this.ws = new EventEmitter(); }
    }
    const { ExtendedClient } = load('packages/bot/src/structures/ExtendedClient.ts', id => {
      if (id === '@sapphire/framework') return { SapphireClient };
      if (id === 'discord.js') return require(id);
      if (id === '../lib/discordRest') return { createDiscordRestAgent: () => agent };
      if (id === '../lib/utils/queue/QueueClient') return { QueueClient: class {} };
      if (id === 'ioredis') return class {};
      if (id === '../lib/utils/music/buttonsCollector') return { deletePlayerEmbed() {} };
      if (id === 'path') return path;
      if (id === 'dotenv') return { config() {} };
      throw Error('Unexpected isolated constructor dependency: ' + id);
    });
    new ExtendedClient();
    assert.equal(options[0].rest.agent, agent);
    assert.equal(options[0].loadMessageCommandListeners, true);
  } finally {
    if (originalSecret === undefined) delete process.env.BOT_API_SECRET;
    else process.env.BOT_API_SECRET = originalSecret;
  }
});
