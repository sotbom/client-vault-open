//! Where a device keeps the vault key when the person chose a PIN or "only once".
//!
//! Windows: DPAPI ties it to the person's Windows account on this PC.
//! Android: a key in the Android Keystore (DeviceKeysPlugin.kt) that can't be
//! read out of the phone. Anywhere else there is no safe place, so the app
//! offers only the password.
//! The page sends and gets base64. Nothing is logged or written here.

#[tauri::command]
pub async fn key_available(app: tauri::AppHandle) -> bool {
    // A real round trip, so a broken key store is found before anyone relies on it.
    match store::seal(&app, "Y2xpZW50LXZhdWx0".into()) {
        Ok(sealed) => matches!(store::open(&app, sealed), Ok(back) if back == "Y2xpZW50LXZhdWx0"),
        Err(_) => false,
    }
}

#[tauri::command]
pub async fn key_seal(app: tauri::AppHandle, data: String) -> Result<String, String> {
    store::seal(&app, data)
}

#[tauri::command]
pub async fn key_open(app: tauri::AppHandle, data: String) -> Result<String, String> {
    store::open(&app, data)
}

#[tauri::command]
pub async fn key_forget(app: tauri::AppHandle) -> Result<(), String> {
    store::forget(&app)
}

#[cfg(target_os = "android")]
mod store {
    use serde::{Deserialize, Serialize};
    use tauri::{plugin::PluginHandle, AppHandle, Manager, Wry};

    pub struct Keys(pub PluginHandle<Wry>);
    #[derive(Serialize, Deserialize)]
    struct Data {
        data: String,
    }

    fn run(app: &AppHandle, what: &str, data: String) -> Result<String, String> {
        app.state::<Keys>()
            .0
            .run_mobile_plugin::<Data>(what, Data { data })
            .map(|d| d.data)
            .map_err(|e| e.to_string())
    }
    pub fn seal(app: &AppHandle, data: String) -> Result<String, String> {
        run(app, "seal", data)
    }
    pub fn open(app: &AppHandle, data: String) -> Result<String, String> {
        run(app, "open", data)
    }
    pub fn forget(app: &AppHandle) -> Result<(), String> {
        run(app, "forget", String::new()).map(|_| ())
    }
}

#[cfg(target_os = "android")]
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::<tauri::Wry>::new("device-keys")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.sotbom.clientvault", "DeviceKeysPlugin")?;
            app.manage(store::Keys(handle));
            Ok(())
        })
        .build()
}

#[cfg(windows)]
mod store {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use tauri::AppHandle;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    // Mixed into the protection, so other programs' DPAPI data can't be passed off as ours.
    const PURPOSE: &[u8] = b"com.sotbom.clientvault/device-key/v1";

    fn blob(b: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB {
            cbData: b.len() as u32,
            pbData: b.as_ptr() as *mut u8,
        }
    }

    fn call(input: &[u8], protect: bool) -> Result<Vec<u8>, String> {
        let (data, purpose) = (blob(input), blob(PURPOSE));
        let mut out = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        // SAFETY: both inputs outlive the call and are only read. On success
        // Windows gives a buffer of cbData bytes, copied and then freed here.
        unsafe {
            let ok = if protect {
                CryptProtectData(
                    &data,
                    std::ptr::null(),
                    &purpose,
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )
            } else {
                CryptUnprotectData(
                    &data,
                    std::ptr::null_mut(),
                    &purpose,
                    std::ptr::null(),
                    std::ptr::null(),
                    CRYPTPROTECT_UI_FORBIDDEN,
                    &mut out,
                )
            };
            if ok == 0 || out.pbData.is_null() {
                return Err("Windows could not protect or open this key".into());
            }
            let bytes = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
            std::ptr::write_bytes(out.pbData, 0, out.cbData as usize);
            LocalFree(out.pbData as _);
            Ok(bytes)
        }
    }
    pub fn seal(_: &AppHandle, data: String) -> Result<String, String> {
        let raw = STANDARD.decode(data).map_err(|e| e.to_string())?;
        call(&raw, true).map(|b| STANDARD.encode(b))
    }
    pub fn open(_: &AppHandle, data: String) -> Result<String, String> {
        let raw = STANDARD.decode(data).map_err(|e| e.to_string())?;
        call(&raw, false).map(|b| STANDARD.encode(b))
    }
    pub fn forget(_: &AppHandle) -> Result<(), String> {
        Ok(()) // DPAPI keeps nothing: the page deletes the sealed key itself
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn opens_only_what_it_sealed() {
            let secret = [7u8; 32];
            let mut sealed = call(&secret, true).unwrap();
            assert!(!sealed.windows(32).any(|w| w == secret));
            assert_eq!(call(&sealed, false).unwrap(), secret);
            let n = sealed.len() - 20;
            sealed[n] ^= 1;
            assert!(call(&sealed, false).is_err());
        }
    }
}

#[cfg(not(any(windows, target_os = "android")))]
mod store {
    use tauri::AppHandle;
    pub fn seal(_: &AppHandle, _: String) -> Result<String, String> {
        Err("no key store".into())
    }
    pub fn open(_: &AppHandle, _: String) -> Result<String, String> {
        Err("no key store".into())
    }
    pub fn forget(_: &AppHandle) -> Result<(), String> {
        Ok(())
    }
}
