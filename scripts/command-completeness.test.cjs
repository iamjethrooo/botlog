const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
const discord = require('discord.js');

function helpFixture({ global = [], guild = [], query = null } = {}) {
  const replies = [], pages = [];
  let choices;
  class Pagination {
    addPageEmbed(embed) { pages.push(embed.toJSON()); return this; }
    async run() {}
  }
  const client = { application: { commands: { cache: new discord.Collection(global.map(command => [command.id, command])) }, iconURL: () => null } };
  const interaction = { client, guildId: 'this-guild', guild: { commands: { cache: new discord.Collection(guild.map(command => [command.id, command])) } },
    user: { username: 'Fixture', displayAvatarURL: () => 'https://example.invalid/avatar.png' },
    options: { getFocused: () => ({ value: query ?? '' }), getString: () => query },
    deferReply: async () => {}, editReply: async reply => replies.push(reply), respond: async result => { choices = result; } };
  const dependencies = {
    '@sapphire/discord.js-utilities': { PaginatedMessage: Pagination, PaginatedFieldMessageEmbed: Pagination },
    '@sapphire/decorators': { ApplyOptions: () => value => value },
    '@sapphire/framework': { Command: class {}, container: { client } }, 'discord.js': discord,
  };
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../packages/bot/src/commands/other/help.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, require(id) { if (Object.hasOwn(dependencies, id)) return dependencies[id]; throw Error('Unexpected import: ' + id); } });
  return { command: new exports.HelpCommand(), interaction, replies, pages, choices: () => choices };
}

test('help lists and autocompletes guild-only commands and resolves their details', async () => {
  const daily = { id: 'daily', type: discord.ApplicationCommandType.ChatInput, name: 'daily', description: 'Claim a daily reward.', options: [] };
  const list = helpFixture({ guild: [daily] });
  await list.command.autocompleteRun(list.interaction);
  assert.equal(list.choices()[0].value, 'daily');
  await list.command.chatInputRun(list.interaction);
  assert.equal(list.pages.length, 1);
  assert.match(list.pages[0].description, /\/daily/);
  const detail = helpFixture({ guild: [daily], query: 'DAILY' });
  await detail.command.autocompleteRun(detail.interaction);
  assert.equal(detail.choices()[0].value, 'daily');
  await detail.command.chatInputRun(detail.interaction);
  assert.match(detail.replies[0].embeds[0].toJSON().description, /Claim a daily reward/);
});

test('help combines scopes with guild precedence and excludes context-menu commands', async () => {
  const command = (id, name, description, type = discord.ApplicationCommandType.ChatInput) => ({ id, name, description, type, options: [] });
  const f = helpFixture({
    global: [command('global-daily', 'daily', 'Old global description'), command('global-ping', 'ping', 'Global ping')],
    guild: [command('guild-daily', 'daily', 'Current guild description'), command('context', 'inspect', '', discord.ApplicationCommandType.User)],
  });
  await f.command.autocompleteRun(f.interaction);
  assert.deepEqual(Array.from(f.choices(), choice => choice.value), ['daily', 'ping']);
  await f.command.chatInputRun(f.interaction);
  assert.match(f.pages[0].description, /Current guild description/);
  assert.doesNotMatch(f.pages[0].description, /Old global description|inspect/);
  const empty = helpFixture();
  await empty.command.chatInputRun(empty.interaction);
  assert.match(empty.replies[0], /No slash commands/);
  assert.equal(empty.pages.length, 0);
});

test('help recognizes guild commands in Sapphire application cache without exposing other guilds', async () => {
  const f = helpFixture({ global: [
    { id: 'foreign', guildId: 'other-guild', type: 1, name: 'foreign', description: 'Other server command', options: [] },
    { id: 'guild', guildId: 'this-guild', type: 1, name: 'daily', description: 'Guild daily', options: [] },
    { id: 'global', guildId: null, type: 1, name: 'daily', description: 'Global daily', options: [] },
  ] });
  await f.command.autocompleteRun(f.interaction);
  assert.deepEqual(Array.from(f.choices(), choice => choice.value), ['daily']);
  await f.command.chatInputRun(f.interaction);
  assert.match(f.pages[0].description, /Guild daily/);
  assert.doesNotMatch(f.pages[0].description, /Global daily|Other server/);
});

test('registered slash commands have an implementation and no text-command placeholder', () => {
  const missing = [];
  function inspect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { inspect(file); continue; }
      if (!file.endsWith('.ts') || file.endsWith('.d.ts')) continue;
      const source = fs.readFileSync(file, 'utf8');
      assert.ok(!source.includes('This command currently uses text syntax.'), 'Replace the slash placeholder in ' + file);
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      function visit(node) {
        if (ts.isClassDeclaration(node)) {
          const registered = node.members.some(member => ts.isMethodDeclaration(member) &&
            member.name?.getText(ast) === 'registerApplicationCommands' && /registerChatInputCommand\s*\(/.test(member.getText(ast)));
          if (registered) {
            const handler = node.members.find(member => ts.isMethodDeclaration(member) && member.name?.getText(ast) === 'chatInputRun');
            const statements = handler?.body?.statements;
            if (!statements?.length || (statements.length === 1 && ts.isReturnStatement(statements[0]) && !statements[0].expression)) missing.push(file);
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
    }
  }
  inspect(path.resolve(__dirname, '../packages/bot/src/commands'));
  assert.deepEqual(missing, []);
});

test('rock paper scissors inherits guild-only registration settings', () => {
  const framework = require('@sapphire/framework');
  const guilds = framework.ApplicationCommandRegistries.getDefaultGuildIds();
  const guild = '1223433266237935818';
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../packages/bot/src/commands/other/rockpaperscissors.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  }).outputText, { exports, require(id) {
    if (id === '@sapphire/decorators') return { ApplyOptions: () => value => value };
    if (id === '@sapphire/framework') return { Command: class {} };
    return require(id);
  } });
  try {
    framework.ApplicationCommandRegistries.setDefaultGuildIds([guild]);
    const command = new exports.RockPaperScissorsCommand();
    Object.assign(command, { name: 'rockpaperscissors', description: 'Play rock paper scissors with me!' });
    const registry = new framework.ApplicationCommandRegistry(command.name);
    command.registerApplicationCommands(registry);
    assert.deepEqual(registry.apiCalls[0].registerOptions.guildIds, [guild]);
    assert.equal(registry.apiCalls[0].registerOptions.registerCommandIfMissing, true);
  } finally { framework.ApplicationCommandRegistries.setDefaultGuildIds(guilds); }
});
