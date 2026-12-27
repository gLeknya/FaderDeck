import { profileStorage } from '../adapters/profile-storage.js';
import {
  createEmptyPersistedRendererPayload,
  serializeRendererState,
  hydrateRendererState
} from '../state/app-state.js';

function createFallbackRendererProfile() {
  return typeof createEmptyPersistedRendererPayload === 'function'
    ? createEmptyPersistedRendererPayload()
    : {
        channels: [],
        standaloneButtons: [],
        settings: {
          midiInputId: null,
          midiInputName: ''
        }
      };
}

export function saveRendererProfileToLocal() {
  const profile =
    typeof serializeRendererState === 'function'
      ? serializeRendererState()
      : createFallbackRendererProfile();

  return profileStorage?.saveRendererProfileSnapshot(profile) || profile;
}

export function loadRendererProfileFromLocal() {
  const savedProfile = profileStorage?.loadRendererProfileSnapshot(null);

  if (!savedProfile) {
    const fallbackProfile = createFallbackRendererProfile();
    hydrateRendererState?.(fallbackProfile, {
      source: 'local-storage'
    });
    return fallbackProfile;
  }

  try {
    hydrateRendererState?.(savedProfile, { source: 'local-storage' });
    return savedProfile;
  } catch (error) {
    console.error('loadProfile error', error);
    const fallbackProfile = createFallbackRendererProfile();
    hydrateRendererState?.(fallbackProfile, {
      source: 'local-storage'
    });
    return fallbackProfile;
  }
}

export const profileActions = {
  saveRendererProfileToLocal,
  loadRendererProfileFromLocal
};

// TODO(stage5-1) удалить
window.profileActions = profileActions;
window.saveProfileToLocal = saveRendererProfileToLocal;
window.loadProfileFromLocal = loadRendererProfileFromLocal;

export default profileActions;
