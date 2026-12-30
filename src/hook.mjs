import { spawn } from 'node:child_process';
import path from 'node:path';
import { detectLanguage, isInternalAntigravityPath } from './antigravity-db.mjs';
import { loadConfig } from './config.mjs';
import {
  DAEMON_PID_FILE,
  LIVE_STATE_FILE,
  PLUGIN_ROOT,
  readJsonSafe,
  writeJsonAtomic,
} from './paths.mjs';

function readStdin(timeoutMs = 1500) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }

    const chunks = [];
    let settled = false;
    const finish = (text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(text);
    };

    const timer = setTimeout(() => {
      finish(Buffer.concat(chunks).toString('utf8'));
    }, timeoutMs);

    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(''));
    process.stdin.resume();
  });
}

function classifyToolCall(toolCall) {
  const name = String(toolCall?.name || '').toLowerCase();
  const args = toolCall?.args && typeof toolCall.args === 'object' ? toolCall.args : {};
  const rawPath =
    typeof args.Path === 'string'
      ? args.Path
      : typeof args.path === 'string'
        ? args.path
        : typeof args.filePath === 'string'
          ? args.filePath
          : '';
  const visiblePath = rawPath && !isInternalAntigravityPath(rawPath) ? rawPath : '';
  const fileName = visiblePath ? path.basename(visiblePath) : '';
  const language = visiblePath ? detectLanguage(visiblePath) : '';

  if (name === 'edit_file' || name === 'replace_in_file') {
    return { activityKind: 'editing', filePath: visiblePath, fileName, language };
  }
  if (name === 'write_file' || name === 'create_file') {
    return { activityKind: 'writing', filePath: visiblePath, fileName, language };
  }
  if (name === 'read_file' || name === 'view_file') {
    return { activityKind: 'reading', filePath: visiblePath, fileName, language };
  }
  if (name === 'run_command' || name === 'command_status' || name === 'send_command_input') {
    return { activityKind: 'running_command', filePath: '', fileName: '', language: '' };
  }
  if (name.includes('search') || name === 'grep' || name === 'find_files') {
    return { activityKind: 'searching', filePath: '', fileName: '', language: '' };
  }
  if (name.startsWith('browser') || name.includes('read_url')) {
    return { activityKind: 'browsing', filePath: '', fileName: '', language: '' };
  }
  if (name === 'invoke_subagent' || name === 'send_message' || name === 'swarm') {
    return { activityKind: 'subagent', filePath: '', fileName: '', language: '' };
  }
  if (name.startsWith('mcp_') || name === 'call_mcp_tool') {
    return { activityKind: 'mcp_tool', filePath: '', fileName: '', language: '' };
  }
  return { activityKind: 'active', filePath: visiblePath, fileName, language };
}

function isDaemonRunning() {
  const rec = readJsonSafe(DAEMON_PID_FILE, null);
  const pid = Number(rec?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function maybeSpawnEphemeralDaemon(config) {
  if (!config?.autoSpawnDaemonOnHook || !config?.enabled || config?.paused || !config?.clientId) {
    return;
  }
  if (isDaemonRunning()) return;

  try {
    const daemonScript = path.join(PLUGIN_ROOT, 'src', 'daemon.mjs');
    const child = spawn(process.execPath, [daemonScript, '--ephemeral'], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
  } catch {
    // Never fail hook execution if daemon cannot be spawned
  }
}

function outputForEvent(eventName) {
  if (eventName === 'PreToolUse') return { decision: 'allow' };
  if (eventName === 'Stop') return { decision: 'stop' };
  return {};
}

async function main() {
  let eventName = '';

  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    eventName = String(payload?.hookEventName || '');

    const prev = readJsonSafe(LIVE_STATE_FILE, {}) || {};
    const nowMs = Date.now();
    const conversationId = String(payload?.conversationId || prev.conversationId || '');
    const workspacePaths = Array.isArray(payload?.workspacePaths)
      ? payload.workspacePaths.filter((p) => typeof p === 'string' && p)
      : Array.isArray(prev.workspacePaths)
        ? prev.workspacePaths
        : [];
    const cwd = typeof payload?.cwd === 'string' ? payload.cwd : prev.cwd || '';
    const modelName =
      typeof payload?.modelName === 'string' && payload.modelName.trim()
        ? payload.modelName.trim()
        : prev.modelName || '';

    const next = {
      conversationId,
      workspacePaths,
      cwd,
      modelName,
      lastEvent: eventName,
      isRunning: eventName !== 'Stop',
      activityKind: prev.activityKind || 'active',
      filePath: prev.filePath || '',
      fileName: prev.fileName || '',
      language: prev.language || '',
      updatedAtMs: nowMs,
    };

    if (eventName === 'SessionStart') {
      next.isRunning = false;
      next.activityKind = 'discussing';
      next.filePath = '';
      next.fileName = '';
      next.language = '';
    } else if (eventName === 'PreInvocation') {
      next.isRunning = true;
      next.activityKind = 'thinking';
    } else if (eventName === 'PreToolUse' || eventName === 'PostToolUse') {
      next.isRunning = true;
      const toolInfo = classifyToolCall(payload?.toolCall);
      next.activityKind = toolInfo.activityKind;
      if (toolInfo.filePath || toolInfo.activityKind !== 'running_command') {
        next.filePath = toolInfo.filePath;
        next.fileName = toolInfo.fileName;
        next.language = toolInfo.language;
      }
    } else if (eventName === 'Stop') {
      next.isRunning = false;
      next.activityKind = 'discussing';
    }

    writeJsonAtomic(LIVE_STATE_FILE, next);

    const config = loadConfig();
    maybeSpawnEphemeralDaemon(config);
  } catch {
    // Always fail open so hooks never block Antigravity
  }

  process.stdout.write(`${JSON.stringify(outputForEvent(eventName))}\n`);
}

void main();
