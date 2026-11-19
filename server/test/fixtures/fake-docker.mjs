// A stand-in for the docker program, used by the pi-container-tools tests. It understands the two commands the
// extension sends: `inspect --format <format> <container>` and `exec -i [-w <dir>] <container> <argv...>`.
//
//   FAKE_DOCKER_ROOT       the container's filesystem. Every absolute path is taken under this folder, so the
//                          container's /work/repo is FAKE_DOCKER_ROOT/work/repo, and nothing lands elsewhere.
//   FAKE_DOCKER_CONTAINER  the container name it knows (its id is fixed); any other name fails the way docker does.
//   FAKE_DOCKER_LOG        a file that gets one JSON line per call: the arguments it was given, and the names of
//                          the environment variables it received.
//   FAKE_DOCKER_DELAY_EXEC_MS, FAKE_DOCKER_DELAY_EXEC_MATCH
//                          an exec whose arguments contain the match starts its command this many milliseconds late.
//
// A command runs on this machine, in its working folder under the root, with PATH and a HOME of the root only.
// Absolute arguments such as /tmp/x are mapped under the root as well; a command's own absolute paths in its
// text are not, so the tests use relative paths inside the commands they run. Standard input, output and the
// exit code pass through; a command killed by a signal exits 128 plus the signal number, as docker does.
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

// Absolute path arguments (no spaces or shell syntax) are taken under the root; anything else is passed as it is.
function mapArgument(token) {
  return /^\/[^\s'"`$;&|<>()*?]*$/.test(token) ? underRoot(token) : token;
}

// macOS adds __CF_USER_TEXT_ENCODING to every process, so it is not something the docker client was given.
// A launcher that clears the environment passes the names it was given in FAKE_DOCKER_RECEIVED.
const receivedEnv = (process.env.FAKE_DOCKER_RECEIVED !== undefined ? process.env.FAKE_DOCKER_RECEIVED.split(',').filter(Boolean) : Object.keys(process.env))
  // Set by the launcher's own shell, not given by the docker client.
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

// A slow docker exec, as on a loaded machine: an exec whose arguments contain FAKE_DOCKER_DELAY_EXEC_MATCH waits
// FAKE_DOCKER_DELAY_EXEC_MS before its command starts. The other calls are not delayed.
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
    // Not process.exit: on macOS a pipe is written asynchronously, and exiting now would drop output still on its
    // way out, so a large read would come back short. The fake ends once its output has drained.
    process.exitCode = code ?? 128 + (os.constants.signals[signal] ?? 0);
    process.stdin.unpipe(child.stdin);
    process.stdin.destroy();
  });
}

const delay = execDelayMs(command);
if (delay > 0) setTimeout(startCommand, delay);
else startCommand();
