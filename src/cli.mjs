import { readAntigravityState, readGitInfo } from './antigravity-db.mjs';
import { loadConfig, resetConfig, saveConfig, setConfigKey } from './config.mjs';
import { DiscordIpcClient, discoverIpcSockets } from './discord-ipc.mjs';
import { buildActivity } from './formatter.mjs';
import { resolveLocale, t } from './i18n.mjs';
import {
  CONFIG_FILE,
  DAEMON_PID_FILE,
  DAEMON_STATUS_FILE,
  LIVE_STATE_FILE,
  readJsonSafe,
} from './paths.mjs';

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function computeCurrentActivity(config, locale) {
  const hookState = readJsonSafe(LIVE_STATE_FILE, null);
  const dbState = await readAntigravityState(hookState?.conversationId || '');
  const workspacePath = dbState?.workspacePath || hookState?.cwd || '';
  const gitInfo = workspacePath ? readGitInfo(workspacePath) : { branch: '', repo: '' };
  return buildActivity({
    config,
    locale,
    dbState,
    hookState,
    gitInfo,
    sessionStartMs: Date.now(),
    nowMs: Date.now(),
  });
}

async function cmdStatus(config, locale) {
  const pidRec = readJsonSafe(DAEMON_PID_FILE, null);
  const daemonAlive = pidRec ? isPidAlive(pidRec.pid) : false;
  const statusRec = readJsonSafe(DAEMON_STATUS_FILE, null);
  const sockets = discoverIpcSockets();
  const preview = statusRec?.activity ?? (await computeCurrentActivity(config, locale));

  const lines = [
    t(locale, 'cli.statusHeader'),
    '─'.repeat(36),
    `${t(locale, 'cli.statusDaemon')}: ${
      daemonAlive
        ? t(locale, 'cli.statusRunning', { pid: pidRec.pid, mode: pidRec.mode || 'unknown' })
        : t(locale, 'cli.statusStopped')
    }`,
    `${t(locale, 'cli.statusConnection')}: ${
      statusRec?.connected && daemonAlive
        ? t(locale, 'cli.statusConnectedAs', { user: statusRec.user || 'Discord' })
        : t(locale, 'cli.statusDisconnected')
    }`,
    `${t(locale, 'cli.statusSocket')}: ${sockets[0] || t(locale, 'cli.statusSocketNone')}`,
    `${t(locale, 'cli.statusLocale')}: ${config.locale} (active: ${locale})`,
    `${t(locale, 'cli.statusClientId')}: ${config.clientId || t(locale, 'cli.statusClientIdMissing')}`,
    `${t(locale, 'cli.statusPaused')}: ${config.paused ? t(locale, 'cli.yes') : t(locale, 'cli.no')}`,
    `${t(locale, 'cli.statusPrivacy')}: ${config.privacyMode ? t(locale, 'cli.yes') : t(locale, 'cli.no')}`,
    `${t(locale, 'cli.statusConfigFile')}: ${CONFIG_FILE}`,
  ];

  if (statusRec?.lastError) {
    lines.push(`${t(locale, 'cli.statusLastError')}: ${statusRec.lastError}`);
  }

  if (preview) {
    lines.push(`${t(locale, 'cli.statusActivity')}: ${preview.details || ''} | ${preview.state || ''}`);
  } else {
    lines.push(`${t(locale, 'cli.statusActivity')}: ${t(locale, 'cli.statusActivityNone')}`);
  }

  process.stdout.write(`${lines.join('\n')}\n`);
}

async function cmdPreview(config, locale) {
  const activity = await computeCurrentActivity(config, locale);
  if (!activity) {
    process.stdout.write(`${t(locale, 'cli.previewEmpty')}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(activity, null, 2)}\n`);
}

async function cmdTest(config, locale) {
  if (!config.clientId) {
    process.stderr.write(`${t(locale, 'cli.missingClientId')}\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(`${t(locale, 'cli.testConnecting', { clientId: config.clientId })}\n`);
  const client = new DiscordIpcClient(config.clientId, { requestTimeoutMs: 6000 });
  try {
    const info = await client.connect();
    const userLabel = info.user
      ? info.user.global_name || info.user.username || String(info.user.id || 'Discord')
      : 'Discord';
    process.stdout.write(`${t(locale, 'cli.testConnected', { user: userLabel, socket: info.socketPath })}\n`);

    const activity =
      (await computeCurrentActivity(config, locale)) || {
        type: 0,
        details: t(locale, 'fallbacks.app_name'),
        state: t(locale, 'statuses.discussing'),
        assets: {
          large_image: config.largeImage,
          large_text: t(locale, 'fallbacks.app_name'),
        },
        timestamps: { start: Math.floor(Date.now() / 1000) },
      };

    await client.setActivity(activity, process.pid);
    process.stdout.write(`${t(locale, 'cli.testSent')}\n${JSON.stringify(activity, null, 2)}\n`);
    await new Promise((r) => setTimeout(r, 300));
    await client.clearActivity(process.pid);
  } catch (err) {
    process.stderr.write(`${t(locale, 'cli.testFailed', { error: err?.message || String(err) })}\n`);
    process.exitCode = 1;
  } finally {
    client.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'status';
  const config = loadConfig();
  const locale = resolveLocale(config.locale);

  switch (cmd) {
    case 'help':
    case '--help':
    case '-h':
      process.stdout.write(`${t(locale, 'cli.usage')}\n`);
      return;

    case 'status':
      await cmdStatus(config, locale);
      return;

    case 'preview':
      await cmdPreview(config, locale);
      return;

    case 'test':
      await cmdTest(config, locale);
      return;

    case 'lang': {
      const value = args[1];
      const res = setConfigKey('locale', value);
      if (!res.ok) {
        process.stderr.write(`${t(locale, `cli.${res.error}`, { key: res.key, value: res.value })}\n`);
        process.exitCode = 1;
        return;
      }
      const nextLocale = resolveLocale(res.value);
      process.stdout.write(`${t(nextLocale, 'cli.updated', { key: 'locale', value: res.value })}\n`);
      return;
    }

    case 'client-id': {
      const value = args[1] ?? '';
      const res = setConfigKey('clientId', value);
      if (!res.ok) {
        process.stderr.write(`${t(locale, `cli.${res.error}`, { key: res.key, value: res.value })}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`${t(locale, 'cli.updated', { key: 'clientId', value: res.value || '(empty)' })}\n`);
      return;
    }

    case 'pause':
      saveConfig({ paused: true });
      process.stdout.write(`${t(locale, 'cli.paused')}\n`);
      return;

    case 'resume':
      saveConfig({ paused: false });
      process.stdout.write(`${t(locale, 'cli.resumed')}\n`);
      return;

    case 'privacy': {
      const res = setConfigKey('privacyMode', args[1] ?? 'on');
      if (!res.ok) {
        process.stderr.write(`${t(locale, `cli.${res.error}`, { key: res.key, value: res.value })}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`${t(locale, res.value ? 'cli.privacyOn' : 'cli.privacyOff')}\n`);
      return;
    }

    case 'config': {
      const sub = args[1] || 'get';
      if (sub === 'get') {
        const key = args[2];
        if (!key) {
          process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
          return;
        }
        if (key.startsWith('templates.')) {
          const tk = key.slice('templates.'.length);
          process.stdout.write(`${JSON.stringify(config.templates?.[tk] ?? null)}\n`);
          return;
        }
        if (!Object.hasOwn(config, key)) {
          process.stderr.write(`${t(locale, 'cli.unknownKey', { key })}\n`);
          process.exitCode = 1;
          return;
        }
        process.stdout.write(`${JSON.stringify(config[key], null, 2)}\n`);
        return;
      }
      if (sub === 'set') {
        const key = args[2] || '';
        const value = args.slice(3).join(' ');
        const res = setConfigKey(key, value);
        if (!res.ok) {
          process.stderr.write(`${t(locale, `cli.${res.error}`, { key: res.key, value: res.value })}\n`);
          process.exitCode = 1;
          return;
        }
        const nextLocale = resolveLocale(res.config.locale);
        process.stdout.write(`${t(nextLocale, 'cli.updated', { key: res.key, value: res.value })}\n`);
        return;
      }
      if (sub === 'reset') {
        resetConfig();
        process.stdout.write(`${t(locale, 'cli.configReset')}\n`);
        return;
      }
      process.stderr.write(`${t(locale, 'cli.unknownCommand', { cmd: `config ${sub}` })}\n`);
      process.exitCode = 1;
      return;
    }

    default:
      process.stderr.write(`${t(locale, 'cli.unknownCommand', { cmd })}\n`);
      process.exitCode = 1;
  }
}

void main();
