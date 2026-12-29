//! `aswattha-publish` — push notes (or a JSON Canvas) from an Aswattha vault to
//! study.ryzhe.me, and inspect the NEW / CHANGED / UNCHANGED / REMOVED diff.
//!
//! The token is read from `--token`, `--token-file`, `ASWATTHA_PUBLISH_TOKEN`,
//! `ASWATTHA_PUBLISH_TOKEN_FILE`, `~/.config/aswattha/publish-token`, or
//! `~/.capy/work/aswattha-publish-token.txt` (in that order).

use std::path::{Path, PathBuf};

use clap::{Parser, Subcommand};
use serde_json::{json, Value};

use aswattha_core::Vault;
use aswattha_publish::{
    collect_local_notes, compute_diff, default_base_url, resolve_token, slug_for_title,
    ChangeKind, LocalNote, PublishClient, PublishError, RetryPolicy,
};

#[derive(Parser, Debug)]
#[command(
    name = "aswattha-publish",
    version,
    about = "Publish Aswattha notes to study.ryzhe.me (bearer token, optimistic baseRev)"
)]
struct Cli {
    /// Publish API base URL (default https://study.ryzhe.me).
    #[arg(long, global = true, env = "ASWATTHA_PUBLISH_URL")]
    base_url: Option<String>,
    /// Bearer token (prefer ASWATTHA_PUBLISH_TOKEN or --token-file).
    #[arg(long, global = true, env = "ASWATTHA_PUBLISH_TOKEN", hide_env_values = true)]
    token: Option<String>,
    /// File containing the bearer token.
    #[arg(long, global = true)]
    token_file: Option<PathBuf>,
    /// Emit JSON instead of a human summary.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Show the NEW / CHANGED / UNCHANGED / REMOVED diff against the live index.
    Status {
        #[arg(long)]
        vault: Option<PathBuf>,
        #[arg(long)]
        folder: Option<String>,
    },
    /// Publish one note from the vault.
    Publish {
        note: String,
        #[arg(long)]
        vault: Option<PathBuf>,
        #[arg(long)]
        slug: Option<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        visibility: Option<String>,
        #[arg(long)]
        kind: Option<String>,
        /// Save as a draft preview instead of publishing.
        #[arg(long)]
        draft: bool,
        /// Force the preview endpoint (draft revision + signed previewUrl).
        #[arg(long)]
        preview: bool,
        #[arg(long)]
        base_rev: Option<i64>,
        /// Print the request without sending it.
        #[arg(long)]
        dry_run: bool,
    },
    /// Save a draft revision preview (never touches the live index).
    Preview {
        note: String,
        #[arg(long)]
        vault: Option<PathBuf>,
        #[arg(long)]
        slug: Option<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        visibility: Option<String>,
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        base_rev: Option<i64>,
        #[arg(long)]
        dry_run: bool,
    },
    /// Publish a JSON Canvas / moodboard file (kind canvas | moodboard | collection).
    PublishCanvas {
        file: PathBuf,
        #[arg(long)]
        slug: Option<String>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long, default_value = "canvas")]
        kind: String,
        #[arg(long)]
        visibility: Option<String>,
        #[arg(long)]
        preview: bool,
        #[arg(long)]
        dry_run: bool,
    },
    /// Remove a note from the live index (revisions are kept).
    Unpublish { slug: String },
    /// Append a new revision copied from an older one.
    Rollback { slug: String, rev: i64 },
    /// Hard delete a note and its blobs (admin token).
    Delete {
        slug: String,
        #[arg(long)]
        admin_token: Option<String>,
    },
    /// Upload one content-addressed asset.
    UploadAsset {
        file: PathBuf,
        #[arg(long)]
        content_type: Option<String>,
    },
    /// Read one note (markdown, links, backlinks, assets).
    Note {
        slug: String,
        #[arg(long)]
        rev: Option<i64>,
        #[arg(long)]
        preview: Option<String>,
    },
    /// Print the graph derived from the visible index.
    Graph,
}

fn main() {
    let cli = Cli::parse();
    match run(&cli) {
        Ok(()) => {}
        Err(PublishError::Conflict {
            current_rev,
            current_hash,
        }) => {
            eprintln!(
                "aswattha-publish: conflict — remote is at revision {current_rev} (hash {}); run `aswattha-publish status` to diff and publish on top of it",
                current_hash.as_deref().unwrap_or("none")
            );
            std::process::exit(2);
        }
        Err(e) => {
            eprintln!("aswattha-publish: {e}");
            std::process::exit(1);
        }
    }
}

fn client(cli: &Cli) -> Result<PublishClient, PublishError> {
    let token = resolve_token(cli.token.as_deref(), cli.token_file.as_deref())?;
    let base = cli
        .base_url
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(default_base_url);
    Ok(PublishClient::new(base, token).with_retry(RetryPolicy::default()))
}

fn discover_vault() -> Result<PathBuf, PublishError> {
    if let Ok(v) = std::env::var("ASWATTHA_VAULT") {
        let v = v.trim();
        if !v.is_empty() {
            return Ok(PathBuf::from(v));
        }
    }
    let mut cur = std::env::current_dir()?;
    loop {
        if cur.join(".aswattha/vault.json").is_file() {
            return Ok(cur);
        }
        if !cur.pop() {
            break;
        }
    }
    Err(PublishError::Vault(
        "no vault found: pass --vault DIR, set ASWATTHA_VAULT, or run inside a vault".into(),
    ))
}

fn open_vault(dir: Option<&Path>) -> Result<Vault, PublishError> {
    let path = match dir {
        Some(d) => d.to_path_buf(),
        None => discover_vault()?,
    };
    Ok(Vault::open(path)?)
}

fn note_from_vault(vault: &mut Vault, query: &str) -> Result<LocalNote, PublishError> {
    let summary = vault.resolve_note(query)?;
    let path = vault.root().join(&summary.path);
    let source = std::fs::read_to_string(&path).map_err(|e| {
        PublishError::Vault(format!("could not read {}: {e}", path.display()))
    })?;
    let mut note = LocalNote::from_markdown(&source, Some(summary.path.clone()))?;
    if note.title.is_empty() {
        note.title = summary.title.clone();
    }
    Ok(note)
}

fn print_json<T: serde::Serialize>(value: &T) -> Result<(), PublishError> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}

fn guess_content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("avif") => "image/avif",
        Some("pdf") => "application/pdf",
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("json") => "application/json",
        Some("md") => "text/markdown",
        _ => "text/plain",
    }
}

fn apply_overrides(
    note: &mut LocalNote,
    slug: Option<&str>,
    title: Option<&str>,
    visibility: Option<&str>,
    kind: Option<&str>,
) -> Result<(), PublishError> {
    if let Some(s) = slug {
        if !aswattha_publish::is_valid_slug(s) {
            return Err(PublishError::Validation(format!(
                "invalid slug '{s}': must match ^[a-z0-9]+(?:-[a-z0-9]+)*$ and be at most 80 chars"
            )));
        }
        note.slug = s.to_string();
    }
    if let Some(t) = title {
        note.title = t.trim().chars().take(200).collect();
    }
    if let Some(v) = visibility {
        if !["private", "unlisted", "public"].contains(&v) {
            return Err(PublishError::Validation(
                "visibility must be private, unlisted or public".into(),
            ));
        }
        note.visibility = v.to_string();
    }
    if let Some(k) = kind {
        if !["note", "essay", "moodboard", "canvas", "collection"].contains(&k) {
            return Err(PublishError::Validation(
                "kind must be note, essay, moodboard, canvas or collection".into(),
            ));
        }
        note.kind = k.to_string();
        if k != "note" && k != "essay" {
            note.format = Some("json".into());
        }
    }
    Ok(())
}

fn resolve_base_rev(
    client: &PublishClient,
    slug: &str,
    explicit: Option<i64>,
) -> Result<Option<i64>, PublishError> {
    if let Some(r) = explicit {
        return Ok(Some(r));
    }
    let index = client.fetch_index()?;
    let found = index.notes.iter().find(|n| n.slug == slug);
    Ok(Some(found.map(|n| n.rev).unwrap_or(0)))
}

fn run(cli: &Cli) -> Result<(), PublishError> {
    match &cli.command {
        Command::Status { vault, folder } => {
            let mut v = open_vault(vault.as_deref())?;
            let local = collect_local_notes(&mut v, folder.as_deref())?;
            let c = client(cli)?;
            let index = c.fetch_index()?;
            let diff = compute_diff(&local, &index);
            if cli.json {
                print_json(&diff)?;
            } else {
                println!("{}", diff.summary());
                for (label, entries) in [
                    ("NEW", &diff.new),
                    ("CHANGED", &diff.changed),
                    ("UNCHANGED", &diff.unchanged),
                    ("REMOVED", &diff.removed),
                ] {
                    if entries.is_empty() {
                        continue;
                    }
                    println!("\n{label}");
                    for e in entries {
                        match e.kind {
                            ChangeKind::New => println!(
                                "  + {}  {}  ({})",
                                e.slug, e.title, e.visibility
                            ),
                            ChangeKind::Changed => println!(
                                "  ~ {}  {}  (remote rev {})",
                                e.slug,
                                e.title,
                                e.remote_rev.unwrap_or(0)
                            ),
                            ChangeKind::Unchanged => {
                                println!("  = {}  {}", e.slug, e.title)
                            }
                            ChangeKind::Removed => println!(
                                "  - {}  {}  (remote rev {}; explicit delete only)",
                                e.slug,
                                e.title,
                                e.remote_rev.unwrap_or(0)
                            ),
                        }
                    }
                }
            }
        }
        Command::Publish {
            note,
            vault,
            slug,
            title,
            visibility,
            kind,
            draft,
            preview,
            base_rev,
            dry_run,
        } => {
            let mut v = open_vault(vault.as_deref())?;
            let mut local = note_from_vault(&mut v, note)?;
            apply_overrides(
                &mut local,
                slug.as_deref(),
                title.as_deref(),
                visibility.as_deref(),
                kind.as_deref(),
            )?;
            let use_preview = *preview || *draft || local.draft_flag;
            if *dry_run {
                let req = local.to_publish_request(*base_rev);
                let mut val = serde_json::to_value(&req)?;
                val["idempotencyKey"] = json!("<generated on send>");
                print_json(&val)?;
                return Ok(());
            }
            let c = client(cli)?;
            let base = resolve_base_rev(&c, &local.slug, *base_rev)?;
            let req = local.to_publish_request(base);
            let resp = if use_preview {
                c.preview(&req)?
            } else {
                c.publish(&req)?
            };
            print_publish(cli.json, c.base_url(), &resp)?;
        }
        Command::Preview {
            note,
            vault,
            slug,
            title,
            visibility,
            kind,
            base_rev,
            dry_run,
        } => {
            let mut v = open_vault(vault.as_deref())?;
            let mut local = note_from_vault(&mut v, note)?;
            apply_overrides(
                &mut local,
                slug.as_deref(),
                title.as_deref(),
                visibility.as_deref(),
                kind.as_deref(),
            )?;
            if *dry_run {
                let req = local.to_publish_request(*base_rev);
                let mut val = serde_json::to_value(&req)?;
                val["idempotencyKey"] = json!("<generated on send>");
                print_json(&val)?;
                return Ok(());
            }
            let c = client(cli)?;
            let base = resolve_base_rev(&c, &local.slug, *base_rev)?;
            let req = local.to_publish_request(base);
            let resp = c.preview(&req)?;
            print_publish(cli.json, c.base_url(), &resp)?;
        }
        Command::PublishCanvas {
            file,
            slug,
            title,
            kind,
            visibility,
            preview,
            dry_run,
        } => {
            let raw = std::fs::read_to_string(file)?;
            let data: Value = serde_json::from_str(&raw)?;
            let stem = file
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("canvas");
            let slug = slug.clone().unwrap_or_else(|| slug_for_title(stem));
            let title = title
                .clone()
                .unwrap_or_else(|| stem.replace(['-', '_'], " "));
            let vis = visibility.as_deref().unwrap_or("private");
            let local = LocalNote::from_canvas_json(&slug, &title, data, kind, vis)?;
            if *dry_run {
                print_json(&local.to_publish_request(None))?;
                return Ok(());
            }
            let c = client(cli)?;
            let base = resolve_base_rev(&c, &local.slug, None)?;
            let req = local.to_publish_request(base);
            let resp = if *preview {
                c.preview(&req)?
            } else {
                c.publish(&req)?
            };
            print_publish(cli.json, c.base_url(), &resp)?;
        }
        Command::Unpublish { slug } => {
            let c = client(cli)?;
            let resp = c.unpublish(slug)?;
            if cli.json {
                print_json(&resp)?;
            } else {
                println!("unpublished {} (status: {})", resp.slug, resp.status);
            }
        }
        Command::Rollback { slug, rev } => {
            let c = client(cli)?;
            let resp = c.rollback(slug, *rev)?;
            if cli.json {
                print_json(&resp)?;
            } else {
                println!(
                    "rolled back {} to revision {} as new revision {} (status: {})",
                    resp.slug,
                    resp.rolled_back_to.unwrap_or(*rev),
                    resp.rev,
                    resp.status
                );
                if let Some(url) = &resp.url {
                    println!("  url: {}{}", c.base_url(), url);
                }
            }
        }
        Command::Delete { slug, admin_token } => {
            let c = client(cli)?;
            let resp = c.delete(slug, admin_token.as_deref())?;
            if cli.json {
                print_json(&resp)?;
            } else {
                println!("deleted {} ({} blobs)", resp.slug, resp.deleted);
            }
        }
        Command::UploadAsset { file, content_type } => {
            let bytes = std::fs::read(file)?;
            let ct = content_type
                .clone()
                .unwrap_or_else(|| guess_content_type(file).to_string());
            let name = file
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("asset");
            let c = client(cli)?;
            let resp = c.upload_asset(name, &ct, &bytes)?;
            if cli.json {
                print_json(&resp)?;
            } else {
                println!("uploaded {} ({} bytes)", resp.path, resp.size);
                println!("  sha256: {}", resp.sha256);
                println!("  url: {}{}", c.base_url(), resp.url);
            }
        }
        Command::Note {
            slug,
            rev,
            preview,
        } => {
            let c = client(cli)?;
            let resp = c.fetch_note(slug, *rev, preview.as_deref())?;
            if cli.json {
                print_json(&resp)?;
            } else {
                println!(
                    "{} — rev {} · {} · {} · {}",
                    resp.title, resp.rev, resp.status, resp.visibility, resp.kind
                );
                if !resp.hash.is_empty() {
                    println!("  hash: {}", resp.hash);
                }
                if !resp.tags.is_empty() {
                    println!("  tags: {}", resp.tags.join(", "));
                }
                if !resp.backlinks.is_empty() {
                    println!("  backlinks: {}", resp.backlinks.join(", "));
                }
                if !resp.links.is_empty() {
                    println!("  links: {}", resp.links.join(", "));
                }
                println!("\n{}", resp.markdown);
            }
        }
        Command::Graph => {
            let c = client(cli)?;
            let resp = c.graph()?;
            if cli.json {
                print_json(&resp)?;
            } else {
                println!("{} nodes · {} edges", resp.nodes.len(), resp.edges.len());
                for e in &resp.edges {
                    println!("  {} -> {}", e.source, e.target);
                }
            }
        }
    }
    Ok(())
}

fn print_publish(json_mode: bool, base_url: &str, resp: &aswattha_publish::PublishResponse) -> Result<(), PublishError> {
    if json_mode {
        return print_json(resp);
    }
    println!(
        "{} {} — revision {} ({} · {})",
        if resp.status == "draft" { "preview" } else { "published" },
        resp.slug,
        resp.rev,
        resp.status,
        resp.visibility
    );
    if let Some(h) = &resp.hash {
        println!("  hash: {h}");
    }
    if let Some(u) = &resp.url {
        println!("  url: {}{}", base_url, u);
    }
    if let Some(p) = &resp.preview_url {
        println!("  preview: {}{}", base_url, p);
    }
    if let Some(e) = &resp.expires_at {
        println!("  expires: {e}");
    }
    Ok(())
}
