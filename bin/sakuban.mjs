#!/usr/bin/env node
/**
 * sakuban [folder] [--port <n>] [--dev]     open a workspace in the browser interface
 * sakuban context [ref] [--chain] [--root <folder>]
 *                                           print the context a model would be given for a section,
 *                                           or list every section ref when none is named
 * sakuban theme <guide|show|check|set|clear>
 *                                           publish and choose a theme from outside the interface;
 *                                           `sakuban theme guide` explains the format
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsx = createRequire(import.meta.url).resolve('tsx/cli');
const args = process.argv.slice(2);
/** The first word picks a command; anything else opens a workspace. */
const commands = { context: 'cli.ts', theme: 'theme-cli.ts' };
const command = Object.hasOwn(commands, args[0]) ? commands[args[0]] : null;
const entry = join(root, 'server', command ?? 'index.ts');

const child = spawn(process.execPath, [tsx, entry, ...(command ? args.slice(1) : args)], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
