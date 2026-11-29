#!/usr/bin/env bun
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const isCommand = args[0] === 'context' || args[0] === 'propose';
const entry = join(root, 'server', isCommand ? 'cli.ts' : 'index.ts');

process.argv = [process.argv[0], entry, ...args];
await import(pathToFileURL(entry).href);
