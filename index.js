'use strict';
const { version } = require('./package.json');
const allowed = new Set(['--normal', '--safe-mode', '--no-web', '--no-git', '--no-whatsapp', '--debug', '--setup', '--version', '--help']);
const argumentsList = process.argv.slice(2);
const invalid = argumentsList.find(argument => !allowed.has(argument));
if (invalid) { console.error(`Unknown argument: ${invalid}`); process.exitCode = 1; }
else if (argumentsList.includes('--normal') && argumentsList.includes('--safe-mode')) { console.error('Choose --normal or --safe-mode'); process.exitCode = 1; }
else if (argumentsList.includes('--version')) console.log(`WCL v0 — ${version}`);
else if (argumentsList.includes('--help')) console.log(`Usage: node . [${[...allowed].join(' | ')}]\nUse start.cmd for supervised restart support.`);
else require('./src/system/application').run(__dirname, new Set(argumentsList)).catch(error => {
  console.error(`Fatal initialization error: ${error.message}`); process.exitCode = 1;
});
