function getStorage() {
  return typeof window !== 'undefined' ? window.localStorage : null;
}

export function getItem(key, fallback = null) {
  try {
    const value = getStorage()?.getItem(key);
    return value === null || value === undefined ? fallback : value;
  } catch (error) {
    return fallback;
  }
}

export function setItem(key, value) {
  try {
    getStorage()?.setItem(key, String(value));
    return true;
  } catch (error) {
    return false;
  }
}

export function removeItem(key) {
  try {
    getStorage()?.removeItem(key);
    return true;
  } catch (error) {
    return false;
  }
}

export function getJson(key, fallback = null) {
  const rawValue = getItem(key, null);

  if (!rawValue) {
    return fallback;
  }

  try {
    const parsed = JSON.parse(rawValue);
    return parsed ?? fallback;
  } catch (error) {
    return fallback;
  }
}

export function setJson(key, value) {
  try {
    return setItem(key, JSON.stringify(value));
  } catch (error) {
    return false;
  }
}

export const localStorageAdapter = Object.freeze({
  getItem,
  setItem,
  removeItem,
  getJson,
  setJson
});

if (typeof window !== 'undefined') {
  window.localStorageAdapter = localStorageAdapter; // TODO(stage5-1) удалить
}

export default localStorageAdapter;
