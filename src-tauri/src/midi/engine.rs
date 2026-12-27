use super::learn::MidiLearnManager;
use super::router::MidiRouter;
use midir::{Ignore, MidiInput, MidiInputConnection, MidiOutput, MidiOutputConnection};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MidiPortInfo {
    pub id: String,
    pub name: String,
}

pub struct MidiEngine {
    router: Arc<MidiRouter>,
    learn: Arc<MidiLearnManager>,
    selected_input_id: Mutex<Option<String>>,
    selected_output_id: Mutex<Option<String>>,
    input_connection: Mutex<Option<MidiInputConnection<()>>>,
    output_connection: Mutex<Option<MidiOutputConnection>>,
    app_handle: Mutex<Option<AppHandle>>,
}

impl MidiEngine {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            router: Arc::new(MidiRouter::new()),
            learn: Arc::new(MidiLearnManager::new()),
            selected_input_id: Mutex::new(None),
            selected_output_id: Mutex::new(None),
            input_connection: Mutex::new(None),
            output_connection: Mutex::new(None),
            app_handle: Mutex::new(None),
        })
    }

    pub fn set_app_handle(&self, handle: AppHandle) {
        *self.app_handle.lock() = Some(handle.clone());
        crate::audio::worker::get_audio_worker().attach_midi(
            Arc::clone(&self.router),
            Arc::clone(&self.learn),
            handle,
        );
    }

    pub fn router(&self) -> &Arc<MidiRouter> {
        &self.router
    }

    pub fn learn(&self) -> &Arc<MidiLearnManager> {
        &self.learn
    }

    pub fn list_input_ports(&self) -> Vec<MidiPortInfo> {
        let mut list = Vec::new();
        if let Ok(midi_in) = MidiInput::new("FaderDeck-Scan") {
            for (idx, port) in midi_in.ports().iter().enumerate() {
                let name = midi_in.port_name(port).unwrap_or_else(|_| format!("MIDI In {}", idx));
                list.push(MidiPortInfo {
                    id: name.clone(),
                    name,
                });
            }
        }
        list
    }

    pub fn list_output_ports(&self) -> Vec<MidiPortInfo> {
        let mut list = Vec::new();
        if let Ok(midi_out) = MidiOutput::new("FaderDeck-Scan") {
            for (idx, port) in midi_out.ports().iter().enumerate() {
                let name = midi_out.port_name(port).unwrap_or_else(|_| format!("MIDI Out {}", idx));
                list.push(MidiPortInfo {
                    id: name.clone(),
                    name,
                });
            }
        }
        list
    }

    pub fn select_input_port(self: &Arc<Self>, port_name: &str) -> bool {
        // Drop existing connection
        *self.input_connection.lock() = None;
        *self.selected_input_id.lock() = None;
        crate::audio::worker::get_audio_worker().set_selected_port_id(None);

        let trimmed = port_name.trim();
        if trimmed.is_empty() || trimmed == "__disabled__" {
            return true;
        }

        let mut midi_in = match MidiInput::new("FaderDeck-Input") {
            Ok(m) => m,
            Err(_) => return false,
        };
        midi_in.ignore(Ignore::None);

        let ports = midi_in.ports();
        let target_port = ports.into_iter().find(|p| {
            midi_in
                .port_name(p)
                .map(|n| n.eq_ignore_ascii_case(trimmed))
                .unwrap_or(false)
        });

        let port = match target_port {
            Some(p) => p,
            None => return false,
        };

        let engine = Arc::clone(self);
        let conn = midi_in.connect(
            &port,
            "faderdeck-read",
            move |_timestamp, message, _| {
                engine.handle_incoming_midi_bytes(message);
            },
            (),
        );

        match conn {
            Ok(c) => {
                *self.input_connection.lock() = Some(c);
                *self.selected_input_id.lock() = Some(trimmed.to_string());
                crate::audio::worker::get_audio_worker().set_selected_port_id(Some(trimmed.to_string()));
                true
            }
            Err(_) => false,
        }
    }

    pub fn select_output_port(&self, port_name: &str) -> bool {
        *self.output_connection.lock() = None;
        *self.selected_output_id.lock() = None;

        let trimmed = port_name.trim();
        if trimmed.is_empty() || trimmed == "__disabled__" {
            return true;
        }

        let midi_out = match MidiOutput::new("FaderDeck-Output") {
            Ok(m) => m,
            Err(_) => return false,
        };

        let ports = midi_out.ports();
        let target_port = ports.into_iter().find(|p| {
            midi_out
                .port_name(p)
                .map(|n| n.eq_ignore_ascii_case(trimmed))
                .unwrap_or(false)
        });

        let port = match target_port {
            Some(p) => p,
            None => return false,
        };

        match midi_out.connect(&port, "faderdeck-write") {
            Ok(c) => {
                *self.output_connection.lock() = Some(c);
                *self.selected_output_id.lock() = Some(trimmed.to_string());
                true
            }
            Err(_) => false,
        }
    }

    pub fn send_output_batch(&self, messages: &[Vec<u8>]) -> usize {
        let mut conn = self.output_connection.lock();
        let mut count = 0;
        if let Some(ref mut c) = *conn {
            for msg in messages {
                if c.send(msg).is_ok() {
                    count += 1;
                }
            }
        }
        count
    }

    pub fn send_output_bytes(&self, bytes: &[u8]) -> bool {
        let mut conn = self.output_connection.lock();
        if let Some(ref mut c) = *conn {
            c.send(bytes).is_ok()
        } else {
            false
        }
    }

    #[inline(always)]
    fn handle_incoming_midi_bytes(&self, bytes: &[u8]) {
        crate::audio::worker::get_audio_worker().on_incoming_midi_bytes(bytes);
    }
}
