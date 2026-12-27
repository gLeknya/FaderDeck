import {
  getChannelsState,
  findChannelState,
  getStandaloneButtonsState,
  findStandaloneButtonState,
  removeStandaloneButtonState,
  updateStandaloneButtonState,
  subscribeAppState
} from './state/app-state.js';
import {
  getMediaControllerVisibleState,
  getMediaControllerTargetAppIdState,
  subscribeUiState
} from './state/ui-store.js';
import { channelActions } from './actions/channel-actions.js';
import { standaloneButtonActions } from './actions/standalone-button-actions.js';
import { uiActions } from './actions/ui-actions.js';
import { channelTargeting } from './shared/channel-targeting.js';
import { getApi as getBridgeApi } from './adapters/api-bridge.js';
import { faderDeck } from './adapters/tauri-bridge.js';
import { t } from './i18n.js';
import { showToast } from './toasts.js';
import { midiService } from './midi/midi-service.js';
import {
  getChannelButtonState,
  triggerChannelButtonPressRuntime,
  setChannelButtonPressedRuntime
} from './runtime/channel-button-runtime.js';
import {
  getStandaloneButtonState,
  triggerStandaloneButtonPressRuntime,
  setStandaloneButtonPressedRuntime
} from './runtime/standalone-button-runtime.js';
import { FDDropdown } from './fd-dropdown.js';

export const MAX_CHANNEL_BUTTONS = 4;
export const MAX_STANDALONE_BUTTONS = 24;
let standaloneButtonsUiStateSyncInitialized = false;
let buttonModalInitialized = false;
let standaloneButtonsVisibilitySyncInitialized = false;
let pendingStandaloneButtonsRenderWhileHidden = false;
const buttonModalSessionState = {
  currentConfig: null
};

function isButtonsUiVisible() {
  return document.visibilityState === 'visible';
}

function flushPendingStandaloneButtonsRender() {
  if (!pendingStandaloneButtonsRenderWhileHidden || !isButtonsUiVisible()) {
    return;
  }

  pendingStandaloneButtonsRenderWhileHidden = false;
  renderStandaloneButtons();
}

function initStandaloneButtonsVisibilitySync() {
  if (standaloneButtonsVisibilitySyncInitialized) {
    return;
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      flushPendingStandaloneButtonsRender();
    }
  });

  standaloneButtonsVisibilitySyncInitialized = true;
}

function getChannelButtonActionTypes() {
  return (
    window.CHANNEL_BUTTON_ACTION_TYPES || {
      none: 'none',
      mute: 'mute',
      solo: 'solo',
      setVolume: 'set-volume',
      toggleAppVisibility: 'toggle-app-visibility',
      sendKey: 'send-key',
      mediaPreviousTrack: 'media-previous-track',
      mediaNextTrack: 'media-next-track',
      mediaPlay: 'media-play',
      mediaPause: 'media-pause',
      mediaPlayPause: 'media-play-pause',
      mediaRewind: 'media-rewind',
      mediaFastForward: 'media-fast-forward',
      mediaRepeat: 'media-repeat',
      mediaShuffle: 'media-shuffle',
      runUserScript: 'run-user-script',
      launchApp: 'launch-app',
      setDefaultOutputDevice: 'set-default-output-device',
      setDefaultInputDevice: 'set-default-input-device'
    }
  );
}

function getChannelButtonIndicatorTypes() {
  return (
    window.CHANNEL_BUTTON_INDICATOR_TYPES || {
      toggle: 'toggle',
      meter: 'meter',
      press: 'press'
    }
  );
}

function getChannelButtonIndicatorBehaviors() {
  return (
    window.CHANNEL_BUTTON_INDICATOR_BEHAVIORS || {
      actionState: 'action-state',
      peakMeter: 'peak-meter',
      targetActivity: 'target-activity'
    }
  );
}

function getDefaultChannelButtonIndicatorThreshold() {
  return (
    Number(window.DEFAULT_CHANNEL_BUTTON_INDICATOR_THRESHOLD ?? -20) || -20
  );
}

function getChannelButtonContentModes() {
  return (
    window.CHANNEL_BUTTON_CONTENT_MODES || {
      iconTitle: 'icon-title',
      iconOnly: 'icon-only',
      titleOnly: 'title-only'
    }
  );
}

function getChannelButtonMetaModes() {
  return (
    window.CHANNEL_BUTTON_META_MODES || {
      actionIndicator: 'action-indicator',
      actionOnly: 'action-only',
      indicatorOnly: 'indicator-only'
    }
  );
}

function normalizeChannelButton(button = {}) {
  return typeof window.cloneChannelButtonEntity === 'function'
    ? window.cloneChannelButtonEntity(button)
    : { ...button };
}

function escapeButtonMarkup(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function translateButtonLabel(key, fallback) {
  const value = t(key);
  return value === key ? fallback : value;
}

function getChannelButtonActionLabel(button = {}, options = {}) {
  const normalizedButton = normalizeChannelButton(button);
  const actionTypes = getChannelButtonActionTypes();
  const isCompact = options.compact !== false;

  if (normalizedButton.actionType === actionTypes.solo) {
    return isCompact ? 'SOLO' : t('editor.buttonActionSolo');
  }

  if (normalizedButton.actionType === actionTypes.setVolume) {
    return isCompact
      ? `${Math.round(Number(normalizedButton.actionValue) || 0)}%`
      : t('editor.buttonActionSetVolume');
  }

  if (normalizedButton.actionType === actionTypes.sendKey) {
    return isCompact ? 'KEY' : t('editor.buttonActionSendKey');
  }

  if (normalizedButton.actionType === actionTypes.toggleAppVisibility) {
    return isCompact
      ? 'APP'
      : translateButtonLabel(
          'editor.buttonActionToggleAppVisibility',
          'Open / hide app'
        );
  }

  if (normalizedButton.actionType === actionTypes.mediaPreviousTrack) {
    return isCompact ? 'PREV' : t('editor.buttonActionMediaPrevious');
  }

  if (normalizedButton.actionType === actionTypes.mediaNextTrack) {
    return isCompact ? 'NEXT' : t('editor.buttonActionMediaNext');
  }

  if (normalizedButton.actionType === actionTypes.mediaPlay) {
    return isCompact ? 'PLAY' : t('editor.buttonActionMediaPlay');
  }

  if (normalizedButton.actionType === actionTypes.mediaPause) {
    return isCompact ? 'PAUSE' : t('editor.buttonActionMediaPause');
  }

  if (normalizedButton.actionType === actionTypes.mediaPlayPause) {
    return isCompact ? 'PLAY/PAUSE' : t('editor.buttonActionMediaPlayPause');
  }

  if (normalizedButton.actionType === actionTypes.mediaRewind) {
    return isCompact
      ? 'REW'
      : translateButtonLabel('editor.buttonActionMediaRewind', 'Rewind');
  }

  if (normalizedButton.actionType === actionTypes.mediaFastForward) {
    return isCompact
      ? 'FWD'
      : translateButtonLabel(
          'editor.buttonActionMediaFastForward',
          'Fast forward'
        );
  }

  if (normalizedButton.actionType === actionTypes.mediaRepeat) {
    return isCompact
      ? 'REPEAT'
      : translateButtonLabel('editor.buttonActionMediaRepeat', 'Repeat');
  }

  if (normalizedButton.actionType === actionTypes.mediaShuffle) {
    return isCompact
      ? 'SHUFFLE'
      : translateButtonLabel('editor.buttonActionMediaShuffle', 'Shuffle');
  }

  if (normalizedButton.actionType === actionTypes.runUserScript) {
    return isCompact
      ? 'SCRIPT'
      : translateButtonLabel('editor.buttonActionRunUserScript', 'Run script');
  }

  if (normalizedButton.actionType === actionTypes.launchApp) {
    return isCompact
      ? 'LAUNCH'
      : translateButtonLabel('editor.buttonActionLaunchApp', 'Run app');
  }

  if (normalizedButton.actionType === actionTypes.setDefaultOutputDevice) {
    return isCompact
      ? 'OUT'
      : translateButtonLabel(
          'editor.buttonActionSetDefaultOutputDevice',
          'Set output device'
        );
  }

  if (normalizedButton.actionType === actionTypes.setDefaultInputDevice) {
    return isCompact
      ? 'IN'
      : translateButtonLabel(
          'editor.buttonActionSetDefaultInputDevice',
          'Set input device'
        );
  }

  if (normalizedButton.actionType === actionTypes.none) {
    return isCompact
      ? t('editor.buttonActionNone')
      : t('editor.buttonActionNone');
  }

  return isCompact ? 'MUTE' : t('editor.buttonActionMute');
}

function renderChannelButtonIconSvg(iconKey = 'square') {
  if (iconKey === 'speaker') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M11 5.5L6.5 9.25H4.25A1.25 1.25 0 0 0 3 10.5V13.5A1.25 1.25 0 0 0 4.25 14.75H6.5L11 18.5V5.5Z"></path>
        <path d="M15.25 9.25A4.25 4.25 0 0 1 15.25 14.75"></path>
        <path d="M18.25 6.5A8 8 0 0 1 18.25 17.5"></path>
      </svg>
    `;
  }

  if (iconKey === 'mute') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M11 5.5L6.5 9.25H4.25A1.25 1.25 0 0 0 3 10.5V13.5A1.25 1.25 0 0 0 4.25 14.75H6.5L11 18.5V5.5Z"></path>
        <path d="M15.75 9.25L20.75 14.25"></path>
        <path d="M20.75 9.25L15.75 14.25"></path>
      </svg>
    `;
  }

  if (iconKey === 'layers') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3.75L20 8L12 12.25L4 8L12 3.75Z"></path>
        <path d="M4 12.25L12 16.5L20 12.25"></path>
        <path d="M4 16.5L12 20.5L20 16.5"></path>
      </svg>
    `;
  }

  if (iconKey === 'target') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="6.75"></circle>
        <circle cx="12" cy="12" r="2.25"></circle>
        <path d="M12 2.75V5.25"></path>
        <path d="M12 18.75V21.25"></path>
        <path d="M2.75 12H5.25"></path>
        <path d="M18.75 12H21.25"></path>
      </svg>
    `;
  }

  if (iconKey === 'flash' || iconKey === 'bolt') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M13.25 2.75L5.75 13H11.5L10.75 21.25L18.25 11H12.5L13.25 2.75Z"></path>
      </svg>
    `;
  }

  if (iconKey === 'play') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7.5 6.25A1 1 0 0 1 9 5.4L18.25 11.15A1 1 0 0 1 18.25 12.85L9 18.6A1 1 0 0 1 7.5 17.75V6.25Z"></path>
      </svg>
    `;
  }

  if (iconKey === 'pause') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6.5" y="5.5" width="3.75" height="13" rx="1.4"></rect>
        <rect x="13.75" y="5.5" width="3.75" height="13" rx="1.4"></rect>
      </svg>
    `;
  }

  if (iconKey === 'play-pause') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.5 7.25A0.85 0.85 0 0 1 5.8 6.55L12.75 11.25A0.9 0.9 0 0 1 12.75 12.75L5.8 17.45A0.85 0.85 0 0 1 4.5 16.75V7.25Z"></path>
        <path d="M16.25 6.5V17.5"></path>
        <path d="M19.75 6.5V17.5"></path>
      </svg>
    `;
  }

  if (iconKey === 'skip-previous') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6.25 6.25V17.75"></path>
        <path d="M18.25 6.5L10.25 12L18.25 17.5V6.5Z"></path>
      </svg>
    `;
  }

  if (iconKey === 'skip-next') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5.75 6.5L13.75 12L5.75 17.5V6.5Z"></path>
        <path d="M17.75 6.25V17.75"></path>
      </svg>
    `;
  }

  if (iconKey === 'stop') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6.5" y="6.5" width="11" height="11" rx="2.5"></rect>
      </svg>
    `;
  }

  if (iconKey === 'rewind') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M11.25 6.75L4.5 12L11.25 17.25V6.75Z"></path>
        <path d="M19.5 6.75L12.75 12L19.5 17.25V6.75Z"></path>
      </svg>
    `;
  }

  if (iconKey === 'fast-forward') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4.5 6.75L11.25 12L4.5 17.25V6.75Z"></path>
        <path d="M12.75 6.75L19.5 12L12.75 17.25V6.75Z"></path>
      </svg>
    `;
  }

  if (iconKey === 'shuffle') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16.5 4.25L19.75 7.5L16.5 10.75"></path>
        <path d="M16.5 13.25L19.75 16.5L16.5 19.75"></path>
        <path d="M4.25 7.5H7.25A3.25 3.25 0 0 1 9.85 8.8L14.15 15.2A3.25 3.25 0 0 0 16.75 16.5H19.75"></path>
        <path d="M4.25 16.5H7.25A3.25 3.25 0 0 0 9.85 15.2L10.8 13.8"></path>
        <path d="M13.2 10.2L14.15 8.8A3.25 3.25 0 0 1 16.75 7.5H19.75"></path>
      </svg>
    `;
  }

  if (iconKey === 'repeat') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M16.25 4.25L19.25 7.25L16.25 10.25"></path>
        <path d="M4.75 11.75V10.5A3.25 3.25 0 0 1 8 7.25H19.25"></path>
        <path d="M7.75 19.75L4.75 16.75L7.75 13.75"></path>
        <path d="M19.25 12.25V13.5A3.25 3.25 0 0 1 16 16.75H4.75"></path>
      </svg>
    `;
  }

  if (iconKey === 'circle') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="6.25"></circle>
      </svg>
    `;
  }

  if (iconKey === 'diamond') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" transform="rotate(45 12 12)"></rect>
      </svg>
    `;
  }

  if (iconKey === 'triangle') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M10.7 5.5A1.5 1.5 0 0 1 13.3 5.5L19.25 16.25A1.5 1.5 0 0 1 17.95 18.5H6.05A1.5 1.5 0 0 1 4.75 16.25L10.7 5.5Z"></path>
      </svg>
    `;
  }

  if (iconKey === 'wave') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 12C5 6.5 7.5 6.5 9 12C10.5 17.5 13.5 17.5 15 12C16.5 6.5 19 6.5 21 12"></path>
      </svg>
    `;
  }

  if (iconKey === 'ring') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="7.25"></circle>
        <circle cx="12" cy="12" r="3"></circle>
      </svg>
    `;
  }

  if (iconKey === 'square') {
    return `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="5.75" y="5.75" width="12.5" height="12.5" rx="3"></rect>
      </svg>
    `;
  }

  return `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3.5L14.2 9.8L20.5 12L14.2 14.2L12 20.5L9.8 14.2L3.5 12L9.8 9.8L12 3.5Z"></path>
    </svg>
  `;
}

function renderChannelButtonIconMarkup(button = {}, className = 'button-icon') {
  return `<span class="${className} button-icon--svg">${renderChannelButtonIconSvg(normalizeChannelButton(button).icon)}</span>`;
}

function buildChannelButtonPresentation(channel, button) {
  const normalizedButton = normalizeChannelButton(button);
  const contentModes = getChannelButtonContentModes();
  const runtimeKey = `${channel.id}:${normalizedButton.id}`;
  // Button runtime is owned by the runtime layer now; buttons.js only
  // consumes the current derived state for rendering.
  const runtimeState =
    typeof window.getChannelButtonState === 'function'
      ? window.getChannelButtonState(channel.id, normalizedButton.id)
      : {
          actionActive: false,
          visualActive: false,
          indicatorActive: false,
          meterLevel: 0,
          latched: false,
          flashActive: false,
          pressed: false,
          hasTargets: false,
          indicatorBehavior: getChannelButtonIndicatorBehaviors().actionState,
          buttonIndicatorType: getChannelButtonIndicatorTypes().press
        };
  const showIcon = normalizedButton.contentDisplay !== contentModes.titleOnly;
  const showTitle = normalizedButton.contentDisplay !== contentModes.iconOnly;

  return {
    runtimeKey,
    button: normalizedButton,
    runtimeState,
    isActive: Boolean(runtimeState.visualActive || runtimeState.flashActive),
    showIcon,
    showTitle
  };
}

function renderChannelButtonBodyMarkup(channel, button) {
  const presentation = buildChannelButtonPresentation(channel, button);

  return `
    <span class="channel-button-face" data-channel-button-runtime-key="${presentation.runtimeKey}">
      <span class="channel-button-main">
        ${presentation.showIcon ? renderChannelButtonIconMarkup(presentation.button) : ''}
        ${
          presentation.showTitle &&
          String(presentation.button.text || '').trim()
            ? `<span class="button-label">${escapeButtonMarkup(presentation.button.text)}</span>`
            : ''
        }
      </span>
    </span>
  `;
}

function getChannelButtonClassName(channel, button) {
  const presentation = buildChannelButtonPresentation(channel, button);
  const classNames = ['channel-side-button'];
  const indicatorSuffix =
    presentation.button.indicatorBehavior ===
    getChannelButtonIndicatorBehaviors().peakMeter
      ? 'meter'
      : presentation.button.indicatorMode;

  if (presentation.isActive) {
    classNames.push('active');
  }

  if (presentation.runtimeState.pressed) {
    classNames.push('is-pressed-indicator');
  }

  if (presentation.button.contentDisplay) {
    classNames.push(
      `channel-side-button--${presentation.button.contentDisplay}`
    );
  }

  if (indicatorSuffix) {
    classNames.push(`channel-side-button--indicator-${indicatorSuffix}`);
  }

  return classNames.join(' ');
}

function buildStandaloneButtonPresentation(button) {
  const normalizedButton = normalizeChannelButton(button);
  const runtimeKey =
    typeof window.standaloneButtonRuntime?.getRuntimeKey === 'function'
      ? window.standaloneButtonRuntime.getRuntimeKey(normalizedButton.id)
      : `standalone:${normalizedButton.id}`;
  const runtimeState =
    typeof window.getStandaloneButtonState === 'function'
      ? window.getStandaloneButtonState(normalizedButton.id)
      : {
          actionActive: false,
          visualActive: false,
          indicatorActive: false,
          meterLevel: 0,
          latched: false,
          flashActive: false,
          pressed: false,
          hasTargets: false,
          indicatorBehavior: getChannelButtonIndicatorBehaviors().actionState,
          buttonIndicatorType: getChannelButtonIndicatorTypes().press
        };
  const showIcon = true;
  const showTitle = false;

  return {
    runtimeKey,
    button: normalizedButton,
    runtimeState,
    isActive: Boolean(runtimeState.visualActive || runtimeState.flashActive),
    showIcon,
    showTitle
  };
}

function renderStandaloneButtonBodyMarkup(button, options = {}) {
  const presentation = buildStandaloneButtonPresentation(button);
  const labelText =
    String(presentation.button.text || '').trim() || t('buttons.defaultLabel');
  const iconButton = options?.iconOverride
    ? {
        ...presentation.button,
        icon: options.iconOverride
      }
    : presentation.button;

  return `
    <span class="channel-button-face" data-standalone-button-runtime-key="${presentation.runtimeKey}">
      <span class="channel-button-main">
        ${presentation.showIcon ? renderChannelButtonIconMarkup(iconButton) : ''}
        ${
          presentation.showTitle
            ? `<span class="button-label">${escapeButtonMarkup(labelText)}</span>`
            : ''
        }
      </span>
    </span>
  `;
}

function getStandaloneButtonClassName(button) {
  const presentation = buildStandaloneButtonPresentation(button);
  const classNames = ['standalone-button', 'channel-side-button--icon-only'];
  const indicatorSuffix =
    presentation.button.indicatorBehavior ===
    getChannelButtonIndicatorBehaviors().peakMeter
      ? 'meter'
      : presentation.button.indicatorMode;

  if (presentation.isActive) {
    classNames.push('active');
  }

  if (presentation.runtimeState.pressed) {
    classNames.push('is-pressed-indicator');
  }

  if (presentation.button.contentDisplay) {
    classNames.push(
      `channel-side-button--${presentation.button.contentDisplay}`
    );
  }

  if (indicatorSuffix) {
    classNames.push(`channel-side-button--indicator-${indicatorSuffix}`);
  }

  return classNames.join(' ');
}

function findChannel(channelId) {
  return typeof findChannelState === 'function'
    ? findChannelState(channelId)
    : null;
}

function findStandaloneButton(buttonId) {
  return typeof findStandaloneButtonState === 'function'
    ? findStandaloneButtonState(buttonId)
    : null;
}

function isMediaControllerStandaloneButton(button = {}) {
  return String(button?.uiRole || '').trim() === 'media-controller';
}

function getRenderableStandaloneButtonsState() {
  return (getStandaloneButtonsState?.() || []).filter(
    (button) => !isMediaControllerStandaloneButton(button)
  );
}

function getStandaloneLayoutItems() {
  return typeof window.getLayoutItemsByZoneState === 'function'
    ? window.getLayoutItemsByZoneState(window.LAYOUT_ZONES?.standalone || 'standalone')
    : getRenderableStandaloneButtonsState().map((button) => ({
        id: `layout-standalone-button-${button.id}`,
        type: window.LAYOUT_ITEM_TYPES?.standaloneButton || 'standalone-button',
        zone: window.LAYOUT_ZONES?.standalone || 'standalone',
        entityId: button.id
      }));
}

function getStandaloneLayoutEditModeEnabled() {
  // Park marker: keep persisted layout-backed rendering active, but disable
  // editor-facing controls and interactions until future reactivation.
  if (window.isLayoutEditorParked?.()) {
    return false;
  }

  return typeof isLayoutEditModeEnabledState === 'function'
    ? isLayoutEditModeEnabledState()
    : false;
}

function getSelectedStandaloneLayoutItemId() {
  return typeof getSelectedLayoutItemIdState === 'function'
    ? getSelectedLayoutItemIdState()
    : null;
}

function getHoveredStandaloneLayoutItemId() {
  return typeof getHoveredLayoutItemIdState === 'function'
    ? getHoveredLayoutItemIdState()
    : null;
}

function getDraggedStandaloneLayoutItemId() {
  return typeof getDraggedLayoutItemIdState === 'function'
    ? getDraggedLayoutItemIdState()
    : null;
}

function getStandaloneLayoutDropPreview() {
  return typeof getLayoutDropPreviewState === 'function'
    ? getLayoutDropPreviewState()
    : null;
}

function getStandaloneLayoutItemClassName(layoutItem) {
  const classNames = ['surface-layout-item', 'surface-layout-item--standalone'];

  if (window.isLayoutEditorParked?.()) {
    if (layoutItem.type === (window.LAYOUT_ITEM_TYPES?.spacer || 'spacer')) {
      classNames.push('layout-spacer-shell');
    }

    return classNames.join(' ');
  }

  const selectedItemId = getSelectedStandaloneLayoutItemId();
  const hoveredItemId = getHoveredStandaloneLayoutItemId();
  const draggedItemId = getDraggedStandaloneLayoutItemId();
  const dropPreview = getStandaloneLayoutDropPreview();

  if (selectedItemId === layoutItem.id) {
    classNames.push('is-selected');
  }

  if (hoveredItemId === layoutItem.id) {
    classNames.push('is-hovered');
  }

  if (draggedItemId === layoutItem.id) {
    classNames.push('is-dragging-layout-item');
  }

  if (dropPreview?.itemId === layoutItem.id) {
    classNames.push(
      dropPreview.position === 'before' ? 'is-drop-before' : 'is-drop-after'
    );
  }

  if (layoutItem.type === (window.LAYOUT_ITEM_TYPES?.spacer || 'spacer')) {
    classNames.push('layout-spacer-shell');
  }

  return classNames.join(' ');
}

function getStandaloneLayoutInteractionAttributes(layoutItem) {
  if (!layoutItem || !getStandaloneLayoutEditModeEnabled()) {
    return '';
  }

  return 'draggable="true"';
}

function renderStandaloneLayoutEditOverlay(layoutItem, labelKey) {
  if (!layoutItem || !getStandaloneLayoutEditModeEnabled()) {
    return '';
  }

  const isSelected = getSelectedStandaloneLayoutItemId() === layoutItem.id;
  const isHovered = getHoveredStandaloneLayoutItemId() === layoutItem.id;

  return `
    <button
      class="layout-edit-overlay ${isSelected ? 'is-selected' : ''} ${isHovered ? 'is-hovered' : ''}"
      type="button"
      data-layout-overlay-action="select"
      data-layout-item-id="${layoutItem.id}">
      <span class="layout-edit-overlay__label">${t(labelKey)}</span>
    </button>
  `;
}

function renderStandaloneLayoutItemActions(layoutItem) {
  if (!layoutItem || !getStandaloneLayoutEditModeEnabled()) {
    return '';
  }

  if (layoutItem.type !== (window.LAYOUT_ITEM_TYPES?.spacer || 'spacer')) {
    return '';
  }

  return `
    <div class="layout-item-mini-actions">
      <button
        class="layout-item-mini-action"
        type="button"
        title="${t('layout.removeSpacer')}"
        aria-label="${t('layout.removeSpacer')}"
        data-layout-spacer-action="remove"
        data-layout-item-id="${layoutItem.id}">
        &times;
      </button>
    </div>
  `;
}

function renderStandaloneLayoutInsertControl() {
  if (!getStandaloneLayoutEditModeEnabled()) {
    return '';
  }

  return `
    <button
      class="layout-zone-insert layout-zone-insert--standalone"
      type="button"
      title="${t('layout.addSpacer')}"
      aria-label="${t('layout.addSpacer')}"
      data-layout-insert-zone="${window.LAYOUT_ZONES?.standalone || 'standalone'}">
      <span class="layout-zone-insert__plus">+</span>
      <span class="layout-zone-insert__label">${t('layout.addSpacer')}</span>
    </button>
  `;
}

function createDefaultButton() {
  return normalizeChannelButton({
    id: Date.now() + Math.floor(Math.random() * 1000),
    text: '',
    icon: 'square',
    actionEnabled: false,
    actionType: getChannelButtonActionTypes().none,
    actionMode: window.CHANNEL_BUTTON_INTERACTION_MODES?.trigger || 'trigger',
    actionValue: window.DEFAULT_CHANNEL_BUTTON_ACTION_VALUE ?? 50,
    indicatorEnabled: true,
    indicatorMode:
      window.CHANNEL_BUTTON_INTERACTION_MODES?.trigger || 'trigger',
    indicatorModeLinkedToAction: false,
    indicatorBehavior: getChannelButtonIndicatorBehaviors().actionState,
    indicatorThreshold: getDefaultChannelButtonIndicatorThreshold(),
    indicatorType: getChannelButtonIndicatorTypes().press,
    contentDisplay: getChannelButtonContentModes().iconTitle,
    metaDisplay: getChannelButtonMetaModes().actionIndicator,
    linkedChannelId: null,
    note: 70,
    key: null,
    active: false
  });
}

function addChannelButton(channelId) {
  const channel = findChannel(channelId);

  if (!channel) {
    return null;
  }

  if (channel.buttons.length >= MAX_CHANNEL_BUTTONS) {
    showToast('warn', t('buttons.channelLimit'));
    return null;
  }

  const button =
    window.channelActions?.addChannelButton(channelId, createDefaultButton(), {
      source: 'ui'
    }) || null;

  if (button) {
    window.channelActions?.markChannelConfigured(channelId, { source: 'ui' });
  }

  return button;
}

function fillButtonModal(button) {
  document.getElementById('buttonText').value = button.text;
  document.getElementById('buttonIcon').value = button.icon;
  document.getElementById('buttonNote').value = button.note;
  document.getElementById('buttonKey').value = button.key || '';
}

function openButtonEditor(config, button) {
  openModal?.('button', { config, button }, { source: 'buttons-ui' });
}

function configureButton(channelId, buttonId) {
  const channel = findChannel(channelId);
  const button = channel?.buttons.find((item) => item.id === buttonId);

  if (!button) {
    return;
  }

  window.channelActions?.markChannelConfigured(channelId, { source: 'ui' });
  window.openChannelButtonEditor?.(channelId, buttonId);
}

function addAndConfigureChannelButton(channelId) {
  const button = addChannelButton(channelId);

  if (!button) {
    return null;
  }

  window.openChannelButtonEditor?.(channelId, button.id);
  return button;
}

async function toggleButton(channelId, buttonId) {
  const button = await window.channelActions?.executeChannelButton?.(
    channelId,
    buttonId,
    { source: 'ui' }
  );

  if (!button) {
    return null;
  }

  logTest('button_trigger', {
    channelId,
    buttonId,
    actionType: button.actionType
  });
  return button;
}

async function remapButton() {
  showToast('warn', t('buttons.buttonLearnMissing'));
}

function addStandaloneButton() {
  if (getRenderableStandaloneButtonsState().length >= MAX_STANDALONE_BUTTONS) {
    showToast('warn', t('buttons.standaloneLimit'));
    return;
  }

  addStandaloneButtonState?.(createDefaultButton(), { source: 'ui' });
  window.profileActions?.saveRendererProfileToLocal?.();
}

function renderStandaloneButtons() {
  if (!isButtonsUiVisible()) {
    pendingStandaloneButtonsRenderWhileHidden = true;
    return;
  }

  pendingStandaloneButtonsRenderWhileHidden = false;
  const container = document.getElementById('standaloneButtons');
  const standaloneButtonsList = getRenderableStandaloneButtonsState();
  const layoutItems = getStandaloneLayoutItems();
  const buttonsById = new Map(
    standaloneButtonsList.map((button) => [button.id, button])
  );
  const layoutEditModeEnabled = getStandaloneLayoutEditModeEnabled();

  if (!container) {
    return;
  }

  const buttonsMarkup = layoutItems
    .map((layoutItem) => {
      if (layoutItem.type === (window.LAYOUT_ITEM_TYPES?.spacer || 'spacer')) {
        return `
          <div
            class="${getStandaloneLayoutItemClassName(layoutItem)}"
            data-layout-item-id="${layoutItem.id}"
            data-layout-item-type="${layoutItem.type}"
            data-layout-zone="${layoutItem.zone || window.LAYOUT_ZONES?.standalone || 'standalone'}"
            ${getStandaloneLayoutInteractionAttributes(layoutItem)}>
            <div class="layout-spacer layout-spacer--standalone" data-layout-spacer-size="${layoutItem.size || 1}"></div>
            ${renderStandaloneLayoutEditOverlay(layoutItem, 'layout.itemTypes.spacer')}
            ${renderStandaloneLayoutItemActions(layoutItem)}
          </div>
        `;
      }

      const button = buttonsById.get(layoutItem.entityId);

      if (!button) {
        return '';
      }

      return `
        <div
          class="${getStandaloneLayoutItemClassName(layoutItem)}"
          data-layout-item-id="${layoutItem.id}"
          data-layout-item-type="${layoutItem.type}"
          data-layout-zone="${layoutItem.zone || window.LAYOUT_ZONES?.standalone || 'standalone'}"
          ${getStandaloneLayoutInteractionAttributes(layoutItem)}>
          <div class="${getStandaloneButtonClassName(button)}"
               data-button-id="${button.id}"
               data-standalone-button-action="toggle">
            ${renderStandaloneButtonBodyMarkup(button)}
          </div>
          ${renderStandaloneLayoutEditOverlay(layoutItem, 'layout.itemTypes.standaloneButton')}
          ${renderStandaloneLayoutItemActions(layoutItem)}
        </div>
      `;
    })
    .join('');

  const addMarkup =
    standaloneButtonsList.length < MAX_STANDALONE_BUTTONS
      ? `
      <div class="standalone-add-strip ${layoutEditModeEnabled ? 'is-disabled' : ''}" data-standalone-action="add">
        <div class="add-channel-plus">+</div>
      </div>
    `
      : '';

  container.innerHTML = `${buttonsMarkup}${renderStandaloneLayoutInsertControl()}${addMarkup}`;
  initStandaloneButtonsContainerEvents();
  scheduleContentMetricsUpdate();
}

function initStandaloneButtonsContainerEvents() {
  const container = document.getElementById('standaloneButtons');
  if (!container || container.dataset.standaloneEventsBound === 'true') {
    return;
  }
  container.dataset.standaloneEventsBound = 'true';

  container.addEventListener('click', (event) => {
    const overlay = event.target.closest('[data-layout-overlay-action="select"]');
    if (overlay) {
      const id = overlay.dataset.layoutItemId;
      if (id) selectLayoutSurfaceItem(id);
      return;
    }

    const removeSpacerBtn = event.target.closest('[data-layout-spacer-action="remove"]');
    if (removeSpacerBtn) {
      const id = removeSpacerBtn.dataset.layoutItemId;
      if (id) removeLayoutSpacer(id);
      return;
    }

    const insertSpacerBtn = event.target.closest('[data-layout-insert-zone]');
    if (insertSpacerBtn) {
      const zone = insertSpacerBtn.dataset.layoutInsertZone;
      if (zone) insertLayoutSpacerIntoZone(zone);
      return;
    }

    const btn = event.target.closest('[data-standalone-button-action="toggle"]');
    if (btn) {
      const btnId = Number(btn.dataset.buttonId);
      if (Number.isFinite(btnId)) toggleStandaloneButton(btnId);
      return;
    }

    const addStrip = event.target.closest('[data-standalone-action="add"]');
    if (addStrip) {
      if (!getStandaloneLayoutEditModeEnabled()) {
        addStandaloneButton();
      }
    }
  });

  container.addEventListener('dblclick', (event) => {
    const btn = event.target.closest('[data-standalone-button-action="toggle"]');
    if (btn) {
      const btnId = Number(btn.dataset.buttonId);
      if (Number.isFinite(btnId)) configureStandaloneButton(btnId);
    }
  });

  container.addEventListener('mouseover', (event) => {
    const overlay = event.target.closest('[data-layout-overlay-action="select"]');
    if (overlay) {
      const id = overlay.dataset.layoutItemId;
      if (id) hoverLayoutSurfaceItem(id);
    }
  });

  container.addEventListener('mouseout', (event) => {
    const overlay = event.target.closest('[data-layout-overlay-action="select"]');
    if (overlay) {
      clearLayoutSurfaceHover();
    }
  });

  container.addEventListener('dragstart', (event) => {
    const item = event.target.closest('[data-layout-item-id]');
    if (item && item.getAttribute('draggable') === 'true') {
      const id = item.dataset.layoutItemId;
      if (id && typeof window.startLayoutSurfaceDrag === 'function') {
        window.startLayoutSurfaceDrag(event, id);
      }
    }
  });

  container.addEventListener('dragend', (event) => {
    if (typeof window.endLayoutSurfaceDrag === 'function') {
      window.endLayoutSurfaceDrag(event);
    }
  });

  container.addEventListener('dragover', (event) => {
    const item = event.target.closest('[data-layout-item-id]');
    if (item) {
      const id = item.dataset.layoutItemId;
      const zone = item.dataset.layoutZone || window.LAYOUT_ZONES?.standalone || 'standalone';
      if (id && typeof window.previewLayoutSurfaceDrop === 'function') {
        window.previewLayoutSurfaceDrop(event, zone, id);
      }
    }
  });

  container.addEventListener('drop', (event) => {
    const item = event.target.closest('[data-layout-item-id]');
    if (item) {
      const id = item.dataset.layoutItemId;
      const zone = item.dataset.layoutZone || window.LAYOUT_ZONES?.standalone || 'standalone';
      if (id && typeof window.dropLayoutSurfaceItem === 'function') {
        window.dropLayoutSurfaceItem(event, zone, id);
      }
    }
  });
}

function toggleStandaloneButton(buttonId) {
  const button = window.standaloneButtonActions?.executeStandaloneButton?.(
    buttonId,
    { source: 'ui' }
  );

  if (!button) {
    return null;
  }

  Promise.resolve(button).then((resolvedButton) => {
    if (!resolvedButton) {
      return;
    }

    logTest('standalone_button_toggle', {
      buttonId,
      actionType: resolvedButton.actionType
    });
  });

  return button;
}

window.addChannelButton = addChannelButton;
window.addAndConfigureChannelButton = addAndConfigureChannelButton;

function configureStandaloneButton(buttonId) {
  const button = findStandaloneButton(buttonId);

  if (!button) {
    return;
  }

  window.openStandaloneButtonEditor?.(buttonId);
}

async function remapStandaloneButton(buttonId) {
  if (!Number.isFinite(Number(buttonId))) {
    return null;
  }

  return (
    window.midiActions?.learnStandaloneButtonMapping?.(Number(buttonId), {
      source: 'buttons-ui'
    }) || null
  );
}

function closeButtonModal() {
  closeModal?.('button', { source: 'buttons-ui' });
}

function readButtonFormState() {
  return {
    text:
      document.getElementById('buttonText').value.trim() ||
      t('buttons.defaultLabel'),
    icon: document.getElementById('buttonIcon').value.trim() || 'BTN',
    note: Number.parseInt(document.getElementById('buttonNote').value, 10) || 0,
    key: document.getElementById('buttonKey').value || null
  };
}

function applyButtonConfig(button, config) {
  button.text = config.text;
  button.icon = config.icon;
  button.note = config.note;
  button.key = config.key;
}

function saveButtonConfig() {
  if (!buttonModalSessionState.currentConfig) {
    return;
  }

  const nextConfig = readButtonFormState();

  if (buttonModalSessionState.currentConfig.standalone) {
    updateStandaloneButtonState?.(
      buttonModalSessionState.currentConfig.buttonId,
      (standaloneButton) => {
        applyButtonConfig(standaloneButton, nextConfig);
        return standaloneButton;
      },
      {
        type: 'standalone-buttons/configure',
        source: 'ui'
      }
    );
  } else {
    window.channelActions?.updateChannelButton(
      buttonModalSessionState.currentConfig.channelId,
      buttonModalSessionState.currentConfig.buttonId,
      (channelButton) => {
        applyButtonConfig(channelButton, nextConfig);
        return channelButton;
      },
      {
        type: 'channels/button-configure',
        source: 'ui'
      }
    );
  }

  window.profileActions?.saveRendererProfileToLocal?.();
  closeButtonModal();
}

function initButtonModal() {
  // Park marker: keep the legacy modal implementation around for future
  // standalone-button work, but do not initialize or expose it right now.
  return;
}

function captureKey(event) {
  event.preventDefault();
  document.getElementById('buttonKey').value = event.key.toUpperCase();
}

function sendButtonAction(button) {
  logTest('sendButtonAction', {
    note: button.note,
    active: button.active,
    text: button.text
  });
}

function initStandaloneButtonsStateSync() {
  if (
    standaloneButtonsUiStateSyncInitialized ||
    typeof subscribeAppState !== 'function'
  ) {
    return;
  }

  initStandaloneButtonsVisibilitySync();

  subscribeAppState((nextState, previousState) => {
    if (
      nextState.standaloneButtons === previousState.standaloneButtons &&
      nextState.layout === previousState.layout &&
      (window.isLayoutEditorParked?.() ||
        nextState.layoutEditor === previousState.layoutEditor)
    ) {
      return;
    }

    renderStandaloneButtons();
  });

  standaloneButtonsUiStateSyncInitialized = true;
}

window.getChannelButtonClassName = getChannelButtonClassName;
window.renderChannelButtonBodyMarkup = renderChannelButtonBodyMarkup;
window.renderChannelButtonIconMarkup = renderChannelButtonIconMarkup;
window.renderChannelButtonIconSvg = renderChannelButtonIconSvg;
window.getChannelButtonPresentation = buildChannelButtonPresentation;
window.getStandaloneButtonClassName = getStandaloneButtonClassName;
window.renderStandaloneButtonBodyMarkup = renderStandaloneButtonBodyMarkup;
window.toggleButton = toggleButton;
window.addStandaloneButton = addStandaloneButton;
window.toggleStandaloneButton = toggleStandaloneButton;
window.isMediaControllerStandaloneButton = isMediaControllerStandaloneButton;

  const CONTROLLER_ROLE = 'media-controller';
  const BUTTON_DEFINITIONS = Object.freeze([
    {
      slot: 'shuffle',
      label: { ru: 'Перемешивание', en: 'Shuffle' },
      icon: 'shuffle',
      actionType: getChannelButtonActionTypes().mediaShuffle,
      actionMode: 'toggle',
      indicatorMode: 'toggle'
    },
    {
      slot: 'previous',
      label: { ru: 'Предыдущий трек', en: 'Previous track' },
      icon: 'skip-previous',
      actionType: getChannelButtonActionTypes().mediaPreviousTrack,
      actionMode: 'trigger',
      indicatorMode: 'trigger'
    },
    {
      slot: 'rewind',
      label: { ru: 'Перемотка назад', en: 'Rewind' },
      icon: 'rewind',
      actionType: getChannelButtonActionTypes().mediaRewind,
      actionMode: 'trigger',
      indicatorMode: 'trigger'
    },
    {
      slot: 'play-pause',
      label: { ru: 'Плей / Пауза', en: 'Play / pause' },
      icon: 'pause',
      actionType: getChannelButtonActionTypes().mediaPlayPause,
      actionMode: 'trigger',
      indicatorMode: 'trigger',
      primary: true
    },
    {
      slot: 'stop',
      label: { ru: 'Стоп', en: 'Stop' },
      icon: 'stop',
      actionType: getChannelButtonActionTypes().sendKey,
      actionMode: 'trigger',
      indicatorMode: 'trigger',
      key: 'MediaStop'
    },
    {
      slot: 'fast-forward',
      label: { ru: 'Перемотка вперед', en: 'Fast forward' },
      icon: 'fast-forward',
      actionType: getChannelButtonActionTypes().mediaFastForward,
      actionMode: 'trigger',
      indicatorMode: 'trigger'
    },
    {
      slot: 'next',
      label: { ru: 'Следующий трек', en: 'Next track' },
      icon: 'skip-next',
      actionType: getChannelButtonActionTypes().mediaNextTrack,
      actionMode: 'trigger',
      indicatorMode: 'trigger'
    },
    {
      slot: 'repeat',
      label: { ru: 'Повтор', en: 'Repeat' },
      icon: 'repeat',
      actionType: getChannelButtonActionTypes().mediaRepeat,
      actionMode: 'toggle',
      indicatorMode: 'toggle'
    }
  ]);
  const MEDIA_CONTROLLER_RENDER_SLOTS = Object.freeze([
    'shuffle',
    'rewind',
    'previous',
    'play-pause',
    'next',
    'fast-forward',
    'repeat'
  ]);
  const MEDIA_SESSION_REFRESH_MIN_MS = 260;
  const MEDIA_SESSION_SYNC_DELAY_MS = 180;
  const MEDIA_SESSION_LIST_REFRESH_MIN_MS = 6000;
  const MEDIA_ACTION_COOLDOWN_MS = 170;
  const MEDIA_CONTROLLER_SELECTION_DURATION_MS = 1600;
  const MEDIA_CONTROLLER_EDITOR_MODAL_ID = 'media-controller-editor';
  const PLAYBACK_ACTIVE_STATUSES = new Set(['playing']);
  const REPEAT_MODES = Object.freeze({
    off: 'None',
    list: 'List',
    track: 'Track'
  });

  let mediaControllerUiInitialized = false;
  let mediaControllerUiSyncInitialized = false;
  let mediaControllerRuntimeSyncInitialized = false;
  let mediaControllerVisibilitySyncInitialized = false;
  let pendingMediaControllerRenderWhileHidden = false;
  let ensuringButtons = false;
  const mediaSessionState = {
    snapshot: {
      success: true,
      hasSession: false,
      targetAppId: '',
      playbackStatus: 'Closed',
      shuffleActive: false,
      repeatMode: REPEAT_MODES.off
    },
    availableSessions: [],
    refreshPromise: null,
    sessionsPromise: null,
    scheduledRefreshTimerId: null,
    lastUpdatedAt: 0,
    sessionsLastUpdatedAt: 0
  };
  const mediaControllerEditorState = {
    selectedButtonId: null,
    selectionTimerId: null
  };
  const mediaControllerSelectionState = {
    buttonId: null,
    expiresAt: 0,
    timerId: null
  };

  function flushPendingMediaControllerRender() {
    if (!pendingMediaControllerRenderWhileHidden || !isButtonsUiVisible()) {
      return;
    }

    pendingMediaControllerRenderWhileHidden = false;
    renderMediaController();

    if (window.getActiveModalId?.() === MEDIA_CONTROLLER_EDITOR_MODAL_ID) {
      renderMediaControllerEditor({
        buttonId: mediaControllerEditorState.selectedButtonId
      });
    }
  }

  function initMediaControllerVisibilitySync() {
    if (mediaControllerVisibilitySyncInitialized) {
      return;
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        flushPendingMediaControllerRender();
      }
    });

    mediaControllerVisibilitySyncInitialized = true;
  }

  function getCurrentControllerLanguage() {
    return typeof getCurrentLanguage === 'function'
      ? getCurrentLanguage()
      : 'ru';
  }

  function getControllerLabel(definition) {
    const slot = String(definition?.slot || '').trim();

    if (slot === 'play-pause') {
      return getCurrentControllerLanguage() === 'en'
        ? 'Play / pause'
        : 'Плей / пауза';
    }

    return (
      definition?.label?.[getCurrentControllerLanguage()] ||
      definition?.label?.ru ||
      definition?.slot ||
      'Button'
    );
  }

  function getMediaControllerTargetAppId() {
    return String(window.getMediaControllerTargetAppIdState?.() || '').trim();
  }

  function translateControllerText(key, fallback) {
    const translated = typeof t === 'function' ? t(key) : key;
    return translated === key ? fallback : translated;
  }

  function getRenderableControllerDefinitions() {
    const slotOrder = new Map(
      MEDIA_CONTROLLER_RENDER_SLOTS.map((slot, index) => [slot, index])
    );

    return BUTTON_DEFINITIONS.filter((definition) =>
      slotOrder.has(String(definition?.slot || '').trim())
    ).sort((left, right) => {
      return (
        slotOrder.get(String(left?.slot || '').trim()) -
        slotOrder.get(String(right?.slot || '').trim())
      );
    });
  }

  function getDefaultControllerOrder(slot = '') {
    const normalizedSlot = String(slot || '').trim();
    const fallbackIndex = MEDIA_CONTROLLER_RENDER_SLOTS.indexOf(normalizedSlot);
    return fallbackIndex >= 0
      ? fallbackIndex
      : MEDIA_CONTROLLER_RENDER_SLOTS.length + 1;
  }

  function getApi() {
    return typeof getBridgeApi === 'function'
      ? getBridgeApi()
      : (window.getApi?.() ?? window.getNativeApi?.() ?? null);
  }

  function getAcquireMediaActionLock() {
    if (typeof window.acquireMediaActionLock === 'function') {
      return window.acquireMediaActionLock;
    }

    window.acquireMediaActionLock = (actionKey = '', meta = {}) => {
      const phase = meta?.phase === 'release' ? 'release' : 'press';

      if (phase === 'release') {
        return true;
      }

      if (!window.__faderDeckMediaActionLockState) {
        window.__faderDeckMediaActionLockState = {
          lockedUntil: 0,
          actionKey: ''
        };
      }

      const state = window.__faderDeckMediaActionLockState;
      const now = Date.now();

      if (now < (Number(state.lockedUntil) || 0)) {
        return false;
      }

      state.lockedUntil = now + MEDIA_ACTION_COOLDOWN_MS;
      state.actionKey = String(actionKey || '').trim();
      return true;
    };

    return window.acquireMediaActionLock;
  }

  function normalizeRepeatMode(mode = '') {
    const normalized = String(mode || '')
      .trim()
      .toLowerCase();

    if (normalized === 'track') {
      return REPEAT_MODES.track;
    }

    if (
      normalized === 'list' ||
      normalized === 'playlist' ||
      normalized === 'on'
    ) {
      return REPEAT_MODES.list;
    }

    return REPEAT_MODES.off;
  }

  function normalizeMediaSessionSnapshot(snapshot = {}) {
    return {
      success: snapshot?.success !== false,
      hasSession: Boolean(snapshot?.hasSession),
      targetAppId: String(snapshot?.targetAppId || '').trim(),
      playbackStatus: String(snapshot?.playbackStatus || 'Closed'),
      shuffleActive: Boolean(snapshot?.shuffleActive),
      repeatMode: normalizeRepeatMode(snapshot?.repeatMode)
    };
  }

  function getMediaSessionSnapshot() {
    return normalizeMediaSessionSnapshot(mediaSessionState.snapshot);
  }

  function canRefreshMediaSessionState(options = {}) {
    if (options?.allowHidden === true) {
      return true;
    }

    return document.visibilityState === 'visible';
  }

  function areMediaSessionSnapshotsEqual(
    nextSnapshot = {},
    previousSnapshot = {}
  ) {
    return (
      Boolean(nextSnapshot.success) === Boolean(previousSnapshot.success) &&
      Boolean(nextSnapshot.hasSession) ===
        Boolean(previousSnapshot.hasSession) &&
      String(nextSnapshot.targetAppId || '') ===
        String(previousSnapshot.targetAppId || '') &&
      String(nextSnapshot.playbackStatus || '') ===
        String(previousSnapshot.playbackStatus || '') &&
      Boolean(nextSnapshot.shuffleActive) ===
        Boolean(previousSnapshot.shuffleActive) &&
      String(nextSnapshot.repeatMode || '') ===
        String(previousSnapshot.repeatMode || '')
    );
  }

  function isMediaSessionPlaying(snapshot = getMediaSessionSnapshot()) {
    return PLAYBACK_ACTIVE_STATUSES.has(
      String(snapshot?.playbackStatus || '')
        .trim()
        .toLowerCase()
    );
  }

  function setMediaSessionSnapshot(snapshot = {}, options = {}) {
    const nextSnapshot = normalizeMediaSessionSnapshot(snapshot);
    const previousSnapshot = getMediaSessionSnapshot();
    const changed = !areMediaSessionSnapshotsEqual(
      nextSnapshot,
      previousSnapshot
    );

    mediaSessionState.snapshot = nextSnapshot;
    mediaSessionState.lastUpdatedAt = Date.now();

    if (changed && options.render !== false) {
      renderMediaController();
    }

    return nextSnapshot;
  }

  function getNextRepeatMode(snapshot = getMediaSessionSnapshot()) {
    const currentMode = normalizeRepeatMode(snapshot?.repeatMode);

    if (currentMode === REPEAT_MODES.off) {
      return 'list';
    }

    if (currentMode === REPEAT_MODES.list) {
      return 'track';
    }

    return 'off';
  }

  async function refreshMediaSessionState(options = {}) {
    const api = getApi();
    const force = Boolean(options?.force);
    const now = Date.now();
    const targetAppId = getMediaControllerTargetAppId();

    if (!api?.get_media_session_state) {
      return getMediaSessionSnapshot();
    }

    if (mediaSessionState.refreshPromise) {
      return mediaSessionState.refreshPromise;
    }

    if (!canRefreshMediaSessionState(options)) {
      return Promise.resolve(getMediaSessionSnapshot());
    }

    if (
      !force &&
      mediaSessionState.lastUpdatedAt &&
      now - mediaSessionState.lastUpdatedAt < MEDIA_SESSION_REFRESH_MIN_MS
    ) {
      return Promise.resolve(getMediaSessionSnapshot());
    }

    mediaSessionState.refreshPromise = api
      .get_media_session_state(targetAppId)
      .then((response) => setMediaSessionSnapshot(response, options))
      .catch((error) => {
        console.error('refreshMediaSessionState error', error);
        return getMediaSessionSnapshot();
      })
      .finally(() => {
        mediaSessionState.refreshPromise = null;
      });

    return mediaSessionState.refreshPromise;
  }

  function getAvailableMediaSessions() {
    return Array.isArray(mediaSessionState.availableSessions)
      ? mediaSessionState.availableSessions.slice()
      : [];
  }

  function setAvailableMediaSessions(sessions = []) {
    mediaSessionState.availableSessions = Array.isArray(sessions)
      ? sessions
          .map((session) => ({
            appId: String(session?.appId || '').trim(),
            label: String(session?.label || session?.appId || '').trim(),
            playbackStatus: String(session?.playbackStatus || 'Closed'),
            isCurrent: Boolean(session?.isCurrent)
          }))
          .filter((session) => session.appId)
      : [];
    mediaSessionState.sessionsLastUpdatedAt = Date.now();
    renderMediaController();
    return getAvailableMediaSessions();
  }

  async function refreshAvailableMediaSessions(options = {}) {
    const api = getApi();
    const force = Boolean(options?.force);
    const now = Date.now();

    if (!api?.list_media_sessions) {
      return getAvailableMediaSessions();
    }

    if (mediaSessionState.sessionsPromise) {
      return mediaSessionState.sessionsPromise;
    }

    if (
      !force &&
      mediaSessionState.sessionsLastUpdatedAt &&
      now - mediaSessionState.sessionsLastUpdatedAt <
        MEDIA_SESSION_LIST_REFRESH_MIN_MS
    ) {
      return Promise.resolve(getAvailableMediaSessions());
    }

    mediaSessionState.sessionsPromise = api
      .list_media_sessions()
      .then((response) => setAvailableMediaSessions(response?.sessions || []))
      .catch((error) => {
        console.error('refreshAvailableMediaSessions error', error);
        return getAvailableMediaSessions();
      })
      .finally(() => {
        mediaSessionState.sessionsPromise = null;
      });

    return mediaSessionState.sessionsPromise;
  }

  function scheduleMediaSessionRefresh(meta = {}) {
    if (mediaSessionState.scheduledRefreshTimerId) {
      window.clearTimeout(mediaSessionState.scheduledRefreshTimerId);
      mediaSessionState.scheduledRefreshTimerId = null;
    }

    mediaSessionState.scheduledRefreshTimerId = window.setTimeout(() => {
      mediaSessionState.scheduledRefreshTimerId = null;
      refreshMediaSessionState({ force: true, allowHidden: true }).finally(
        () => {
          window.requestStandaloneButtonRuntimeRefresh?.({
            reason: 'media-controller/session-refresh',
            force: true,
            source: 'media-controller',
            ...meta
          });
        }
      );
    }, MEDIA_SESSION_SYNC_DELAY_MS);
  }

  function getResolvedMediaControllerIcon(
    slot = '',
    snapshot = getMediaSessionSnapshot()
  ) {
    if (String(slot || '').trim() === 'play-pause') {
      return isMediaSessionPlaying(snapshot) ? 'pause' : 'play';
    }

    return String(findMediaControllerDefinitionBySlot(slot)?.icon || 'square');
  }

  function getIndicatorTypes() {
    return (
      window.CHANNEL_BUTTON_INDICATOR_TYPES || {
        toggle: 'toggle',
        meter: 'meter',
        press: 'press'
      }
    );
  }

  function getContentModes() {
    return (
      window.CHANNEL_BUTTON_CONTENT_MODES || {
        iconTitle: 'icon-title',
        iconOnly: 'icon-only',
        titleOnly: 'title-only'
      }
    );
  }

  function getMediaControllerButtonsState() {
    return (getStandaloneButtonsState?.() || []).filter((button) =>
      isMediaControllerStandaloneButton(button)
    );
  }

  function getOrderedMediaControllerButtonsState() {
    return getMediaControllerButtonsState()
      .slice()
      .sort((left, right) => {
        const leftOrder = Number.isFinite(Number(left?.controllerOrder))
          ? Number(left.controllerOrder)
          : getDefaultControllerOrder(left?.controllerSlot);
        const rightOrder = Number.isFinite(Number(right?.controllerOrder))
          ? Number(right.controllerOrder)
          : getDefaultControllerOrder(right?.controllerSlot);

        if (leftOrder !== rightOrder) {
          return leftOrder - rightOrder;
        }

        return Number(left?.id) - Number(right?.id);
      });
  }

  function getRenderableControllerEntries() {
    return getOrderedMediaControllerButtonsState()
      .filter((button) => button?.controllerHidden !== true)
      .map((button) => ({
        button,
        definition: findMediaControllerDefinitionBySlot(button?.controllerSlot)
      }))
      .filter((entry) => entry.definition);
  }

  function findMediaControllerDefinitionBySlot(slot = '') {
    return (
      getRenderableControllerDefinitions().find(
        (definition) => String(definition?.slot || '') === String(slot || '')
      ) || null
    );
  }

  function findMediaControllerButtonBySlot(slot = '') {
    return (
      getMediaControllerButtonsState().find(
        (button) => String(button?.controllerSlot || '') === String(slot || '')
      ) || null
    );
  }

  function getMediaControllerButtonRuntimeState(
    button = {},
    previousState = {},
    snapshot = getMediaSessionSnapshot()
  ) {
    if (!isMediaControllerStandaloneButton(button)) {
      return null;
    }

    const interactionModes = window.CHANNEL_BUTTON_INTERACTION_MODES || {
      push: 'push',
      toggle: 'toggle',
      trigger: 'trigger'
    };
    const indicatorEnabled = button?.indicatorEnabled !== false;
    const slot = String(button?.controllerSlot || '').trim();
    const pressed = Boolean(previousState?.pressed);
    const flashActive = Boolean(previousState?.flashActive);
    let latched = false;
    let actionActive = false;
    let indicatorMode = String(
      button?.indicatorMode ||
        previousState?.indicatorMode ||
        interactionModes.trigger
    ).trim();

    if (!Object.values(interactionModes).includes(indicatorMode)) {
      indicatorMode = interactionModes.trigger;
    }

    if (slot === 'shuffle') {
      latched = Boolean(snapshot?.shuffleActive);
      actionActive = latched;
      indicatorMode = interactionModes.toggle;
    } else if (slot === 'repeat') {
      latched = normalizeRepeatMode(snapshot?.repeatMode) !== REPEAT_MODES.off;
      actionActive = latched;
      indicatorMode = interactionModes.toggle;
    } else if (slot === 'play-pause') {
      latched = isMediaSessionPlaying(snapshot);
      actionActive = latched;
      indicatorMode = interactionModes.toggle;
    }

    const visualActive = indicatorEnabled
      ? indicatorMode === interactionModes.toggle
        ? latched
        : pressed
      : false;

    return {
      actionActive,
      visualActive,
      indicatorActive: visualActive,
      meterLevel: 0,
      latched,
      flashActive,
      pressed,
      hasTargets: true,
      indicatorEnabled,
      indicatorMode,
      indicatorBehavior:
        button?.indicatorBehavior ||
        getChannelButtonIndicatorBehaviors().actionState,
      buttonIndicatorType: button?.indicatorType
    };
  }

  function createMediaControllerButton(definition) {
    const slot = String(definition?.slot || '').trim();
    return normalizeChannelButton({
      id:
        Date.now() +
        Math.floor(Math.random() * 100000) +
        Math.floor(Math.random() * 1000),
      text: '',
      icon: slot === 'play-pause' ? 'play' : definition.icon,
      actionEnabled: true,
      actionType: definition.actionType,
      actionMode: definition.actionMode,
      actionValue: window.DEFAULT_CHANNEL_BUTTON_ACTION_VALUE ?? 50,
      indicatorEnabled: true,
      indicatorMode:
        slot === 'play-pause' ? 'toggle' : definition.indicatorMode,
      indicatorModeLinkedToAction: true,
      indicatorBehavior: getChannelButtonIndicatorBehaviors().actionState,
      indicatorThreshold: getDefaultChannelButtonIndicatorThreshold(),
      indicatorType: getIndicatorTypes().press,
      contentDisplay: getContentModes().iconOnly,
      metaDisplay: getChannelButtonMetaModes().indicatorOnly,
      linkedChannelId: null,
      note: 70,
      key: definition.key || null,
      active: false,
      uiRole: CONTROLLER_ROLE,
      controllerSlot: definition.slot,
      controllerOrder: getDefaultControllerOrder(definition.slot),
      controllerHidden: false,
      midiMapping: null
    });
  }

  function ensureMediaControllerButtons(options = {}) {
    if (ensuringButtons) {
      return false;
    }

    ensuringButtons = true;
    let changed = false;

    try {
      getRenderableControllerDefinitions().forEach((definition) => {
        const existingButton = findMediaControllerButtonBySlot(definition.slot);
        const slot = String(definition?.slot || '').trim();
        const desiredIcon = slot === 'play-pause' ? 'play' : definition.icon;
        const desiredIndicatorMode =
          slot === 'play-pause' ? 'toggle' : definition.indicatorMode;

        if (existingButton) {
          const patch = {};

          if (existingButton.uiRole !== CONTROLLER_ROLE) {
            patch.uiRole = CONTROLLER_ROLE;
          }

          if (existingButton.controllerSlot !== definition.slot) {
            patch.controllerSlot = definition.slot;
          }

          if (existingButton.icon !== desiredIcon) {
            patch.icon = desiredIcon;
          }

          if (existingButton.actionType !== definition.actionType) {
            patch.actionType = definition.actionType;
          }

          if (existingButton.actionMode !== definition.actionMode) {
            patch.actionMode = definition.actionMode;
          }

          if (existingButton.indicatorMode !== desiredIndicatorMode) {
            patch.indicatorMode = desiredIndicatorMode;
          }

          if ((existingButton.key || null) !== (definition.key || null)) {
            patch.key = definition.key || null;
          }

          if (existingButton.contentDisplay !== getContentModes().iconOnly) {
            patch.contentDisplay = getContentModes().iconOnly;
          }

          if (!Number.isFinite(Number(existingButton.controllerOrder))) {
            patch.controllerOrder = getDefaultControllerOrder(definition.slot);
          }

          if (typeof existingButton.controllerHidden !== 'boolean') {
            patch.controllerHidden = false;
          }

          if (Object.keys(patch).length) {
            window.standaloneButtonActions?.updateStandaloneButton?.(
              existingButton.id,
              patch,
              {
                type: 'media-controller/repair',
                source: 'media-controller'
              }
            );
            changed = true;
          }

          return;
        }

        addStandaloneButtonState?.(createMediaControllerButton(definition), {
          type: 'media-controller/add',
          source: 'media-controller'
        });
        changed = true;
      });

      const allowedSlots = new Set(MEDIA_CONTROLLER_RENDER_SLOTS);
      getMediaControllerButtonsState().forEach((button) => {
        const slot = String(button?.controllerSlot || '').trim();

        if (!allowedSlots.has(slot)) {
          window.removeStandaloneButtonState?.(button.id, {
            type: 'media-controller/remove-legacy',
            source: 'media-controller'
          });
          changed = true;
        }
      });
    } finally {
      ensuringButtons = false;
    }

    if (changed && options.persist !== false) {
      window.profileActions?.saveRendererProfileToLocal?.();
    }

    return changed;
  }

  function ensureMediaControllerShell() {
    const contentShell = document.querySelector('.content-shell');

    if (!contentShell) {
      return null;
    }

    let shell = document.getElementById('mediaControllerShell');

    if (!shell) {
      shell = document.createElement('div');
      shell.id = 'mediaControllerShell';
      shell.className = 'media-controller-shell';
      shell.innerHTML =
        '<div class="media-controller" id="mediaController"></div>';
      contentShell.appendChild(shell);
      window.__cornerBiteBridge?.syncBottomPlayerShape?.();
    }

    return shell;
  }

  function ensureStandaloneButtonsTopRow() {
    const canvas = document.getElementById('mainContentCanvas');
    const mixerContainer = document.getElementById('mixerContainer');
    const standaloneButtons = document.getElementById('standaloneButtons');

    if (!canvas || !mixerContainer || !standaloneButtons) {
      return null;
    }

    let strip = canvas.querySelector('.standalone-buttons-strip');

    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'standalone-buttons-strip';
      canvas.insertBefore(strip, mixerContainer);
    }

    if (standaloneButtons.parentElement !== strip) {
      strip.appendChild(standaloneButtons);
    }

    return strip;
  }

  function getMediaControllerVisible() {
    return window.getMediaControllerVisibleState?.() ?? true;
  }

  async function executeControllerButton(button = {}, meta = {}) {
    if (
      !isMediaControllerStandaloneButton(button) ||
      meta?.phase === 'release'
    ) {
      return false;
    }

    const api = getApi();
    const acquireMediaActionLock = getAcquireMediaActionLock();
    const slot = String(button?.controllerSlot || '').trim();
    const snapshot = getMediaSessionSnapshot();
    const targetAppId = getMediaControllerTargetAppId();

    if (!api) {
      return false;
    }

    if (!acquireMediaActionLock(`media-controller:${slot}`, meta)) {
      return false;
    }

    try {
      if (slot === 'shuffle') {
        const enabled = !Boolean(snapshot.shuffleActive);
        const response = await api.set_media_option?.(
          'shuffle',
          enabled,
          targetAppId
        );

        if (response?.success) {
          setMediaSessionSnapshot({
            ...snapshot,
            success: true,
            hasSession: true,
            shuffleActive: enabled
          });
        }
      } else if (slot === 'repeat') {
        const nextMode = getNextRepeatMode(snapshot);
        const response = await api.set_media_repeat_mode?.(
          nextMode,
          targetAppId
        );

        if (response?.success) {
          setMediaSessionSnapshot({
            ...snapshot,
            success: true,
            hasSession: true,
            repeatMode: nextMode
          });
        }
      } else if (slot === 'play-pause') {
        const nextPlayingState = !isMediaSessionPlaying(snapshot);
        const response = await api.send_media_transport?.(
          nextPlayingState ? 'play' : 'pause',
          targetAppId
        );

        if (response?.success) {
          setMediaSessionSnapshot({
            ...snapshot,
            success: true,
            hasSession: true,
            playbackStatus: nextPlayingState ? 'Playing' : 'Paused'
          });
        }
      } else if (slot === 'previous') {
        await api.send_media_transport?.('previous', targetAppId);
      } else if (slot === 'next') {
        await api.send_media_transport?.('next', targetAppId);
      } else if (slot === 'rewind') {
        await api.send_media_transport?.('rewind', targetAppId);
      } else if (slot === 'fast-forward') {
        await api.send_media_transport?.('fast-forward', targetAppId);
      }
    } catch (error) {
      console.error('executeControllerButton error', error);
    } finally {
      window.requestStandaloneButtonRuntimeRefresh?.({
        reason: 'media-controller/action',
        force: true,
        source: 'media-controller',
        ...meta
      });
      scheduleMediaSessionRefresh(meta);
    }

    return true;
  }

  function renderMediaController() {
    if (!isButtonsUiVisible()) {
      pendingMediaControllerRenderWhileHidden = true;
      return;
    }

    pendingMediaControllerRenderWhileHidden = false;
    const shell = ensureMediaControllerShell();
    const container = document.getElementById('mediaController');
    const sessionSnapshot = getMediaSessionSnapshot();
    const repeatMode = normalizeRepeatMode(sessionSnapshot.repeatMode);
    const hasSelection = mediaControllerSelectionState.expiresAt > Date.now();
    const selectedButtonId = hasSelection
      ? Number(mediaControllerSelectionState.buttonId)
      : null;

    ensureStandaloneButtonsTopRow();

    if (!shell || !container) {
      return;
    }

    shell.classList.toggle('hidden', !getMediaControllerVisible());
    shell.classList.toggle('is-context-selected', hasSelection);
    window.__cornerBiteBridge?.syncBottomPlayerShape?.();

    ensureMediaControllerButtons({ persist: false });
    const renderEntries = getRenderableControllerEntries();

    container.innerHTML = `
      <div class="media-controller__row">
        ${renderEntries
          .map(({ definition, button }) => {
            const className = [
              getStandaloneButtonClassName(button),
              'media-controller__button',
              definition.slot === 'play-pause'
                ? 'media-controller__button--play-stop'
                : '',
              definition.slot === 'shuffle' && sessionSnapshot.shuffleActive
                ? 'is-shuffle-active'
                : '',
              definition.slot === 'repeat' && repeatMode !== REPEAT_MODES.off
                ? 'is-repeat-active'
                : '',
              definition.slot === 'repeat' && repeatMode === REPEAT_MODES.list
                ? 'is-repeat-list'
                : '',
              definition.slot === 'repeat' && repeatMode === REPEAT_MODES.track
                ? 'is-repeat-track'
                : '',
              definition.slot === 'play-pause' &&
              isMediaSessionPlaying(sessionSnapshot)
                ? 'is-playing'
                : '',
              !button.midiMapping ? 'is-unbound' : '',
              Number.isFinite(selectedButtonId) &&
              Number(button.id) === selectedButtonId
                ? 'is-context-selected'
                : ''
            ]
              .filter(Boolean)
              .join(' ');
            const escapedLabel = escapeButtonMarkup(
              getControllerLabel(definition)
            );

            return `
            <button
              class="${className}"
              type="button"
              data-media-controller-slot="${definition.slot}"
              data-button-id="${button.id}"
              data-repeat-mode="${escapeButtonMarkup(repeatMode)}"
              data-playback-status="${escapeButtonMarkup(String(sessionSnapshot.playbackStatus || 'Closed'))}"
              title="${escapedLabel}"
              aria-label="${escapedLabel}">
              ${renderStandaloneButtonBodyMarkup(button, {
                iconOverride: getResolvedMediaControllerIcon(
                  definition.slot,
                  sessionSnapshot
                )
              })}
            </button>
          `;
          })
          .join('')}
      </div>
    `;
  }

  function clearMediaControllerSelectionTimer() {
    if (!mediaControllerSelectionState.timerId) {
      return;
    }

    window.clearTimeout(mediaControllerSelectionState.timerId);
    mediaControllerSelectionState.timerId = null;
  }

  function clearMediaControllerSelection() {
    clearMediaControllerSelectionTimer();
    mediaControllerSelectionState.buttonId = null;
    mediaControllerSelectionState.expiresAt = 0;
    renderMediaController();
  }

  function selectMediaController(options = {}) {
    const buttonId = Number.isFinite(Number(options?.buttonId))
      ? Number(options.buttonId)
      : null;
    clearMediaControllerSelectionTimer();
    mediaControllerSelectionState.buttonId = buttonId;
    mediaControllerSelectionState.expiresAt =
      Date.now() + MEDIA_CONTROLLER_SELECTION_DURATION_MS;
    renderMediaController();
    mediaControllerSelectionState.timerId = window.setTimeout(() => {
      clearMediaControllerSelection();
    }, MEDIA_CONTROLLER_SELECTION_DURATION_MS);
    return true;
  }

  function updateMediaControllerButton(buttonId, patch, meta = {}) {
    if (!Number.isFinite(Number(buttonId))) {
      return null;
    }

    return (
      window.standaloneButtonActions?.updateStandaloneButton?.(
        Number(buttonId),
        patch,
        {
          type: 'media-controller/update',
          source: 'media-controller',
          ...meta
        }
      ) || null
    );
  }

  function countVisibleMediaControllerButtons() {
    return getMediaControllerButtonsState().filter(
      (button) => button?.controllerHidden !== true
    ).length;
  }

  function setMediaControllerButtonHidden(buttonId, hidden = true, meta = {}) {
    const button = findStandaloneButton(Number(buttonId));

    if (!button || !isMediaControllerStandaloneButton(button)) {
      return null;
    }

    if (
      hidden &&
      button.controllerHidden !== true &&
      countVisibleMediaControllerButtons() <= 1
    ) {
      window.showToast?.(
        'warn',
        translateControllerText(
          'mediaController.keepOneVisible',
          getCurrentControllerLanguage() === 'en'
            ? 'Keep at least one media button visible.'
            : 'Оставьте хотя бы одну кнопку плеера видимой.'
        )
      );
      return null;
    }

    return updateMediaControllerButton(
      button.id,
      {
        controllerHidden: Boolean(hidden)
      },
      meta
    );
  }

  function moveMediaControllerButton(buttonId, direction = 'left', meta = {}) {
    const normalizedButtonId = Number(buttonId);
    const orderedButtons = getOrderedMediaControllerButtonsState();
    const currentIndex = orderedButtons.findIndex(
      (button) => Number(button?.id) === normalizedButtonId
    );

    if (currentIndex < 0) {
      return false;
    }

    const delta = direction === 'right' ? 1 : -1;
    const nextIndex = currentIndex + delta;

    if (nextIndex < 0 || nextIndex >= orderedButtons.length) {
      return false;
    }

    const currentButton = orderedButtons[currentIndex];
    const targetButton = orderedButtons[nextIndex];
    const currentOrder = Number.isFinite(Number(currentButton?.controllerOrder))
      ? Number(currentButton.controllerOrder)
      : getDefaultControllerOrder(currentButton?.controllerSlot);
    const targetOrder = Number.isFinite(Number(targetButton?.controllerOrder))
      ? Number(targetButton.controllerOrder)
      : getDefaultControllerOrder(targetButton?.controllerSlot);

    updateMediaControllerButton(
      currentButton.id,
      { controllerOrder: targetOrder },
      {
        ...meta,
        type: 'media-controller/reorder'
      }
    );
    updateMediaControllerButton(
      targetButton.id,
      { controllerOrder: currentOrder },
      {
        ...meta,
        type: 'media-controller/reorder'
      }
    );
    return true;
  }

  function formatMediaControllerBinding(button = {}) {
    const mapping = button?.midiMapping || null;

    if (!mapping) {
      return translateControllerText(
        'mediaController.unbound',
        getCurrentControllerLanguage() === 'en' ? 'Not bound' : 'Не привязано'
      );
    }

    const channel = Number.isFinite(Number(mapping.channel))
      ? Number(mapping.channel) + 1
      : 1;

    if (String(mapping.kind || '').trim() === 'cc') {
      return `Ch ${channel} · CC ${Number(mapping.cc) || 0}`;
    }

    return `Ch ${channel} · Note ${Number(mapping.note) || 0}`;
  }

  function buildMediaControllerTargetOptionsMarkup() {
    const currentLanguage = getCurrentControllerLanguage();
    const selectedAppId = getMediaControllerTargetAppId();
    const availableSessions = getAvailableMediaSessions();
    const hasSelectedSession = selectedAppId
      ? availableSessions.some((session) => session.appId === selectedAppId)
      : true;
    const autoLabel = currentLanguage === 'en' ? 'Auto target' : 'Автоцель';
    const unavailableLabel =
      currentLanguage === 'en' ? 'Unavailable target' : 'Недоступная цель';
    const options = [
      `<option value="">${escapeButtonMarkup(autoLabel)}</option>`
    ];

    if (selectedAppId && !hasSelectedSession) {
      options.push(
        `<option value="${escapeButtonMarkup(selectedAppId)}">${escapeButtonMarkup(unavailableLabel)}</option>`
      );
    }

    availableSessions.forEach((session) => {
      const label = session.label || session.appId;
      options.push(
        `<option value="${escapeButtonMarkup(session.appId)}">${escapeButtonMarkup(label)}</option>`
      );
    });

    return options.join('');
  }

  function resolveMediaControllerSelectionButtonId(payload = {}) {
    const explicitButtonId = Number(payload?.buttonId);

    if (Number.isFinite(explicitButtonId)) {
      return explicitButtonId;
    }

    const slot = String(payload?.slot || '').trim();
    return Number(findMediaControllerButtonBySlot(slot)?.id) || null;
  }

  function renderMediaControllerEditor(payload = {}) {
    if (!isButtonsUiVisible()) {
      pendingMediaControllerRenderWhileHidden = true;
      return;
    }

    const list = document.getElementById('mediaControllerEditorList');
    const title = document.getElementById('mediaControllerEditorTitle');
    const subtitle = document.getElementById('mediaControllerEditorSubtitle');
    const closeButton = document.querySelector(
      '#mediaControllerEditorModal [data-modal-close]'
    );

    if (!list) {
      return;
    }

    ensureMediaControllerButtons({ persist: false });

    const selectedButtonId = resolveMediaControllerSelectionButtonId(payload);
    const orderedButtons = getOrderedMediaControllerButtonsState();
    const currentLanguage = getCurrentControllerLanguage();

    mediaControllerEditorState.selectedButtonId = selectedButtonId;

    if (title) {
      title.textContent = translateControllerText(
        'mediaController.editorTitle',
        currentLanguage === 'en' ? 'Media controller' : 'Настройка плеера'
      );
    }

    if (subtitle) {
      subtitle.textContent = translateControllerText(
        'mediaController.editorSubtitle',
        currentLanguage === 'en'
          ? 'Rebind, hide and reorder media buttons.'
          : 'Перепривязка, скрытие и порядок кнопок плеера.'
      );
    }

    if (closeButton) {
      closeButton.setAttribute(
        'aria-label',
        translateControllerText(
          'editor.close',
          currentLanguage === 'en' ? 'Close' : 'Закрыть'
        )
      );
    }

    list.innerHTML = orderedButtons
      .map((button, index) => {
        const definition = findMediaControllerDefinitionBySlot(
          button?.controllerSlot
        );

        if (!definition) {
          return '';
        }

        const isHidden = button?.controllerHidden === true;
        const isSelected = Number(button?.id) === Number(selectedButtonId);
        const iconKey = getResolvedMediaControllerIcon(
          definition.slot,
          getMediaSessionSnapshot()
        );
        const canMoveLeft = index > 0;
        const canMoveRight = index < orderedButtons.length - 1;

        return `
        <div class="media-controller-editor__item ${isHidden ? 'is-hidden' : ''} ${isSelected ? 'is-selected' : ''}" data-button-id="${button.id}">
          <div class="media-controller-editor__item-main">
            <div class="media-controller-editor__preview">
              ${renderStandaloneButtonBodyMarkup(button, { iconOverride: iconKey })}
            </div>
            <div class="media-controller-editor__meta">
              <div class="media-controller-editor__title">${escapeButtonMarkup(getControllerLabel(definition))}</div>
              <div class="media-controller-editor__binding">${escapeButtonMarkup(formatMediaControllerBinding(button))}</div>
            </div>
          </div>
          <div class="media-controller-editor__actions">
            <button class="btn" type="button" data-media-controller-editor-action="bind" data-button-id="${button.id}">
              ${escapeButtonMarkup(translateControllerText('mediaController.bind', currentLanguage === 'en' ? 'Bind' : 'Привязать'))}
            </button>
            <button class="btn" type="button" data-media-controller-editor-action="toggle-visibility" data-button-id="${button.id}">
              ${escapeButtonMarkup(
                isHidden
                  ? translateControllerText(
                      'mediaController.showButton',
                      currentLanguage === 'en' ? 'Show' : 'Показать'
                    )
                  : translateControllerText(
                      'mediaController.hideButton',
                      currentLanguage === 'en' ? 'Hide' : 'Скрыть'
                    )
              )}
            </button>
            <button class="btn icon-btn" type="button" data-media-controller-editor-action="move-left" data-button-id="${button.id}" ${canMoveLeft ? '' : 'disabled'}>
              ←
            </button>
            <button class="btn icon-btn" type="button" data-media-controller-editor-action="move-right" data-button-id="${button.id}" ${canMoveRight ? '' : 'disabled'}>
              →
            </button>
          </div>
        </div>
      `;
      })
      .join('');
  }

  function ensureMediaControllerEditorModal() {
    let modal = document.getElementById('mediaControllerEditorModal');

    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'mediaControllerEditorModal';
      modal.className = 'modal modal--media-controller-editor';
      modal.setAttribute('data-modal-id', MEDIA_CONTROLLER_EDITOR_MODAL_ID);
      modal.setAttribute('aria-hidden', 'true');
      modal.innerHTML = `
        <div class="modal-content media-controller-editor" role="dialog" aria-modal="true" tabindex="-1">
          <div class="media-controller-editor__header">
            <div>
              <div class="media-controller-editor__title" id="mediaControllerEditorTitle">
                ${escapeButtonMarkup(translateControllerText('mediaController.editorTitle', getCurrentControllerLanguage() === 'en' ? 'Media controller' : 'Настройка плеера'))}
              </div>
              <div class="media-controller-editor__subtitle" id="mediaControllerEditorSubtitle">
                ${escapeButtonMarkup(translateControllerText('mediaController.editorSubtitle', getCurrentControllerLanguage() === 'en' ? 'Rebind, hide and reorder media buttons.' : 'Перепривязка, скрытие и порядок кнопок плеера.'))}
              </div>
            </div>
            <button class="entity-edit-close media-controller-editor__close" type="button" data-modal-close aria-label="${escapeButtonMarkup(translateControllerText('editor.close', getCurrentControllerLanguage() === 'en' ? 'Close' : 'Закрыть'))}">
              ×
            </button>
          </div>
          <div class="media-controller-editor__list" id="mediaControllerEditorList"></div>
        </div>
      `;
      document.body.appendChild(modal);
    }

    if (
      !window.modalManager?.getRegisteredModal?.(
        MEDIA_CONTROLLER_EDITOR_MODAL_ID
      )
    ) {
      window.modalManager?.register?.(MEDIA_CONTROLLER_EDITOR_MODAL_ID, {
        element: modal,
        transitionDuration: 180,
        visibleClassName: 'is-visible',
        closingClassName: 'is-closing',
        onOpen: (payload) => {
          renderMediaControllerEditor(payload || {});
        }
      });
    }

    if (modal.dataset.mediaControllerEditorBound !== 'true') {
      modal.dataset.mediaControllerEditorBound = 'true';
      modal.addEventListener('click', async (event) => {
        const actionButton = event.target.closest(
          '[data-media-controller-editor-action][data-button-id]'
        );

        if (!actionButton) {
          return;
        }

        event.preventDefault();
        const action = String(
          actionButton.dataset.mediaControllerEditorAction || ''
        ).trim();
        const buttonId = Number(actionButton.dataset.buttonId);

        if (!Number.isFinite(buttonId)) {
          return;
        }

        if (action === 'bind') {
          await window.midiActions?.learnStandaloneButtonMapping?.(buttonId, {
            type: 'media-controller/rebind',
            source: 'media-controller-editor'
          });
        } else if (action === 'toggle-visibility') {
          const button = findStandaloneButton(buttonId);
          setMediaControllerButtonHidden(
            buttonId,
            button?.controllerHidden !== true,
            {
              source: 'media-controller-editor'
            }
          );
        } else if (action === 'move-left') {
          moveMediaControllerButton(buttonId, 'left', {
            source: 'media-controller-editor'
          });
        } else if (action === 'move-right') {
          moveMediaControllerButton(buttonId, 'right', {
            source: 'media-controller-editor'
          });
        }

        renderMediaControllerEditor({ buttonId });
        renderMediaController();
      });
    }

    return modal;
  }

  function openMediaControllerSettings(options = {}) {
    ensureMediaControllerButtons({ persist: true });
    ensureMediaControllerEditorModal();
    window.openModal?.(MEDIA_CONTROLLER_EDITOR_MODAL_ID, options, {
      source: 'media-controller'
    });
    return true;
  }

  async function maybeBindMediaControllerButton(button) {
    if (!button || button.midiMapping) {
      return;
    }

    const shouldBind = window.confirm?.(
      getCurrentControllerLanguage() === 'en'
        ? 'This button is not bound to the MIDI mixer yet. Bind it now?'
        : 'Эта кнопка еще не привязана к MIDI-микшеру. Привязать сейчас?'
    );

    if (!shouldBind) {
      return;
    }

    await window.midiActions?.learnStandaloneButtonMapping?.(button.id, {
      type: 'media-controller/bind',
      source: 'media-controller'
    });
  }

  async function handleMediaControllerButtonClick(buttonId) {
    const button = findStandaloneButton(buttonId);

    if (!button || !isMediaControllerStandaloneButton(button)) {
      return;
    }

    await window.standaloneButtonActions?.executeStandaloneButton?.(button.id, {
      type: 'media-controller/execute',
      source: 'media-controller'
    });
    await maybeBindMediaControllerButton(button);
  }

  function initMediaControllerUiEvents() {
    const shell = ensureMediaControllerShell();

    if (!shell || shell.dataset.mediaControllerBound === 'true') {
      return;
    }

    shell.dataset.mediaControllerBound = 'true';
    shell.addEventListener('click', (event) => {
      const buttonElement = event.target.closest(
        '[data-media-controller-slot][data-button-id]'
      );

      if (!buttonElement) {
        return;
      }

      const buttonId = Number(buttonElement.dataset.buttonId);

      if (!Number.isFinite(buttonId)) {
        return;
      }

      handleMediaControllerButtonClick(buttonId);
    });
  }

  function initMediaControllerUiSync() {
    if (
      mediaControllerUiSyncInitialized ||
      typeof subscribeAppState !== 'function'
    ) {
      return;
    }

    subscribeAppState((nextState, previousState) => {
      if (
        nextState.standaloneButtons !== previousState.standaloneButtons ||
        nextState.ui !== previousState.ui
      ) {
        renderMediaController();

        if (window.getActiveModalId?.() === MEDIA_CONTROLLER_EDITOR_MODAL_ID) {
          renderMediaControllerEditor({
            buttonId: mediaControllerEditorState.selectedButtonId
          });
        }
      }

      const nextTargetAppId = String(
        nextState?.ui?.settings?.mediaControllerTargetAppId || ''
      ).trim();
      const previousTargetAppId = String(
        previousState?.ui?.settings?.mediaControllerTargetAppId || ''
      ).trim();

      if (nextTargetAppId !== previousTargetAppId) {
        refreshMediaSessionState({ force: true });
        refreshAvailableMediaSessions({ force: true });
      }
    });

    mediaControllerUiSyncInitialized = true;
  }

  function initMediaControllerRuntimeSync() {
    if (
      mediaControllerRuntimeSyncInitialized ||
      typeof window.standaloneButtonRuntime?.subscribe !== 'function'
    ) {
      return;
    }

    window.standaloneButtonRuntime.subscribe(() => {
      renderMediaController();

      if (window.getActiveModalId?.() === MEDIA_CONTROLLER_EDITOR_MODAL_ID) {
        renderMediaControllerEditor({
          buttonId: mediaControllerEditorState.selectedButtonId
        });
      }
    });
    mediaControllerRuntimeSyncInitialized = true;
  }

  function initMediaControllerUi() {
    initMediaControllerVisibilitySync();
    ensureStandaloneButtonsTopRow();
    ensureMediaControllerShell();
    ensureMediaControllerEditorModal();
    initMediaControllerUiEvents();
    initMediaControllerUiSync();
    initMediaControllerRuntimeSync();
    ensureMediaControllerButtons({ persist: true });
    renderMediaController();
    refreshAvailableMediaSessions({ force: true });
    refreshMediaSessionState({ force: true }).finally(() => {
      window.requestStandaloneButtonRuntimeRefresh?.({
        reason: 'media-controller/init',
        force: true,
        source: 'media-controller'
      });
    });
    let mediaFocusTimeout = null;
    window.addEventListener('focus', () => {
      if (mediaFocusTimeout) clearTimeout(mediaFocusTimeout);
      mediaFocusTimeout = setTimeout(() => {
        mediaFocusTimeout = null;
        refreshMediaSessionState({ force: false });
        refreshAvailableMediaSessions({ force: false });
      }, 350);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        refreshMediaSessionState({ force: false });
        refreshAvailableMediaSessions({ force: false });
      }
    });
    mediaControllerUiInitialized = true;
    return mediaControllerUiInitialized;
  }

  export const mediaControllerUi = {
    init: initMediaControllerUi,
    render: renderMediaController,
    refreshEditor: () =>
      renderMediaControllerEditor({
        buttonId: mediaControllerEditorState.selectedButtonId
      }),
    ensureButtons: ensureMediaControllerButtons,
    ensureStandaloneButtonsTopRow,
    isControllerButton: isMediaControllerStandaloneButton,
    executeControllerButton,
    openSettings: openMediaControllerSettings,
    select: selectMediaController,
    moveButton: moveMediaControllerButton,
    setButtonHidden: setMediaControllerButtonHidden,
    getButtons: getOrderedMediaControllerButtonsState,
    getAvailableSessions: getAvailableMediaSessions,
    refreshAvailableSessions: refreshAvailableMediaSessions,
    getCachedRuntimeSnapshot: getMediaSessionSnapshot,
    getRuntimeSnapshot: refreshMediaSessionState,
    getRuntimeStateForButton: getMediaControllerButtonRuntimeState
  };

  export function refreshButtonsLanguage() {
    renderStandaloneButtons();
    mediaControllerUi?.render?.();
  }

  export const initStandaloneButtonsUiStateSync = initStandaloneButtonsStateSync;

  export {
    renderStandaloneButtons,
    renderChannelButtonBodyMarkup,
    renderChannelButtonIconMarkup,
    renderChannelButtonIconSvg,
    buildChannelButtonPresentation,
    getChannelButtonClassName,
    getStandaloneButtonClassName,
    renderStandaloneButtonBodyMarkup,
    toggleButton,
    addStandaloneButton,
    toggleStandaloneButton,
    isMediaControllerStandaloneButton,
    initStandaloneButtonsStateSync,
    openButtonEditor,
    closeButtonModal,
    captureKey,
    configureButton,
    configureStandaloneButton,
    remapButton,
    remapStandaloneButton
  };

  // TODO(stage5-1) удалить
  window.mediaControllerUi = mediaControllerUi;
  window.renderStandaloneButtons = renderStandaloneButtons;
  window.refreshButtonsLanguage = refreshButtonsLanguage;
  window.initStandaloneButtonsUiStateSync = initStandaloneButtonsUiStateSync;
  window.initStandaloneButtonsStateSync = initStandaloneButtonsStateSync;
  window.openButtonEditor = openButtonEditor;
  window.closeButtonModal = closeButtonModal;
  window.captureKey = captureKey;
  window.configureButton = configureButton;
  window.configureStandaloneButton = configureStandaloneButton;
  window.remapButton = remapButton;
  window.remapStandaloneButton = remapStandaloneButton;
  window.MAX_CHANNEL_BUTTONS = MAX_CHANNEL_BUTTONS;
  window.MAX_STANDALONE_BUTTONS = MAX_STANDALONE_BUTTONS;

  export default mediaControllerUi;
