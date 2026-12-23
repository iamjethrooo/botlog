// Constructor stub only; does not load Prisma or open any database connection.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const source = fs.readFileSync(path.join(__dirname, '../packages/api/src/db/client.ts'), 'utf8');
const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
let constructions = 0;
const context = {exports:{}, global:{}, process:{env:{NODE_ENV:'development'}},
  require:()=>({PrismaClient:class {constructor(){constructions++;}}})};
vm.runInNewContext(code, context);
const first = context.exports.prisma;
context.exports = {};
vm.runInNewContext(code, context);
console.log(JSON.stringify({evaluations:2, constructions, reused:first===context.exports.prisma, connectionsOpened:0}));
