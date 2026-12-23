#!/usr/bin/env node
import { runCliCommand } from '../src/commands.mjs';

runCliCommand(process.argv.slice(2))
  .then((iExitCode) => {
    process.exitCode = iExitCode;
  })
  .catch((oError) => {
    const sMessage = oError instanceof Error ? oError.message : String(oError);
    process.stderr.write(`Error: ${sMessage}\n`);
    process.exitCode = 1;
  });
