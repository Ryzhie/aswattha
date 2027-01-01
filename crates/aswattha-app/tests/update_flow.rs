//! W88 — the update flow end to end, with the same steps the desktop shell
//! runs: check the feed, install the newer AppImage over a symlink-managed
//! install, then relaunch through the stable link and read the version the
//! new binary reports.

#![cfg(unix)]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use aswattha_app::settings::AppSettings;
use aswattha_app::update;
use sha2::{Digest, Sha256};

type Routes = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

fn script(version: &str) -> Vec<u8> {
    format!("#!/bin/sh\necho \"aswattha {version}\"\n").into_bytes()
}

fn write_binary(path: &std::path::Path, version: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, script(version)).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

/// A local feed server: `/latest` (release JSON), `/asset` (the new binary)
/// and `/sha` (its digest), addressed by a base URL known after bind.
fn spawn_feed(asset_name: &str, payload: Vec<u8>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://{addr}");
    let digest = {
        let mut h = Sha256::new();
        h.update(&payload);
        hex::encode(h.finalize())
    };
    let feed = serde_json::json!({
        "tag_name": "v0.3.9",
        "name": "Aswattha v0.3.9",
        "body": "## What changed\n- Updates install from inside the app",
        "assets": [
            { "name": asset_name, "browser_download_url": format!("{base}/asset"), "size": payload.len() },
            { "name": format!("{asset_name}.sha256"), "browser_download_url": format!("{base}/sha"), "size": 90 },
        ]
    });
    let routes: Routes = Arc::new(Mutex::new(vec![
        ("/latest".to_string(), feed.to_string().into_bytes()),
        ("/asset".to_string(), payload),
        (
            "/sha".to_string(),
            format!("{digest}  {asset_name}\n").into_bytes(),
        ),
    ]));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request = String::new();
            if reader.read_line(&mut request).unwrap_or(0) == 0 {
                continue;
            }
            let path = request.split_whitespace().nth(1).unwrap_or("/").to_string();
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
                    break;
                }
            }
            let body = routes
                .lock()
                .unwrap()
                .iter()
                .find(|(p, _)| *p == path)
                .map(|(_, b)| b.clone())
                .unwrap_or_else(|| b"not found".to_vec());
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&body);
            let _ = stream.flush();
        }
    });
    base
}

#[test]
fn update_checks_downloads_verifies_repoints_and_relaunches_the_new_binary() {
    let dir = tempfile::tempdir().unwrap();
    let appimage_dir = dir.path().join("appimage");
    fs::create_dir_all(&appimage_dir).unwrap();
    let old = appimage_dir.join("aswattha-0.3.6-x86_64.AppImage");
    write_binary(&old, "0.3.6");
    let link = dir.path().join("Aswattha.AppImage");
    std::os::unix::fs::symlink(&old, &link).unwrap();

    let asset_name = "aswattha-0.3.9-x86_64.AppImage";
    let payload = script("0.3.9");
    let base = spawn_feed(asset_name, payload.clone());

    // 1. Check: v0.3.9 is newer than the running 0.3.6.
    let release = update::fetch_latest(&format!("{base}/latest")).expect("feed");
    let settings = AppSettings::default();
    let status = update::status_from(&release, "0.3.6", &settings, update::now_ms(), Some(&old));
    assert!(status.available);
    assert_eq!(status.latest.as_deref(), Some("0.3.9"));
    let release = status.release.expect("release");

    // 2. Install: download → SHA-256 verify → new file → repoint the link.
    let mut phases = Vec::new();
    let plan = update::install_release(&release, &old, std::slice::from_ref(&link), &mut |p| phases.push(p))
        .expect("installed");
    assert!(phases.iter().any(|p| p.phase == "verify"));
    assert_eq!(phases.last().map(|p| p.phase.as_str()), Some("done"));

    // 3. Relaunch: the stable link now runs the new binary, which reports the
    //    version it carries.
    let out = std::process::Command::new(&plan.relaunch_as)
        .output()
        .expect("relaunched");
    let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
    assert_eq!(version, "aswattha 0.3.9");
    assert_eq!(
        fs::canonicalize(&link).unwrap(),
        fs::canonicalize(appimage_dir.join(asset_name)).unwrap()
    );
    // The old build is still on disk as a rollback.
    assert_eq!(
        fs::read_to_string(&old).unwrap(),
        "#!/bin/sh\necho \"aswattha 0.3.6\"\n"
    );
}

#[test]
fn a_tampered_download_leaves_the_installed_version_running() {
    let dir = tempfile::tempdir().unwrap();
    let appimage_dir = dir.path().join("appimage");
    fs::create_dir_all(&appimage_dir).unwrap();
    let old = appimage_dir.join("aswattha-0.3.6-x86_64.AppImage");
    write_binary(&old, "0.3.6");
    let link = dir.path().join("Aswattha.AppImage");
    std::os::unix::fs::symlink(&old, &link).unwrap();

    let asset_name = "aswattha-0.3.9-x86_64.AppImage";
    let base = spawn_feed(asset_name, script("0.3.9"));
    let release = update::fetch_latest(&format!("{base}/latest")).unwrap();
    // Point the asset at a different body than the one the checksum covers.
    let mut tampered = release.clone();
    tampered.appimage = Some(aswattha_app::update::ReleaseAsset {
        name: asset_name.into(),
        url: format!("{base}/latest"),
        size: 10,
    });
    let err = update::install_release(&tampered, &old, std::slice::from_ref(&link), &mut |_| {})
        .unwrap_err()
        .to_string();
    assert!(err.contains("did not match its SHA-256"), "{err}");

    let out = std::process::Command::new(&link).output().expect("still runs");
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "aswattha 0.3.6");
    assert!(!appimage_dir.join(asset_name).exists());
}
