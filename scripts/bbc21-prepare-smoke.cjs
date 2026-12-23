// Prepare private, temporary BBC-21 READ-ONLY development health inputs.
// Never copy the bot token or OAuth credentials into this synthetic smoke stack.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { parse } = require('dotenv');
const env = parse(fs.readFileSync(path.join(__dirname, '../.env')));
const url = new URL(env.DATABASE_URL);
if (url.hostname !== 'ep-holy-bird-a17gcbdc-pooler.ap-southeast-1.aws.neon.tech' ||
    !env.DISCORD_CLIENT_ID?.endsWith('9847') || !env.GUILD_ID?.endsWith('5818')) {
  throw new Error('Refusing smoke setup: configured development identity is not the BBC-15 reviewed target');
}
url.searchParams.set('options', '-c default_transaction_read_only=on');
url.searchParams.set('connect_timeout', '5');
url.searchParams.set('pool_timeout', '5');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bbc21-private-'));
const dashboard = path.join(directory, 'dashboard.env');
const bot = path.join(directory, 'bot.env');
fs.writeFileSync(dashboard, [
  'DATABASE_URL=' + url.toString(), 'NEXTAUTH_SECRET=' + crypto.randomBytes(32).toString('hex'),
  'DISCORD_CLIENT_ID=' + env.DISCORD_CLIENT_ID, 'DISCORD_CLIENT_SECRET=synthetic-not-used',
  'DISCORD_TOKEN=synthetic-not-used', 'DISCORD_BOT_TOKEN=synthetic-not-used',
  // Raw env_file handling must preserve dollar signs and quotes literally.
  'BBC21_RAW_SENTINEL=literal$dollar"quote', ''
].join('\n'), { mode: 0o600 });
fs.writeFileSync(bot, 'DISCORD_TOKEN=synthetic-not-used\nGUILD_ID=123456789012345678\nLAVA_HOST=unused.invalid\nLAVA_PASS=synthetic\nLAVA_PORT=1339\n', { mode: 0o600 });
const compose = path.join(directory, 'compose.env');
fs.writeFileSync(compose, `DASHBOARD_ENV_FILE=${dashboard.replaceAll('\\', '/')}\nBOT_ENV_FILE=${bot.replaceAll('\\', '/')}\nDASHBOARD_PORT=3002\nNEXT_PUBLIC_INVITE_URL=https://discord.com/\n`);
console.log(compose); // Path only; never credential contents.
