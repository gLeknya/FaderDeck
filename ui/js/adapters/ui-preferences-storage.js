import { localStorageAdapter } from './local-storage.js';

const storage = localStorageAdapter;

export function readBoolean(key, fallback = false) {
  const rawValue = storage?.getItem(key, null);
  return rawValue === null ? fallback : rawValue === 'true';
}

export function readNumber(
  key,
  fallback,
  { min = 0, max = Number.POSITIVE_INFINITY } = {}
) {
  const rawValue = storage?.getItem(key, '');
  const parsedValue = Number.parseInt(rawValue ?? '', 10);

  if (!Number.isFinite(parsedValue)) {
    return fallback;
  }

  return Math.max(min, Math.min(max, parsedValue));
}

export function readString(key, fallback = '') {
  return storage?.getItem(key, fallback) || fallback;
}

export function writeBoolean(key, value) {
  return storage?.setItem(key, String(Boolean(value))) || false;
}

export function writeNumber(key, value) {
  return storage?.setItem(key, String(value)) || false;
}

export function writeString(key, value) {
  if (value === null || value === undefined || value === '') {
    return storage?.removeItem(key) || false;
  }

  return storage?.setItem(key, String(value)) || false;
}

export const uiPreferencesStorage = Object.freeze({
  readBoolean,
  readNumber,
  readString,
  writeBoolean,
  writeNumber,
  writeString
});

if (typeof window !== 'undefined') {
  window.uiPreferencesStorage = uiPreferencesStorage; // TODO(stage5-1) удалить
}

export default uiPreferencesStorage;
