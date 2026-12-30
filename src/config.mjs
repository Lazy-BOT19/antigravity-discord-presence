import { CONFIG_FILE, readJsonSafe, writeJsonAtomic } from './paths.mjs';

export const DEFAULT_LARGE_IMAGE = 'https://antigravity.google/assets/image/antigravity-logo.png';

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  paused: false,
  clientId: '',
  locale: 'auto',
  privacyMode: false,
  showTitle: true,
  showWorkspace: true,
  showModel: true,
  showToolActivity: true,
  showTimestamp: true,
  resetTimerOnWorkspaceChange: false,
  pollIntervalSeconds: 3,
  idleTimeoutSeconds: 300,
  clearOnIdle: false,
  autoSpawnDaemonOnHook: true,
  ephemeralIdleExitSeconds: 600,
  largeImage: DEFAULT_LARGE_IMAGE,
  smallImage: '',
  templates: {
    detailsActive: '',
    stateActive: '',
    detailsIdle: '',
    stateIdle: '',
    largeImageText: '',
    smallImageText: '',
  },
});

const BOOLEAN_KEYS = new Set([
  'enabled',
  'paused',
  'privacyMode',
  'showTitle',
  'showWorkspace',
  'showModel',
  'showToolActivity',
  'showTimestamp',
  'resetTimerOnWorkspaceChange',
  'clearOnIdle',
  'autoSpawnDaemonOnHook',
]);

const NUMBER_KEYS = {
  pollIntervalSeconds: { min: 1, max: 60 },
  idleTimeoutSeconds: { min: 15, max: 86400 },
  ephemeralIdleExitSeconds: { min: 30, max: 86400 },
};

const STRING_KEYS = new Set(['clientId', 'largeImage', 'smallImage']);
const TEMPLATE_KEYS = new Set(Object.keys(DEFAULT_CONFIG.templates));
const VALID_LOCALES = new Set(['auto', 'en', 'fr']);

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const merged = {
    ...DEFAULT_CONFIG,
    templates: { ...DEFAULT_CONFIG.templates },
  };

  for (const key of BOOLEAN_KEYS) {
    if (typeof src[key] === 'boolean') merged[key] = src[key];
  }

  for (const [key, bounds] of Object.entries(NUMBER_KEYS)) {
    const val = Number(src[key]);
    if (Number.isFinite(val)) {
      merged[key] = Math.min(bounds.max, Math.max(bounds.min, Math.round(val)));
    }
  }

  if (typeof src.clientId === 'string') {
    merged.clientId = src.clientId.trim();
  }

  if (typeof src.largeImage === 'string' && src.largeImage.trim()) {
    merged.largeImage = src.largeImage.trim();
  }

  if (typeof src.smallImage === 'string') {
    merged.smallImage = src.smallImage.trim();
  }

  if (typeof src.locale === 'string' && VALID_LOCALES.has(src.locale.trim().toLowerCase())) {
    merged.locale = src.locale.trim().toLowerCase();
  }

  if (src.templates && typeof src.templates === 'object') {
    for (const tk of TEMPLATE_KEYS) {
      if (typeof src.templates[tk] === 'string') {
        merged.templates[tk] = src.templates[tk];
      }
    }
  }

  return merged;
}

export function loadConfig() {
  return normalizeConfig(readJsonSafe(CONFIG_FILE, {}));
}

export function saveConfig(patch) {
  const current = loadConfig();
  const nextRaw = {
    ...current,
    ...patch,
    templates: {
      ...current.templates,
      ...(patch?.templates && typeof patch.templates === 'object' ? patch.templates : {}),
    },
  };
  const next = normalizeConfig(nextRaw);
  writeJsonAtomic(CONFIG_FILE, next);
  return next;
}

export function resetConfig() {
  const next = normalizeConfig({});
  writeJsonAtomic(CONFIG_FILE, next);
  return next;
}

function parseBool(rawValue) {
  if (typeof rawValue === 'boolean') return rawValue;
  const v = String(rawValue).trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'oui'].includes(v)) return true;
  if (['false', '0', 'no', 'off', 'non'].includes(v)) return false;
  return null;
}

export function setConfigKey(key, rawValue) {
  const current = loadConfig();

  if (key.startsWith('templates.')) {
    const tk = key.slice('templates.'.length);
    if (!TEMPLATE_KEYS.has(tk)) {
      return { ok: false, error: 'unknownKey', key };
    }
    const next = saveConfig({ templates: { [tk]: String(rawValue ?? '') } });
    return { ok: true, key, value: next.templates[tk], config: next };
  }

  if (BOOLEAN_KEYS.has(key)) {
    const parsed = parseBool(rawValue);
    if (parsed === null) {
      return { ok: false, error: 'invalidValue', key, value: String(rawValue) };
    }
    const next = saveConfig({ [key]: parsed });
    return { ok: true, key, value: next[key], config: next };
  }

  if (Object.hasOwn(NUMBER_KEYS, key)) {
    const num = Number(rawValue);
    const bounds = NUMBER_KEYS[key];
    if (!Number.isFinite(num) || num < bounds.min || num > bounds.max) {
      return { ok: false, error: 'invalidValue', key, value: String(rawValue) };
    }
    const next = saveConfig({ [key]: Math.round(num) });
    return { ok: true, key, value: next[key], config: next };
  }

  if (key === 'locale') {
    const val = String(rawValue ?? '').trim().toLowerCase();
    if (!VALID_LOCALES.has(val)) {
      return { ok: false, error: 'invalidValue', key, value: String(rawValue) };
    }
    const next = saveConfig({ locale: val });
    return { ok: true, key, value: next.locale, config: next };
  }

  if (STRING_KEYS.has(key)) {
    const val = String(rawValue ?? '').trim();
    if (key === 'clientId' && val !== '' && !/^\d{15,22}$/.test(val)) {
      return { ok: false, error: 'invalidValue', key, value: val };
    }
    const next = saveConfig({ [key]: key === 'largeImage' && !val ? DEFAULT_LARGE_IMAGE : val });
    return { ok: true, key, value: next[key], config: next };
  }

  if (Object.hasOwn(current, key)) {
    return { ok: false, error: 'invalidValue', key, value: String(rawValue) };
  }
  return { ok: false, error: 'unknownKey', key };
}
