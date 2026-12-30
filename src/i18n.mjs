import fs from 'node:fs';
import path from 'node:path';
import { LOCALES_DIR } from './paths.mjs';

const bundleCache = new Map();

function loadBundle(locale) {
  if (bundleCache.has(locale)) return bundleCache.get(locale);
  const filePath = path.join(LOCALES_DIR, `${locale}.json`);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  bundleCache.set(locale, parsed);
  return parsed;
}

export function resolveLocale(configLocale = 'auto') {
  const normalized = String(configLocale || 'auto').trim().toLowerCase();
  if (normalized === 'fr' || normalized === 'en') return normalized;

  const envCandidates = [
    process.env.LC_ALL,
    process.env.LC_MESSAGES,
    process.env.LANG,
    (() => {
      try {
        return Intl.DateTimeFormat().resolvedOptions().locale;
      } catch {
        return '';
      }
    })(),
  ];

  for (const candidate of envCandidates) {
    if (!candidate) continue;
    const lower = String(candidate).toLowerCase();
    if (lower.startsWith('fr')) return 'fr';
    if (lower.startsWith('en')) return 'en';
  }

  return 'en';
}

export function getLocaleBundle(locale = 'en') {
  return loadBundle(locale === 'fr' ? 'fr' : 'en');
}

function lookupPath(obj, dotPath) {
  const parts = String(dotPath).split('.');
  let current = obj;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) return undefined;
    current = current[part];
  }
  return current;
}

export function t(locale, key, vars = {}) {
  const lang = locale === 'fr' ? 'fr' : 'en';
  let value = lookupPath(loadBundle(lang), key);
  if (value === undefined && lang !== 'en') {
    value = lookupPath(loadBundle('en'), key);
  }
  if (typeof value !== 'string') return key;

  return value.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    if (Object.hasOwn(vars, name) && vars[name] !== undefined && vars[name] !== null) {
      return String(vars[name]);
    }
    return match;
  });
}
