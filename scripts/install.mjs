import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TARGET_DIR = process.env.ANTIGRAVITY_PLUGIN_TARGET
  ? path.resolve(process.env.ANTIGRAVITY_PLUGIN_TARGET)
  : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'discord-presence');

const COPY_ENTRIES = [
  'plugin.json',
  'README.md',
  'LICENSE',
  'hooks.json',
  'assets',
  'bin',
  'locales',
  'sidecars',
  'skills',
  'src',
];

function install() {
  fs.mkdirSync(TARGET_DIR, { recursive: true });

  for (const entry of COPY_ENTRIES) {
    const src = path.join(REPO_ROOT, entry);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(TARGET_DIR, entry);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true });
  }

  const wrapper = path.join(TARGET_DIR, 'bin', 'run-node.sh');
  if (fs.existsSync(wrapper)) {
    fs.chmodSync(wrapper, 0o755);
  }

  process.stdout.write(`Installed discord-presence plugin to ${TARGET_DIR}\n`);
}

install();
