import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const root = process.env.FAKE_DOCKER_ROOT;
const knownNames = [process.env.FAKE_DOCKER_CONTAINER, 'fa4e0c0de0000000000000000000000000000000000000000000000000000001'];
const CONTAINER_ID = knownNames[1];

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function underRoot(p) {
  return path.join(root, p);
}

function mapArgument(token) {
  return /^\/[^\s'"`$;&|<>()*?]*$/.test(token) ? underRoot(token) : token;
}

const receivedEnv = (process.env.FAKE_DOCKER_RECEIVED !== undefined ? process.env.FAKE_DOCKER_RECEIVED.split(',').filter(Boolean) : Object.keys(process.env))
  .filter((name) => !['__CF_USER_TEXT_ENCODING', 'FAKE_DOCKER_RECEIVED', 'PWD', 'OLDPWD', 'SHLVL', '_'].includes(name))
  .sort();
if (process.env.FAKE_DOCKER_LOG) {
  appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify({ args: argv, env: receivedEnv })}\n`);
}

const [sub, ...rest] = argv;

if (sub === 'inspect') {
  const name = rest[rest.length - 1];
  if (!knownNames.includes(name)) fail(`Error: No such object: ${name}`);
  process.stdout.write(`${CONTAINER_ID} true\n`);
  process.exit(0);
}

if (sub !== 'exec') fail(`fake-docker: unsupported command ${sub}`, 2);

let i = 0;
let workdir;
while (rest[i]?.startsWith('-')) {
  const flag = rest[i++];
  if (flag === '-i' || flag === '--interactive') continue;
  if (flag === '-w' || flag === '--workdir') {
    workdir = rest[i++];
    continue;
  }
  fail(`fake-docker: unsupported flag ${flag}`, 2);
}
const name = rest[i++];
const command = rest.slice(i);
if (!knownNames.includes(name)) fail(`Error response from daemon: No such container: ${name}`);
if (command.length === 0) fail('fake-docker: no command given', 2);

function execDelayMs(args) {
  const delay = Number(process.env.FAKE_DOCKER_DELAY_EXEC_MS ?? 0);
  const match = process.env.FAKE_DOCKER_DELAY_EXEC_MATCH ?? '';
  return delay > 0 && match !== '' && args.some((arg) => arg.includes(match)) ? delay : 0;
}

function startCommand() {
  const child = spawn(command[0], command.slice(1).map(mapArgument), {
    cwd: underRoot(workdir ?? '/'),
    env: { PATH: process.env.PATH ?? '', HOME: root },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.on('error', (error) => fail(`Error response from daemon: OCI runtime exec failed: ${error.message}`, 126));
  child.stdin.on('error', () => {});
  process.stdin.pipe(child.stdin);
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.on('close', (code, signal) => {
    process.exitCode = code ?? 128 + (os.constants.signals[signal] ?? 0);
    process.stdin.unpipe(child.stdin);
    process.stdin.destroy();
  });
}

const delay = execDelayMs(command);
if (delay > 0) setTimeout(startCommand, delay);
else startCommand();
