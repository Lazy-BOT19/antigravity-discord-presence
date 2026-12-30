import fs from 'node:fs';
import { readAntigravityState, readGitInfo } from './antigravity-db.mjs';
import { loadConfig } from './config.mjs';
import { DiscordIpcClient } from './discord-ipc.mjs';
import { buildActivity } from './formatter.mjs';
import { resolveLocale } from './i18n.mjs';
import {
  CONFIG_FILE,
  DAEMON_PID_FILE,
  DAEMON_STATUS_FILE,
  DATA_DIR,
  LIVE_STATE_FILE,
  ensureDir,
  readJsonSafe,
  removeFileSafe,
  writeJsonAtomic,
} from './paths.mjs';

const IS_EPHEMERAL = process.argv.includes('--ephemeral');
const MIN_UPDATE_SPACING_MS = 2000;
const RECONNECT_BACKOFF_MS = [2000, 5000, 10000, 15000];

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readPidRecord() {
  const rec = readJsonSafe(DAEMON_PID_FILE, null);
  if (rec && typeof rec === 'object' && Number.isInteger(rec.pid)) {
    return rec;
  }
  return null;
}

async function acquireLock() {
  ensureDir(DATA_DIR);
  const existing = readPidRecord();
  if (existing && existing.pid !== process.pid && isPidAlive(existing.pid)) {
    if (IS_EPHEMERAL) {
      // Another daemon (sidecar or ephemeral) is already running.
      return false;
    }
    if (existing.mode === 'ephemeral') {
      // Sidecar takes over from an ephemeral hook-spawned daemon.
      try {
        process.kill(existing.pid, 'SIGTERM');
      } catch {
        // Ignore race if it already exited
      }
      for (let i = 0; i < 20; i += 1) {
        if (!isPidAlive(existing.pid)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } else {
      return false;
    }
  }

  writeJsonAtomic(DAEMON_PID_FILE, {
    pid: process.pid,
    mode: IS_EPHEMERAL ? 'ephemeral' : 'sidecar',
    startedAtMs: Date.now(),
  });
  return true;
}

function releaseLock() {
  const existing = readPidRecord();
  if (!existing || existing.pid === process.pid) {
    removeFileSafe(DAEMON_PID_FILE);
  }
}

async function main() {
  const acquired = await acquireLock();
  if (!acquired) {
    process.exit(0);
  }

  let shuttingDown = false;
  let client = null;
  let activeClientId = '';
  let connectedUser = null;
  let socketPath = null;
  let lastError = null;
  let lastActivityJson = null;
  let lastActivitySentMs = 0;
  let lastSentPreview = null;
  let sessionStartMs = Date.now();
  let lastWorkspacePath = '';
  let lastActiveEventMs = Date.now();
  let reconnectAttempt = 0;
  let reconnectTimer = null;
  let pollTimer = null;
  let debounceTimer = null;
  let updatePending = false;
  let updating = false;
  let currentPollIntervalMs = 3000;
  const watchers = [];

  function writeStatus(extra = {}) {
    const userLabel = connectedUser
      ? connectedUser.global_name || connectedUser.username || String(connectedUser.id || '')
      : null;

    writeJsonAtomic(DAEMON_STATUS_FILE, {
      pid: process.pid,
      mode: IS_EPHEMERAL ? 'ephemeral' : 'sidecar',
      connected: Boolean(client?.ready),
      user: userLabel,
      socketPath,
      clientId: activeClientId,
      lastError,
      activity: lastSentPreview,
      updatedAtMs: Date.now(),
      ...extra,
    });
  }

  function disconnectClient() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (client) {
      const old = client;
      client = null;
      old.removeAllListeners();
      old.close();
    }
    connectedUser = null;
    socketPath = null;
    activeClientId = '';
    lastActivityJson = null;
  }

  function scheduleReconnect() {
    if (shuttingDown || reconnectTimer) return;
    const delay = RECONNECT_BACKOFF_MS[Math.min(reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void runSync();
    }, delay);
  }

  async function ensureConnected(config) {
    if (!config.enabled || config.paused || !config.clientId) {
      if (client?.ready) {
        try {
          await client.clearActivity(process.pid);
        } catch {
          // Ignore clear failure while disconnecting
        }
      }
      disconnectClient();
      lastSentPreview = null;
      lastError = null;
      return false;
    }

    if (client && activeClientId !== config.clientId) {
      disconnectClient();
    }

    if (client?.ready) return true;
    if (reconnectTimer) return false;

    const nextClient = new DiscordIpcClient(config.clientId, { requestTimeoutMs: 5000 });
    activeClientId = config.clientId;
    client = nextClient;

    nextClient.on('disconnect', () => {
      if (client !== nextClient) return;
      client = null;
      connectedUser = null;
      socketPath = null;
      lastActivityJson = null;
      writeStatus();
      scheduleReconnect();
    });

    nextClient.on('error', (err) => {
      if (client !== nextClient) return;
      lastError = err?.message || String(err);
      writeStatus();
    });

    try {
      const info = await nextClient.connect();
      if (shuttingDown || client !== nextClient) {
        nextClient.close();
        return false;
      }
      connectedUser = info.user;
      socketPath = info.socketPath;
      lastError = null;
      lastActivityJson = null;
      reconnectAttempt = 0;
      return true;
    } catch (err) {
      if (client === nextClient) {
        client = null;
        connectedUser = null;
        socketPath = null;
        lastError = err?.message || String(err);
        writeStatus();
      }
      nextClient.close();
      scheduleReconnect();
      return false;
    }
  }

  function updatePollInterval(seconds) {
    const desiredMs = Math.max(1000, Math.min(60000, (Number(seconds) || 3) * 1000));
    if (pollTimer && desiredMs === currentPollIntervalMs) return;
    if (pollTimer) clearInterval(pollTimer);
    currentPollIntervalMs = desiredMs;
    pollTimer = setInterval(() => {
      void runSync();
    }, currentPollIntervalMs);
  }

  async function runSync() {
    if (shuttingDown) return;
    if (updating) {
      updatePending = true;
      return;
    }
    updating = true;

    try {
      const config = loadConfig();
      updatePollInterval(config.pollIntervalSeconds);

      const locale = resolveLocale(config.locale);
      const hookState = readJsonSafe(LIVE_STATE_FILE, null);
      const dbState = await readAntigravityState(hookState?.conversationId || '');
      const nowMs = Date.now();

      const hookUpdatedMs = Number(hookState?.updatedAtMs) || 0;
      const dbModifiedMs = Number(dbState?.lastModifiedMs) || 0;
      const mostRecentMs = Math.max(hookUpdatedMs, dbModifiedMs);
      if (mostRecentMs > lastActiveEventMs) {
        lastActiveEventMs = mostRecentMs;
      }

      if (IS_EPHEMERAL && !dbState?.isRunning && !hookState?.isRunning) {
        const idleExitMs = (Number(config.ephemeralIdleExitSeconds) || 600) * 1000;
        if (nowMs - lastActiveEventMs > idleExitMs) {
          await shutdown();
          return;
        }
      }

      const ready = await ensureConnected(config);
      if (!ready) {
        writeStatus();
        return;
      }

      const workspacePath = dbState?.workspacePath || hookState?.cwd || '';
      if (config.resetTimerOnWorkspaceChange && workspacePath && workspacePath !== lastWorkspacePath) {
        sessionStartMs = nowMs;
      }
      if (workspacePath) lastWorkspacePath = workspacePath;

      const gitInfo = workspacePath ? readGitInfo(workspacePath) : { branch: '', repo: '' };
      const activity = buildActivity({
        config,
        locale,
        dbState,
        hookState,
        gitInfo,
        sessionStartMs,
        nowMs,
      });

      const payloadJson = JSON.stringify(activity);
      if (payloadJson === lastActivityJson) {
        return;
      }

      const elapsed = nowMs - lastActivitySentMs;
      if (lastActivitySentMs > 0 && elapsed < MIN_UPDATE_SPACING_MS) {
        if (!debounceTimer) {
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void runSync();
          }, MIN_UPDATE_SPACING_MS - elapsed);
        }
        return;
      }

      if (activity === null) {
        await client.clearActivity(process.pid);
        lastSentPreview = null;
      } else {
        await client.setActivity(activity, process.pid);
        lastSentPreview = activity;
      }
      lastActivityJson = payloadJson;
      lastActivitySentMs = Date.now();
      lastError = null;
      writeStatus();
    } catch (err) {
      lastError = err?.message || String(err);
      writeStatus();
    } finally {
      updating = false;
      if (updatePending && !shuttingDown) {
        updatePending = false;
        scheduleDebouncedSync(250);
      }
    }
  }

  function scheduleDebouncedSync(delayMs = 250) {
    if (shuttingDown || debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void runSync();
    }, delayMs);
  }

  function startWatchers() {
    ensureDir(DATA_DIR);
    try {
      const watcher = fs.watch(DATA_DIR, { persistent: false }, (_eventType, filename) => {
        if (!filename) return;
        const name = String(filename);
        if (
          name === 'config.json' ||
          name === 'live-state.json' ||
          name.endsWith('config.json') ||
          name.endsWith('live-state.json')
        ) {
          scheduleDebouncedSync(200);
        }
      });
      watchers.push(watcher);
    } catch {
      // Polling remains active if fs.watch is unavailable
    }

    // Touch check ensures unused imports stay clean
    void CONFIG_FILE;
    void LIVE_STATE_FILE;
  }

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;

    if (pollTimer) clearInterval(pollTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // Ignore
      }
    }

    if (client?.ready) {
      try {
        await Promise.race([
          client.clearActivity(process.pid),
          new Promise((r) => setTimeout(r, 1200)),
        ]);
      } catch {
        // Ignore shutdown clear failures
      }
    }

    disconnectClient();
    writeStatus({ connected: false, activity: null });
    releaseLock();
    process.exit(0);
  }

  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('uncaughtException', (err) => {
    lastError = err?.message || String(err);
    try {
      writeStatus();
    } catch {
      // Ignore
    }
  });

  startWatchers();
  writeStatus();
  await runSync();
}

void main();
