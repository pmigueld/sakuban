#!/usr/bin/env node
/**
 * sakuban [folder] [--port <n>] [--runs] [--dev]
 *                                           open a workspace in the browser interface; runs are
 *                                           shown only, unless --runs (or --dev) is given
 * sakuban context [ref] [--chain] [--root <folder>]
 *                                           print the context a model would be given for a section,
 *                                           or list every section ref when none is named
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsx = createRequire(import.meta.url).resolve('tsx/cli');
const args = process.argv.slice(2);
const isContext = args[0] === 'context';
const entry = join(root, 'server', isContext ? 'cli.ts' : 'index.ts');

const child = spawn(process.execPath, [tsx, entry, ...(isContext ? args.slice(1) : args)], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
