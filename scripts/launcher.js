'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
let child;
function launch() {
  child = spawn(process.execPath, ['.', ...process.argv.slice(2)], {
    cwd: path.resolve(__dirname, '..'), stdio: 'inherit', env: { ...process.env, WCL_SUPERVISED: '1' }
  });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => { if (code === 75) launch(); else process.exitCode = code ?? 1; });
}
// On Windows, console signals also reach the child; let it flush its journals.
process.on('SIGINT', () => { if (process.platform !== 'win32') child?.kill('SIGINT'); });
process.on('SIGTERM', () => child?.kill('SIGTERM'));
launch();
