import { localStorageAdapter } from './local-storage.js';
import { MIDI_SELECTION_STORAGE_KEYS, normalizeMidiSelectionState } from '../shared/renderer-state-model.js';

const storage = localStorageAdapter;

export function readMidiSelection() {
  return normalizeMidiSelectionState({
    selectedInputId:
      storage?.getItem(MIDI_SELECTION_STORAGE_KEYS.id, '') || '',
    selectedInputName:
      storage?.getItem(MIDI_SELECTION_STORAGE_KEYS.name, '') || ''
  });
}

export function writeMidiSelection(midiState = {}) {
  const nextMidiState = normalizeMidiSelectionState(midiState);

  if (nextMidiState.selectedInputId) {
    storage?.setItem(
      MIDI_SELECTION_STORAGE_KEYS.id,
      nextMidiState.selectedInputId
    );
  } else {
    storage?.removeItem(MIDI_SELECTION_STORAGE_KEYS.id);
  }

  if (nextMidiState.selectedInputName) {
    storage?.setItem(
      MIDI_SELECTION_STORAGE_KEYS.name,
      nextMidiState.selectedInputName
    );
  } else {
    storage?.removeItem(MIDI_SELECTION_STORAGE_KEYS.name);
  }

  return nextMidiState;
}

export const midiSelectionStorage = Object.freeze({
  readMidiSelection,
  writeMidiSelection
});

if (typeof window !== 'undefined') {
  window.midiSelectionStorage = midiSelectionStorage; // TODO(stage5-1) удалить
}

export default midiSelectionStorage;
