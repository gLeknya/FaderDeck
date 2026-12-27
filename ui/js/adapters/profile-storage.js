import { localStorageAdapter } from './local-storage.js';

export const PROFILE_STORAGE_KEYS = Object.freeze({
  rendererProfile: 'mixer_profile',
  currentProfile: 'faderdeck_current_profile',
  preferences: 'faderdeck_profile_preferences'
});

const storage = localStorageAdapter;

export function loadRendererProfileSnapshot(fallback = null) {
  return (
    storage?.getJson(PROFILE_STORAGE_KEYS.rendererProfile, fallback) ??
    fallback
  );
}

export function saveRendererProfileSnapshot(profile) {
  storage?.setJson(PROFILE_STORAGE_KEYS.rendererProfile, profile);
  return profile;
}

export function readCurrentProfileName(fallback = '') {
  return (
    storage?.getItem(PROFILE_STORAGE_KEYS.currentProfile, fallback) ||
    fallback
  );
}

export function writeCurrentProfileName(profileName = '') {
  if (profileName) {
    storage?.setItem(PROFILE_STORAGE_KEYS.currentProfile, profileName);
  } else {
    storage?.removeItem(PROFILE_STORAGE_KEYS.currentProfile);
  }

  return profileName || '';
}

export function readProfilePreferences(fallback = {}) {
  return (
    storage?.getJson(PROFILE_STORAGE_KEYS.preferences, fallback) ?? fallback
  );
}

export function writeProfilePreferences(preferences = {}) {
  storage?.setJson(PROFILE_STORAGE_KEYS.preferences, preferences);
  return preferences;
}

export const profileStorage = Object.freeze({
  keys: PROFILE_STORAGE_KEYS,
  loadRendererProfileSnapshot,
  saveRendererProfileSnapshot,
  readCurrentProfileName,
  writeCurrentProfileName,
  readProfilePreferences,
  writeProfilePreferences
});

if (typeof window !== 'undefined') {
  window.profileStorage = profileStorage; // TODO(stage5-1) удалить
}

export default profileStorage;
