use serde_json::Value;
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_shell::ShellExt;

#[tauri::command]
fn get_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

#[tauri::command]
fn window_minimize(window: Window) -> Result<(), String> {
    window.minimize().map_err(|err| err.to_string())
}

#[tauri::command]
fn window_maximize(window: Window) -> Result<(), String> {
    let is_maximized = window.is_maximized().map_err(|err| err.to_string())?;
    if is_maximized {
        window.unmaximize().map_err(|err| err.to_string())
    } else {
        window.maximize().map_err(|err| err.to_string())
    }
}

#[tauri::command]
fn window_close(window: Window) -> Result<(), String> {
    window.close().map_err(|err| err.to_string())
}

#[tauri::command]
fn shell_open_external(app: AppHandle, url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:")) {
        return Err(format!("Blocked unsupported external URL scheme: {url}"));
    }
    app.shell().open(url, None).map_err(|err| err.to_string())
}

/// Bridge dispatcher for Electron IPC channels that are still being ported to Rust/Tauri v2.
/// Returns an explicit error for unported Node/mpv domains instead of silently faking success.
#[tauri::command]
fn ipc_invoke(app: AppHandle, channel: String, args: Vec<Value>) -> Result<Value, String> {
    match channel.as_str() {
        "window:minimize" => {
            if let Some(window) = app.get_webview_window("main") {
                window.minimize().map_err(|err| err.to_string())?;
            }
            Ok(Value::Null)
        }
        "window:maximize" => {
            if let Some(window) = app.get_webview_window("main") {
                let is_maximized = window.is_maximized().map_err(|err| err.to_string())?;
                if is_maximized {
                    window.unmaximize().map_err(|err| err.to_string())?;
                } else {
                    window.maximize().map_err(|err| err.to_string())?;
                }
            }
            Ok(Value::Null)
        }
        "window:close" => {
            if let Some(window) = app.get_webview_window("main") {
                window.close().map_err(|err| err.to_string())?;
            }
            Ok(Value::Null)
        }
        "shell:openExternal" => {
            let url = args
                .first()
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing URL argument for shell:openExternal".to_string())?;
            shell_open_external(app, url.to_string())?;
            Ok(Value::Null)
        }
        _ => Err(format!(
            "Not yet implemented in Tauri v2 backend: {channel}"
        )),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            get_platform,
            window_minimize,
            window_maximize,
            window_close,
            shell_open_external,
            ipc_invoke,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ArchiveTune Tauri v2 shell");
}
