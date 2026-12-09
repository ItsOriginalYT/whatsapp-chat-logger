'use strict';
const readline = require('node:readline');
function startConsole(execute) {
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'WCL v0 > ' });
  let tail = Promise.resolve();
  terminal.on('line', line => {
    terminal.pause();
    tail = tail.then(async () => {
      try { const result = await execute(line); if (result) console.log(result); }
      catch (error) { console.error(error.message); }
      if (!terminal.closed) { terminal.resume(); terminal.prompt(); }
    });
  });
  terminal.prompt();
  return { close: () => terminal.close(), drain: () => tail };
}
module.exports = { startConsole };
