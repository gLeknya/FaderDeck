import { appShell } from '../app.js';
import { createSwitch } from '../fd-switch.js';

let appStarted = false;

export function startApplication() {
  if (appStarted) {
    return;
  }
  appStarted = true;

  try {
    if (appShell && typeof appShell.initialize === 'function') {
      appShell.initialize();
    }
  } catch (error) {
    console.error('Failed to initialize application in compositionRoot:', error);
  }
}

export const compositionRoot = Object.freeze({
  start: startApplication
});

// TODO(stage5-1) удалить
window.compositionRoot = compositionRoot;

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (!appStarted) startApplication();
    });
  } else {
    // Run asynchronously to allow microtasks to settle
    queueMicrotask(() => {
      if (!appStarted) startApplication();
    });
  }
}

export default compositionRoot;
