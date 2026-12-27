# AGENTS.md — Developer and AI Agent Guidelines for FaderDeck

> **PRIME DIRECTIVE FOR ALL AI AGENTS:**
> This repository is a native rewrite of FaderDeck from Electron/PowerShell to high-performance **Tauri v2 + Rust + System WebView2**.
> Before reading other files or proposing modifications, you MUST familiarize yourself with the architectural invariants, identified bottlenecks, modernization roadmap, and MCP tool capabilities outlined in this document.

---

## 1. Project Context & Non-Negotiable Rules

1. **No Electron, No PowerShell**:
   - The original Electron/PowerShell codebase in `FaderDeck_old/` is an immutable, read-only reference archive. Never modify, execute, or reintroduce Electron or PowerShell scripts into `FaderDeck_rework/`.
   - The entire backend runs in a single native Win32 process compiled from `src-tauri/` via Rust.

2. **Performance & Resource Budgets**:
   - **Binary size**: Target < 3.5 MB standalone executable (`src-tauri/target/release/faderdeck.exe`).
   - **RAM footprint**: ~25–50 MB total (including WebView2 child processes).
   - **MIDI Processing Latency**: Fader/knob MIDI-to-audio adjustments must execute with **< 1 ms** perceived latency. Hardware callbacks must NEVER block on synchronous COM sessions or UI thread locks.

3. **Internal UI Libraries First**:
   - For all scrollable UI surfaces, **must** use `fader-scroll` via `ui/js/fader-scroll-bridge.js`. Never use native `::-webkit-scrollbar` or `scrollbar-width` CSS.
   - For all concave fillets, inverted corners, joined block contours, and animated polygons, **must** use `corner-bite` (`ui/corner-bite/`). Never use CSS pseudo-element hacks or ad-hoc SVG masks.
   - Library sources in `ui/scroll-lib/` and `ui/corner-bite/` are considered pristine components; do not modify their internal implementations unless an integration bug is explicitly confirmed.

---

## 2. Authorized MCP Tools

Agents working on this project are equipped with and encouraged to use specialized MCP servers:

### `context7` (Documentation & Library Research)
- **When to use**: Whenever accurate, up-to-date documentation, API signatures, or best practices for crates and frameworks are required (e.g. Tauri v2, `midir`, `windows-rs` 0.58/0.61, `serde`, `parking_lot`).
- **Tools**:
  - `call_mcp_tool` with `ServerName: "context7"`, `ToolName: "resolve-library-id"`
  - `call_mcp_tool` with `ServerName: "context7"`, `ToolName: "query-docs"`

### `nuphus-mcp` (Desktop Computer Use & UI Automation)
- **When to use**: To inspect running application windows, test physical mouse clicks and keyboard shortcuts, capture actual window screenshots, and automate UI testing without guessing.
- **Key Tools**:
  - `desktop_windows_list`: Find visible HWNDs, window titles, coordinates, and process IDs.
  - `desktop_window_screenshot`: Capture the visual state of the FaderDeck window or Volume HUD overlay.
  - `desktop_mouse`: Perform native mouse clicks (`action: "click"`, `button: "left"`, `x`, `y`).
  - `desktop_semantic_observe` & `desktop_semantic_execute`: Query and invoke Windows UI Automation (UIA) elements.
  - `desktop_window_activate` & `desktop_window_move`: Control window positioning across displays.

---

## 3. Subagent Strategy & Autonomous Delegation

Agents are expected to proactively utilize subagents (`invoke_subagent`, `send_message`) to maintain high development velocity, isolate context, and parallelize complex tasks:

1. **When to Delegate to Subagents**:
   - **Deep Codebase & Legacy Exploration**: When analyzing large chunks of `FaderDeck_old/` or reviewing architectural patterns across multiple crates, delegate to the `research` subagent to keep the main agent's context clean and focused.
   - **Parallel Module Implementation**: When implementing independent modules (e.g. adding new WASAPI audio endpoint methods while refining UI stylesheets), launch specialized subagents concurrently.
   - **Isolated Verification & Debugging**: Offload tedious diagnostic loops, Playwright checks, or multi-step UIA desktop automation (`nuphus-mcp`) to a subagent that reports back with screenshots and structured results.

2. **Subagent Best Practices**:
   - **Clear Deliverables**: Give subagents clear, actionable prompts detailing specific goals, constraints (e.g. no PowerShell, close Win32 handles), and expected outputs.
   - **Reuse Active Subagents**: If a task is a continuation of previous work, communicate via `send_message` rather than creating redundant agents.
   - **No Polling**: Rely on Antigravity's reactive wakeup. Never write busy-wait loops while waiting for subagents; stop tool calling to yield control.

---

## 4. End-to-End System Architecture & Dataflow

```mermaid
flowchart TD
    subgraph Hardware ["Hardware Layer"]
        MIDI_DEV["Physical MIDI Controller / USB Interface"]
    end

    subgraph Rust_Backend ["Tauri v2 Native Rust Backend (src-tauri)"]
        MIDIR["midir Background Thread\n(engine.rs)"]
        PARSER["MIDI 1.0 Parser\n(parser.rs)"]
        ROUTER["MidiRouter\n(router.rs)"]
        LEARN["MidiLearnManager\n(learn.rs)"]
        
        WASAPI_SESS["WASAPI Audio Engine\n(sessions.rs / wasapi.rs)"]
        WASAPI_DEV["Audio Endpoints & PolicyConfig\n(devices.rs / policy_config.rs)"]
        WINRT_MEDIA["WinRT GSMTC Media\n(winrt.rs)"]
        SYS_RUNNER["Process & Shell Runner\n(runner.rs / process.rs)"]
        PROF_STORE["Profile Storage JSON\n(storage.rs)"]
        
        HUD_MGR["Volume HUD Overlay Controller\n(hud_window.rs)"]
        TRAY_MGR["System Tray\n(tray.rs)"]
    end

    subgraph WebView ["System WebView2 UI Runtime (ui/)"]
        BRIDGE["Tauri Bridge Adapter\n(tauri-bridge.js)"]
        WEBMIDI_SHIM["WebMIDI Shim\n(navigator.requestMIDIAccess)"]
        
        STORES["State Stores\n(app-state, channel-store, ui-store, profile-store)"]
        ACTIONS["Action Dispatchers\n(channel-actions, standalone-button-actions)"]
        RUNTIMES["Live Audio & Peak Runtimes\n(channel-button-runtime, standalone-button-runtime)"]
        
        VIEWS["UI Views & Renderers\n(channels.js, buttons.js, entity-editor.js, app.js)"]
        INTERNAL_LIBS["Internal UI Engines\n(fader-scroll, corner-bite)"]
        OVERLAYS["Overlay Windows\n(volume-hud, debug-panel)"]
    end

    MIDI_DEV -->|"Raw MIDI Packets (USB/DIN)"| MIDIR
    MIDIR -->|"Raw Bytes"| PARSER
    PARSER -->|"Parsed CC / PitchBend"| ROUTER
    PARSER -->|"Parsed CC / NoteOn"| LEARN
    
    ROUTER -->|"Direct Volume Change (<1ms)"| WASAPI_SESS
    ROUTER -->|"Trigger HUD Payload"| HUD_MGR
    
    MIDIR -.->|"IPC Event: midi:message"| BRIDGE
    LEARN -.->|"IPC Event: midi:learned"| BRIDGE
    
    BRIDGE --> WEBMIDI_SHIM
    WEBMIDI_SHIM --> VIEWS
    
    VIEWS --> ACTIONS
    ACTIONS -->|"IPC Invokes (44 Methods)"| Rust_Backend
    RUNTIMES -->|"Periodic get_audio_states"| WASAPI_SESS
    
    HUD_MGR -->|"Win32 Layered HWND"| OVERLAYS
```

---

## 5. Architectural Bottlenecks & Smells Audit

A comprehensive code audit across `src-tauri` (40 files) and `ui` (60+ files) uncovered critical bottlenecks, architectural smells, and performance degradation vectors:

### A. Backend & Systems Bottlenecks (`src-tauri/`)

1. **Unsound COM Interface Thread Sharing (`sessions.rs`)**:
   - `ComSendSync<T>(pub T)` blindly implements `unsafe impl Send for ComSendSync<T> {}` and `unsafe impl Sync for ComSendSync<T> {}` for raw COM interface pointers (`IAudioSessionManager2`).
   - In COM, interfaces are bound to their apartment threading model unless they implement the Free-Threaded Marshaler (`IMarshal`) and are agile. Arbitrary cross-thread calls risk `RPC_E_WRONG_THREAD` or silent memory corruption.
   - *Remediation*: Manage all COM interfaces on a dedicated MTA worker thread, or use Windows `RoGetAgileReference` / `IGlobalInterfaceTable` (GIT).

2. **Dangling Session Manager on Default Device Change (`sessions.rs`)**:
   - `CACHED_SESSION_MANAGER` is only invalidated when FaderDeck's internal `set_default_audio_device` command is invoked. If the user plugs/unplugs headphones, connects Bluetooth, or changes devices in Windows Settings, the cache holds a dead COM pointer, causing session volume adjustments to fail until restart.
   - *Remediation*: Implement `IMMNotificationClient` in Rust to handle `OnDefaultDeviceChanged` and automatically invalidate session manager caches.

3. **Hot-Path Driver Callback Stalling (`engine.rs`, `router.rs`, `sessions.rs`)**:
   - The OS MIDI driver callback (`midir` thread) executes synchronous COM session loops, process image queries, and Tauri IPC event emissions (`app.emit`).
   - `perf_baseline.rs` confirms that enumerating all WASAPI sessions and casting COM interfaces takes 0.5ms–2.0ms. Stalling the hardware MIDI thread leads to jitter, dropped packets, and input lag.
   - *Remediation*: The MIDI callback must strictly push incoming packets into a lock-free ring buffer (`crossbeam-channel` or `rtrb`) and return in <5 µs. A background audio worker thread consumes from the channel to adjust WASAPI volume.

4. **Synchronous WinRT Blocking (`media/winrt.rs`)**:
   - Asynchronous WinRT calls (`IAsyncOperation::get()`) are invoked synchronously (`.get().ok()`) inside command handlers and during session enumeration.
   - In `list_media_sessions()`, it loops over every active media session and calls `session.TryGetMediaPropertiesAsync()?.get()` sequentially. If a background media player (e.g. Spotify, Chrome) is suspended or slow, this blocks the backend thread pool for hundreds of milliseconds.
   - *Remediation*: Use asynchronous Tauri command handlers (`async fn`) with non-blocking async await, and cache media properties.

5. **Undocumented COM VTable Indexing (`audio/policy_config.rs`)**:
   - `policy_config.rs` invokes slot 12 of the raw vtable pointer of `IUnknown` to set the default audio endpoint. Slot offsets vary across Windows 10/11 revisions and can trigger Access Violations if proxy wrappers are returned.
   - *Remediation*: Implement a formal COM definition using `windows::core::interface!` or provide fallback CLSIDs for modern Windows builds.

6. **Non-Atomic Profile Disk Operations (`profile/storage.rs`)**:
   - `save_profile()` writes directly to the destination path using `fs::write()`. A crash or power cut mid-write truncates the file, causing permanent profile loss.
   - `list_profiles()` reads and parses the complete JSON contents of EVERY profile file on disk just to extract the `meta` object.
   - *Remediation*: Use atomic writes (write to `.tmp`, flush to disk, atomic `fs::rename`). Store profile metadata in a lightweight index or separate header.

7. **Window Maximization Reset Bug (`system/focus.rs`, `window/main_window.rs`)**:
   - When focusing windows, `ShowWindowAsync(hwnd, SW_RESTORE)` is unconditionally invoked. If the targeted application or FaderDeck itself was maximized, it is forcibly un-maximized to normal window dimensions.
   - *Remediation*: Check `IsIconic(hwnd)` (minimized) before restoring. If already visible and maximized (`IsZoomed(hwnd)`), use `SW_SHOW`.

8. **Hardcoded Machine Log Path (`main.rs`, `lib.rs`)**:
   - Windows event logging hardcodes `c:\projects\code\FaderDeck_rework\exit_reason.log`. On user installations, this path does not exist and throws permission errors.
   - *Remediation*: Route all logs through `tracing-subscriber` to `%LOCALAPPDATA%\FaderDeck\logs`.

---

### B. Frontend Architecture Bottlenecks (`ui/`)

1. **Massive "God" Files Violating Single Responsibility**:
   - **`entity-editor.js` (217 KB, 7,061 lines)**: Manages modal lifecycle, canvas/fader preview interactions, channel target assignment, process list filtering, audio device picker via IPC, custom MIDI CC mapping, key capture, action dispatch, icon picker, and re-implements channel preview rendering from scratch.
   - **`app.js` (96 KB, 3,226 lines)**: Encapsulates bootstrap logic, Bézier volume curve math with RAF physics simulator, pointer drag tracking, media dropdowns, context menus, and window controls.
   - **`buttons.js` (89 KB, 2,849 lines)**: Combines channel button rendering, standalone buttons, media player shell creation, layout edit overlays, and SVG builders.
   - **`channels.js` (72 KB, 2,600 lines)**: Merges channel strip DOM rendering, RAF fader drag tracker, pickup flash timers, audio runtime caching, and volume HUD trigger coordination.
   - **`midi-service.js` (64 KB, 2,418 lines)**: Combines 14-bit CC / NRPN stream parsing, WebMIDI polyfill, soft takeover pickup calculations, hardware LED byte-level IPC synchronization, and health pollers.
   - *Remediation*: Decompose into single-responsibility ES modules organized by domain (`features/editor/`, `features/mixer/`, `features/midi/`).

2. **Severe Code Duplication (>90%)**:
   - `channel-actions.js` (51 KB) and `standalone-button-actions.js` (39 KB) share >90% identical action dispatch logic (key repeat engines, media transport locks, app launchers, script runners).
   - `channel-button-runtime.js` (36 KB) and `standalone-button-runtime.js` (35 KB) share >95% identical meter smoothing, solo handling, and audio state polling.
   - *Remediation*: Consolidate into unified `button-actions.js` and `button-runtime.js` modules parameterized by button context.

3. **Excessive IPC Polling Overhead (~44 round-trips/second)**:
   - `channel-button-runtime.js` and `standalone-button-runtime.js` each run separate `setInterval` loops every **45ms** invoking `get_audio_states` across Tauri IPC.
   - Over 40 round-trip IPC invokes occur every second even when the system audio is completely silent, causing idle CPU utilization.
   - *Remediation*: Replace polling with backend push events (`audio:peaks-updated`) throttled to 30 Hz, emitted only when volume or peak changes exceed a perception threshold (e.g. 0.5 dB).

4. **DOM Thrashing via Full `innerHTML` Replacement & Cursor Restoration Hacks**:
   - In `entity-editor.js`, any change triggers a full `dom.main.innerHTML = renderButtonEditor()` string replacement.
   - Because replacing `innerHTML` destroys active input focus and cursor positions while typing, lines 6890–6925 implement a fragile hack: reading `selectionStart`/`selectionEnd`, wiping the DOM, and scheduling a `requestAnimationFrame` to re-focus and re-position the text cursor.
   - *Remediation*: Adopt targeted DOM attribute/subtree patching or lightweight reactive rendering (`uhtml` / `lit-html`) to preserve focus and eliminate layout thrashing.

5. **Global Scope Pollution & Unbundled Script Injection**:
   - `index.html` loads **42 unbundled `<script>` tags** exposing over 110 global variables on `window` (`window.appStore`, `window.channelModel`, `window.faderDeck`, etc.).
   - Module coordination relies on fragile timer polling (`setTimeout(..., 50)`) in `composition-root.js` and `tauri-bridge.js`.
   - *Remediation*: Introduce a lightweight build pipeline (Vite or Rollup) using standard ES modules (`import`/`export`), bundling, and minification.

6. **Monolithic CSS & Dormant Rules (`style.css` at 123 KB / 5,887 lines)**:
   - Contains duplicated `@import './fd-switch.css';` (also loaded via `<link>` in HTML).
   - Contains >500 lines of dead CSS targeting the parked layout editor.
   - *Remediation*: Split into domain stylesheets (`mixer.css`, `editor.css`, `toolbar.css`, `dropdown.css`) and purge dormant layout editor selectors.

7. **Accessibility (a11y) Gaps**:
   - Custom faders are implemented as `<div>` elements without `role="slider"`, `tabindex="0"`, `aria-valuenow`, or keyboard listeners (`ArrowUp`/`ArrowDown`).
   - Modals lack focus traps (tabbing cycles into hidden background elements).
   - *Remediation*: Add ARIA slider semantics, keyboard step adjustments, and focus trapping to modal dialogs.

---

### C. Build, Packaging & Dependency Bottlenecks

1. **Embedded Asset Bloat in Binary (~258 KB)**:
   - In `tauri.conf.json`, `"frontendDist": "../ui"` causes Tauri to bundle **all** files in `ui/` into the compiled binary.
   - Uncompressed Markdown documentation (`scroll-lib/ARCHITECTURE.md`, `corner-bite/README.md`, `FDDropdown.md`), unit test suites (`corner-bite/test/`, `scroll-lib/test/`), and interactive demos (`corner-bite/demo/`) are baked directly into `faderdeck.exe`.
   - *Remediation*: Point `frontendDist` to a dedicated `dist/` directory produced by a build step, or exclude `.md`, `test/`, and `demo/` folders.

2. **Unnecessary Crate & Over-Permissive Capabilities**:
   - `tauri-plugin-opener = "2"` is compiled and initialized with `opener:default` capability, but is **never used** (URLs are launched via native `ShellExecuteW`).
   - `capabilities/default.json` grants identical high-level permissions (`dialog:default`, `opener:default`, `core:window:default`) to the transparent, click-through `volume-hud` overlay window.
   - *Remediation*: Remove `tauri-plugin-opener`. Create a minimal, isolated capability for `volume-hud` granting only `core:event:listen`.

3. **Crate Duplication & Version Desynchronization**:
   - `dirs = "5"` in `Cargo.toml` conflicts with Tauri's `dirs = "6"`, causing duplicate compilation of `dirs` and `dirs-sys`.
   - `version.json` specifies `0.8.5b`, while `Cargo.toml` and `tauri.conf.json` specify `0.8.3`. Windows file properties report `0.8.3`, while the UI displays `0.8.5b`.
   - *Remediation*: Bump to `dirs = "6"`. Align all versions to a single source of truth validated in `build.rs`.

---

## 6. Modernization & Optimization Roadmap

```mermaid
flowchart LR
    subgraph P1 ["Phase 1: Backend Hardening"]
        P1_A["Decouple MIDI Driver Callback\n(Lock-Free Ring Buffer)"]
        P1_B["COM Apartment Safety\n(MTA Worker / Agile Refs)"]
        P1_C["IMMNotificationClient\n(Auto Invalidate Device Caches)"]
        P1_D["Atomic Profile File Writes\n(Safe fs::rename)"]
    end

    subgraph P2 ["Phase 2: Build & Packaging"]
        P2_A["Vite / Rollup Pipeline\n(Bundle & Minify <250KB)"]
        P2_B["Exclude Tests/Docs from Binary\n(Shrink .exe ~258KB)"]
        P2_C["Remove Unused Plugins\n(Prune tauri-plugin-opener)"]
        P2_D["Single Version Truth\n(Align 0.8.5)"]
    end

    subgraph P3 ["Phase 3: Frontend Modernization"]
        P3_A["Decompose entity-editor.js\n(6 Focused Modules)"]
        P3_B["Merge Duplicate Actions & Runtimes\n(Eliminate 90% Duplication)"]
        P3_C["Unified Reactive Store\n(Micro-Zustand / Signals)"]
        P3_D["Targeted DOM Patching\n(Eliminate innerHTML Hacks)"]
    end

    subgraph P4 ["Phase 4: IPC Optimization"]
        P4_A["Event-Driven Audio Metering\n(Eliminate 45ms Polling)"]
        P4_B["Batched MIDI Output IPC\n(Single Array Flush)"]
        P4_C["Typed IPC Structs\n(Zero-Cost DTOs)"]
    end

    P1 --> P2
    P2 --> P3
    P3 --> P4
```

---

## 7. Core Architecture & Subsystems Reference

### A. Windows WASAPI Audio Engine (`src-tauri/src/audio/`)
- All audio control is implemented in pure Rust via Win32 COM interfaces (`IMMDeviceEnumerator`, `IAudioEndpointVolume`, `IAudioSessionEnumerator`, `ISimpleAudioVolume`).
- Default playback/recording device switching is handled via the undocumented COM interface `IPolicyConfigVista` (CLSID `{294935ce-f637-4e7c-a41b-ab255460b862}`).
- **Safety Rule**: Every Win32 process handle obtained via `OpenProcess` must be explicitly closed using `CloseHandle` to guarantee zero handle leaks.

### B. Hardware MIDI Engine (`src-tauri/src/midi/`)
- The `midir` thread runs asynchronously in the background.
- **Direct Routing**: Moving a hardware fader invokes WASAPI volume adjustment directly, bypassing the Web engine for low latency.
- Supports 7-bit CC, 14-bit high-resolution CC pairs, Pitch Bend, Note On/Off, and MIDI Feedback (LED/motorized faders).

### C. Window Management & Volume HUD (`src-tauri/src/window/`)
- **Main Window**: Frameless window (`decorations: false`). Closes to the system tray.
- **Single System Tray**: Created exclusively in `src-tauri/src/lib.rs` / `tray.rs` via `TrayIconBuilder`. Do NOT add `"trayIcon"` to `tauri.conf.json`, as this produces a duplicate tray icon.
- **Volume HUD**: Transparent, click-through overlay (`WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`). It must never steal input focus from fullscreen games. Do not resize or move this window continuously during fader ticks; update only its internal HTML/CSS.

### D. Frontend & WebView2 Integration (`ui/`)
- `ui/js/adapters/tauri-bridge.js` exposes `window.faderDeck` implementing all 44 IPC contract methods and polyfills W3C WebMIDI (`navigator.requestMIDIAccess`).
- **CSP & Click Invariant**:
  - Do NOT use inline HTML `onclick="..."` attributes. Modern WebView2 CSP blocks them. Always bind events via `addEventListener` in JavaScript.
  - All interactive elements inside `.toolbar` must retain `-webkit-app-region: no-drag` in `style.css` so that Windows does not intercept clicks as window dragging.

### E. Custom Scrollbars Engine (`ui/scroll-lib/`, `fader-scroll`)
- **Documentation**: See [`ui/scroll-lib/README.md`](ui/scroll-lib/README.md) and [`ui/scroll-lib/ARCHITECTURE.md`](ui/scroll-lib/ARCHITECTURE.md).
- **Mandatory Usage**: All custom scrolling containers across FaderDeck views must be powered by `fader-scroll`. Ad-hoc native scrollbar styling (`::-webkit-scrollbar*`, `scrollbar-width`, `scrollbar-color`, `scrollbar-gutter`) is strictly prohibited.
- **Unified Bridge**: Always import and initialize via [`ui/js/fader-scroll-bridge.js`](ui/js/fader-scroll-bridge.js) (or access `window.faderScroll` for non-module scripts). The bridge configures application defaults and presets (e.g. `preset: 'thin'`).
- **Layout Invariant (Manual Host Wrapping)**:
  - Flexbox and Grid layouts, or elements with explicit layout sizing (`flex: 1`, `height: 100%`, `position: absolute/fixed`), must **not** rely on `fader-scroll`'s auto-wrapping fallback.
  - Explicitly wrap the scrolling element in a host: `<div class="some-panel-host sb-host"><div class="some-panel-viewport" data-scroll="y">...</div></div>`. Transfer layout-governing properties (`flex`, `height`, `min-height`) to the `.sb-host` wrapper and set the scrolling viewport to `width: 100%; height: 100%; min-height: 0;`.
- **Dynamic Lifecycle**:
  - Dynamically created or re-rendered views (e.g. dropdown panels, entity editor sub-panels, modal dialogs) must invoke `destroy()` on their `fader-scroll` instance before tearing down or rebuilding DOM nodes to avoid detached RAF loops or memory leaks.

### F. Concave & Inverted Fillets Engine (`ui/corner-bite/`, `corner-bite`)
- **Documentation**: See [`ui/corner-bite/README.md`](ui/corner-bite/README.md) and [`ui/corner-bite/ARCHITECTURE.md`](ui/corner-bite/ARCHITECTURE.md).
- **Mandatory Usage**: Whenever designing or implementing concave/inverted fillets (inner rounded corners), joined block contours (e.g. sidebars merging into header/player panels), or animated morphing polygons, **must** use `corner-bite`.
- **Prohibited Hacks**: Do not implement inverted corners via pseudo-elements (`::before`/`::after` with negative border-radii), background-image radial gradients, or hardcoded static SVG corner masks.
- **Core APIs**:
  - `attach(element, options)`: Single element or polygon contour.
  - `joinShapes([el1, el2], options)`: Merges separate DOM elements into a single continuous outline with concave fillets at intersections.
  - `glue(containerSelector, options)`: Automatically discovers and joins child elements with `[data-concave-part]`.
  - `animate(controller, targetGeometry, options)`: Smoothly interpolates geometry coordinates while keeping fillets mathematically exact every frame.
- **Lifecycle**: Always invoke `controller.destroy()` when tearing down parent components.

---

## 8. IPC Contract Reference (44 Methods)

The complete native IPC contract implemented in `src-tauri/src/commands/` and bridged in `ui/js/adapters/tauri-bridge.js`:

| Category | IPC Command | Signature & Description |
|---|---|---|
| **Audio** | `get_audio_applications` | `() -> { applications: AudioApplication[] }`<br>Returns running processes merged with active audio sessions. |
| | `list_running_applications` | `() -> { applications: ProcessInfo[] }`<br>Toolhelp32 snapshot of active processes with window titles. |
| | `get_audio_states` | `(processNames: string[]) -> { applications: AudioState[] }`<br>Query volume, mute, and peak meters for given processes. |
| | `set_app_volume` | `(processName: string, volume: f64) -> SetVolumeResult`<br>Adjust master volume or individual session volume (0.0–100.0). |
| | `set_app_volume_batch` | `(volumeMap: Record<string, f64>) -> { updatedCount: number }`<br>Batch volume adjustment for multiple applications. |
| | `toggle_app_mute` | `(processName: string) -> SetMuteResult`<br>Toggle mute state for process or master. |
| | `set_app_mute` | `(processName: string, muted: boolean) -> SetMuteResult`<br>Explicitly mute or unmute process or master. |
| | `list_audio_devices` | `(flow?: 'input' \| 'output' \| 'all') -> DeviceListResult`<br>Enumerate active audio endpoints with volume and default status. |
| | `set_audio_device_volume`| `(deviceId: string, volume: f64) -> { success: boolean }`<br>Set hardware endpoint volume scalar. |
| | `set_audio_device_mute` | `(deviceId: string, muted: boolean) -> { success: boolean }`<br>Mute or unmute hardware endpoint. |
| | `set_default_audio_device`| `(deviceId: string, flow?: string) -> { success: boolean }`<br>Switch default Windows endpoint via IPolicyConfigVista. |
| **Profile** | `save_profile` | `(name: string, data: Profile) -> ProfileOperationResult`<br>Normalize and persist profile JSON to AppData. |
| | `load_profile` | `(name: string) -> ProfileOperationResult`<br>Load and validate profile JSON from AppData. |
| | `list_profiles` | `() -> ProfileOperationResult`<br>List all saved profile files with metadata and timestamps. |
| | `delete_profile` | `(name: string) -> ProfileOperationResult`<br>Remove profile file from disk. |
| | `rename_profile` | `(fromName: string, toName: string) -> ProfileOperationResult`<br>Rename profile on disk and update internal meta name. |
| | `import_profile` | `(filePath: string, options?: ImportOptions) -> ProfileOperationResult`<br>Import profile with user script safety scanning. |
| | `get_profile_template` | `(options?: { name?: string, channelCount?: number }) -> Profile`<br>Generate fresh default profile structure. |
| | `get_profiles_directory` | `() -> string`<br>Return absolute directory path where profiles are stored. |
| | `open_profiles_folder` | `() -> void`<br>Open AppData profiles directory in Windows Explorer. |
| | `show_profile_in_folder`| `(profilePath: string) -> void`<br>Highlight specific profile file in Windows Explorer. |
| | `pick_profile_file` | `() -> { success: boolean, path?: string }`<br>Open native file dialog filtering for `.json`. |
| | `pick_action_file` | `(mode: 'app' \| 'script') -> { success: boolean, path?: string }`<br>Open native file dialog for `.exe`, `.bat`, `.ps1`, etc. |
| **System** | `get_focused_application`| `() -> { application: FocusedApplication }`<br>Query active foreground window and process. |
| | `launch_app` | `(filePath: string) -> LaunchResult`<br>Spawn application via Win32 ShellExecuteW. |
| | `run_user_script` | `(filePath: string) -> LaunchResult`<br>Execute `.bat`, `.cmd`, `.ps1`, `.vbs` with injection protection. |
| | `set_process_window_visibility` | `(processName: string, visible?: boolean) -> VisibilityResult`<br>Show/hide application main window via Win32 API. |
| | `send_key` | `(key: string, targetHint?: string) -> SendKeyResult`<br>Synthesize virtual keyboard input via SendInput. |
| | `get_application_icons` | `(applicationPaths: string[]) -> { icons: Record<string, string> }`<br>Extract 32x32 GDI icons as base64 PNG data URLs. |
| | `get_app_info` | `() -> AppInfo`<br>Return version, channel badge, and GitHub URLs. |
| | `check_for_updates` | `() -> { updateAvailable: boolean }`<br>Query update status. |
| | `open_external_url` | `(targetUrl: string) -> { success: boolean }`<br>Sanitize and open HTTP/HTTPS URL in default browser. |
| | `show_volume_hud` | `(payload: HudPayload) -> void`<br>Trigger click-through Volume HUD popup with auto-hide. |
| | `toggle_devtools` | `() -> { isOpen: boolean }`<br>Open/close WebView2 devtools (debug builds). |
| | `toggle_debug_panel` | `() -> { visible: boolean }`<br>Toggle diagnostics debug panel. |
| | `notify_developer_mode_changed` | `() -> void`<br>Notify backend of developer mode switch. |
| | `set_close_to_tray_enabled` | `(enabled: boolean) -> void`<br>Configure window close behavior (minimize vs terminate). |
| | `exit_app` | `() -> void`<br>Cleanly terminate FaderDeck process. |
| | `window_control` | `(action: 'minimize' \| 'maximize' \| 'close') -> void`<br>Frameless window caption bar controls. |
| **Media** | `send_media_transport` | `(command: string, targetAppId?: string) -> MediaTransportResult`<br>GSMTC WinRT transport (play, pause, next, prev, stop). |
| | `list_media_sessions` | `() -> { sessions: MediaSessionItem[] }`<br>Enumerate active media sessions (artist, title, playing status). |
| | `get_media_session_state`| `(targetAppId?: string) -> { session: MediaSessionItem }`<br>Get playback status of specific media session. |
| | `set_media_repeat_mode`| `(mode: string, targetAppId?: string) -> void`<br>Set repeat mode for active media player. |
| | `set_media_option` | `(command: string, enabled: boolean, targetAppId?: string) -> void`<br>Set media options (shuffle, mute). |
| **MIDI** | `midi_list_ports` | `() -> { inputs: MidiPortInfo[], outputs: MidiPortInfo[] }`<br>Enumerate physical and virtual MIDI endpoints. |
| | `midi_select_input` | `(portId: string) -> { success: boolean }`<br>Connect hardware MIDI input endpoint. |
| | `midi_select_output` | `(portId: string) -> { success: boolean }`<br>Connect hardware MIDI output endpoint for feedback/LEDs. |
| | `midi_send_output` | `(bytes: number[]) -> { success: boolean }`<br>Transmit raw MIDI bytes to hardware output. |
| | `midi_learn_start` | `(targetType: string, targetId: string) -> { success: boolean }`<br>Activate MIDI mapping auto-detection mode. |
| | `midi_learn_cancel` | `() -> { success: boolean }`<br>Cancel active MIDI learn session. |

### Event Channels (Backend -> Frontend)

| Event Name | Direction | Payload Structure | Purpose |
|---|---|---|---|
| `app:focus-state` | Backend -> UI | `{ hasFocus: boolean, application: FocusedApp }` | Emitted every 250ms on active window change. |
| `midi:message` | Backend -> UI | `{ raw: number[], parsed: MidiParsedMessage, portId: string }` | Stream of hardware MIDI bytes for UI visualizers. |
| `midi:learned` | Backend -> UI | `{ mapping: MidiMapping, targetType: string, targetId: string }` | Emitted when MIDI Learn captures an input event. |
| `volume-hud:update`| Backend -> HUD | `HudPayload` (title, subtitle, volume, muted, presentation) | Transmits volume and meter info to HUD overlay. |
| `volume-hud:visibility`| Backend -> HUD | `{ visible: boolean }` | Drives HUD window fade-in and auto-hide fade-out. |

---

## 9. Verification & Build Commands

Always run these commands from `c:\projects\code\FaderDeck_rework\src-tauri`:

1. **Run Backend Test Suite**:
   ```powershell
   & "$env:USERPROFILE\.cargo\bin\cargo.exe" test
   ```
   All unit and integration tests must pass.

2. **Run Performance Baseline Benchmark**:
   ```powershell
   & "$env:USERPROFILE\.cargo\bin\cargo.exe" test --test perf_baseline -- --nocapture
   ```
   Validates WASAPI session enumeration timings and HUD dispatch latency.

3. **Compile Standalone Release Executable**:
   ```powershell
   taskkill /F /IM faderdeck.exe /T
   & "$env:USERPROFILE\.cargo\bin\cargo.exe" build --release
   ```
   Output: `src-tauri\target\release\faderdeck.exe` (~3.4 MB).

4. **Remote Debugging (WebView2 CDP)**:
   - Run `faderdeck.exe` with `--remote-debugging-port=9222`.
   - Inspect console logs, network roundtrips, or evaluate DOM via Chrome / Edge at `http://localhost:9222`.
