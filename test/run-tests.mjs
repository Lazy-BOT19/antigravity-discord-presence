import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'ag-discord-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Discord IPC frame encoder and streaming parser handle partial and multi-frame chunks', async () => {
  const { encodeFrame, FrameParser, OPCODE } = await import('../src/discord-ipc.mjs');
  const parser = new FrameParser();

  const frame1 = encodeFrame(OPCODE.HANDSHAKE, { v: 1, client_id: '123456789012345678' });
  const frame2 = encodeFrame(OPCODE.FRAME, { evt: 'READY', data: { user: { username: 'tester' } } });
  const combined = Buffer.concat([frame1, frame2]);

  // Feed first 5 bytes (incomplete header)
  assert.deepEqual(parser.push(combined.subarray(0, 5)), []);

  // Feed through middle of frame1
  assert.deepEqual(parser.push(combined.subarray(5, 20)), []);

  // Feed rest of frame1 and start of frame2
  const part1 = parser.push(combined.subarray(20, frame1.length + 6));
  assert.equal(part1.length, 1);
  assert.equal(part1[0].opcode, OPCODE.HANDSHAKE);
  assert.equal(part1[0].data.client_id, '123456789012345678');

  // Feed remainder of frame2
  const part2 = parser.push(combined.subarray(frame1.length + 6));
  assert.equal(part2.length, 1);
  assert.equal(part2[0].opcode, OPCODE.FRAME);
  assert.equal(part2[0].data.evt, 'READY');
  assert.equal(part2[0].data.data.user.username, 'tester');
});

test('clampDiscordText cleans separators, enforces min/max lengths', async () => {
  const { clampDiscordText } = await import('../src/formatter.mjs');

  assert.equal(clampDiscordText(''), undefined);
  assert.equal(clampDiscordText('  · ·  '), undefined);
  assert.equal(clampDiscordText('  Editing file · · workspace · '), 'Editing file · workspace');

  const single = clampDiscordText('A');
  assert.equal(single.length, 2);

  const long = 'x'.repeat(200);
  const clamped = clampDiscordText(long);
  assert.equal(clamped.length, 128);
  assert.ok(clamped.endsWith('...'));
});

test('buildActivity formats active, idle, privacy, and missing-token states in EN and FR', async () => {
  const { DEFAULT_CONFIG } = await import('../src/config.mjs');
  const { buildActivity, MODEL_ICON_URLS } = await import('../src/formatter.mjs');

  const nowMs = Date.now();
  const baseDb = {
    conversationId: 'conv-1',
    title: 'Implement Discord RPC',
    isRunning: true,
    stepCount: 12,
    workspacePath: '/projects/my-app',
    workspaceName: 'my-app',
    lastModifiedMs: nowMs,
    lastActivityMs: nowMs,
  };
  const baseHook = {
    conversationId: 'conv-1',
    isRunning: true,
    activityKind: 'editing',
    filePath: '/projects/my-app/src/index.ts',
    fileName: 'index.ts',
    language: 'TypeScript',
    modelName: 'gemini-4-neon-high',
    updatedAtMs: nowMs,
  };

  const enActive = buildActivity({
    config: { ...DEFAULT_CONFIG, locale: 'en' },
    locale: 'en',
    dbState: baseDb,
    hookState: baseHook,
    sessionStartMs: nowMs - 60_000,
    nowMs,
  });
  assert.equal(enActive.details, 'Implement Discord RPC');
  assert.equal(enActive.state, 'Editing index.ts · my-app');
  assert.equal(enActive.assets.small_image, MODEL_ICON_URLS.gemini);
  assert.equal(enActive.assets.small_text, 'Gemini 4 Neon (High)');
  assert.equal(enActive.assets.large_text, 'Google Antigravity · Agent active');
  assert.ok(enActive.timestamps?.start);

  const frActive = buildActivity({
    config: { ...DEFAULT_CONFIG, locale: 'fr' },
    locale: 'fr',
    dbState: baseDb,
    hookState: baseHook,
    sessionStartMs: nowMs - 60_000,
    nowMs,
  });
  assert.equal(frActive.details, 'Implement Discord RPC');
  assert.equal(frActive.state, 'Édition de index.ts · my-app');
  assert.equal(frActive.assets.small_image, MODEL_ICON_URLS.gemini);
  assert.equal(frActive.assets.small_text, 'Gemini 4 Neon (High)');
  assert.equal(frActive.assets.large_text, 'Google Antigravity · Agent actif');

  const frPrivacy = buildActivity({
    config: { ...DEFAULT_CONFIG, locale: 'fr', privacyMode: true, showModel: false },
    locale: 'fr',
    dbState: baseDb,
    hookState: baseHook,
    nowMs,
  });
  assert.equal(frPrivacy.details, 'Session privée');
  assert.equal(frPrivacy.state, 'Agent actif');
  assert.equal(frPrivacy.assets.small_image, undefined);
  assert.equal(frPrivacy.assets.small_text, undefined);

  const frCommand = buildActivity({
    config: { ...DEFAULT_CONFIG, locale: 'fr' },
    locale: 'fr',
    dbState: baseDb,
    hookState: { ...baseHook, activityKind: 'running_command', fileName: '', language: '' },
    nowMs,
  });
  assert.equal(frCommand.state, "Exécution d'une commande · my-app");
  assert.equal(frCommand.assets.small_image, MODEL_ICON_URLS.gemini);
  assert.equal(frCommand.assets.small_text, 'Gemini 4 Neon (High)');

  const claudeIdleRetained = buildActivity({
    config: { ...DEFAULT_CONFIG, locale: 'fr' },
    locale: 'fr',
    dbState: { ...baseDb, isRunning: false },
    hookState: {
      ...baseHook,
      isRunning: false,
      activityKind: 'discussing',
      modelName: 'claude-sonnet-4-5',
      updatedAtMs: nowMs - 10 * 60_000,
    },
    nowMs,
  });
  assert.equal(claudeIdleRetained.state, 'En discussion · my-app');
  assert.equal(claudeIdleRetained.assets.small_image, MODEL_ICON_URLS.claude);
  assert.equal(claudeIdleRetained.assets.small_text, 'Claude Sonnet 4.5');

  const customBadge = buildActivity({
    config: {
      ...DEFAULT_CONFIG,
      locale: 'en',
      smallImage: 'https://example.com/custom.png',
    },
    locale: 'en',
    dbState: baseDb,
    hookState: baseHook,
    nowMs,
  });
  assert.equal(customBadge.assets.small_image, 'https://example.com/custom.png');
  assert.equal(customBadge.assets.small_text, 'Gemini 4 Neon (High)');

  const frDiscussing = buildActivity({
    config: { ...DEFAULT_CONFIG, locale: 'fr', showModel: false },
    locale: 'fr',
    dbState: { ...baseDb, isRunning: false },
    hookState: { ...baseHook, isRunning: false, activityKind: 'discussing', modelName: 'auto' },
    nowMs,
  });
  assert.equal(frDiscussing.state, 'En discussion · my-app');
  assert.equal(frDiscussing.assets.small_image, undefined);

  const idleCleared = buildActivity({
    config: { ...DEFAULT_CONFIG, clearOnIdle: true, idleTimeoutSeconds: 60 },
    locale: 'en',
    dbState: { ...baseDb, isRunning: false, lastModifiedMs: nowMs - 120_000, lastActivityMs: nowMs - 120_000 },
    hookState: null,
    nowMs,
  });
  assert.equal(idleCleared, null);

  const paused = buildActivity({
    config: { ...DEFAULT_CONFIG, paused: true },
    locale: 'en',
    dbState: baseDb,
    hookState: baseHook,
    nowMs,
  });
  assert.equal(paused, null);
});

test('resolveModelIcon and prettifyModelName map model families cleanly', async () => {
  const { resolveModelIcon, prettifyModelName, MODEL_ICON_URLS } = await import('../src/formatter.mjs');

  assert.equal(prettifyModelName('gemini-4-neon-high'), 'Gemini 4 Neon (High)');
  assert.equal(prettifyModelName('gemini-4-neon-xhigh'), 'Gemini 4 Neon (Extra)');
  assert.equal(prettifyModelName('claude-sonnet-4-5'), 'Claude Sonnet 4.5');
  assert.equal(prettifyModelName('gpt-5-codex'), 'GPT 5 Codex');
  assert.equal(prettifyModelName('auto'), '');

  assert.equal(resolveModelIcon('gemini-4-neon-high'), MODEL_ICON_URLS.gemini);
  assert.equal(resolveModelIcon('Gemini Helium (Medium)'), MODEL_ICON_URLS.gemini);
  assert.equal(resolveModelIcon('claude-sonnet-4-5'), MODEL_ICON_URLS.claude);
  assert.equal(resolveModelIcon('gpt-5-codex'), MODEL_ICON_URLS.openai);
  assert.equal(resolveModelIcon('deepseek-r1'), MODEL_ICON_URLS.deepseek);
  assert.equal(resolveModelIcon('grok-4'), MODEL_ICON_URLS.grok);
  assert.equal(resolveModelIcon('mistral-large'), MODEL_ICON_URLS.mistral);
  assert.equal(resolveModelIcon('qwen-3'), MODEL_ICON_URLS.qwen);
  assert.equal(resolveModelIcon('kimi-k2'), MODEL_ICON_URLS.kimi);
  assert.equal(resolveModelIcon('orchestrator'), MODEL_ICON_URLS.fallback);
  assert.equal(resolveModelIcon('auto'), '');
  assert.equal(resolveModelIcon(''), '');
});

test('config.mjs load, save, setConfigKey, and reset work in isolated data dir', () => {
  const tmpDir = makeTempDir();
  const script = `
    import assert from 'node:assert/strict';
    import { loadConfig, setConfigKey, resetConfig, DEFAULT_CONFIG } from './src/config.mjs';

    const initial = loadConfig();
    assert.equal(initial.locale, 'auto');
    assert.equal(initial.clientId, '');

    assert.equal(setConfigKey('locale', 'fr').ok, true);
    assert.equal(setConfigKey('clientId', '123456789012345678').ok, true);
    assert.equal(setConfigKey('clientId', 'bad-id').ok, false);
    assert.equal(setConfigKey('privacyMode', 'on').value, true);
    assert.equal(setConfigKey('pollIntervalSeconds', '5').value, 5);
    assert.equal(setConfigKey('pollIntervalSeconds', '999').ok, false);
    assert.equal(setConfigKey('templates.detailsActive', 'Working: {title}').ok, true);
    assert.equal(setConfigKey('unknownThing', 'x').ok, false);

    const updated = loadConfig();
    assert.equal(updated.locale, 'fr');
    assert.equal(updated.clientId, '123456789012345678');
    assert.equal(updated.privacyMode, true);
    assert.equal(updated.pollIntervalSeconds, 5);
    assert.equal(updated.templates.detailsActive, 'Working: {title}');

    const reset = resetConfig();
    assert.deepEqual(reset, DEFAULT_CONFIG);
  `;
  try {
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: REPO_ROOT,
      env: { ...process.env, ANTIGRAVITY_DISCORD_DATA_DIR: tmpDir },
      stdio: 'pipe',
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hook.mjs emits strict protojson for all 5 events and writes live-state.json', () => {
  const tmpDir = makeTempDir();
  const hookScript = path.join(REPO_ROOT, 'src', 'hook.mjs');
  const liveStateFile = path.join(tmpDir, 'live-state.json');

  const cases = [
    {
      payload: {
        hookEventName: 'SessionStart',
        conversationId: 'conv-42',
        workspacePaths: ['/projects/demo'],
        modelName: 'Gemini Neon',
        cwd: '/projects/demo',
      },
      expectedStdout: {},
      expectedKind: 'discussing',
      expectedRunning: false,
    },
    {
      payload: {
        hookEventName: 'PreInvocation',
        conversationId: 'conv-42',
        modelName: 'Gemini Neon',
        cwd: '/projects/demo',
      },
      expectedStdout: {},
      expectedKind: 'thinking',
      expectedRunning: true,
    },
    {
      payload: {
        hookEventName: 'PreToolUse',
        conversationId: 'conv-42',
        toolCall: { name: 'edit_file', args: { Path: '/projects/demo/src/app.py' } },
      },
      expectedStdout: { decision: 'allow' },
      expectedKind: 'editing',
      expectedFile: 'app.py',
      expectedLang: 'Python',
      expectedRunning: true,
    },
    {
      payload: {
        hookEventName: 'PostToolUse',
        conversationId: 'conv-42',
        toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
      },
      expectedStdout: {},
      expectedKind: 'running_command',
      expectedRunning: true,
    },
    {
      payload: {
        hookEventName: 'Stop',
        conversationId: 'conv-42',
        terminationReason: 'NO_TOOL_CALL',
      },
      expectedStdout: { decision: 'stop' },
      expectedKind: 'discussing',
      expectedRunning: false,
    },
  ];

  try {
    for (const tc of cases) {
      const res = spawnSync(process.execPath, [hookScript], {
        input: JSON.stringify(tc.payload),
        encoding: 'utf8',
        env: { ...process.env, ANTIGRAVITY_DISCORD_DATA_DIR: tmpDir, PLUGIN_ROOT: REPO_ROOT },
      });
      assert.equal(res.status, 0, `hook exited non-zero for ${tc.payload.hookEventName}: ${res.stderr}`);
      assert.deepEqual(JSON.parse(res.stdout.trim()), tc.expectedStdout);

      const saved = JSON.parse(fs.readFileSync(liveStateFile, 'utf8'));
      assert.equal(saved.activityKind, tc.expectedKind);
      assert.equal(saved.isRunning, tc.expectedRunning);
      if (tc.expectedFile) assert.equal(saved.fileName, tc.expectedFile);
      if (tc.expectedLang) assert.equal(saved.language, tc.expectedLang);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('bin/run-node.sh locates node under minimal GUI PATH', () => {
  const wrapper = path.join(REPO_ROOT, 'bin', 'run-node.sh');
  const res = spawnSync('/bin/sh', [wrapper, '-e', 'console.log("ok-minimal-path")'], {
    encoding: 'utf8',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: os.homedir(),
    },
  });
  assert.equal(res.status, 0, `run-node.sh failed: ${res.stderr}`);
  assert.equal(res.stdout.trim(), 'ok-minimal-path');
});
