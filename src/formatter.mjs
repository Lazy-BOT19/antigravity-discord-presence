import path from 'node:path';
import { detectLanguage, pickDisplayWorkspacePath } from './antigravity-db.mjs';
import { DEFAULT_LARGE_IMAGE } from './config.mjs';
import { getLocaleBundle, t } from './i18n.mjs';

const FAKE_EMPTY = '\u200b';
const ICON_CDN_BASE = 'https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/dark';

export const MODEL_ICON_URLS = Object.freeze({
  gemini: `${ICON_CDN_BASE}/gemini-color.png`,
  claude: `${ICON_CDN_BASE}/claude-color.png`,
  openai: `${ICON_CDN_BASE}/openai.png`,
  deepseek: `${ICON_CDN_BASE}/deepseek-color.png`,
  grok: `${ICON_CDN_BASE}/grok.png`,
  mistral: `${ICON_CDN_BASE}/mistral-color.png`,
  qwen: `${ICON_CDN_BASE}/qwen-color.png`,
  kimi: `${ICON_CDN_BASE}/kimi-color.png`,
  fallback: `${ICON_CDN_BASE}/google-color.png`,
});

const EFFORT_LABELS = Object.freeze({
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra',
});

export function resolveModelIcon(rawModelName) {
  if (!rawModelName || typeof rawModelName !== 'string') return '';
  const trimmed = rawModelName.trim().toLowerCase();
  if (!trimmed || trimmed === 'auto' || trimmed === 'default') return '';

  if (/\b(gemini|neon|helium|carbon|hydrogen|argon)\b/.test(trimmed)) {
    return MODEL_ICON_URLS.gemini;
  }
  if (/\b(claude|anthropic|opus|sonnet|haiku)\b/.test(trimmed)) {
    return MODEL_ICON_URLS.claude;
  }
  if (/\b(openai|gpt|codex|o1|o3|o4)\b/.test(trimmed)) {
    return MODEL_ICON_URLS.openai;
  }
  if (/\bdeepseek\b/.test(trimmed)) {
    return MODEL_ICON_URLS.deepseek;
  }
  if (/\b(grok|xai)\b/.test(trimmed)) {
    return MODEL_ICON_URLS.grok;
  }
  if (/\b(mistral|codestral|devstral)\b/.test(trimmed)) {
    return MODEL_ICON_URLS.mistral;
  }
  if (/\bqwen\b/.test(trimmed)) {
    return MODEL_ICON_URLS.qwen;
  }
  if (/\b(kimi|moonshot)\b/.test(trimmed)) {
    return MODEL_ICON_URLS.kimi;
  }
  return MODEL_ICON_URLS.fallback;
}

export function clampDiscordText(value) {
  if (typeof value !== 'string') return undefined;
  const cleaned = value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^(?:\s*[·•—-]\s*)+|(?:\s*[·•—-]\s*)+$/g, '')
    .replace(/\s*[·•]\s*(?:[·•]\s*)+/g, ' · ')
    .trim();

  if (!cleaned) return undefined;
  if (cleaned.length > 128) return `${cleaned.slice(0, 125)}...`;
  if (cleaned.length < 2) return cleaned.padEnd(2, FAKE_EMPTY);
  return cleaned;
}

export function prettifyModelName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto' || trimmed.toLowerCase() === 'default') {
    return '';
  }

  // Keep already human-readable names like "Gemini Neon (High)"
  if (/\s/.test(trimmed) && /[A-Z]/.test(trimmed)) {
    return trimmed;
  }

  // Split slug names like "gemini-4-neon-high" or "claude-sonnet-4-5"
  const parts = trimmed.split(/[-_]+/).filter(Boolean);
  if (parts.length === 0) return '';

  let effort = '';
  const lastLower = parts[parts.length - 1].toLowerCase();
  if (parts.length > 1 && Object.hasOwn(EFFORT_LABELS, lastLower)) {
    effort = EFFORT_LABELS[lastLower];
    parts.pop();
  }

  const formatted = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const lower = part.toLowerCase();
    // Join numeric version pairs like "4-5" -> "4.5" when preceded by a model word
    if (
      /^\d+$/.test(part) &&
      formatted.length > 0 &&
      /^\d+$/.test(parts[i - 1])
    ) {
      formatted[formatted.length - 1] = `${formatted[formatted.length - 1]}.${part}`;
      continue;
    }
    if (lower === 'ai' || lower === 'api' || lower === 'gpt') {
      formatted.push(lower.toUpperCase());
    } else {
      formatted.push(lower.charAt(0).toUpperCase() + lower.slice(1));
    }
  }

  const base = formatted.join(' ');
  return effort ? `${base} (${effort})` : base;
}

function renderTemplate(template, tokens) {
  if (!template || typeof template !== 'string') return '';
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => {
    const val = tokens[key];
    return val === undefined || val === null ? '' : String(val);
  });
}

function resolveActionText(locale, hookState, isRunning) {
  if (!hookState || !hookState.activityKind) {
    return isRunning ? t(locale, 'statuses.active') : t(locale, 'statuses.discussing');
  }

  const file = hookState.fileName || '';
  switch (hookState.activityKind) {
    case 'thinking':
      return t(locale, 'statuses.thinking');
    case 'editing':
      return file ? t(locale, 'statuses.editing', { file }) : t(locale, 'statuses.editing_generic');
    case 'writing':
      return file ? t(locale, 'statuses.writing', { file }) : t(locale, 'statuses.writing_generic');
    case 'reading':
      return file ? t(locale, 'statuses.reading', { file }) : t(locale, 'statuses.reading_generic');
    case 'running_command':
      return t(locale, 'statuses.running_command');
    case 'searching':
      return t(locale, 'statuses.searching');
    case 'browsing':
      return t(locale, 'statuses.browsing');
    case 'subagent':
      return t(locale, 'statuses.subagent');
    case 'mcp_tool':
      return t(locale, 'statuses.mcp_tool');
    case 'discussing':
      return t(locale, 'statuses.discussing');
    case 'idle':
      return t(locale, 'statuses.idle');
    default:
      return isRunning ? t(locale, 'statuses.active') : t(locale, 'statuses.discussing');
  }
}

export function buildActivity({
  config,
  locale = 'en',
  dbState = null,
  hookState = null,
  gitInfo = { branch: '', repo: '' },
  sessionStartMs = Date.now(),
  nowMs = Date.now(),
}) {
  if (!config?.enabled || config?.paused) {
    return null;
  }

  const bundle = getLocaleBundle(locale);
  const hookUpdatedMs = Number(hookState?.updatedAtMs) || 0;
  const hookFresh = hookUpdatedMs > 0 && nowMs - hookUpdatedMs < 120_000;
  const hookMatchesDb =
    Boolean(hookState?.conversationId) &&
    Boolean(dbState?.conversationId) &&
    hookState.conversationId === dbState.conversationId;
  const effectiveHook = hookFresh || (hookMatchesDb && hookState?.isRunning) ? hookState : null;
  const modelSource =
    hookFresh || hookMatchesDb ? hookState?.modelName || '' : '';

  const lastActivityMs = Math.max(
    hookUpdatedMs,
    Number(dbState?.lastActivityMs) || 0,
    Number(dbState?.lastModifiedMs) || 0,
  );
  const idleTimeoutMs = (Number(config.idleTimeoutSeconds) || 300) * 1000;
  const isRunning = Boolean(effectiveHook?.isRunning) || Boolean(dbState?.isRunning);
  const isIdle = !isRunning && lastActivityMs > 0 && nowMs - lastActivityMs > idleTimeoutMs;

  if (isIdle && config.clearOnIdle) {
    return null;
  }

  const hookWsPath = pickDisplayWorkspacePath(
    effectiveHook?.workspacePaths?.length
      ? effectiveHook.workspacePaths
      : effectiveHook?.cwd
        ? [effectiveHook.cwd]
        : [],
  );
  const workspacePath = dbState?.workspacePath || hookWsPath || '';
  const rawWorkspaceName =
    dbState?.workspaceName || (workspacePath ? path.basename(workspacePath) : '');

  const privacy = Boolean(config.privacyMode);
  const showTitle = !privacy && Boolean(config.showTitle);
  const showWorkspace = !privacy && Boolean(config.showWorkspace);
  const showModel = Boolean(config.showModel);
  const showToolActivity = !privacy && Boolean(config.showToolActivity);

  const title = showTitle
    ? dbState?.title || t(locale, 'fallbacks.new_conversation')
    : t(locale, 'fallbacks.private_session');

  const workspace = showWorkspace
    ? rawWorkspaceName || t(locale, 'fallbacks.no_workspace')
    : '';

  const model = showModel ? prettifyModelName(modelSource) : '';
  const fileName = showToolActivity ? effectiveHook?.fileName || '' : '';
  const lang = showToolActivity
    ? effectiveHook?.language || detectLanguage(effectiveHook?.filePath || fileName)
    : '';

  let status;
  if (isRunning) {
    status = t(locale, 'statuses.active');
  } else if (isIdle) {
    status = t(locale, 'statuses.idle');
  } else {
    status = t(locale, 'statuses.discussing');
  }

  const action =
    isRunning && showToolActivity
      ? resolveActionText(locale, effectiveHook, true)
      : status;

  const tokens = {
    title,
    status,
    action,
    workspace,
    model,
    file: fileName,
    lang,
    steps: dbState?.stepCount ? dbState.stepCount.toLocaleString(locale === 'fr' ? 'fr-FR' : 'en-US') : '',
    branch: showWorkspace ? gitInfo?.branch || '' : '',
    repo: showWorkspace ? gitInfo?.repo || '' : '',
    app: t(locale, 'fallbacks.app_name'),
  };

  const custom = config.templates || {};
  const detailsTpl = isRunning
    ? custom.detailsActive || bundle.templates.detailsActive
    : custom.detailsIdle || bundle.templates.detailsIdle;
  const stateTpl = isRunning
    ? custom.stateActive || bundle.templates.stateActive
    : custom.stateIdle || bundle.templates.stateIdle;
  const largeTextTpl = custom.largeImageText || bundle.templates.largeImageText;
  const smallTextTpl = custom.smallImageText || bundle.templates.smallImageText;

  const details = clampDiscordText(renderTemplate(detailsTpl, tokens));
  const state = clampDiscordText(renderTemplate(stateTpl, tokens));
  const largeText =
    clampDiscordText(renderTemplate(largeTextTpl, tokens)) || t(locale, 'fallbacks.app_name');
  const smallText = clampDiscordText(renderTemplate(smallTextTpl, tokens));

  const activity = {
    type: 0,
    details,
    state,
    assets: {
      large_image: config.largeImage || DEFAULT_LARGE_IMAGE,
      large_text: largeText,
    },
    instance: false,
  };

  const customSmallImage = typeof config.smallImage === 'string' ? config.smallImage.trim() : '';
  const modelSmallImage = showModel && model ? resolveModelIcon(modelSource || model) : '';
  const smallImage = customSmallImage || modelSmallImage;

  if (smallImage) {
    activity.assets.small_image = smallImage;
    const resolvedSmallText =
      smallText ||
      (showModel && model ? clampDiscordText(model) : undefined) ||
      (lang ? clampDiscordText(lang) : undefined);
    if (resolvedSmallText) {
      activity.assets.small_text = resolvedSmallText;
    }
  }

  if (config.showTimestamp) {
    const startSec = Math.floor((Number(sessionStartMs) || nowMs) / 1000);
    activity.timestamps = { start: startSec };
  }

  return activity;
}

export function describeActivitySummary({ config, locale, dbState, hookState, nowMs = Date.now() }) {
  const hookUpdatedMs = Number(hookState?.updatedAtMs) || 0;
  const hookFresh = hookUpdatedMs > 0 && nowMs - hookUpdatedMs < 120_000;
  const isRunning = Boolean(hookFresh && hookState?.isRunning) || Boolean(dbState?.isRunning);
  const workspacePath =
    dbState?.workspacePath ||
    pickDisplayWorkspacePath(
      hookState?.workspacePaths?.length ? hookState.workspacePaths : hookState?.cwd ? [hookState.cwd] : [],
    );

  return {
    locale,
    isRunning,
    conversationId: (hookFresh && hookState?.conversationId) || dbState?.conversationId || '',
    workspacePath,
    title: config?.privacyMode ? '' : dbState?.title || '',
  };
}
