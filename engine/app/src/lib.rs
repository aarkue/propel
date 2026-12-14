//! Tauri target: runs the engine in a native desktop window.
//!
//! Commands mirror the wasm exports and match the frontend's `createTauriBackend`
//! (apps/studio/src/backends/tauri.ts). The same built studio `dist/` is embedded via
//! `frontendDist` in tauri.conf.json.

// A shipped app can't assume the user has a matching libduckdb. `dev` is set by tauri-build for
// `tauri dev` (also with --release), and unset for `tauri build`.
#[cfg(all(not(dev), not(feature = "duckdb-bundled")))]
compile_error!("`tauri build` needs `--features duckdb-bundled` (statically linked DuckDB)");

use std::fs::File;
use std::io::Write;
use std::str::FromStr;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

use backend_shared::process_mining::bindings::RegistryItemKind;
use backend_shared::{Backend, ExtendedAppState};

// Force-link the open app-bindings crate so its registry entries are included. `extern crate` alone
// is dropped at opt-level 3 (its objects are never referenced); the #[used] anchor to a real symbol
// pulls the crate and all its inventory registrations.
extern crate app_bindings;
#[used]
static _FORCE_LINK_APP_BINDINGS: fn() -> String = app_bindings::app_ping;

struct TauriBackend<'b, 's> {
    app: &'b AppHandle,
    state: &'b State<'s, ExtendedAppState>,
}

impl<'b, 's> TauriBackend<'b, 's> {
    fn new(app: &'b AppHandle, state: &'b State<'s, ExtendedAppState>) -> Self {
        Self { app, state }
    }
}

impl Backend for TauriBackend<'_, '_> {
    fn get_state(&self) -> &ExtendedAppState {
        self.state
    }
    fn emit<S: Serialize + Clone>(&self, name: &str, data: S) -> Result<(), String> {
        self.app.emit(name, data).map_err(|e| e.to_string())
    }
}

/// Paths the app was launched to open (OS file association / CLI args / macOS "Opened" events).
/// Drained by `get_initial_files` once the frontend is ready to import them.
#[derive(Default)]
struct InitialFiles(Mutex<Vec<String>>);

/// Resolve a launch argument to an existing file path. Accepts plain paths and `file://` URLs;
/// skips flags and anything that is not an existing file.
fn arg_to_file_path(arg: &str) -> Option<String> {
    if arg.starts_with('-') {
        return None;
    }
    let path = if arg.starts_with("file://") {
        tauri::Url::parse(arg)
            .ok()?
            .to_file_path()
            .ok()?
            .to_string_lossy()
            .to_string()
    } else {
        arg.to_string()
    };
    std::path::Path::new(&path).is_file().then_some(path)
}

/// Drain the paths the app was launched with (see [`InitialFiles`]). Empty after the first call
/// (or when launched without files), so the frontend can poll it on startup without re-importing.
#[tauri::command]
fn get_initial_files(state: State<'_, InitialFiles>) -> Vec<String> {
    state
        .0
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default()
}

#[tauri::command]
async fn execute_binding(
    app: AppHandle,
    function_id: String,
    args: Value,
    output_name: Option<String>,
    job: Option<String>,
) -> Result<Value, String> {
    // Long bindings (alignments, discovery) run on a blocking thread so they do not stall the
    // async runtime that serves the other commands.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ExtendedAppState>();
        let backend = TauriBackend::new(&app, &state);
        let bytes = backend_shared::execute_binding(
            &backend,
            &function_id,
            &args,
            output_name.as_deref(),
            job.as_deref(),
        )?;
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_job(app: AppHandle, state: State<'_, ExtendedAppState>, job: String) {
    backend_shared::cancel_job(&TauriBackend::new(&app, &state), &job);
}

#[tauri::command]
async fn get_all_objects_with_type(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
) -> Result<Vec<backend_shared::ObjectInfo>, String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::get_objects_with_type(&backend)
}

#[tauri::command]
async fn list_functions() -> Result<Value, String> {
    serde_json::to_value(backend_shared::list_functions()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_all_item_kinds() -> Result<Value, String> {
    serde_json::to_value(backend_shared::get_all_item_kinds()?).map_err(|e| e.to_string())
}

#[tauri::command]
async fn load_item_bytes(
    app: AppHandle,
    id: String,
    item_kind: String,
    data: Vec<u8>,
    format: String,
) -> Result<(), String> {
    let kind = RegistryItemKind::from_str(&item_kind)
        .map_err(|_| format!("Unknown item kind: {item_kind}"))?;
    // A large import runs for a while; like bindings, off the async runtime.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ExtendedAppState>();
        let backend = TauriBackend::new(&app, &state);
        backend_shared::load_item_bytes(&backend, id, &kind, &data, &format)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Returns [`tauri::ipc::Response`] rather than `Vec<u8>`: Tauri serialises a command's return
/// value as JSON, so a byte vector would cross the IPC boundary as an array of integers -- several
/// times the size, built and parsed one element at a time. An exported log is exactly the payload
/// where that matters. `Response` carries the bytes as a binary body instead.
#[tauri::command]
async fn export_object(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    name: String,
    format: String,
) -> Result<tauri::ipc::Response, String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::export_object(&backend, &name, &format).map(tauri::ipc::Response::new)
}

/// Writes the export where the user picked instead of returning it: the bundled format's
/// uncompressed form is a directory, which has no byte stream, and even for the single-file
/// formats this keeps a large log from crossing IPC at all.
#[tauri::command]
async fn export_object_to_path(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    name: String,
    format: String,
    path: String,
) -> Result<(), String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::export_object_to_path(&backend, &name, &format, &path)
}

#[tauri::command]
async fn unload_object(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    name: String,
) -> Result<(), String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::unload_object(&backend, name)
}

#[tauri::command]
async fn set_object_label(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    id: String,
    label: Option<String>,
) -> Result<(), String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::set_object_label(&backend, id, label)
}

#[tauri::command]
async fn load_artifact_bytes(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    id: String,
    kind: String,
    data: Vec<u8>,
    format: String,
) -> Result<(), String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::load_artifact_bytes(&backend, id, &kind, &data, &format)
}

#[tauri::command]
async fn list_artifacts(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
) -> Result<Vec<backend_shared::ObjectInfo>, String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::list_artifacts(&backend)
}

#[tauri::command]
async fn get_artifact(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    id: String,
) -> Result<Value, String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::get_artifact(&backend, &id)
}

#[tauri::command]
async fn unload_artifact(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    id: String,
) -> Result<(), String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::unload_artifact(&backend, id)
}

#[tauri::command]
async fn export_artifact(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    id: String,
    format: String,
) -> Result<Vec<u8>, String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::export_artifact(&backend, &id, &format)
}

#[tauri::command]
async fn load_artifact_path(
    app: AppHandle,
    state: State<'_, ExtendedAppState>,
    id: String,
    kind: String,
    path: String,
) -> Result<(), String> {
    let backend = TauriBackend::new(&app, &state);
    backend_shared::load_artifact_path(&backend, id, &kind, &path)
}

#[tauri::command]
async fn load_item_path(
    app: AppHandle,
    id: String,
    item_kind: String,
    path: String,
) -> Result<(), String> {
    let kind = RegistryItemKind::from_str(&item_kind)
        .map_err(|_| format!("Unknown item kind: {item_kind}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ExtendedAppState>();
        let backend = TauriBackend::new(&app, &state);
        backend_shared::load_item_path(&backend, id, &kind, &path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct FileHead {
    text: String,
    /// Whether `text` is the whole file.
    complete: bool,
}

/// The start of a file, so formats that share an extension can be told apart by their content.
#[tauri::command]
async fn read_file_head(path: String, max_bytes: u64) -> Result<FileHead, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        let mut buf = Vec::new();
        File::open(&path)
            .and_then(|f| f.take(max_bytes + 1).read_to_end(&mut buf))
            .map_err(|e| e.to_string())?;
        let complete = buf.len() as u64 <= max_bytes;
        buf.truncate(max_bytes as usize);
        Ok(FileHead {
            text: String::from_utf8_lossy(&buf).into_owned(),
            complete,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_bytes(app: AppHandle, data: Vec<u8>, filename: String) -> Result<(), String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let path = dir.join(&filename);
    File::create(&path)
        .map_err(|e| e.to_string())?
        .write_all(&data)
        .map_err(|e| e.to_string())?;
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(())
}

// AppImage's bundled libwayland-client blanks the webview on Wayland (EGL_BAD_PARAMETER); re-exec
// once with the host lib preloaded. tauri-apps/tauri#11790.
#[cfg(all(desktop, target_os = "linux"))]
fn fix_appimage_wayland() {
    use std::os::unix::process::CommandExt;
    use std::path::Path;

    let appimage = std::env::var_os("APPIMAGE").is_some() || std::env::var_os("APPDIR").is_some();
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
        || std::env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland");
    if !appimage
        || !wayland
        || std::env::var_os("LD_PRELOAD").is_some()
        || std::env::var_os("PROPEL_WAYLAND_PRELOAD_DONE").is_some()
    {
        return;
    }

    let is_elf64 = |p: &Path| {
        use std::io::Read;
        let mut hdr = [0u8; 5];
        std::fs::File::open(p)
            .and_then(|mut f| f.read_exact(&mut hdr).map(|_| hdr))
            .is_ok_and(|h| &h[..4] == b"\x7fELF" && h[4] == 2)
    };
    const CANDIDATES: &[&str] = &[
        "/usr/lib/x86_64-linux-gnu/libwayland-client.so.0",
        "/usr/lib64/libwayland-client.so.0",
        "/usr/lib/libwayland-client.so.0",
        "/lib/x86_64-linux-gnu/libwayland-client.so.0",
        "/lib64/libwayland-client.so.0",
    ];
    let Some(host) = CANDIDATES
        .iter()
        .map(Path::new)
        .find(|p| p.exists() && is_elf64(p))
    else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    // exec() returns only on failure; fall through unpreloaded.
    let _ = std::process::Command::new(exe)
        .args(std::env::args_os().skip(1))
        .env("LD_PRELOAD", host)
        .env("PROPEL_WAYLAND_PRELOAD_DONE", "1")
        .exec();
}

/// Every path of the last native file drop. On Linux, WebKitGTK gives the page only the first
/// path of a multi-file drop (`dataTransfer.files` is empty, `text/uri-list` reads as ""), while
/// GTK's `drag-data-received` on the webview carries them all.
#[derive(Default)]
struct DroppedPaths(Mutex<Vec<String>>);

/// The paths of the last native file drop, cleared on read. Empty where the platform records none.
#[tauri::command]
fn take_dropped_paths(state: State<'_, DroppedPaths>) -> Vec<String> {
    state.0.lock().map(|mut g| std::mem::take(&mut *g)).unwrap_or_default()
}

#[derive(serde::Serialize)]
struct LlmResponse {
    status: u16,
    body: String,
}

/// A request of the blueprint assistant to a language model provider, for providers that refuse
/// requests from the webview (no CORS headers). Only `https` and `http` on localhost are allowed.
#[tauri::command]
async fn llm_request(
    url: String,
    method: String,
    headers: std::collections::HashMap<String, String>,
    body: Option<String>,
) -> Result<LlmResponse, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    let loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && loopback) {
        return Err(format!("Refusing to call {url}: only https, or http on localhost"));
    }
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder().build().map_err(|e| e.to_string())?;
    let mut request = match method.as_str() {
        "GET" => client.get(parsed),
        "POST" => client.post(parsed),
        other => return Err(format!("Unsupported method {other}")),
    };
    for (k, v) in &headers {
        request = request.header(k, v);
    }
    if let Some(body) = body {
        request = request.body(body);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status().as_u16();
    let body = response.text().await.map_err(|e| e.to_string())?;
    Ok(LlmResponse { status, body })
}

/// Records each native drop onto `window`'s webview into `DroppedPaths`. Only listens: WebKitGTK
/// still handles the drop and the page still gets its `drop` event, after this has run.
#[cfg(target_os = "linux")]
fn record_native_drops(window: &tauri::WebviewWindow) {
    use gtk::prelude::WidgetExt;
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |webview| {
        webview
            .inner()
            .connect_drag_data_received(move |_, _, _, _, data, _, _| {
                let paths: Vec<String> = data
                    .uris()
                    .iter()
                    .filter_map(|u| arg_to_file_path(u))
                    .collect();
                if let Ok(mut g) = app.state::<DroppedPaths>().0.lock() {
                    *g = paths;
                }
            });
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(desktop, target_os = "linux"))]
    fix_appimage_wayland();

    // Keep WebKitGTK (Linux) GPU compositing ON for fast pan/zoom/edge animation.
    // The blurry reactflow we used to fix with WEBKIT_DISABLE_COMPOSITING_MODE=1 was caused by
    // `backdrop-filter` (radix translucent panels + some viewer CSS): WebKitGTK renders the
    // composited region behind such an element blurry. Fixed at the source (solid panels,
    // backdrop-filter removed from viewers), so we no longer disable compositing.
    // Set WEBKIT_DISABLE_COMPOSITING_MODE=1 before launch only as a slow last resort.

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init());
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder
        .setup(|app| {
            app.manage(ExtendedAppState::default());
            // OS file association / CLI: on Linux & Windows the launch file paths arrive as process
            // args. (macOS delivers them via the `Opened` run event, handled below.)
            #[cfg(any(windows, target_os = "linux"))]
            let initial: Vec<String> = std::env::args()
                .skip(1)
                .filter_map(|a| arg_to_file_path(&a))
                .collect();
            #[cfg(not(any(windows, target_os = "linux")))]
            let initial: Vec<String> = Vec::new();
            app.manage(InitialFiles(Mutex::new(initial)));
            app.manage(DroppedPaths::default());
            #[cfg(target_os = "linux")]
            for window in app.webview_windows().values() {
                record_native_drops(window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            execute_binding,
            cancel_job,
            get_all_objects_with_type,
            list_functions,
            get_all_item_kinds,
            load_item_bytes,
            export_object,
            export_object_to_path,
            unload_object,
            set_object_label,
            load_artifact_bytes,
            list_artifacts,
            get_artifact,
            unload_artifact,
            export_artifact,
            load_artifact_path,
            load_item_path,
            save_bytes,
            read_file_head,
            get_initial_files,
            take_dropped_paths,
            llm_request,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // macOS/iOS deliver "Open with" files at runtime via the Opened event. Append them and
            // notify the frontend, which re-polls `get_initial_files`.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = &_event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                if !paths.is_empty() {
                    if let Ok(mut g) = _app.state::<InitialFiles>().0.lock() {
                        g.extend(paths);
                    }
                    let _ = _app.emit("initial-files-changed", ());
                }
            }
        });
}
