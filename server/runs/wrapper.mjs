// Starts an agent and records how it ended. See wrapper-core.mjs for what it does and why.
//
//   node wrapper.mjs <exit-file> <program> [args...]
import { runWrapper } from './wrapper-core.mjs';

runWrapper(process.argv.slice(2));
