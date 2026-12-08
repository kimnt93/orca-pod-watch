// Child of reader.js: loads Orca's CLI once and answers each argument list with what it prints.
// A load or call that throws ends the process, which the parent takes as "run the CLI instead".
const { main } = require(process.argv[2]);

let printed = [];
process.stdout.write = (chunk, encoding, done) => {
  printed.push(Buffer.from(chunk));
  (typeof encoding === 'function' ? encoding : done)?.();
  return true;
};

process.on('message', async (argv) => {
  printed = [];
  await main(argv, process.cwd());
  // The CLI marks a failed command by its exit code, which must not outlive that command.
  process.exitCode = 0;
  process.send({ output: Buffer.concat(printed).toString('utf8') });
});
process.on('disconnect', () => process.exit(0));
