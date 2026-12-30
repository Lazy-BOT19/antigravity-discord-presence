import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = process.env.PLUGIN_ROOT
  ? path.resolve(process.env.PLUGIN_ROOT)
  : path.resolve(__dirname, '..');

export const ANTIGRAVITY_DIR = process.env.ANTIGRAVITY_DIR
  ? path.resolve(process.env.ANTIGRAVITY_DIR)
  : path.join(os.homedir(), '.gemini', 'antigravity');

export const DATA_DIR = process.env.ANTIGRAVITY_DISCORD_DATA_DIR
  ? path.resolve(process.env.ANTIGRAVITY_DISCORD_DATA_DIR)
  : path.join(ANTIGRAVITY_DIR, 'discord-presence');

export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const LIVE_STATE_FILE = path.join(DATA_DIR, 'live-state.json');
export const DAEMON_PID_FILE = path.join(DATA_DIR, 'daemon.pid');
export const DAEMON_STATUS_FILE = path.join(DATA_DIR, 'daemon-status.json');
export const CONVERSATIONS_DB_FILE = path.join(ANTIGRAVITY_DIR, 'conversation_summaries.db');
export const ANNOTATIONS_DIR = path.join(ANTIGRAVITY_DIR, 'annotations');
export const LOCALES_DIR = path.join(PLUGIN_ROOT, 'locales');

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export function removeFileSafe(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Ignore missing file errors
  }
}
