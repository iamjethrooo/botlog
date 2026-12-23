// Offline Discord fixtures; no .env, application startup, network or application database.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const discord = require('discord.js');

const root = path.resolve(__dirname, '..');
const guildId = '1223433266237935818', channelId = '1223433266237935819';
const leaderId = '1223433266237935820', secondId = '1223433266237935821', thirdId = '1223433266237935822', victimId = '1223433266237935823';
const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

test('inline heist delivery skips a bailed sentence and removes a role if bail overlaps assignment', async () => {
  for (const staleBefore of [true, false]) {
    const f = fixture(); f.heistSuccess = false;
    let checks = 0; f.jailEligible = async () => !staleBefore && ++checks === 1;
    await f.execute('heist'); await f.button('heist', 'start', leaderId);
    assert.equal(f.grants.length, staleBefore ? 0 : 1);
    assert.equal(f.removals.length, staleBefore ? 0 : 1);
    assert.equal(f.settlements.length, 1);
  }
});

test('inline heist delivery restores a newer sentence role after an overlapping stale removal', async () => {
  const f = fixture(); f.heistSuccess = false; let eligibility = 0, required = 0;
  f.jailEligible = async () => ++eligibility === 1;
  f.jailRoleRequired = async () => ++required > 1;
  await f.execute('heist'); await f.button('heist', 'start', leaderId);
  assert.equal(f.grants.length, 2); assert.equal(f.removals.length, 1);
  assert.equal(f.recoveryProgress.at(-1).status, 'DONE');
});

test('inline heist removal uncertainty restores the role and leaves recovery unconfirmed', async () => {
  const f = fixture(); f.heistSuccess = false; let eligibility = 0, required = 0;
  f.jailEligible = async () => ++eligibility === 1;
  f.jailRoleRequired = async () => { if (++required > 1) throw Error('Lost sentence check'); return false; };
  await f.execute('heist'); await f.button('heist', 'start', leaderId);
  assert.equal(f.grants.length, 2); assert.equal(f.removals.length, 1);
  assert.equal(f.recoveryProgress.length, 0);
  assert.match(f.messages[0].payload.embeds[0].description, /check the jail roles/);
});

function fixture(settings = {}, environment = {}) {
  let now = 1800000000000, sequence = 30, nextTimer = 0;
  const timers = new Map(), messages = [], replies = [], journal = new Map(), settlements = [], grants = [], removals = [], recoveryProgress = [];
  const config = { roleIdInmate: 'inmate', coinEmoji: '🪙', heistCooldown: '60', holdupCooldown: '60', coinflipCooldown: '60',
    heistWaitingTime: '600', holdupWaitingTime: '300', rrWaitingTime: '180', heistMaxMembers: '10', holdupMaxMembers: '5',
    rrMaxPlayers: '6', rrMinBet: '1', rrMaxBet: '200', ...settings };
  const profiles = new Map([leaderId, secondId, thirdId, victimId].map(id => [id, { cash: 1000, lastHeistAt: null, lastCoinFlipAt: null }]));
  const members = new Map([...profiles.keys()].map(id => [id, { id, displayHexColor: '#349c73', user: { id, bot: false },
    roles: { cache: new Set(), add: async role => grants.push({ id, role }), remove: async role => removals.push({ id, role }) } }]));
  const f = { random: 0.99, rules: { restrictCommands: false, commandChannelIds: [] }, beforeUser: null, beforeEdit: null, beforeSend: null,
    beforeSettlement: null, rejectEdits: false, settlementError: null, wagerStatus: 'settled', heistSuccess: true, heistJailTime: 7200, holdupSuccess: true,
    lastHoldup: null, lastTarget: null, disabled: [], profiles, members, messages, replies, journal, settlements, grants, removals, recoveryProgress,
    jailEligible: async () => true, jailRoleRequired: async () => false };
  const client = { intervals: {}, holdupVictim: '', rrActive: false };
  const id = () => '12234332662379358' + (++sequence);
  function message(payload) {
    const record = { id: id(), edits: [], payload: plain(payload), guildId, channelId };
    record.url = `https://discord.com/channels/${guildId}/${channelId}/${record.id}`;
    record.edit = async value => {
      const copy = plain(value);
      if (f.beforeEdit) await f.beforeEdit(copy, record);
      if (f.rejectEdits) throw Error('Simulated Discord failure');
      record.payload = copy; record.edits.push({ at: now, ...copy });
      return record;
    };
    messages.push(record);
    return record;
  }
  const guild = { id: guildId, members: { fetch: async input => {
    const member = members.get(typeof input === 'string' ? input : input.user);
    if (!member) throw Error('Not a guild member');
    return member;
  } } };
  const channel = { send: async payload => message(payload) };
  f.source = (userId = leaderId, victim) => ({ id: id(), guild, guildId, channel, channelId, author: { id: userId }, member: members.get(userId),
    mentions: { users: new discord.Collection(victim ? [[victim, { id: victim }]] : []) },
    send: async payload => { if (f.beforeSend) await f.beforeSend(payload); return message(payload); },
    reply: async payload => { replies.push(payload); return {}; } });
  const api = {
    setting: { getByKey: { mutate: async ({ key }) => config[key] } },
    command: { getDisabledCommands: { query: async () => ({ disabledCommands: f.disabled }) } },
    user: { getUserById: { query: async ({ id }) => { if (f.beforeUser) await f.beforeUser(id); return { user: profiles.get(id) }; } } },
    holdupLog: { getLastHoldup: { query: async () => ({ lastHoldup: f.lastHoldup }) }, getLastTimeHeldup: { query: async () => ({ lastTimeHeldup: f.lastTarget }) } },
    recovery: { progress: { mutate: async value => recoveryProgress.push(value) },
      jailEligible: { query: () => f.jailEligible() }, jailRoleRequired: { query: () => f.jailRoleRequired() } },
    economyGame: Object.fromEntries(['settleHeist', 'settleHoldup', 'settleWager'].map(method => [method, { mutate: async input => {
      settlements.push({ method, input: plain(input) });
      if (f.beforeSettlement) await f.beforeSettlement(input);
      if (f.settlementError) throw f.settlementError;
      const shares = input.playerIds.map(id => ({ id, amount: 100 }));
      if (method === 'settleHeist') return { success: f.heistSuccess, total: shares.length * 100, shares,
        jailTime: f.heistSuccess ? 0 : f.heistJailTime, jailRoleId: !f.heistSuccess && f.heistJailTime > 0 ? 'inmate' : null };
      if (method === 'settleHoldup') return { success: f.holdupSuccess, total: shares.length * 100, shares };
      const winners = input.playerIds.filter(id => id !== input.loserId);
      return { ...input, status: f.wagerStatus, shares: winners.map((id, index) => ({ id,
        amount: Math.floor(input.bet / winners.length) + (index < input.bet % winners.length ? 1 : 0) })) };
    } }]))
  };
  const lifecycle = { isStopping: () => false,
    setTimeout(callback, delay) { const timer = ++nextTimer; timers.set(timer, { callback, at: now + delay }); return timer; },
    clearTimeout(timer) { timers.delete(timer); } };
  const cache = new Map();
  function load(file) {
    const absolute = path.resolve(root, file);
    if (cache.has(absolute)) return cache.get(absolute);
    const exports = {}; cache.set(absolute, exports);
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true,
    } }).outputText, { exports, process: { env: { GUILD_ID: guildId, CHINESE: 'false', ...environment } }, console: { error() {} },
      Math: Object.assign(Object.create(Math), { random: () => f.random }),
      Date: class extends Date { static now() { return now; } },
      require(request) {
        if (request === 'discord.js') return discord;
        if (request === '@sapphire/decorators') return { ApplyOptions: () => value => value };
        if (request === '@sapphire/framework') return { Command: class {}, Listener: class {}, container: { client } };
        if (!request.startsWith('.')) throw Error('Forbidden dependency: ' + request);
        const dependency = path.resolve(path.dirname(absolute), request + '.ts');
        if (dependency.endsWith(path.join('src', 'trpc.ts'))) return { trpcNode: api };
        if (dependency.endsWith(path.join('lib', 'lifecycle.ts'))) return lifecycle;
        if (dependency.endsWith(path.join('lib', 'serverRules.ts'))) return { getServerRules: async () => f.rules };
        if (dependency.endsWith(path.join('lib', 'gameLobbies.ts'))) return {
          rememberLobby: row => journal.set(row.id, { ...journal.get(row.id), ...row }), forgetLobby: id => journal.delete(id),
        };
        return load(dependency);
      },
    }, { filename: absolute });
    return exports;
  }
  const classes = { heist: ['heist', 'HeistCommand'], holdup: ['holdup', 'HoldupCommand'], roulette: ['russian-roulette', 'RussianRouletteCommand'] };
  f.execute = async (kind, argument = '', userId = leaderId, victim) => {
    const [file, name] = classes[kind];
    const command = new (load(`packages/bot/src/commands/economy/${file}.ts`)[name])();
    return command.execute(f.source(userId, victim), argument);
  };
  f.slash = async (kind, action = 'create', userId = leaderId, victim, bet = 100) => {
    const [file, name] = classes[kind];
    const command = new (load(`packages/bot/src/commands/economy/${file}.ts`)[name])();
    const source = f.source(userId, victim), responses = [];
    await command.chatInputRun({
      ...source, user: source.author, inCachedGuild: () => true,
      options: { getString: () => action, getInteger: () => bet,
        getUser: () => victim ? { id: victim } : null, getAttachment: () => null },
      deferReply: async () => responses.push('deferred'),
      editReply: async payload => responses.push(payload),
      deleteReply: async () => responses.push('deleted'),
    });
    return responses;
  };
  f.coinflip = async (userId = leaderId, bet = 100, prediction = 'heads') => {
    let original;
    const source = f.source(userId);
    await new (load('packages/bot/src/commands/economy/games.ts').GamesCommand)().chatInputRun({
      ...source, user: source.author, commandId: 'games-command', deferReply: async () => {},
      options: { getInteger: () => bet, getString: () => prediction },
      editReply: async payload => { if (!original) original = message(payload); else await original.edit(payload); return original; },
    });
    return original;
  };
  const lobby = load('packages/bot/src/lib/gameLobby.ts');
  f.lobby = kind => lobby.findGameLobby(kind, guildId);
  f.button = async (kind, action, userId = secondId, overrides = {}) => {
    const current = f.lobby(kind);
    const original = messages.find(message => message.id === current.messageId);
    const responses = [];
    await lobby.handleGameLobbyButton({ customId: `game-lobby:${current.id}:${action}`, guildId, channelId,
      user: { id: userId }, message: original, deferUpdate: async () => {}, followUp: async payload => { assert.equal(payload.ephemeral, true); responses.push(payload.content); }, ...overrides });
    return responses;
  };
  f.advance = async milliseconds => {
    const until = now + milliseconds;
    while ([...timers.values()].some(task => task.at <= until)) {
      const [timer, task] = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      timers.delete(timer); now = task.at; await task.callback();
    }
    now = until;
  };
  f.client = client; f.config = config; f.load = load; f.now = () => now;
  return f;
}

test('compact lobbies use native fields/buttons and update the same message through command and button joins', async () => {
  const f = fixture();
  await f.execute('heist');
  const original = f.messages[0];
  assert.equal(original.payload.embeds[0].title, '🏦 Bank Heist');
  assert(!original.payload.embeds[0].image && !original.payload.embeds[0].thumbnail);
  assert.equal(original.payload.components[0].components.length, 2);
  await f.button('heist', 'join');
  await f.execute('heist', 'JOIN', thirdId);
  assert.equal(f.messages.length, 1);
  assert.match(original.payload.embeds[0].fields.at(-1).name, /3\/10/);
  assert.match(original.payload.embeds[0].fields.at(-1).value, new RegExp(secondId + '[\\s\\S]*' + thirdId));
  assert.equal(f.journal.get(f.lobby('heist').id).messageId, original.id);
});

test('successful buttons silently acknowledge and update the lobby; invalid actions remain private', async () => {
  for (const kind of ['heist', 'holdup', 'roulette', 'coinflip']) {
    const f = fixture();
    if (kind === 'coinflip') await f.coinflip();
    else await f.execute(kind, kind === 'roulette' ? '100' : '', leaderId, victimId);
    let acknowledgements = 0;
    assert.deepEqual(await f.button(kind, 'join', secondId, {
      deferUpdate: async () => { acknowledgements++; },
      deferReply: async () => { throw Error('Successful buttons must not create a reply'); },
    }), []);
    assert.equal(acknowledgements, 1);
    if (kind !== 'coinflip') {
      assert.match((await f.button(kind, 'join', secondId))[0], /already joined/);
      assert.deepEqual(await f.button(kind, 'start', leaderId), []);
    }
    assert.equal(f.messages.length, 1);
    assert.deepEqual(f.replies, []);
  }
});

test('game slash create, join and start remove their private placeholders without success confirmations', async () => {
  for (const kind of ['heist', 'holdup', 'roulette']) {
    const f = fixture();
    assert.deepEqual(await f.slash(kind, 'create', leaderId, victimId), ['deferred', 'deleted']);
    assert.deepEqual(await f.slash(kind, 'join', secondId), ['deferred', 'deleted']);
    assert.deepEqual(await f.slash(kind, 'start'), ['deferred', 'deleted']);
    assert.equal(f.messages.length, 1);
    assert.equal(f.settlements.length, 1);
  }
});

test('other slash commands retain the existing completion reply', async () => {
  const f = fixture(), source = f.source(), responses = [];
  await f.load('packages/bot/src/lib/commandContext.ts').runGuildSlash({
    ...source, user: source.author, inCachedGuild: () => true,
    options: { getUser: () => null, getAttachment: () => null },
    deferReply: async () => {}, editReply: async payload => responses.push(payload),
    deleteReply: async () => { throw Error('Default completion must be preserved'); },
  }, async () => {});
  assert.deepEqual(responses, ['Command processed. Results are posted in this channel.']);
});

test('only the host starts early; heist and holdup still allow solo attempts', async () => {
  for (const kind of ['heist', 'holdup']) {
    const f = fixture();
    await f.execute(kind, '', leaderId, victimId);
    assert.match((await f.button(kind, 'start'))[0], /Only the host/);
    assert.equal(f.settlements.length, 0);
    await f.button(kind, 'start', leaderId);
    assert.equal(f.settlements.length, 1);
    assert.deepEqual(f.settlements[0].input.playerIds, [leaderId]);
    assert.equal(f.messages.length, 1);
    assert.equal(f.lobby(kind), undefined);
  }
});

test('deadlines use configured values; coinflip expires, crew games resolve solo and roulette cancels with one player', async () => {
  for (const kind of ['heist', 'holdup', 'roulette']) {
    const f = fixture({ heistWaitingTime: '2', holdupWaitingTime: '2', rrWaitingTime: '2' });
    await f.execute(kind, kind === 'roulette' ? '100' : '', leaderId, victimId);
    assert.match(f.messages[0].payload.embeds[0].fields.find(field => field.name === 'Auto-start').value, new RegExp(String(f.now() / 1000 + 2)));
    await f.advance(1999); assert.equal(f.settlements.length, 0);
    await f.advance(1); assert.equal(f.settlements.length, kind === 'roulette' ? 0 : 1);
    assert.deepEqual(f.messages[0].payload.components, []);
  }
  const f = fixture();
  await f.coinflip(); await f.advance(60000);
  assert.equal(f.settlements.length, 0);
  assert.match(f.messages[0].payload.embeds[0].title, /expired/);
  assert.equal(f.lobby('coinflip'), undefined);
});

test('roulette requires two players; shots replace one message with a full one-second pause before the next edit', async () => {
  const f = fixture();
  await f.execute('roulette', '100');
  assert.match((await f.button('roulette', 'start', leaderId))[0], /at least 2/);
  await f.button('roulette', 'join'); await f.button('roulette', 'join', thirdId);
  await f.button('roulette', 'start', leaderId);
  const original = f.messages[0], start = f.now();
  assert.match(original.payload.embeds[0].description, /Spinning/);
  await f.advance(999); assert(!original.payload.embeds[0].description.includes('pulls the trigger'));
  await f.advance(1); assert.match(original.payload.embeds[0].description, new RegExp(leaderId + '.*click'));
  await f.advance(1000); assert.match(original.payload.embeds[0].description, new RegExp(secondId + '.*click'));
  assert(!original.payload.embeds[0].description.includes(leaderId));
  await f.advance(1000); assert.match(original.payload.embeds[0].description, new RegExp(thirdId + '.*bang'));
  await f.advance(999); assert.match(original.payload.embeds[0].description, /\*bang\*/);
  await f.advance(1); assert.equal(original.payload.embeds[0].title, '🎲 Russian Roulette Results');
  assert.match(original.payload.embeds[0].description, /gained 🪙50/);
  assert.match(original.payload.embeds[0].description, new RegExp(thirdId + '> lost 🪙100'));
  assert.equal(f.messages.length, 1); assert.equal(f.settlements.length, 1);
  const shots = original.edits.filter(edit => edit.embeds[0].description?.includes('pulls the trigger'));
  assert.deepEqual(shots.map(edit => edit.at - start), [1000, 2000, 3000]);
  assert.equal(f.client.rrActive, false); assert.equal(f.journal.size, 0);
});

test('roulette distinguishes missing lobbies from invalid bets and handles an omitted slash bet', async () => {
  for (const action of ['join', 'start']) {
    const f = fixture(); await f.execute('roulette', action);
    assert.equal(f.replies[0], 'No roulette lobby is open. Create one first.');
    assert.equal(f.lobby('roulette'), undefined); assert.equal(f.settlements.length, 0);
  }
  for (const bet of ['', 'zero', '0', '-1', '1.5']) {
    const f = fixture(); await f.execute('roulette', bet);
    assert.equal(f.replies[0], 'Enter a positive whole-number bet.');
    assert.equal(f.lobby('roulette'), undefined); assert.equal(f.settlements.length, 0);
  }
  const missing = fixture();
  assert.deepEqual(await missing.slash('roulette', 'create', leaderId, undefined, null), ['deferred', 'deleted']);
  assert.equal(missing.messages[0].payload, 'Enter a positive whole-number bet.');
  assert.equal(missing.lobby('roulette'), undefined); assert.equal(missing.settlements.length, 0);
  const limits = fixture(); await limits.execute('roulette', '201');
  assert.equal(limits.replies[0], 'Choose a bet between 1 and 200.');
});

test('roulette stops at a first or middle bang, and players after the loser still share winnings', async () => {
  for (const random of [0, 0.5]) {
    const f = fixture(); f.random = random;
    await f.execute('roulette', '101'); await f.button('roulette', 'join'); await f.button('roulette', 'join', thirdId);
    await f.button('roulette', 'start', leaderId); await f.advance(5000);
    const shots = f.messages[0].edits.filter(edit => edit.embeds[0].description?.includes('pulls the trigger'));
    assert.equal(shots.length, random === 0 ? 1 : 2);
    assert.match(shots.at(-1).embeds[0].description, /\*bang\*/);
    assert.match(f.messages[0].payload.embeds[0].description, new RegExp(thirdId + '> gained 🪙50'));
    assert.match(f.messages[0].payload.embeds[0].description, /gained 🪙51/);
  }
});

test('slow Discord edits never overlap or skip shots, and each next pause starts after edit confirmation', async () => {
  const f = fixture(); await f.execute('roulette', '100'); await f.button('roulette', 'join');
  await f.button('roulette', 'start', leaderId);
  let release;
  f.beforeEdit = async payload => { if (payload.embeds[0].description.includes('click')) await new Promise(resolve => { release = resolve; }); };
  const pending = f.advance(1000); await flush();
  assert.equal(f.messages[0].edits.filter(edit => edit.embeds[0].description?.includes('pulls the trigger')).length, 0);
  release(); await pending;
  await f.advance(999); assert.match(f.messages[0].payload.embeds[0].description, /click/);
  await f.advance(1); assert.match(f.messages[0].payload.embeds[0].description, /\*bang\*/);
});

test('competing joins at capacity and competing starts settle only the frozen participants once', async () => {
  const f = fixture({ heistMaxMembers: '2' }); await f.execute('heist');
  let release;
  f.beforeUser = async id => { if (id !== leaderId) await new Promise(resolve => { const previous = release; release = () => { previous?.(); resolve(); }; }); };
  const a = f.button('heist', 'join', secondId), b = f.button('heist', 'join', thirdId);
  await flush(); release(); await Promise.all([a, b]);
  assert.equal(f.settlements.length, 1); assert.equal(f.settlements[0].input.playerIds.length, 2);
  const g = fixture(); await g.execute('heist');
  await Promise.all([g.button('heist', 'start', leaderId), g.button('heist', 'start', leaderId)]);
  await g.advance(600000); assert.equal(g.settlements.length, 1);
});

test('a join still awaiting eligibility cannot enter a lobby whose deadline has fired', async () => {
  const f = fixture({ heistWaitingTime: '1' }); await f.execute('heist');
  let release; f.beforeUser = async id => { if (id === secondId) await new Promise(resolve => { release = resolve; }); };
  const join = f.button('heist', 'join'); await flush(); await f.advance(1000); release();
  assert.match((await join)[0], /no longer accepting/);
  assert.deepEqual(f.settlements[0].input.playerIds, [leaderId]);
});

test('buttons recheck current jail roles, channel rules, balances and cooldowns', async () => {
  for (const restriction of ['jail', 'channel', 'funds', 'cooldown', 'level', 'disabled']) {
    const f = fixture(); await f.coinflip();
    if (restriction === 'jail') f.members.get(secondId).roles.cache.add('inmate');
    if (restriction === 'channel') f.rules = { restrictCommands: true, commandChannelIds: [] };
    if (restriction === 'funds') f.profiles.get(secondId).cash = 0;
    if (restriction === 'cooldown') f.profiles.get(secondId).lastCoinFlipAt = new Date(f.now());
    if (restriction === 'level') f.members.get(secondId).roles.cache.add('742226368213024839');
    if (restriction === 'disabled') f.disabled = ['games-command'];
    const response = (await f.button('coinflip', 'join'))[0];
    assert.match(response, /jail|channel|coins|again|level|disabled/); assert.equal(f.settlements.length, 0);
  }
});

test('holdup protects its target, blocks target joins, and retains the waiting-lobby shop signal', async () => {
  const f = fixture(); await f.execute('holdup', '', leaderId, victimId);
  assert.equal(f.client.holdupVictim, victimId); assert(f.client.intervals.holdup);
  assert.match((await f.button('holdup', 'join', victimId))[0], /against yourself/);
  await f.button('holdup', 'start', leaderId);
  assert.equal(f.client.intervals.holdup, undefined); assert.equal(f.settlements[0].input.victimId, victimId);
  const g = fixture(); g.lastTarget = { timestamp: new Date(g.now()) };
  await g.execute('holdup', '', leaderId, victimId); assert.equal(g.messages.length, 0); assert.match(g.replies[0], /recently/);
});

test('a holdup target stays protected while the lobby is posting; failed posts release that signal', async () => {
  const f = fixture(); let release;
  f.beforeSend = async () => new Promise(resolve => { release = resolve; });
  const posting = f.execute('holdup', '', leaderId, victimId); await flush();
  assert.equal(f.messages.length, 0); assert.equal(f.client.holdupVictim, victimId); assert(f.client.intervals.holdup);
  await f.advance(300000); assert.equal(f.settlements.length, 0);
  release(); await posting;
  assert.equal(f.settlements.length, 1); assert.equal(f.client.intervals.holdup, undefined);
  const g = fixture(); g.beforeSend = async () => { throw Error('Simulated send failure'); };
  await g.execute('holdup', '', leaderId, victimId);
  assert.equal(g.client.intervals.holdup, undefined); assert.equal(g.client.holdupVictim, '');
  assert.equal(g.lobby('holdup'), undefined); assert.equal(g.settlements.length, 0);
});

test('coinflip preserves predictions and wager limits, updates its own invitation and frees both players', async () => {
  const f = fixture(); await f.coinflip(leaderId, 100, 'tails');
  assert.equal(f.messages[0].payload.components[0].components[0].label, 'Take heads');
  await f.button('coinflip', 'join');
  assert.equal(f.messages.length, 1); assert.equal(f.settlements.length, 1);
  assert.equal(f.messages[0].payload.embeds[0].title, '🪙 Coin Flip Results');
  assert.match(f.messages[0].payload.embeds[0].description, /The coin landed on \*\*tails\*\*/);
  assert.match(f.messages[0].payload.embeds[0].description, new RegExp(leaderId + '> gained 🪙100'));
  assert.match(f.messages[0].payload.embeds[0].description, new RegExp(secondId + '> lost 🪙100'));
  assert.equal(f.load('packages/bot/src/commands/economy/games.ts').playersInGame.size, 0);
  const g = fixture(); await g.coinflip(leaderId, 201); assert.equal(g.journal.size, 0); assert.equal(g.settlements.length, 0);
});

test('jail roles still follow failed heist settlements', async () => {
  const f = fixture(); f.heistSuccess = false; await f.execute('heist'); await f.button('heist', 'start', leaderId);
  assert.deepEqual(f.grants, [{ id: leaderId, role: 'inmate' }]);
  assert.match(f.messages[0].payload.embeds[0].description, /2 hours/);
});

test('unknown API outcomes direct members to staff without retrying or discarding the recovery journal', async () => {
  const f = fixture(); f.settlementError = Error('Simulated lost response');
  await f.execute('roulette', '100'); await f.button('roulette', 'join'); await f.button('roulette', 'start', leaderId);
  await f.advance(10000); assert.equal(f.settlements.length, 1);
  assert.match(f.messages[0].payload.embeds[0].description, /Ask staff/);
  assert(!f.messages[0].payload.embeds[0].description.includes('coin history')); assert.equal(f.journal.size, 1);
});

test('failed reveal edits never reroll or charge again; a failed final display retains its journal', async () => {
  const f = fixture(); await f.execute('roulette', '100'); await f.button('roulette', 'join'); await f.button('roulette', 'start', leaderId);
  f.rejectEdits = true; await f.advance(10000);
  assert.equal(f.settlements.length, 1); assert.equal(f.journal.size, 1); assert.equal(f.lobby('roulette'), undefined);
});

test('a failed warning edit still tells the initiating player to ask staff, without suggesting a financial retry', async () => {
  const f = fixture(); await f.execute('roulette', '100'); await f.button('roulette', 'join');
  f.beforeSettlement = async () => { f.rejectEdits = true; };
  f.settlementError = Error('Lost settlement response');
  const responses = await f.button('roulette', 'start', leaderId);
  assert.match(responses[0], /Result unconfirmed.*Ask staff/); assert.doesNotMatch(responses[0], /Try again/);
  assert.equal(f.settlements.length, 1); assert.equal(f.journal.size, 1);
});

test('foreign, stale and unacknowledged buttons cannot mutate a lobby', async () => {
  const f = fixture(); await f.execute('heist');
  assert.match((await f.button('heist', 'join', secondId, { channelId: 'other-channel' }))[0], /closed/);
  assert.match((await f.button('heist', 'join', secondId, { message: { id: 'other-message' } }))[0], /closed/);
  await assert.rejects(f.button('heist', 'start', leaderId, { deferUpdate: async () => { throw Error('Already acknowledged'); } }));
  assert.equal(f.settlements.length, 0); assert.deepEqual(Array.from(f.lobby('heist').playerIds), [leaderId]);
});

test('roulette retains five click and five bang variations without changing the recorded outcome', () => {
  const f = fixture();
  const { getRouletteMessage } = f.load('packages/bot/src/lib/rouletteReveal.ts');
  const clicks = [
    `Lucky shot, <@${leaderId}>!`, 'Phew, that was a close one!', `You got lucky, <@${leaderId}>!`,
    `Looks like you're a survivor, <@${leaderId}>!`, `Wow, that was a nail-biter, but you made it, <@${leaderId}>!`,
  ];
  const bangs = [
    `Oh no, <@${leaderId}>... better luck next time.`, `Sadly, <@${leaderId}> didn't make it this time.`,
    `It looks like luck wasn't on <@${leaderId}>'s side.`, `Better luck next time, <@${leaderId}>... if there is one.`,
    `The odds weren't in <@${leaderId}>'s favor this time.`,
  ];
  for (let index = 0; index < 5; index++) {
    f.random = (index + 0.5) / 5;
    assert.equal(getRouletteMessage(leaderId, true), `<@${leaderId}> pulls the trigger... *click*! ${clicks[index]}`);
    assert.equal(getRouletteMessage(leaderId, false), `<@${leaderId}> pulls the trigger... *bang*! ${bangs[index]}`);
  }
  assert.equal(f.settlements.length, 0);
});

test('results name the bank loot or target penalties instead of leaving their meaning implicit', async () => {
  const heist = fixture(); await heist.execute('heist'); await heist.button('heist', 'start', leaderId);
  const bank = heist.messages[0].payload.embeds[0];
  assert.equal(bank.title, '🏦 Bank Heist Results');
  assert.match(bank.description, /A total of 🪙100 was stolen from the bank/);
  assert.match(bank.description, new RegExp(leaderId + '> gained 🪙100'));
  for (const success of [true, false]) {
    const f = fixture(); f.holdupSuccess = success;
    await f.execute('holdup', '', leaderId, victimId); await f.button('holdup', 'join'); await f.button('holdup', 'start', leaderId);
    const result = f.messages[0].payload.embeds[0];
    assert.equal(result.title, '💰 Holdup Results');
    assert.match(result.description, success
      ? new RegExp('A total of 🪙200 was stolen from <@' + victimId + '>')
      : new RegExp('The holdup failed. The crew paid <@' + victimId + '> 🪙200 in penalties'));
    assert.match(result.description, new RegExp(secondId + '> ' + (success ? 'gained' : 'lost') + ' 🪙100'));
    assert.equal(f.messages.length, 1);
  }
});

test('zero-duration heist failures say caught and no jail time in either language, without assigning a jail role', async () => {
  for (const chinese of [false, true]) {
    const f = fixture({}, { CHINESE: String(chinese) }); f.heistSuccess = false; f.heistJailTime = 0;
    await f.execute('heist'); await f.button('heist', 'start', leaderId);
    const result = f.messages[0].payload.embeds[0];
    assert.match(result.description, chinese ? /被抓住了/ : /got caught/);
    assert.match(result.description, chinese ? /无需监禁/ : /No jail time/);
    assert.doesNotMatch(result.description, /jailed|0 hours|0 小时/);
    assert.deepEqual(f.grants, []); assert.equal(f.settlements.length, 1);
  }
});

test('heist jail time uses the correct singular or plural unit', async () => {
  for (const hours of [1, 2]) {
    const f = fixture(); f.heistSuccess = false; f.heistJailTime = hours * 3600;
    await f.execute('heist'); await f.button('heist', 'start', leaderId);
    assert.match(f.messages[0].payload.embeds[0].description,
      new RegExp(`Jail time: ${hours} ${hours === 1 ? 'hour' : 'hours'}\\.`));
  }
});

test('CHINESE localizes compact heist lobbies, host checks, duplicates and success results', async () => {
  const f = fixture({}, { CHINESE: 'true' }); await f.execute('heist');
  const original = f.messages[0];
  assert.equal(original.payload.embeds[0].title, '🏦 银行抢劫');
  assert(original.payload.embeds[0].fields.some(field => field.name === '自动开始'));
  assert.match(original.payload.embeds[0].fields.at(-1).name, /队伍/);
  assert.deepEqual(original.payload.components[0].components.map(button => button.label), ['加入队伍', '开始抢劫']);
  assert.deepEqual(await f.button('heist', 'join'), []);
  assert.match((await f.button('heist', 'join'))[0], /已经加入/);
  assert.match((await f.button('heist', 'start', secondId))[0], /只有发起者/);
  assert.deepEqual(await f.button('heist', 'start', leaderId), []);
  assert.equal(original.payload.embeds[0].title, '🏦 银行抢劫结果');
  assert.match(original.payload.embeds[0].description, /从银行共抢走了 🪙200/);
  assert.match(original.payload.embeds[0].description, /获得 🪙100/);
  assert.equal(f.messages.length, 1);
  await f.execute('roulette', '100');
  assert.equal(f.messages[1].payload.embeds[0].title, '🎲 Russian Roulette');
  assert(f.messages[1].payload.embeds[0].fields.some(field => field.name === 'Auto-start'));
});

test('Chinese heist cooldowns, failed results and uncertain outcomes retain readable localized messages', async () => {
  const cooldown = fixture({}, { CHINESE: 'true' }); cooldown.profiles.get(leaderId).lastHeistAt = new Date(cooldown.now());
  await cooldown.execute('heist'); assert.equal(cooldown.messages.length, 0);
  assert.match(cooldown.replies[0], /再次尝试银行抢劫/); assert.match(cooldown.replies[0], /<t:\d+:R>/);
  const failed = fixture({}, { CHINESE: 'true' }); failed.heistSuccess = false;
  await failed.execute('heist'); await failed.button('heist', 'start', leaderId);
  assert.match(failed.messages[0].payload.embeds[0].description, /银行抢劫失败/);
  assert.match(failed.messages[0].payload.embeds[0].description, /监禁时间：2 小时/);
  assert.deepEqual(failed.grants, [{ id: leaderId, role: 'inmate' }]);
  const unknown = fixture({}, { CHINESE: 'true' }); unknown.settlementError = Error('Simulated lost response');
  await unknown.execute('heist'); await unknown.button('heist', 'start', leaderId);
  assert.equal(unknown.messages[0].payload.embeds[0].title, '⚠️ 结果尚未确认');
  assert.match(unknown.messages[0].payload.embeds[0].description, /联系管理员/);
});
