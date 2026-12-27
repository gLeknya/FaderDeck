import { faderDeck } from './tauri-bridge.js';

export function getApi() {
  return faderDeck || (typeof window !== 'undefined' ? (window.faderDeck || window.pywebview?.api) : null);
}

export function hasLegacyBridge() {
  return typeof window !== 'undefined' && Boolean(window.pywebview?.api);
}

export function hasModernBridge() {
  return Boolean(faderDeck || (typeof window !== 'undefined' && window.faderDeck));
}

export const apiBridge = Object.freeze({
  getApi,
  hasLegacyBridge,
  hasModernBridge
});

export const getNativeApi = getApi;

if (typeof window !== 'undefined') {
  window.apiBridge = apiBridge; // TODO(stage5-1) удалить
  window.getNativeApi = getNativeApi; // TODO(stage5-1) удалить
}

export default apiBridge;
