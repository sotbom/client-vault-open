//! The icons of apps that are installed on this computer, read from Windows'
//! own list of apps (what the Start menu shows). So a button for another app
//! can show that app's real icon, and no logo files are needed.

/// name -> icon, for the names that are installed. Empty on other systems.
#[tauri::command]
pub async fn app_icons(names: Vec<String>) -> std::collections::HashMap<String, String> {
    if names.len() > 12 {
        return Default::default();
    }
    #[cfg(windows)]
    return windows_list::find(names).into_iter().collect();
    #[cfg(not(windows))]
    Default::default()
}

#[cfg(windows)]
mod windows_list {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use windows::{
        core::{w, Interface},
        Win32::{
            Foundation::SIZE,
            Graphics::Gdi::{
                DeleteObject, GetDC, GetDIBits, ReleaseDC, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
                DIB_RGB_COLORS, HBITMAP,
            },
            System::Com::{
                CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
            },
            UI::Shell::{
                BHID_EnumItems, IEnumShellItems, IShellItem, IShellItemImageFactory,
                SHCreateItemFromParsingName, SIGDN_NORMALDISPLAY, SIIGBF_ICONONLY,
            },
        },
    };

    const SIDE: i32 = 96;

    /// For each name that is installed: its icon as SIDE x SIDE pixels, RGBA, in base64.
    pub fn find(names: Vec<String>) -> Vec<(String, String)> {
        // A thread of its own, because the shell wants one that is set up for it.
        std::thread::spawn(move || unsafe {
            let ready = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let out = look(&names).unwrap_or_default();
            if ready.is_ok() {
                CoUninitialize();
            }
            out
        })
        .join()
        .unwrap_or_default()
    }

    unsafe fn look(names: &[String]) -> windows::core::Result<Vec<(String, String)>> {
        let folder: IShellItem = SHCreateItemFromParsingName(w!("shell:AppsFolder"), None)?;
        let list: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems)?;
        let mut out: Vec<(String, String)> = Vec::new();
        while out.len() < names.len() {
            let mut one = [None];
            let mut got = 0;
            if list.Next(&mut one, Some(&mut got)).is_err() || got == 0 {
                break;
            }
            let Some(item) = one[0].take() else { break };
            let Ok(text) = item.GetDisplayName(SIGDN_NORMALDISPLAY) else {
                continue;
            };
            let shown = text.to_string().unwrap_or_default();
            CoTaskMemFree(Some(text.0 as _));
            let Some(name) = names.iter().find(|n| **n == shown) else {
                continue;
            };
            if out.iter().any(|(n, _)| n == name) {
                continue;
            }
            if let Some(px) = icon(&item) {
                out.push((name.clone(), STANDARD.encode(px)));
            }
        }
        Ok(out)
    }

    unsafe fn icon(item: &IShellItem) -> Option<Vec<u8>> {
        let make: IShellItemImageFactory = item.cast().ok()?;
        let size = SIZE { cx: SIDE, cy: SIDE };
        let bmp = make.GetImage(size, SIIGBF_ICONONLY).ok()?;
        let px = pixels(bmp);
        let _ = DeleteObject(bmp.into());
        px
    }

    unsafe fn pixels(bmp: HBITMAP) -> Option<Vec<u8>> {
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: SIDE,
                biHeight: -SIDE, // from the top down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut px = vec![0u8; (SIDE * SIDE * 4) as usize];
        let dc = GetDC(None);
        let rows = GetDIBits(
            dc,
            bmp,
            0,
            SIDE as u32,
            Some(px.as_mut_ptr() as _),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, dc);
        if rows != SIDE || px.chunks(4).all(|p| p[3] == 0) {
            return None;
        }
        // Windows gives blue first, and colours already mixed with how see-through they are.
        for p in px.chunks_mut(4) {
            p.swap(0, 2);
            let a = p[3] as u32;
            if a > 0 && a < 255 {
                for c in &mut p[..3] {
                    *c = (*c as u32 * 255 / a).min(255) as u8;
                }
            }
        }
        Some(px)
    }
}
