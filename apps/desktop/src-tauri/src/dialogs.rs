//! Native file pickers.
//!
//! `rfd`'s GTK 3 backend spawns its own thread and runs the dialog there.
//! GTK is not thread-safe, and Tauri/WebKitGTK already own GTK on the main
//! thread, so calling it deadlocks the app before the dialog can appear.
//! On Linux the dialog is built on the GTK main thread through Tauri's
//! main-thread dispatcher and its result is awaited from the async command.

use tauri::AppHandle;

#[derive(Clone, Copy)]
pub enum PickMode {
    Folder,
    Files,
}

#[cfg(target_os = "linux")]
pub async fn pick(
    app: &AppHandle,
    title: &str,
    filter_name: Option<&str>,
    patterns: &[&str],
    mode: PickMode,
) -> Result<Vec<String>, String> {
    use gtk::prelude::*;
    use std::sync::mpsc;

    let (tx, rx) = mpsc::channel::<Vec<String>>();
    let title = title.to_string();
    let filter_name = filter_name.map(str::to_string);
    let patterns: Vec<String> = patterns.iter().map(|p| p.to_string()).collect();

    app.run_on_main_thread(move || {
        let parent = gtk::Window::list_toplevels()
            .into_iter()
            .filter_map(|w| w.downcast::<gtk::Window>().ok())
            .find(|w| w.is_visible() && w.title().map(|t| t.contains("Aswattha")).unwrap_or(false));
        let action = match mode {
            PickMode::Folder => gtk::FileChooserAction::SelectFolder,
            PickMode::Files => gtk::FileChooserAction::Open,
        };
        let accept = match mode {
            PickMode::Folder => "Choose",
            PickMode::Files => "Add",
        };
        let dialog = gtk::FileChooserDialog::with_buttons(
            Some(&title),
            parent.as_ref(),
            action,
            &[("Cancel", gtk::ResponseType::Cancel), (accept, gtk::ResponseType::Accept)],
        );
        dialog.set_modal(true);
        dialog.set_default_size(920, 620);
        dialog.set_default_response(gtk::ResponseType::Accept);
        if matches!(mode, PickMode::Files) {
            dialog.set_select_multiple(true);
        }
        if let Some(name) = filter_name {
            let filter = gtk::FileFilter::new();
            filter.set_name(Some(&name));
            for pattern in &patterns {
                filter.add_pattern(pattern);
                filter.add_pattern(&pattern.to_uppercase());
            }
            dialog.add_filter(filter);
        }
        let paths = if dialog.run() == gtk::ResponseType::Accept {
            dialog
                .filenames()
                .into_iter()
                .map(|p| p.to_string_lossy().to_string())
                .collect()
        } else {
            Vec::new()
        };
        dialog.close();
        let _ = tx.send(paths);
    })
    .map_err(|e| format!("could not open the file picker: {e}"))?;

    let received = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("file picker task failed: {e}"))?;
    received.map_err(|_| "the file picker closed before returning a choice".to_string())
}

#[cfg(not(target_os = "linux"))]
pub async fn pick(
    _app: &AppHandle,
    title: &str,
    filter_name: Option<&str>,
    patterns: &[&str],
    mode: PickMode,
) -> Result<Vec<String>, String> {
    let title = title.to_string();
    let filter_name = filter_name.map(str::to_string);
    let patterns: Vec<String> = patterns.iter().map(|p| p.to_string()).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title(&title);
        if let Some(name) = &filter_name {
            let refs: Vec<&str> = patterns.iter().map(String::as_str).collect();
            dialog = dialog.add_filter(name, &refs);
        }
        let picked = match mode {
            PickMode::Folder => dialog.pick_folder().map(|p| vec![p]),
            PickMode::Files => dialog.pick_files(),
        };
        picked
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.display().to_string())
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("file picker task failed: {e}"))
}
