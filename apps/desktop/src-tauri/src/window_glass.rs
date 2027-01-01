//! W101 — the blur behind a translucent window, Linux side.
//!
//! WebKitGTK paints its own translucency (the app plate's alpha); the
//! gaussian blur behind the window is the compositor's job. KWin, and
//! compositors that follow the same hint (picom), blur only windows that ask
//! for it through `_KDE_NET_WM_BLUR_BEHIND_REGION` on the X11 window. On
//! Wayland or with no compositor the hint is inert and the window simply
//! stays translucent — nothing fails.

use raw_window_handle::{HasWindowHandle, RawWindowHandle};

pub(crate) fn set_blur_behind(window: &tauri::WebviewWindow, on: bool) {
    let Ok(handle) = window.window_handle() else {
        return;
    };
    let RawWindowHandle::Xlib(xlib_handle) = handle.as_raw() else {
        return;
    };
    let Ok(size) = window.inner_size() else {
        return;
    };
    if let Err(error) = apply(xlib_handle.window, on, size.width, size.height) {
        eprintln!("window blur hint unavailable: {error}");
    }
}

fn apply(xid: u64, on: bool, width: u32, height: u32) -> Result<(), String> {
    use x11_dl::xlib::{self, Xlib};

    let xlib = Xlib::open().map_err(|e| e.to_string())?;
    let atom_name = std::ffi::CString::new("_KDE_NET_WM_BLUR_BEHIND_REGION")
        .map_err(|e| e.to_string())?;
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        if display.is_null() {
            return Err("no X display".into());
        }
        let atom = (xlib.XInternAtom)(display, atom_name.as_ptr(), xlib::False);
        if on {
            // The whole window: one rectangle, x y w h in CARDINAL 32.
            let rect: [std::os::raw::c_long; 4] = [0, 0, width as _, height as _];
            (xlib.XChangeProperty)(
                display,
                xid as xlib::Window,
                atom,
                xlib::XA_CARDINAL,
                32,
                xlib::PropModeReplace,
                rect.as_ptr() as *const u8,
                rect.len() as i32,
            );
        } else {
            (xlib.XDeleteProperty)(display, xid as xlib::Window, atom);
        }
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
    Ok(())
}
