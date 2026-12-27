import { profileService as serviceInstance } from './profiles/profile-service.js';
import { showToast, showChoiceToast } from './toasts.js';
import { t } from './i18n.js';
import { FDDropdown } from './fd-dropdown.js';
import {
  getProfileToolbarSwitcherEnabledState,
  subscribeUiState
} from './state/ui-store.js';

let profileEditingState = null;
let draggedProfileName = null;
let profileUiInitialized = false;
let profileRuntimeSyncInitialized = false;

function getProfileService() {
  return serviceInstance || window.profileService || null;
}

function requireProfileService() {
  const profileService = getProfileService();

  if (!profileService) {
    throw new Error('profile_service_unavailable');
  }

  return profileService;
}

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getProfileListElement() {
  return document.getElementById('profileList');
}

function getToolbarProfileSelect() {
  return document.getElementById('toolbarProfileSelect');
}

function getToolbarProfilePicker() {
  return document.querySelector('.toolbar-profile-picker');
}

function getProfileImportMenu() {
  return document.getElementById('profileImportMenu');
}

function getProfilesList() {
  return getProfilesListState?.() || [];
}

function getCurrentProfileName() {
  return getCurrentProfileNameRuntime?.() || '';
}

function getProfileByName(profileName) {
  return getProfileByNameState?.(profileName) || null;
}

function isProfileVisibleInToolbar(profileName) {
  return isProfileVisibleInToolbarState?.(profileName) ?? true;
}

function sanitizeProfileName(name = '') {
  return sanitizeProfileNameState?.(name) || String(name).trim();
}

function getUniqueDraftProfileName(baseLabel) {
  return (
    getUniqueProfileDraftNameState?.(
      baseLabel,
      profileEditingState?.mode === 'create'
        ? [profileEditingState.originalName]
        : []
    ) || baseLabel
  );
}

function syncToolbarProfilePickerVisibility() {
  const picker = getToolbarProfilePicker();

  if (!picker) {
    return;
  }

  const isEnabled =
    typeof isToolbarProfilePickerEnabled === 'function'
      ? isToolbarProfilePickerEnabled()
      : (typeof window !== 'undefined' && typeof window.isToolbarProfilePickerEnabled === 'function'
         ? window.isToolbarProfilePickerEnabled()
         : true);
  picker.classList.toggle('hidden', !isEnabled);
}

let toolbarProfileDropdown = null;

function ensureToolbarProfileDropdown() {
  if (toolbarProfileDropdown) {
    return toolbarProfileDropdown;
  }

  const host = getToolbarProfileSelect();
  if (!host) {
    return null;
  }

  toolbarProfileDropdown = new FDDropdown(host, {
    items: [],
    placeholder: t('profiles.toolbarPlaceholder'),
    direction: 'down',
    className: 'fdd-toolbar',
    onChange(value) {
      if (!value) {
        return;
      }
      loadProfileByName(value);
    }
  });

  host._fdd = toolbarProfileDropdown;
  return toolbarProfileDropdown;
}

function syncToolbarProfileSelect() {
  const dd = ensureToolbarProfileDropdown();

  if (!dd) {
    return;
  }

  const visibleProfiles = getProfilesList().filter((profile) =>
    isProfileVisibleInToolbar(profile.name)
  );
  const currentProfileName = getCurrentProfileName();
  const hasCurrentVisible = visibleProfiles.some(
    (profile) => profile.name === currentProfileName
  );

  const items = visibleProfiles.map((profile) => ({
    label: profile.name,
    value: profile.name
  }));

  dd.ph.textContent = t('profiles.toolbarPlaceholder');
  dd.setItems(items, {
    value: hasCurrentVisible ? currentProfileName : undefined,
    index: hasCurrentVisible ? undefined : -1
  });

  syncToolbarProfilePickerVisibility();
}

function renderProfileRow(profile, options = {}) {
  const isEditing =
    profileEditingState &&
    ((profileEditingState.mode === 'rename' &&
      profileEditingState.originalName === profile.name) ||
      (profileEditingState.mode === 'create' &&
        profileEditingState.originalName === profile.name));
  const isCurrent = getCurrentProfileName() === profile.name;
  const nameMarkup = isEditing
    ? `
      <input
        class="profile-name-input"
        data-profile-input="true"
        data-profile-original-name="${escapeHtml(profile.name)}"
        value="${escapeHtml(profileEditingState.value)}"
        maxlength="80"
        spellcheck="false"
      >
    `
    : `
      <button class="profile-name-button" type="button" data-profile-load="${escapeHtml(profile.name)}">
        ${escapeHtml(profile.name)}
      </button>
    `;

  return `
    <div
      class="profile-row ${isCurrent ? 'current' : ''} ${options.isDraft ? 'draft' : ''}"
      data-profile-name="${escapeHtml(profile.name)}"
      draggable="${isEditing ? 'false' : 'true'}"
    >
      <div class="profile-drag-handle" data-profile-drag="true" aria-hidden="true">
        <span></span><span></span>
        <span></span><span></span>
        <span></span><span></span>
      </div>

      <label class="profile-toolbar-visibility" title="${t('profiles.showInToolbarTitle')}">
        <input
          type="checkbox"
          data-profile-toolbar-toggle="${escapeHtml(profile.name)}"
          ${isProfileVisibleInToolbar(profile.name) ? 'checked' : ''}
        >
        <span></span>
      </label>

      <div class="profile-name-slot">
        ${nameMarkup}
      </div>

      <div class="profile-actions" role="group" aria-label="${t('profiles.itemActions')}">
        <button
          class="profile-action-button"
          type="button"
          data-profile-action="reveal"
          data-profile-name="${escapeHtml(profile.name)}"
          title="${t('profiles.revealInFolder')}"
        >
          ${createFolderIconMarkup()}
        </button>
        <button
          class="profile-action-button"
          type="button"
          data-profile-action="upload"
          data-profile-name="${escapeHtml(profile.name)}"
          title="${t('profiles.uploadToSite')}"
        >
          ${createUploadIconMarkup()}
        </button>
        <button
          class="profile-action-button profile-action-danger"
          type="button"
          data-profile-action="delete"
          data-profile-name="${escapeHtml(profile.name)}"
          title="${t('profiles.delete')}"
        >
          ${createDeleteIconMarkup()}
        </button>
      </div>
    </div>
  `;
}

function renderProfilesPanel() {
  const list = getProfileListElement();

  if (!list) {
    return;
  }

  const draftProfiles =
    profileEditingState?.mode === 'create'
      ? [
          {
            name: profileEditingState.originalName,
            path: '',
            modified: Date.now()
          }
        ]
      : [];
  const profileRows = [...draftProfiles, ...getProfilesList()];

  if (profileRows.length === 0) {
    list.innerHTML = `
      <div class="profiles-empty-state">
        <div class="profiles-empty-title">${t('profiles.emptyTitle')}</div>
        <div class="profiles-empty-text">${t('profiles.emptyText')}</div>
      </div>
    `;
    return;
  }

  list.innerHTML = profileRows
    .map((profile) =>
      renderProfileRow(profile, {
        isDraft:
          profileEditingState?.mode === 'create' &&
          profile.name === profileEditingState.originalName
      })
    )
    .join('');

  focusProfileInputIfNeeded();
}

function focusProfileInputIfNeeded() {
  if (!profileEditingState) {
    return;
  }

  requestAnimationFrame(() => {
    const input = document.querySelector(
      '.profile-name-input[data-profile-input="true"]'
    );

    if (!input) {
      return;
    }

    input.focus();
    input.select();
  });
}

async function confirmProfileDelete(profileName) {
  const message = t('profiles.deleteConfirm', { name: profileName });

  if (typeof window.showChoiceToast === 'function') {
    const confirmed = await window.showChoiceToast('warn', message, {
      closeable: true,
      defaultValue: false,
      actions: [
        {
          label: window.t?.('context.delete') || 'Delete',
          value: true,
          primary: true
        },
        {
          label: window.t?.('common.cancel') || 'Cancel',
          value: false
        }
      ]
    });

    return Boolean(confirmed);
  }

  return Boolean(window.confirm?.(message));
}

async function loadProfileByName(profileName) {
  if (!profileName) {
    return;
  }

  try {
    await requireProfileService().loadProfileByName(profileName);
    showToast('success', t('profiles.loaded', { name: profileName }));
  } catch (error) {
    console.error('loadProfileByName error', error);
    showToast('error', t('profiles.loadFailed', { name: profileName }));
  }
}

function startCreateProfileFlow() {
  const draftName = getUniqueDraftProfileName(t('profiles.newProfile'));
  profileEditingState = {
    mode: 'create',
    originalName: draftName,
    value: draftName
  };
  renderProfilesPanel();
}

function startRenameProfileFlow(profileName) {
  profileEditingState = {
    mode: 'rename',
    originalName: profileName,
    value: profileName
  };
  renderProfilesPanel();
}

function cancelProfileEditing() {
  profileEditingState = null;
  renderProfilesPanel();
}

async function commitProfileEditing() {
  if (!profileEditingState) {
    return;
  }

  const nextName = sanitizeProfileName(profileEditingState.value);
  const originalName = profileEditingState.originalName;
  const isCreate = profileEditingState.mode === 'create';

  if (!nextName) {
    if (isCreate) {
      cancelProfileEditing();
      return;
    }

    showToast('warn', t('profiles.emptyName'));
    focusProfileInputIfNeeded();
    return;
  }

  const nameCollision = getProfilesList().some(
    (profile) => profile.name === nextName && profile.name !== originalName
  );

  if (nameCollision) {
    showToast('warn', t('profiles.nameExists'));
    focusProfileInputIfNeeded();
    return;
  }

  try {
    if (isCreate) {
      const result = await requireProfileService().saveProfile(nextName);
      profileEditingState = null;
      showToast(
        'success',
        t('profiles.saved', { name: result?.name || nextName })
      );
      return;
    }

    if (nextName === originalName) {
      cancelProfileEditing();
      return;
    }

    const result = await requireProfileService().renameProfile(
      originalName,
      nextName
    );
    profileEditingState = null;
    showToast(
      'success',
      t('profiles.renamed', { name: result?.name || nextName })
    );
  } catch (error) {
    console.error('commitProfileEditing error', error);
    showToast(
      'error',
      isCreate ? t('profiles.saveFailed') : t('profiles.renameFailed')
    );
    focusProfileInputIfNeeded();
  }
}

async function deleteProfileByName(profileName) {
  if (!profileName) {
    return;
  }

  const confirmed = await confirmProfileDelete(profileName);

  if (!confirmed) {
    return;
  }

  try {
    await requireProfileService().deleteProfile(profileName);
    showToast('success', t('profiles.deleted', { name: profileName }));
  } catch (error) {
    console.error('deleteProfileByName error', error);
    showToast('error', t('profiles.deleteFailed'));
  }
}

async function revealProfileInFolder(profileName) {
  try {
    await requireProfileService().revealProfileInFolder(profileName);
  } catch (error) {
    console.error('revealProfileInFolder error', error);
  }
}

async function openProfilesFolder() {
  try {
    await requireProfileService().openProfilesFolder();
  } catch (error) {
    console.error('openProfilesFolder error', error);
  }
}

async function importProfileFromFile() {
  try {
    const result = await requireProfileService().importProfileFromFile();

    if (!result || result.canceled) {
      return;
    }

    closeProfileImportMenu();
    showToast('success', t('profiles.imported', { name: result.name }));
  } catch (error) {
    console.error('importProfileFromFile error', error);
    showToast('error', t('profiles.importFailed'));
  }
}

function toggleProfileToolbarVisibility(profileName, visible) {
  toggleProfileToolbarVisibilityState?.(profileName, visible, {
    source: 'profiles-ui'
  });
}

function reorderProfiles(draggedName, targetName) {
  reorderProfilesState?.(draggedName, targetName, {
    source: 'profiles-ui'
  });
}

function closeProfileImportMenu() {
  getProfileImportMenu()?.classList.add('hidden');
}

function toggleProfileImportMenu() {
  getProfileImportMenu()?.classList.toggle('hidden');
}

function handleProfilesListClick(event) {
  const actionButton = event.target.closest('[data-profile-action]');
  const loadButton = event.target.closest('[data-profile-load]');
  const importAction = event.target.closest('[data-profile-import-action]');

  if (actionButton) {
    const profileName = actionButton.dataset.profileName;
    const action = actionButton.dataset.profileAction;

    if (action === 'delete') {
      deleteProfileByName(profileName);
    } else if (action === 'reveal') {
      revealProfileInFolder(profileName);
    } else if (action === 'upload') {
      showToast('warn', t('profiles.uploadSoon'));
    }

    return;
  }

  if (loadButton) {
    loadProfileByName(loadButton.dataset.profileLoad);
    return;
  }

  if (importAction) {
    const action = importAction.dataset.profileImportAction;

    if (action === 'file') {
      importProfileFromFile();
    } else if (action === 'site') {
      closeProfileImportMenu();
      showToast('warn', t('profiles.importFromSiteSoon'));
    }
  }
}

function handleProfilesListChange(event) {
  const toggle = event.target.closest('[data-profile-toolbar-toggle]');

  if (!toggle) {
    return;
  }

  toggleProfileToolbarVisibility(
    toggle.dataset.profileToolbarToggle,
    toggle.checked
  );
}

function handleProfilesListDoubleClick(event) {
  const loadButton = event.target.closest('[data-profile-load]');

  if (!loadButton) {
    return;
  }

  startRenameProfileFlow(loadButton.dataset.profileLoad);
}

function handleProfilesListInput(event) {
  const input = event.target.closest('[data-profile-input]');

  if (!input || !profileEditingState) {
    return;
  }

  profileEditingState.value = input.value;
}

function handleProfilesListKeydown(event) {
  const input = event.target.closest('[data-profile-input]');

  if (!input) {
    return;
  }

  if (event.key === 'Enter') {
    event.preventDefault();
    commitProfileEditing();
    return;
  }

  if (event.key === 'Escape') {
    event.preventDefault();
    cancelProfileEditing();
  }
}

function handleProfilesListFocusOut(event) {
  if (!event.target.closest('[data-profile-input]')) {
    return;
  }

  requestAnimationFrame(() => {
    const nextTarget = event.relatedTarget || document.activeElement;

    if (nextTarget?.closest('[data-profile-input]')) {
      return;
    }

    commitProfileEditing();
  });
}

function handleProfilesDragStart(event) {
  const row = event.target.closest('.profile-row');

  if (!row || profileEditingState) {
    event.preventDefault();
    return;
  }

  draggedProfileName = row.dataset.profileName;
  row.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedProfileName);
}

function handleProfilesDragOver(event) {
  const row = event.target.closest('.profile-row');

  if (
    !row ||
    !draggedProfileName ||
    row.dataset.profileName === draggedProfileName
  ) {
    return;
  }

  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';

  document.querySelectorAll('.profile-row.drag-over').forEach((element) => {
    element.classList.remove('drag-over');
  });
  row.classList.add('drag-over');
}

function handleProfilesDrop(event) {
  const row = event.target.closest('.profile-row');

  if (!row || !draggedProfileName) {
    return;
  }

  event.preventDefault();
  reorderProfiles(draggedProfileName, row.dataset.profileName);
  clearProfileDragState();
}

function clearProfileDragState() {
  draggedProfileName = null;
  document
    .querySelectorAll('.profile-row.dragging, .profile-row.drag-over')
    .forEach((element) => {
      element.classList.remove('dragging', 'drag-over');
    });
}

function bindProfilesUi() {
  if (profileUiInitialized) {
    return;
  }


  document
    .getElementById('saveCurrentProfileButton')
    ?.addEventListener('click', startCreateProfileFlow);
  document
    .getElementById('openProfilesFolderButton')
    ?.addEventListener('click', openProfilesFolder);
  document
    .getElementById('profileImportToggle')
    ?.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleProfileImportMenu();
    });

  const profileList = getProfileListElement();

  profileList?.addEventListener('click', handleProfilesListClick);
  profileList?.addEventListener('change', handleProfilesListChange);
  profileList?.addEventListener('dblclick', handleProfilesListDoubleClick);
  profileList?.addEventListener('input', handleProfilesListInput);
  profileList?.addEventListener('keydown', handleProfilesListKeydown);
  profileList?.addEventListener('focusout', handleProfilesListFocusOut);
  profileList?.addEventListener('dragstart', handleProfilesDragStart);
  profileList?.addEventListener('dragover', handleProfilesDragOver);
  profileList?.addEventListener('drop', handleProfilesDrop);
  profileList?.addEventListener('dragend', clearProfileDragState);

  getProfileImportMenu()?.addEventListener('click', handleProfilesListClick);

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.profile-import-wrap')) {
      closeProfileImportMenu();
    }
  });

  profileUiInitialized = true;
}

function refreshProfilesLanguage() {
  syncToolbarProfileSelect();
  renderProfilesPanel();
}

async function initProfilesUi() {
  initProfileStore?.();

  if (!profileRuntimeSyncInitialized) {
    subscribeProfileState?.(() => {
      syncToolbarProfileSelect();
      renderProfilesPanel();
    });
    profileRuntimeSyncInitialized = true;
  }

  bindProfilesUi();
  syncToolbarProfileSelect();
  renderProfilesPanel();

  try {
    await requireProfileService().init();
  } catch (error) {
    console.error('initProfilesUi error', error);
    showToast('error', t('profiles.failedToLoad'));
  }
}

function createFolderIconMarkup() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3.75 7.5A2.25 2.25 0 0 1 6 5.25H9.5L11.5 7.5H18A2.25 2.25 0 0 1 20.25 9.75V16.75A2.25 2.25 0 0 1 18 19H6A2.25 2.25 0 0 1 3.75 16.75V7.5Z"></path>
    </svg>
  `;
}

function createUploadIconMarkup() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 15.5V4.5"></path>
      <path d="M7.5 9L12 4.5L16.5 9"></path>
      <path d="M4.5 16V17.75A2.25 2.25 0 0 0 6.75 20H17.25A2.25 2.25 0 0 0 19.5 17.75V16"></path>
    </svg>
  `;
}

function createDeleteIconMarkup() {
  return `
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4.5 6.75H19.5"></path>
      <path d="M9 6.75V5A1.5 1.5 0 0 1 10.5 3.5H13.5A1.5 1.5 0 0 1 15 5V6.75"></path>
      <path d="M6.75 6.75L7.6 18.25A2 2 0 0 0 9.6 20H14.4A2 2 0 0 0 16.4 18.25L17.25 6.75"></path>
      <path d="M10.25 11V16"></path>
      <path d="M13.75 11V16"></path>
    </svg>
  `;
}

export {
  initProfilesUi,
  renderProfilesPanel,
  syncToolbarProfileSelect,
  refreshProfilesLanguage,
  syncToolbarProfilePickerVisibility
};

// TODO(stage5-1) удалить
window.initProfilesUi = initProfilesUi;
window.renderProfilesPanel = renderProfilesPanel;
window.syncToolbarProfileSelect = syncToolbarProfileSelect;
window.refreshProfilesLanguage = refreshProfilesLanguage;
window.syncToolbarProfilePickerVisibility = syncToolbarProfilePickerVisibility;
