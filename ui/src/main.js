// FaderDeck Main Application Entry Point (ES Module)

// Stylesheets
import '../fd-switch.css';
import '../style.css';
import '../scroll-lib/styles/fader-scroll.css';
import '../fader-scroll-theme.css';

// Base Adapters & Models
import '../js/adapters/tauri.global.js';
import '../js/adapters/local-storage.js';
import '../js/shared/renderer-state-model.js';
import '../js/shared/channel-model.js';
import '../js/state/store.js';
import '../js/ui/modal-manager.js';
import '../js/fd-dropdown.js';
import '../js/fd-switch.js';
import '../js/fader-scroll-bridge.js';
import '../js/corner-bite-bridge.js';

// Storage, Bridge & Utilities
import '../js/adapters/language-storage.js';
import '../js/adapters/midi-selection-storage.js';
import '../js/adapters/ui-preferences-storage.js';
import '../js/adapters/profile-storage.js';
import '../js/adapters/tauri-bridge.js';
import '../js/adapters/api-bridge.js';
import '../js/i18n.js';
import '../js/toasts.js';
import '../js/shared/channel-targeting.js';

// State Management
import '../js/state/app-state.js';
import '../js/state/ui-store.js';
import '../js/profiles/profile-store.js';
import '../js/state/channel-store.js';

// Runtime Engines & Hardware Services
import '../js/runtime/audio-runtime.js';
import '../js/profiles/profile-service.js';
import '../js/runtime/channel-button-runtime.js';
import '../js/runtime/standalone-button-runtime.js';
import '../js/midi/midi-service.js';

// Action Dispatchers
import '../js/actions/profile-actions.js';
import '../js/actions/ui-actions.js';
import '../js/actions/channel-actions.js';
import '../js/actions/standalone-button-actions.js';
import '../js/actions/midi-actions.js';

// UI Renderers & Views
import '../js/profiles.js';
import '../js/midi-ui.js';
import '../js/channels.js';
import '../js/buttons.js';
import '../js/ui/entity-editor.js';

// Application Shell & Composition Root
import '../js/app.js';
import { compositionRoot } from '../js/shell/composition-root.js';

// Start application if not already started
compositionRoot.start();
