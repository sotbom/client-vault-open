//! Handing a finished file to another app (Android only: SharePlugin.kt).
//! On a computer the page saves the file and opens its folder instead.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Piece {
    name: String,
    data: String,
    first: bool,
    #[serde(rename = "type")]
    kind: String,
    to: String,
    text: String,
}

#[tauri::command]
pub async fn share_apps(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    run(&app, "apps", Piece::default())
}

#[tauri::command]
pub async fn share_put(app: tauri::AppHandle, piece: Piece) -> Result<(), String> {
    run(&app, "put", piece).map(|_| ())
}

#[tauri::command]
pub async fn share_save(app: tauri::AppHandle, piece: Piece) -> Result<serde_json::Value, String> {
    run(&app, "save", piece)
}

#[tauri::command]
pub async fn share_send(app: tauri::AppHandle, piece: Piece) -> Result<(), String> {
    run(&app, "send", piece).map(|_| ())
}

#[cfg(target_os = "android")]
struct Share(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
fn run(app: &tauri::AppHandle, what: &str, piece: Piece) -> Result<serde_json::Value, String> {
    use tauri::Manager;
    app.state::<Share>()
        .0
        .run_mobile_plugin::<serde_json::Value>(what, piece)
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn run(_app: &tauri::AppHandle, _what: &str, _piece: Piece) -> Result<serde_json::Value, String> {
    Err("not on this device".into())
}

#[cfg(target_os = "android")]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::<tauri::Wry>::new("share")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.sotbom.clientvault", "SharePlugin")?;
            app.manage(Share(handle));
            Ok(())
        })
        .build()
}
