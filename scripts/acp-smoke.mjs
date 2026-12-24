// `kubic acp` in the shipped binary, driven the way an editor drives it: a
// child process, one JSON-RPC message per line on its stdin and stdout. The
// faux provider answers, so no network, no credentials and no paid tokens.
// Run after `npm run build` (it is part of `npm run test:binary`).
//
//   - initialize, a session and a turn with a real command in it end with
//     `end_turn`, and every line on stdout is a JSON-RPC message;
//   - the menus come with the session, the commands and the usage after it;
//   - a risky command is asked about, and a denied one does not run;
//   - an editor that goes away in the middle of a command leaves nothing
//     running: the process ends by itself, with exit 0;
//   - SIGTERM in the middle of a command ends it too, with exit 143;
//   - started inside a project whose config is refused, or not trusted yet, it
//     says nothing about it on stdout and opens another project all the same;
//   - without a provider key the editor is offered the setup, and the setup
//     refuses to run without a terminal;
//   - the bundle loads the protocol SDK only for this command.
//
// The protocol itself is tested in apps/kubic/test/acp/, in process.

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STEP_MS = 30_000;

const bash = (command) => `faux:tool bash ${JSON.stringify({ command })}`;

function bounded(work, what) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what}: nothing in ${STEP_MS / 1000} s`)),
      STEP_MS,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// The editor's end of one agent process.
class Editor {
  constructor(root, { cwd, home, launch, args = [], keyless = false }) {
    this.updates = [];
    // Updates for a session the editor was not told about yet.
    this.early = [];
    this.stray = [];
    this.stderr = '';
    this.waiting = new Map();
    this.watchers = new Set();
    this.nextId = 0;
    this.child = spawn(
      process.execPath,
      [join(root, 'bin', 'kubic.js'), 'acp', ...args],
      {
        cwd: launch,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: home,
          TMPDIR: process.env.TMPDIR ?? '',
          ...(keyless ? {} : { KUBIC_PROVIDER: 'faux' }),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    this.project = cwd;
    this.exited = new Promise((resolve) => {
      this.child.on('close', (code) => {
        for (const { reject } of this.waiting.values()) {
          reject(new Error('the process ended without an answer'));
        }
        resolve(code);
      });
    });
    this.child.stderr.setEncoding('utf8').on('data', (chunk) => {
      this.stderr += chunk;
    });
    let rest = '';
    this.child.stdout.setEncoding('utf8').on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) this.line(line);
    });
  }

  line(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      message = undefined;
    }
    if (message?.jsonrpc !== '2.0') {
      this.stray.push(line);
      return;
    }
    if (message.method === 'session/update') {
      const { sessionId, update } = message.params;
      if (sessionId !== this.sessionId) this.early.push(update.sessionUpdate);
      this.updates.push(update);
      for (const watcher of this.watchers) watcher();
    } else if (message.method === 'session/request_permission') {
      const deny = message.params.options.find((option) =>
        option.kind.startsWith('reject'),
      );
      this.asked = message.params;
      this.send({
        id: message.id,
        result: { outcome: { outcome: 'selected', optionId: deny.optionId } },
      });
    } else if (message.id !== undefined) {
      this.sessionId ??= message.result?.sessionId;
      this.waiting.get(message.id)?.resolve(message);
      this.waiting.delete(message.id);
    }
  }

  send(message) {
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`,
    );
  }

  request(method, params) {
    this.nextId += 1;
    const id = this.nextId;
    const answer = new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
    });
    this.send({ id, method, params });
    return bounded(answer, method).then((message) => {
      if (message.error === undefined) return message.result;
      throw Object.assign(
        new Error(`${method}: ${JSON.stringify(message.error)}`),
        { code: message.error.code },
      );
    });
  }

  initialize(clientCapabilities = {}) {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities,
    });
  }

  async open() {
    await this.initialize();
    return this.newSession();
  }

  newSession() {
    return this.request('session/new', {
      cwd: this.project,
      mcpServers: [],
    });
  }

  has(kind) {
    return this.updates.some(({ sessionUpdate }) => sessionUpdate === kind);
  }

  prompt(text) {
    return this.request('session/prompt', {
      sessionId: this.sessionId,
      prompt: [{ type: 'text', text }],
    });
  }

  // Resolves once a command of the turn is running.
  running() {
    return bounded(
      new Promise((resolve) => {
        const look = () => {
          if (this.updates.some(({ status }) => status === 'in_progress')) {
            this.watchers.delete(look);
            resolve();
          }
        };
        this.watchers.add(look);
        look();
      }),
      'the running command',
    );
  }
}

async function aWholeTurn(editor, problems) {
  const { configOptions } = await editor.open();
  const menus = configOptions?.map(({ id }) => id).join();
  if (menus !== 'model,thinking') problems.push(`the menus were ${menus}`);
  const answer = await editor.prompt(
    bash('echo loud; echo louder >&2; echo made > made.txt'),
  );
  if (answer.stopReason !== 'end_turn') {
    problems.push(`a turn ended with ${JSON.stringify(answer)}`);
  }
  if (!existsSync(join(editor.project, 'made.txt'))) {
    problems.push('the command of the turn did not run in the project folder');
  }
  for (const kind of ['available_commands_update', 'usage_update']) {
    if (!editor.has(kind)) problems.push(`no ${kind} by the end of a turn`);
  }
  if (editor.early.length > 0) {
    problems.push(`before the session was answered: ${editor.early.join()}`);
  }
  const said = editor.updates
    .filter(({ sessionUpdate }) => sessionUpdate === 'agent_message_chunk')
    .map(({ content }) => content.text)
    .join('');
  if (!said.includes('faux: bash returned')) {
    problems.push(`the answer was ${JSON.stringify(said)}`);
  }
  await editor.prompt(bash('rm -rf made.txt'));
  if (editor.asked === undefined) {
    problems.push('a risky command ran without a question');
  }
  if (!existsSync(join(editor.project, 'made.txt'))) {
    problems.push('a denied command ran');
  }
  editor.child.stdin.end();
  return 0;
}

// Leaves by `leave` while a command runs; the process must follow at once.
const whileRunning = (exit, leave) => async (editor) => {
  await editor.open();
  editor.prompt(bash('sleep 25; echo late > late.txt')).catch(() => undefined);
  await editor.running();
  leave(editor.child);
  return exit;
};

// Started inside a project with `config`, which Kubic refuses there.
const startedIn = (config) => ({
  config,
  drive: async (editor, problems) => {
    await editor.open();
    const answer = await editor.prompt('hello');
    if (answer.stopReason !== 'end_turn') {
      problems.push(`a turn ended with ${JSON.stringify(answer)}`);
    }
    editor.child.stdin.end();
    return 0;
  },
});

async function withoutAKey(editor, problems) {
  const { authMethods } = await editor.initialize({ auth: { terminal: true } });
  const [{ type, args } = {}] = authMethods;
  if (type !== 'terminal' || args?.join() !== '--setup') {
    problems.push(`the ways to sign in were ${JSON.stringify(authMethods)}`);
  }
  const refused = await editor.newSession().catch((error) => error);
  if (refused.code !== -32_000) {
    problems.push(`a session without a key: ${refused.message ?? 'opened'}`);
  }
  editor.child.stdin.end();
  return 0;
}

async function setupWithoutATerminal(editor, problems) {
  await editor.exited;
  if (!editor.stderr.includes('kubic setup is interactive')) {
    problems.push('the setup did not say that it needs a terminal');
  }
  return 2;
}

const PROBES = [
  ['a whole turn', aWholeTurn],
  ['a broken project', startedIn('[policy]\nbogus_key = 1\n')],
  ['an untrusted project', startedIn('[model]\nprovider = "faux"\n')],
  ['no key', { drive: withoutAKey, keyless: true }],
  ['the setup', { drive: setupWithoutATerminal, args: ['--setup'] }],
  ['a lost editor', whileRunning(0, (child) => child.stdin.end())],
  ['SIGTERM', whileRunning(143, (child) => child.kill('SIGTERM'))],
];

async function probe(root, scratch, index) {
  const [name, probed] = PROBES[index];
  const { drive, config, ...start } =
    typeof probed === 'function' ? { drive: probed } : probed;
  const cwd = join(scratch, `project-${index}`);
  const home = join(scratch, `home-${index}`);
  mkdirSync(cwd);
  mkdirSync(home);
  writeFileSync(join(cwd, 'README.txt'), 'acp smoke fixture\n');
  const launch = join(scratch, `launch-${index}`);
  mkdirSync(launch);
  if (config !== undefined) {
    mkdirSync(join(launch, '.kubic'));
    writeFileSync(join(launch, '.kubic', 'config.toml'), config);
  }
  const problems = [];
  const editor = new Editor(root, { cwd, home, launch, ...start });
  try {
    const want = await drive(editor, problems);
    const left = Date.now();
    const code = await bounded(editor.exited, 'the end of the process');
    if (code !== want) problems.push(`exit ${code}, want ${want}`);
    const took = Date.now() - left;
    if (took > 10_000) problems.push(`it took ${took} ms to end`);
    if (editor.stray.length > 0) {
      problems.push(`not the protocol on stdout: ${editor.stray.join(' | ')}`);
    }
    if (existsSync(join(launch, 'made.txt'))) {
      problems.push('it worked in the folder it was started in');
    }
  } catch (error) {
    problems.push(error.message);
  } finally {
    editor.child.kill('SIGKILL');
  }
  return problems.map(
    (problem) => `${name}: ${problem} (stderr: ${editor.stderr.trim()})`,
  );
}

if (import.meta.main) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kubic-acp-smoke-')));
  try {
    const problems = (
      await Promise.all(
        PROBES.map((_probe, index) => probe(root, scratch, index)),
      )
    ).flat();
    const bundle = readFileSync(join(root, 'dist', 'kubic.js'), 'utf8');
    if (/^import[^;]*["']@agentclientprotocol\/sdk/m.test(bundle)) {
      problems.push('the bundle loads the protocol SDK for every command');
    }
    if (problems.length > 0) {
      for (const problem of problems) console.error(`acp smoke: ${problem}`);
      process.exitCode = 1;
    } else {
      console.log(
        'acp smoke OK: a session, a turn with a command and a denied one over stdio, nothing but the protocol on stdout, exit 0 when the editor goes and 143 on SIGTERM, both with a command running',
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
