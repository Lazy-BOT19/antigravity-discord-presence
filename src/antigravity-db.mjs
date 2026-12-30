import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANNOTATIONS_DIR, CONVERSATIONS_DB_FILE } from './paths.mjs';

let sqliteModule = null;

async function getSqlite() {
  if (sqliteModule !== null) return sqliteModule;
  try {
    sqliteModule = await import('node:sqlite');
  } catch {
    sqliteModule = false;
  }
  return sqliteModule;
}

function parseSqliteTimestamp(value) {
  if (!value || typeof value !== 'string') return 0;
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseWorkspaceUris(raw) {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const results = [];
    for (const item of parsed) {
      if (typeof item !== 'string' || !item) continue;
      try {
        if (item.startsWith('file://')) {
          results.push(fileURLToPath(item));
        } else {
          results.push(decodeURIComponent(item));
        }
      } catch {
        results.push(item);
      }
    }
    return results;
  } catch {
    return [];
  }
}

export function isInternalAntigravityPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const normalized = filePath.replace(/\\/g, '/');
  return (
    normalized.includes('/.gemini/antigravity/brain/') ||
    normalized.includes('/.gemini/antigravity/discord-presence/') ||
    normalized.includes('/.gemini/antigravity/annotations/') ||
    normalized.includes('/.gemini/antigravity/sidecar_data/')
  );
}

export function pickDisplayWorkspacePath(workspacePaths) {
  if (!Array.isArray(workspacePaths)) return '';
  for (const item of workspacePaths) {
    if (!item || typeof item !== 'string') continue;
    const clean = item.startsWith('file://')
      ? (() => {
          try {
            return fileURLToPath(item);
          } catch {
            return item;
          }
        })()
      : item;
    if (isInternalAntigravityPath(clean)) continue;
    return clean;
  }
  return '';
}

function readAnnotation(conversationId) {
  const result = { lastViewedMs: 0, archived: false, title: '' };
  try {
    const filePath = path.join(ANNOTATIONS_DIR, `${conversationId}.pbtxt`);
    if (!fs.existsSync(filePath)) return result;
    const text = fs.readFileSync(filePath, 'utf8');
    if (/\barchived\s*:\s*true\b/.test(text)) {
      result.archived = true;
    }
    const viewMatch = /last_user_view_time\s*:\s*\{\s*seconds\s*:\s*(\d+)/.exec(text);
    if (viewMatch) {
      result.lastViewedMs = Number(viewMatch[1]) * 1000;
    }
    const titleMatch = /\btitle\s*:\s*"((?:\\.|[^"\\])*)"/.exec(text);
    if (titleMatch) {
      try {
        result.title = JSON.parse(`"${titleMatch[1]}"`);
      } catch {
        result.title = titleMatch[1];
      }
    }
  } catch {
    // Ignore annotation read failures
  }
  return result;
}

export async function readAntigravityState(preferredConversationId = '') {
  const sqlite = await getSqlite();
  if (!sqlite || !sqlite.DatabaseSync || !fs.existsSync(CONVERSATIONS_DB_FILE)) {
    return null;
  }

  let db;
  try {
    db = new sqlite.DatabaseSync(CONVERSATIONS_DB_FILE, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT conversation_id, title, status, not_fully_idle, workspace_uris,
                step_count, last_modified_time, last_user_input_time
           FROM conversation_summaries
          WHERE parent_conversation_id = '' AND killed = 0
          ORDER BY last_modified_time DESC
          LIMIT 20`,
      )
      .all();

    if (!rows || rows.length === 0) return null;

    const nowMs = Date.now();
    const candidates = [];

    for (const row of rows) {
      const ann = readAnnotation(row.conversation_id);
      if (ann.archived) continue;

      const lastModifiedMs = parseSqliteTimestamp(row.last_modified_time);
      const lastUserInputMs = parseSqliteTimestamp(row.last_user_input_time);
      const lastActivityMs = Math.max(lastModifiedMs, lastUserInputMs, ann.lastViewedMs);
      const workspacePaths = parseWorkspaceUris(row.workspace_uris);
      const workspacePath = pickDisplayWorkspacePath(workspacePaths);
      const isRunning =
        (row.status === 'CASCADE_RUN_STATUS_RUNNING' || Number(row.not_fully_idle) === 1) &&
        nowMs - lastModifiedMs < 15 * 60 * 1000;
      const title =
        (typeof row.title === 'string' && row.title.trim()) || ann.title.trim() || '';

      candidates.push({
        conversationId: row.conversation_id,
        title,
        isRunning,
        stepCount: Number(row.step_count) || 0,
        workspacePaths,
        workspacePath,
        workspaceName: workspacePath ? path.basename(workspacePath) : '',
        lastModifiedMs,
        lastUserInputMs,
        lastViewedMs: ann.lastViewedMs,
        lastActivityMs,
      });
    }

    if (candidates.length === 0) return null;

    if (preferredConversationId) {
      const exactRunning = candidates.find(
        (c) => c.conversationId === preferredConversationId && c.isRunning,
      );
      if (exactRunning) return exactRunning;
    }

    const anyRunning = candidates.find(
      (c) => c.isRunning && nowMs - c.lastModifiedMs < 10 * 60 * 1000,
    );
    if (anyRunning) return anyRunning;

    if (preferredConversationId) {
      const exact = candidates.find((c) => c.conversationId === preferredConversationId);
      if (exact) return exact;
    }

    candidates.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
    return candidates[0];
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors
    }
  }
}

const gitCache = new Map();
const GIT_CACHE_TTL_MS = 10_000;

function resolveGitDir(startPath) {
  let current = path.resolve(startPath);
  for (let i = 0; i < 8; i += 1) {
    const dotGit = path.join(current, '.git');
    try {
      const stat = fs.statSync(dotGit);
      if (stat.isDirectory()) return { root: current, gitDir: dotGit };
      if (stat.isFile()) {
        const content = fs.readFileSync(dotGit, 'utf8');
        const match = /^gitdir:\s*(.+)$/m.exec(content);
        if (match) {
          return { root: current, gitDir: path.resolve(current, match[1].trim()) };
        }
      }
    } catch {
      // Walk up
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export function readGitInfo(workspacePath) {
  if (!workspacePath || typeof workspacePath !== 'string') {
    return { branch: '', repo: '' };
  }

  const now = Date.now();
  const cached = gitCache.get(workspacePath);
  if (cached && now - cached.ts < GIT_CACHE_TTL_MS) {
    return cached.value;
  }

  const resolved = resolveGitDir(workspacePath);
  if (!resolved) {
    const empty = { branch: '', repo: '' };
    gitCache.set(workspacePath, { ts: now, value: empty });
    return empty;
  }

  let branch = '';
  let repo = '';

  try {
    const head = fs.readFileSync(path.join(resolved.gitDir, 'HEAD'), 'utf8').trim();
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    if (refMatch) {
      branch = refMatch[1].trim();
    } else if (/^[0-9a-f]{7,40}$/i.test(head)) {
      branch = head.slice(0, 7);
    }
  } catch {
    // Ignore missing HEAD
  }

  try {
    let configDir = resolved.gitDir;
    const commonDirFile = path.join(resolved.gitDir, 'commondir');
    if (fs.existsSync(commonDirFile)) {
      const rel = fs.readFileSync(commonDirFile, 'utf8').trim();
      if (rel) configDir = path.resolve(resolved.gitDir, rel);
    }
    const configPath = path.join(configDir, 'config');
    if (fs.existsSync(configPath)) {
      const text = fs.readFileSync(configPath, 'utf8');
      const originSection = /\[remote "origin"\]([\s\S]*?)(?:\n\[|$)/.exec(text);
      const urlMatch = originSection ? /^\s*url\s*=\s*(.+)$/m.exec(originSection[1]) : null;
      if (urlMatch) {
        const rawUrl = urlMatch[1].trim();
        const repoMatch = /[:/]([^/:]+?)(?:\.git)?\/?$/.exec(rawUrl);
        if (repoMatch) repo = repoMatch[1];
      }
    }
  } catch {
    // Ignore missing git config
  }

  const value = { branch, repo };
  gitCache.set(workspacePath, { ts: now, value });
  return value;
}

const FILENAME_LANGUAGES = new Map([
  ['dockerfile', 'Dockerfile'],
  ['makefile', 'Makefile'],
  ['cmakelists.txt', 'CMake'],
  ['jenkinsfile', 'Groovy'],
  ['vagrantfile', 'Ruby'],
  ['gemfile', 'Ruby'],
  ['procfile', 'Procfile'],
  ['.gitignore', 'Git'],
  ['.gitattributes', 'Git'],
  ['.env', 'Env'],
  ['.editorconfig', 'EditorConfig'],
]);

const EXTENSION_LANGUAGES = new Map([
  ['.ts', 'TypeScript'],
  ['.mts', 'TypeScript'],
  ['.cts', 'TypeScript'],
  ['.tsx', 'TSX'],
  ['.js', 'JavaScript'],
  ['.mjs', 'JavaScript'],
  ['.cjs', 'JavaScript'],
  ['.jsx', 'JSX'],
  ['.py', 'Python'],
  ['.pyi', 'Python'],
  ['.rs', 'Rust'],
  ['.go', 'Go'],
  ['.c', 'C'],
  ['.h', 'C/C++ Header'],
  ['.cc', 'C++'],
  ['.cpp', 'C++'],
  ['.cxx', 'C++'],
  ['.hpp', 'C++'],
  ['.cs', 'C#'],
  ['.java', 'Java'],
  ['.kt', 'Kotlin'],
  ['.kts', 'Kotlin'],
  ['.swift', 'Swift'],
  ['.rb', 'Ruby'],
  ['.php', 'PHP'],
  ['.lua', 'Lua'],
  ['.zig', 'Zig'],
  ['.dart', 'Dart'],
  ['.scala', 'Scala'],
  ['.ex', 'Elixir'],
  ['.exs', 'Elixir'],
  ['.sh', 'Shell'],
  ['.bash', 'Shell'],
  ['.zsh', 'Shell'],
  ['.fish', 'Fish'],
  ['.ps1', 'PowerShell'],
  ['.sql', 'SQL'],
  ['.json', 'JSON'],
  ['.jsonc', 'JSONC'],
  ['.yaml', 'YAML'],
  ['.yml', 'YAML'],
  ['.toml', 'TOML'],
  ['.ini', 'INI'],
  ['.xml', 'XML'],
  ['.html', 'HTML'],
  ['.htm', 'HTML'],
  ['.css', 'CSS'],
  ['.scss', 'SCSS'],
  ['.sass', 'Sass'],
  ['.less', 'Less'],
  ['.svg', 'SVG'],
  ['.md', 'Markdown'],
  ['.mdx', 'MDX'],
  ['.tex', 'LaTeX'],
  ['.vue', 'Vue'],
  ['.svelte', 'Svelte'],
  ['.astro', 'Astro'],
  ['.graphql', 'GraphQL'],
  ['.gql', 'GraphQL'],
  ['.proto', 'Protobuf'],
  ['.tf', 'Terraform'],
  ['.hcl', 'HCL'],
  ['.r', 'R'],
]);

export function detectLanguage(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  const base = path.basename(filePath).toLowerCase();
  if (FILENAME_LANGUAGES.has(base)) return FILENAME_LANGUAGES.get(base);
  const ext = path.extname(base);
  return EXTENSION_LANGUAGES.get(ext) || '';
}
