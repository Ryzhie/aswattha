//! Keep the Linux webview itself at 100%.
//!
//! `zoomHotkeysEnabled: false` stops Tauri's zoom-hotkey polyfill, and wry only
//! forwards the flag to WebView2 on Windows. WebKitGTK runs its own pinch zoom
//! (`GtkGestureZoom` → `ViewGestureController` page magnification) that scales
//! the whole page, chrome included, and leaves the page magnified after the
//! fingers lift. App-level content zoom (Ctrl +/-/0) lives in the frontend and
//! scales content surfaces only.

use gtk::glib::translate::from_glib_none;
use gtk::prelude::*;
use webkit2gtk::WebViewExt;

/// Where WebKitGTK stores its zoom `GtkGestureZoom` on the web view (GTK 3).
const ZOOM_GESTURE_DATA_KEY: &str = "wk-view-zoom-gesture";

pub(crate) fn lock_zoom(window: &tauri::WebviewWindow) {
    if let Err(error) = window.with_webview(|webview| {
        let view = webview.inner();

        // Any route that changes WebKit's page zoom level snaps back to 100%.
        view.set_zoom_level(1.0);
        view.connect_zoom_level_notify(|view| {
            if (view.zoom_level() - 1.0).abs() > f64::EPSILON {
                view.set_zoom_level(1.0);
            }
        });

        let widget: gtk::Widget = view.clone().upcast();

        // Touchscreen pinch: keep WebKitGTK's zoom gesture from receiving events.
        // SAFETY: WebKitGTK owns the GtkGestureZoom stored under this key on the
        // web view for the widget's lifetime; from_glib_none takes its own ref.
        if let Some(ptr) = unsafe { widget.data::<gtk::ffi::GtkGesture>(ZOOM_GESTURE_DATA_KEY) } {
            let gesture: gtk::Gesture = unsafe { from_glib_none(ptr.as_ptr()) };
            gesture.set_propagation_phase(gtk::PropagationPhase::None);
        }

        // Touchpad pinch: GTK 3 emits the widget `event` signal before gesture
        // controllers in the bubble phase run, so stopping it here keeps it
        // away from the zoom gesture.
        widget.connect_event(|_, event| {
            if event.is::<gtk::gdk::EventTouchpadPinch>() {
                gtk::glib::Propagation::Stop
            } else {
                gtk::glib::Propagation::Proceed
            }
        });
    }) {
        eprintln!("aswattha: could not lock the webview zoom: {error}");
    }
}
