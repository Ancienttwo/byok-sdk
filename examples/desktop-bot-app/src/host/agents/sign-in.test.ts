import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { Daemon } from '@byok-sdk/client';
import { agentsDomain } from './domain.ts';
import { SignInSessions, type SignInProcess } from './sign-in.ts';

class FakeLogin extends EventEmitter implements SignInProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin = new PassThrough();
  readonly written: string[] = [];
  killed = false;
  constructor() {
    super();
    this.stdin.on('data', chunk => this.written.push(String(chunk)));
  }
  kill(): boolean {
    this.killed = true;
    this.emit('exit', null);
    return true;
  }
  print(text: string) {
    this.stdout.write(text);
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(executables: Record<string, string> = { claude: '/usr/local/bin/claude', codex: '/usr/local/bin/codex' }) {
  const spawned: { command: string; args: readonly string[]; env: Readonly<Record<string, string>>; child: FakeLogin }[] = [];
  let changes = 0;
  const sessions = new SignInSessions({
    executable: runtime => executables[runtime],
    environment: async runtime => ({ PATH: '/login/bin', ...(runtime === 'claude' ? { CLAUDE_CONFIG_DIR: '/login/claude' } : {}) }),
    changed: () => { changes += 1; },
    spawn: (command, args, env) => {
      const child = new FakeLogin();
      spawned.push({ command, args, env, child });
      return child;
    },
    now: () => Date.parse('2026-12-07T12:00:00.000Z'),
  });
  return { sessions, spawned, changes: () => changes };
}

describe('one-button AI sign-in', () => {
  it("runs the AI's own login program, reports its link and the code prompt, and hands a pasted code to it", async () => {
    const { sessions, spawned } = harness();
    const started = await sessions.start('claude');
    expect(started).toMatchObject({ ok: true, runtime: 'claude', phase: 'starting', expiresAt: '2026-12-07T12:10:00.000Z' });
    expect(spawned.map(({ command, args }) => [command, args])).toEqual([['/usr/local/bin/claude', ['auth', 'login', '--claudeai']]]);
    // The login runs under the runtime's own environment, so it writes the sign-in where the runtime reads it.
    expect(spawned[0]!.env).toEqual({ PATH: '/login/bin', CLAUDE_CONFIG_DIR: '/login/claude' });
    const child = spawned[0]!.child;

    child.print('Opening browser to sign in…\nIf the browser didn\'t open, visit:\n\x1b[1mhttps://claude.ai/oauth/authorize?code=true&state=abc\x1b[0m\nPaste code here if prompted > ');
    await tick();
    const waiting = sessions.latest('claude');
    expect(waiting).toMatchObject({ phase: 'waiting', url: 'https://claude.ai/oauth/authorize?code=true&state=abc', needsCode: true });
    expect(waiting?.userCode).toBeUndefined();

    const sessionId = waiting!.sessionId;
    expect(sessions.submitCode(sessionId, '  abc#def  ')).toMatchObject({ ok: true, phase: 'verifying' });
    expect(child.written).toEqual(['abc#def\n']);
    child.emit('exit', 0);
    expect(sessions.latest('claude')).toMatchObject({ phase: 'signedIn' });
    expect(child.killed).toBe(false);
  });

  it('reads a device code beside the link, and ignores a link off the AI\'s sign-in pages', async () => {
    const { sessions, spawned } = harness();
    await sessions.start('codex');
    const child = spawned[0]!.child;
    child.print('Visit https://evil.example/login first\nthen https://auth.openai.com/codex/device and enter WDJB-MJHT.\n');
    await tick();
    expect(sessions.latest('codex')).toMatchObject({ phase: 'waiting', url: 'https://auth.openai.com/codex/device', userCode: 'WDJB-MJHT' });
  });

  it('waits for the whole link when the program prints it in pieces', async () => {
    const { sessions, spawned } = harness();
    await sessions.start('claude');
    const child = spawned[0]!.child;
    child.print('visit: https://claude.ai/oauth/authorize?client_id=abc');
    await tick();
    expect(sessions.latest('claude')).toMatchObject({ phase: 'starting' });
    expect(sessions.latest('claude')?.url).toBeUndefined();
    child.print('&state=xyz&code_challenge=required\n');
    await tick();
    expect(sessions.latest('claude')).toMatchObject({
      phase: 'waiting',
      url: 'https://claude.ai/oauth/authorize?client_id=abc&state=xyz&code_challenge=required',
    });
  });

  it('keeps one sign-in per AI, also for two presses at once, and cancel stops the program', async () => {
    const { sessions, spawned } = harness();
    const [first, again] = await Promise.all([sessions.start('claude'), sessions.start('claude')]);
    expect(spawned).toHaveLength(1);
    expect(again).toEqual(first);
    if (!first.ok) throw new Error('expected a session');
    expect(sessions.cancel(first.sessionId)).toMatchObject({ ok: true, phase: 'cancelled' });
    expect(spawned[0]!.child.killed).toBe(true);
    expect(sessions.cancel(first.sessionId)).toMatchObject({ ok: false, code: 'no_session' });
    await sessions.start('claude');
    expect(spawned).toHaveLength(2);
  });

  it('fails a program that exits without a link or after one, refuses unknown and missing AIs, and times out', async () => {
    const { sessions, spawned } = harness();
    await sessions.start('claude');
    spawned[0]!.child.emit('exit', 1);
    expect(sessions.latest('claude')).toMatchObject({ phase: 'failed', error: 'no_link' });

    await sessions.start('codex');
    spawned[1]!.child.print('https://auth.openai.com/oauth/authorize?x=1\n');
    await tick();
    spawned[1]!.child.emit('exit', 1);
    expect(sessions.latest('codex')).toMatchObject({ phase: 'failed', error: 'exited' });

    expect(await sessions.start('pi')).toMatchObject({ ok: false, code: 'unsupported' });
    expect(await sessions.start('agy')).toMatchObject({ ok: false, code: 'not_installed' });

    const short = new SignInSessions({
      executable: () => '/bin/claude', environment: async () => ({}), changed: () => {}, timeoutMs: 5,
      spawn: () => new FakeLogin(),
    });
    await short.start('claude');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(short.latest('claude')).toMatchObject({ phase: 'failed', error: 'timeout' });
  });

  it('refuses to start when the runtime environment cannot be read', async () => {
    const spawned: string[] = [];
    const sessions = new SignInSessions({
      executable: () => '/bin/claude',
      environment: async () => { throw new Error('no login shell'); },
      changed: () => {},
      spawn: command => { spawned.push(command); return new FakeLogin(); },
    });
    expect(await sessions.start('claude')).toMatchObject({ ok: false, code: 'not_installed' });
    expect(spawned).toEqual([]);
  });

  it('serves the view from the daemon\'s runtime read and refuses bad parameters', async () => {
    const daemon = {
      status: () => ({ runtimes: [{ id: 'claude', present: true, executablePath: '/opt/claude' }, { id: 'codex', present: false }] }),
    } as unknown as Daemon;
    const spawned: string[] = [];
    let changed = 0;
    const domain = agentsDomain({ daemon, changed: () => { changed += 1; } }, {
      environment: async () => ({}),
      spawn: command => {
        spawned.push(command);
        return new FakeLogin();
      },
    });
    expect(await domain.handlers['agents.signInStart']({ runtime: 'codex' })).toMatchObject({ ok: false, code: 'not_installed' });
    expect(await domain.handlers['agents.signInStart']({ runtime: 'claude' })).toMatchObject({ ok: true, phase: 'starting' });
    expect(spawned).toEqual(['/opt/claude']);
    expect(changed).toBe(1);
    const view = await domain.handlers['agents.view'](undefined);
    expect(view.runtimes.map(entry => entry.runtime)).toEqual(['claude', 'codex', 'agy']);
    expect(view.runtimes[0]!.accounts[0]).toMatchObject({ accountId: null, signIn: { phase: 'starting' } });
    expect(() => domain.handlers['agents.signInSubmitCode']({ sessionId: 'x', code: 'two words' })).toThrow('Invalid sign-in parameters');
    await domain.close?.();
    expect(view.runtimes[0]!.accounts[0]!.signIn?.phase).toBe('starting');
    expect((await domain.handlers['agents.view'](undefined)).runtimes[0]!.accounts[0]!.signIn?.phase).toBe('cancelled');
  });
});
