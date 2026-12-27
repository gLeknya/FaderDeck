import { localStorageAdapter } from './local-storage.js';

export const LANGUAGE_STORAGE_KEY = 'faderdeck_language';
const storage = localStorageAdapter;

export function readLanguage(fallback = '') {
  return storage?.getItem(LANGUAGE_STORAGE_KEY, fallback) || fallback;
}

export function writeLanguage(language) {
  return storage?.setItem(LANGUAGE_STORAGE_KEY, language) || false;
}

export const languageStorage = Object.freeze({
  key: LANGUAGE_STORAGE_KEY,
  readLanguage,
  writeLanguage
});

if (typeof window !== 'undefined') {
  window.languageStorage = languageStorage; // TODO(stage5-1) удалить
}

export default languageStorage;
