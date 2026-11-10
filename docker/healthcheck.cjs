const fs = require('node:fs');
const { requestReady } = require('./runtime.cjs');
if (process.argv[2] === 'dashboard') {
  requestReady('http://dashboard:3000').catch(() => { process.exitCode = 1; });
} else {
  try {
    const heartbeat = Number(fs.readFileSync('/tmp/botlog-ready', 'utf8'));
    if (!heartbeat || Date.now() - heartbeat > 25000) process.exitCode = 1;
    requestReady(process.env.API_INTERNAL_URL).catch(() => { process.exitCode = 1; });
  } catch { process.exitCode = 1; }
}
