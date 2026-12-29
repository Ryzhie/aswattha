//! Aswattha's command-line interface: a scriptable surface over the same core
//! operations the local HTTP API and MCP server will expose.

use std::io::Read;
use std::path::{Path, PathBuf};

use clap::{Parser, Subcommand, ValueEnum};
use serde_json::json;

use aswattha_core::{
    AswatthaError, Edge, EdgeKind, MomentKind, NewNote, PruningPolicy, Result as CoreResult,
    SyncEvent, Vault, VaultOptions,
};

#[derive(Parser, Debug)]
#[command(
    name = "aswattha",
    version,
    about = "Aswattha — local-first thinking system (vault, versions, search, graph)"
)]
pub struct Cli {
    /// Vault directory (defaults to $ASWATTHA_VAULT, then the nearest parent containing .aswattha)
    #[arg(long, global = true, env = "ASWATTHA_VAULT")]
    pub vault: Option<PathBuf>,
    /// Emit JSON output where supported
    #[arg(long, global = true)]
    pub json: bool,
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Subcommand, Debug)]
pub enum Command {
    /// Create a new vault
    Init {
        #[arg(default_value = ".")]
        path: PathBuf,
        #[arg(long)]
        name: Option<String>,
    },
    /// Note commands: new, list, show, edit, body, rename, move, delete
    Note {
        #[command(subcommand)]
        cmd: NoteCmd,
    },
    /// Create a note
    New {
        title: String,
        #[arg(long)]
        body: Option<String>,
        #[arg(long)]
        body_file: Option<PathBuf>,
        #[arg(long, value_delimiter = ',')]
        tags: Vec<String>,
        #[arg(long)]
        alias: Vec<String>,
        #[arg(long = "type")]
        note_type: Option<String>,
    },
    /// Import Markdown files into the vault
    Import { files: Vec<PathBuf> },
    /// List notes
    List,
    /// Show a note with its blocks and ids (--raw for the projected Markdown)
    Show {
        note: String,
        #[arg(long)]
        raw: bool,
    },
    /// Replace one block's text
    Edit {
        note: String,
        block: String,
        #[arg(long)]
        text: Option<String>,
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        stdin: bool,
    },
    /// Replace a note's body with Markdown (preserving block ids where possible)
    Body {
        note: String,
        #[arg(long)]
        text: Option<String>,
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        stdin: bool,
    },
    /// Insert a new block
    Insert {
        note: String,
        text: String,
        #[arg(long, default_value_t = 0)]
        index: usize,
    },
    /// Remove a block from the note (kept in history)
    DeleteBlock { note: String, block: String },
    /// Move a block to a new position
    MoveBlock {
        note: String,
        block: String,
        index: usize,
    },
    /// Split a block at a character index
    SplitBlock {
        note: String,
        block: String,
        #[arg(long)]
        at: usize,
    },
    /// Merge two adjacent blocks
    MergeBlocks {
        note: String,
        first: String,
        second: String,
    },
    /// Save a version of one block (or the whole note when --block is omitted)
    Commit {
        note: String,
        #[arg(long)]
        block: Option<String>,
        #[arg(long)]
        label: Option<String>,
        #[arg(long, value_enum, default_value_t = KindArg::Manual)]
        kind: KindArg,
    },
    /// Restore a block to a saved moment (current words are saved first)
    Restore {
        note: String,
        block: String,
        moment: String,
    },
    /// Show moment history for a note or one block
    History {
        note: String,
        #[arg(long)]
        block: Option<String>,
    },
    /// Compare two moments of a block (or "now")
    Diff {
        note: String,
        block: String,
        #[arg(long)]
        from: String,
        #[arg(long)]
        to: Option<String>,
        #[arg(long, value_enum, default_value_t = FormatArg::Unified)]
        format: FormatArg,
    },
    /// Whole-note versions: save, list, show, diff, restore
    Version {
        #[command(subcommand)]
        cmd: VersionCmd,
    },
    /// Save a whole-note version (manual Save version)
    #[command(hide = true)]
    SaveVersion {
        note: String,
        #[arg(long)]
        label: Option<String>,
    },
    #[command(hide = true)]
    /// List whole-note versions
    Versions { note: String },
    #[command(hide = true)]
    /// Show a note as of a whole-note version
    ShowVersion { note: String, version: String },
    /// Compare two whole-note versions (or "now")
    #[command(hide = true)]
    VersionDiff {
        note: String,
        #[arg(long)]
        from: String,
        #[arg(long)]
        to: Option<String>,
        #[arg(long, value_enum, default_value_t = FormatArg::Unified)]
        format: FormatArg,
    },
    /// Restore a note to a saved whole-note version
    #[command(hide = true)]
    VersionRestore { note: String, version: String },
    /// Capture quiet auto moments for dirty takes ("leaving the note")
    Capture { note: String },
    /// Idle-backstop sweep: capture quiet moments for notes untouched for --idle-ms
    Sweep {
        #[arg(long)]
        idle_ms: i64,
        #[arg(long)]
        now_ms: Option<i64>,
    },
    /// Prune quiet auto moments older than 90 days beyond the newest 10 per take
    Prune {
        #[arg(long)]
        now_ms: Option<i64>,
        #[arg(long, value_enum)]
        policy: Option<PolicyArg>,
    },
    /// Search notes (FTS5)
    Search {
        query: String,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Export the knowledge graph as JSON
    Graph,
    /// List backlinks to a note
    Backlinks { note: String },
    /// List outgoing links from a note
    Links { note: String },
    /// Reconcile Markdown files on disk with the vault documents
    Rescan,
    /// Delete a note (sticky tombstone)
    Delete { note: String },
    #[command(hide = true)]
    /// Rebuild the derived search/graph index
    RebuildIndex,
    /// Index commands: rebuild
    Index {
        #[command(subcommand)]
        cmd: IndexCmd,
    },
    #[command(hide = true)]
    /// Rename a note's title (old title kept as an alias)
    Rename { note: String, title: String },
    #[command(hide = true)]
    /// Move a note to a new path inside the vault
    Move { note: String, path: String },
    /// Daily auto backstop: capture whole-note moments older than 24 hours
    Backstop {
        #[arg(long)]
        now_ms: Option<i64>,
    },
    /// Show vault status
    Status,
    /// Set the automatic history pruning policy
    Policy {
        #[arg(value_enum)]
        policy: PolicyArg,
    },
    /// Add a block-lineage edge
    Edge {
        note: String,
        #[arg(long)]
        from: String,
        #[arg(long)]
        to: String,
        #[arg(long, value_enum, default_value_t = EdgeArg::DerivedFrom)]
        kind: EdgeArg,
    },
}

#[derive(Subcommand, Debug)]
pub enum NoteCmd {
    /// Create a note
    New {
        title: String,
        #[arg(long)]
        body: Option<String>,
        #[arg(long)]
        body_file: Option<PathBuf>,
        #[arg(long, value_delimiter = ',')]
        tags: Vec<String>,
        #[arg(long)]
        alias: Vec<String>,
        #[arg(long = "type")]
        note_type: Option<String>,
    },
    /// List notes
    List,
    /// Show a note with its blocks and ids (--raw for the projected Markdown)
    Show {
        note: String,
        #[arg(long)]
        raw: bool,
    },
    /// Replace one block's text
    Edit {
        note: String,
        block: String,
        #[arg(long)]
        text: Option<String>,
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        stdin: bool,
    },
    /// Replace a note's body with Markdown (preserving block ids where possible)
    Body {
        note: String,
        #[arg(long)]
        text: Option<String>,
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        stdin: bool,
    },
    /// Rename a note's title (old title kept as an alias)
    Rename { note: String, title: String },
    /// Move a note to a new path inside the vault
    Move { note: String, path: String },
    /// Delete a note (sticky tombstone)
    Delete { note: String },
}

#[derive(Subcommand, Debug)]
pub enum VersionCmd {
    /// Save a whole-note version
    Save {
        note: String,
        #[arg(long)]
        label: Option<String>,
    },
    /// List whole-note versions
    List { note: String },
    /// Show a note as of a version
    Show { note: String, version: String },
    /// Compare two versions of a note (or "now")
    Diff {
        note: String,
        #[arg(long)]
        from: String,
        #[arg(long)]
        to: Option<String>,
        #[arg(long, value_enum, default_value_t = FormatArg::Unified)]
        format: FormatArg,
    },
    /// Restore a note to a saved version (current state saved first)
    Restore { note: String, version: String },
}

#[derive(Subcommand, Debug)]
pub enum IndexCmd {
    /// Rebuild the derived search/graph index from vault documents
    Rebuild,
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum KindArg {
    Manual,
    Auto,
}

impl From<KindArg> for MomentKind {
    fn from(k: KindArg) -> Self {
        match k {
            KindArg::Manual => MomentKind::Manual,
            KindArg::Auto => MomentKind::Auto,
        }
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum PolicyArg {
    Standard,
    Never,
}

impl From<PolicyArg> for PruningPolicy {
    fn from(p: PolicyArg) -> Self {
        match p {
            PolicyArg::Standard => PruningPolicy::Standard,
            PolicyArg::Never => PruningPolicy::Never,
        }
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum EdgeArg {
    #[value(alias = "derived_from")]
    DerivedFrom,
    #[value(alias = "version_of")]
    VersionOf,
}

impl From<EdgeArg> for EdgeKind {
    fn from(e: EdgeArg) -> Self {
        match e {
            EdgeArg::DerivedFrom => EdgeKind::DerivedFrom,
            EdgeArg::VersionOf => EdgeKind::VersionOf,
        }
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum FormatArg {
    Old,
    New,
    Unified,
    Json,
}

#[derive(Debug)]
pub enum CliError {
    Core(AswatthaError),
    Message(String),
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CliError::Core(e) => write!(f, "{e}"),
            CliError::Message(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for CliError {}

impl From<AswatthaError> for CliError {
    fn from(e: AswatthaError) -> Self {
        CliError::Core(e)
    }
}

impl From<std::io::Error> for CliError {
    fn from(e: std::io::Error) -> Self {
        CliError::Core(AswatthaError::Io(e))
    }
}

impl From<serde_json::Error> for CliError {
    fn from(e: serde_json::Error) -> Self {
        CliError::Core(AswatthaError::Json(e))
    }
}

type CliResult<T> = std::result::Result<T, CliError>;

struct Ctx {
    vault: Option<PathBuf>,
    json: bool,
}

/// Run a parsed CLI invocation.
pub fn run(cli: Cli) -> CliResult<()> {
    let ctx = Ctx {
        vault: cli.vault.clone(),
        json: cli.json,
    };
    let json = ctx.json;
    let command = match cli.command {
        Command::Note { cmd } => match cmd {
            NoteCmd::New {
                title,
                body,
                body_file,
                tags,
                alias,
                note_type,
            } => Command::New {
                title,
                body,
                body_file,
                tags,
                alias,
                note_type,
            },
            NoteCmd::List => Command::List,
            NoteCmd::Show { note, raw } => Command::Show { note, raw },
            NoteCmd::Edit {
                note,
                block,
                text,
                file,
                stdin,
            } => Command::Edit {
                note,
                block,
                text,
                file,
                stdin,
            },
            NoteCmd::Body {
                note,
                text,
                file,
                stdin,
            } => Command::Body {
                note,
                text,
                file,
                stdin,
            },
            NoteCmd::Rename { note, title } => Command::Rename { note, title },
            NoteCmd::Move { note, path } => Command::Move { note, path },
            NoteCmd::Delete { note } => Command::Delete { note },
        },
        Command::Version { cmd } => match cmd {
            VersionCmd::Save { note, label } => Command::SaveVersion { note, label },
            VersionCmd::List { note } => Command::Versions { note },
            VersionCmd::Show { note, version } => Command::ShowVersion { note, version },
            VersionCmd::Diff {
                note,
                from,
                to,
                format,
            } => Command::VersionDiff {
                note,
                from,
                to,
                format,
            },
            VersionCmd::Restore { note, version } => Command::VersionRestore { note, version },
        },
        Command::Index { cmd } => match cmd {
            IndexCmd::Rebuild => Command::RebuildIndex,
        },
        other => other,
    };
    match command {
        Command::Init { path, name } => cmd_init(&path, name.as_deref(), json),
        Command::New {
            title,
            body,
            body_file,
            tags,
            alias,
            note_type,
        } => {
            let mut vault = open_vault(&ctx)?;
            let body = match (body, body_file) {
                (Some(b), None) => b,
                (None, Some(f)) => std::fs::read_to_string(f)?,
                (None, None) => String::new(),
                (Some(_), Some(_)) => {
                    return Err(CliError::Message(
                        "pass either --body or --body-file, not both".into(),
                    ))
                }
            };
            let summary = vault.create_note(NewNote {
                title,
                body,
                note_type,
                tags: tags
                    .into_iter()
                    .map(|t| t.trim().to_string())
                    .filter(|t| !t.is_empty())
                    .collect(),
                aliases: alias,
                extra: Default::default(),
                path: None,
            })?;
            if json {
                print_json(&summary)?;
            } else {
                println!("Created {}", summary.title);
                println!("  id: {}", summary.id);
                println!("  path: {}", summary.path);
                println!("  blocks: {}", summary.block_count);
            }
            Ok(())
        }
        Command::Import { files } => {
            let mut vault = open_vault(&ctx)?;
            let mut outcomes = Vec::new();
            for f in &files {
                outcomes.push(vault.import_file(f)?);
            }
            if json {
                print_json(&outcomes)?;
            } else {
                for o in &outcomes {
                    println!(
                        "{:?} {} ({}) — {} blocks added, {} updated, {} removed",
                        o.status,
                        o.title,
                        o.path,
                        o.blocks_added,
                        o.blocks_updated,
                        o.blocks_removed
                    );
                }
            }
            Ok(())
        }
        Command::List => {
            let mut vault = open_vault(&ctx)?;
            let notes = vault.list_notes()?;
            if json {
                print_json(&notes)?;
            } else if notes.is_empty() {
                println!("No notes.");
            } else {
                for n in &notes {
                    println!("{}  {}  [{}]  {}", n.id, n.updated, n.title, n.path);
                }
            }
            Ok(())
        }
        Command::Show { note, raw } => {
            let mut vault = open_vault(&ctx)?;
            if raw {
                let summary = vault.resolve_note(&note)?;
                let content = std::fs::read_to_string(vault.root().join(&summary.path))?;
                print!("{content}");
                return Ok(());
            }
            let view = vault.read_note(&note)?;
            if json {
                print_json(&view)?;
            } else {
                println!("{}", view.note.title);
                println!("  id: {}", view.note.id);
                println!("  path: {}", view.note.path);
                if let Some(t) = &view.note.note_type {
                    println!("  type: {t}");
                }
                if !view.note.tags.is_empty() {
                    println!("  tags: {}", view.note.tags.join(", "));
                }
                if !view.note.aliases.is_empty() {
                    println!("  aliases: {}", view.note.aliases.join(", "));
                }
                println!("  updated: {}", view.note.updated);
                println!("blocks:");
                for b in &view.blocks {
                    let preview = preview(&b.text, 88);
                    println!(
                        "  {}. [{}] ({} moments) {}",
                        b.position + 1,
                        b.id,
                        b.moment_count,
                        preview
                    );
                }
            }
            Ok(())
        }
        Command::Edit {
            note,
            block,
            text,
            file,
            stdin,
        } => {
            let mut vault = open_vault(&ctx)?;
            let text = read_text(text, file, stdin)?;
            let view = vault.edit_block(&note, &block, &text)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Updated block {} in {}", view.id, note);
                println!("  {}", preview(&view.text, 120));
            }
            Ok(())
        }
        Command::Body {
            note,
            text,
            file,
            stdin,
        } => {
            let mut vault = open_vault(&ctx)?;
            let text = read_text(text, file, stdin)?;
            let outcome = vault.set_body(&note, &text)?;
            if json {
                print_json(&outcome)?;
            } else {
                println!(
                    "{:?} {} — {} added, {} updated, {} removed",
                    outcome.status,
                    outcome.path,
                    outcome.blocks_added,
                    outcome.blocks_updated,
                    outcome.blocks_removed
                );
            }
            Ok(())
        }
        Command::Insert { note, text, index } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.insert_block(&note, index, &text)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Inserted block {} at position {}", view.id, view.position);
            }
            Ok(())
        }
        Command::DeleteBlock { note, block } => {
            let mut vault = open_vault(&ctx)?;
            vault.delete_block(&note, &block)?;
            if json {
                print_json(&json!({"deleted_block": block, "note": note}))?;
            } else {
                println!("Removed block {block} from {note} (kept in history)");
            }
            Ok(())
        }
        Command::MoveBlock { note, block, index } => {
            let mut vault = open_vault(&ctx)?;
            vault.move_block(&note, &block, index)?;
            if json {
                print_json(&json!({"moved_block": block, "index": index}))?;
            } else {
                println!("Moved block {block} to position {index}");
            }
            Ok(())
        }
        Command::SplitBlock { note, block, at } => {
            let mut vault = open_vault(&ctx)?;
            let (a, b) = vault.split_block(&note, &block, at)?;
            if json {
                print_json(&json!({"first": a, "second": b}))?;
            } else {
                println!("Split into {} and {}", a.id, b.id);
            }
            Ok(())
        }
        Command::MergeBlocks {
            note,
            first,
            second,
        } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.merge_blocks(&note, &first, &second)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Merged into block {}", view.id);
            }
            Ok(())
        }
        Command::Commit {
            note,
            block,
            label,
            kind,
        } => {
            let mut vault = open_vault(&ctx)?;
            let result = vault.commit(&note, block.as_deref(), label.as_deref(), kind.into())?;
            if json {
                print_json(&result)?;
            } else {
                for m in &result.moments {
                    println!(
                        "Saved moment {} for block {} ({}): {}",
                        m.id,
                        m.block_id,
                        m.kind.as_str(),
                        m.label.as_deref().unwrap_or("")
                    );
                }
                if let Some(nm) = &result.note_moment {
                    println!(
                        "Saved note version {} ({} entries)",
                        nm.id,
                        nm.entries.len()
                    );
                }
            }
            Ok(())
        }
        Command::Restore {
            note,
            block,
            moment,
        } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.restore(&note, &block, &moment)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Restored block {} to moment {}", view.id, moment);
                println!("  {}", preview(&view.text, 120));
            }
            Ok(())
        }
        Command::History { note, block } => {
            let mut vault = open_vault(&ctx)?;
            let history = vault.history(&note, block.as_deref())?;
            if json {
                print_json(&history)?;
            } else {
                for b in &history.blocks {
                    println!(
                        "Block {} (position {}, chosen take {})",
                        b.block_id,
                        b.position + 1,
                        b.chosen_take_id
                    );
                    for t in &b.takes {
                        println!(
                            "  take {}{}",
                            t.take_id,
                            if t.chosen { " [chosen]" } else { "" }
                        );
                        for m in t.moments.iter().rev() {
                            println!(
                                "    {}  {}  {}  {}  {}",
                                aswattha_core::ulid::format_rfc3339(m.created_at),
                                m.kind.as_str(),
                                m.id,
                                m.label.as_deref().unwrap_or("-"),
                                preview(&m.text, 60)
                            );
                        }
                    }
                }
                if !history.note_moments.is_empty() {
                    println!("Note versions:");
                    for nm in history.note_moments.iter().rev() {
                        println!(
                            "  {}  {}  {}  {}  ({} blocks)",
                            aswattha_core::ulid::format_rfc3339(nm.created_at),
                            nm.kind.as_str(),
                            nm.id,
                            nm.label.as_deref().unwrap_or("-"),
                            nm.entries.len()
                        );
                    }
                }
            }
            Ok(())
        }
        Command::Diff {
            note,
            block,
            from,
            to,
            format,
        } => {
            let mut vault = open_vault(&ctx)?;
            let to = to.unwrap_or_else(|| "now".to_string());
            let result = vault.compare_moments(&note, &block, &from, &to)?;
            match format {
                FormatArg::Json => print_json(&result)?,
                FormatArg::Old => println!("{}", result.render_old()),
                FormatArg::New => println!("{}", result.render_new()),
                FormatArg::Unified => println!("{}", result.render_unified()),
            }
            Ok(())
        }
        Command::SaveVersion { note, label } => {
            let mut vault = open_vault(&ctx)?;
            let nm = vault.capture_note_moment(&note, label.as_deref(), MomentKind::Manual)?;
            if json {
                print_json(&nm)?;
            } else {
                println!(
                    "Saved version {} ({} blocks){}",
                    nm.id,
                    nm.entries.len(),
                    nm.label
                        .as_deref()
                        .map(|l| format!(" — {l}"))
                        .unwrap_or_default()
                );
            }
            Ok(())
        }
        Command::Versions { note } => {
            let mut vault = open_vault(&ctx)?;
            let history = vault.history(&note, None)?;
            if json {
                print_json(&history.note_moments)?;
            } else if history.note_moments.is_empty() {
                println!("No note versions.");
            } else {
                for nm in history.note_moments.iter().rev() {
                    println!(
                        "{}  {}  {}  {}  ({} blocks)",
                        aswattha_core::ulid::format_rfc3339(nm.created_at),
                        nm.kind.as_str(),
                        nm.id,
                        nm.label.as_deref().unwrap_or("-"),
                        nm.entries.len()
                    );
                }
            }
            Ok(())
        }
        Command::ShowVersion { note, version } => {
            let mut vault = open_vault(&ctx)?;
            let at = vault.note_at(&note, &version)?;
            if json {
                print_json(&at)?;
            } else {
                for b in &at.blocks {
                    println!("{}\n", b.text);
                }
            }
            Ok(())
        }
        Command::VersionDiff {
            note,
            from,
            to,
            format,
        } => {
            let mut vault = open_vault(&ctx)?;
            let to = to.unwrap_or_else(|| "now".to_string());
            let result = vault.compare_versions(&note, &from, &to)?;
            match format {
                FormatArg::Json => print_json(&result)?,
                FormatArg::Old => println!("{}", result.render_old()),
                FormatArg::New => println!("{}", result.render_new()),
                FormatArg::Unified => println!("{}", result.render_unified()),
            }
            Ok(())
        }
        Command::VersionRestore { note, version } => {
            let mut vault = open_vault(&ctx)?;
            let at = vault.restore_version(&note, &version)?;
            if json {
                print_json(&at)?;
            } else {
                println!(
                    "Restored note to version {} — saved as {} ({} blocks)",
                    version,
                    at.note_moment.id,
                    at.blocks.len()
                );
            }
            Ok(())
        }
        Command::Capture { note } => {
            let mut vault = open_vault(&ctx)?;
            let moments = vault.capture_quiet(&note)?;
            if json {
                print_json(&moments)?;
            } else if moments.is_empty() {
                println!("No changes to capture.");
            } else {
                for m in &moments {
                    println!("Captured {} for block {}", m.id, m.block_id);
                }
            }
            Ok(())
        }
        Command::Sweep { idle_ms, now_ms } => {
            let mut vault = open_vault(&ctx)?;
            let now = now_ms.unwrap_or_else(aswattha_core::ulid::now_ms);
            let captures = vault.sweep_idle(idle_ms, now)?;
            if json {
                print_json(&captures)?;
            } else if captures.is_empty() {
                println!("Idle sweep captured nothing.");
            } else {
                for c in &captures {
                    println!("Captured {} moment(s) for {}", c.moments.len(), c.note_id);
                }
            }
            Ok(())
        }
        Command::Prune { now_ms, policy } => {
            let mut vault = open_vault(&ctx)?;
            let now = now_ms.unwrap_or_else(aswattha_core::ulid::now_ms);
            let report = vault.prune(now, policy.map(Into::into))?;
            if json {
                print_json(&report)?;
            } else {
                println!(
                    "Pruned {} moment(s) across {} note(s)",
                    report.pruned.len(),
                    report.notes_scanned
                );
                for p in &report.pruned {
                    println!(
                        "  {}  {}  {}",
                        aswattha_core::ulid::format_rfc3339(p.created_at),
                        p.moment_id,
                        p.note_id
                    );
                }
            }
            Ok(())
        }
        Command::Search { query, limit } => {
            let mut vault = open_vault(&ctx)?;
            let hits = vault.search(&query, limit)?;
            if json {
                print_json(&hits)?;
            } else if hits.is_empty() {
                println!("No matches.");
            } else {
                for h in &hits {
                    println!("{}  [{}]", h.title, h.path);
                    println!("  {}", h.snippet.replace('\n', " "));
                }
            }
            Ok(())
        }
        Command::Graph => {
            let mut vault = open_vault(&ctx)?;
            let graph = vault.graph()?;
            print_json(&graph)?;
            Ok(())
        }
        Command::Backlinks { note } => {
            let mut vault = open_vault(&ctx)?;
            let backlinks = vault.backlinks(&note)?;
            if json {
                print_json(&backlinks)?;
            } else if backlinks.is_empty() {
                println!("No backlinks.");
            } else {
                for b in &backlinks {
                    println!("{}  [{}]  ({})", b.from_title, b.from_path, b.kind);
                }
            }
            Ok(())
        }
        Command::Links { note } => {
            let mut vault = open_vault(&ctx)?;
            let links = vault.links(&note)?;
            if json {
                print_json(&links)?;
            } else if links.is_empty() {
                println!("No outgoing links.");
            } else {
                for l in &links {
                    match &l.to_id {
                        Some(id) => println!("{} -> {} ({})", l.target, id, l.kind),
                        None => println!("{} -> (unresolved) ({})", l.target, l.kind),
                    }
                }
            }
            Ok(())
        }
        Command::Rescan => {
            let mut vault = open_vault(&ctx)?;
            let mut events = vault.take_events();
            events.extend(vault.rescan()?);
            if json {
                print_json(&events)?;
            } else if events.is_empty() {
                println!("Vault is in sync.");
            } else {
                for e in &events {
                    println!("{}", describe_event(e));
                }
            }
            Ok(())
        }
        Command::Delete { note } => {
            let mut vault = open_vault(&ctx)?;
            let summary = vault.resolve_note(&note)?;
            vault.delete_note(&note)?;
            if json {
                print_json(&json!({"deleted": summary.id, "path": summary.path}))?;
            } else {
                println!("Deleted {} ({}) — tombstoned", summary.title, summary.id);
            }
            Ok(())
        }
        Command::Rename { note, title } => {
            let mut vault = open_vault(&ctx)?;
            let summary = vault.rename_note(&note, &title)?;
            if json {
                print_json(&summary)?;
            } else {
                println!("Renamed to '{}' ({})", summary.title, summary.id);
                println!("  path: {}", summary.path);
            }
            Ok(())
        }
        Command::Move { note, path } => {
            let mut vault = open_vault(&ctx)?;
            let summary = vault.move_note(&note, &path)?;
            if json {
                print_json(&summary)?;
            } else {
                println!("Moved to {} ({})", summary.path, summary.id);
            }
            Ok(())
        }
        Command::Backstop { now_ms } => {
            let mut vault = open_vault(&ctx)?;
            let now = now_ms.unwrap_or_else(aswattha_core::ulid::now_ms);
            let captured = vault.daily_backstop(now)?;
            if json {
                print_json(&captured)?;
            } else if captured.is_empty() {
                println!("Daily backstop captured nothing.");
            } else {
                for nm in &captured {
                    println!(
                        "Captured note version {} ({} blocks)",
                        nm.id,
                        nm.entries.len()
                    );
                }
            }
            Ok(())
        }
        Command::RebuildIndex => {
            let mut vault = open_vault(&ctx)?;
            let count = vault.rebuild_index()?;
            if json {
                print_json(&json!({"indexed": count, "index": vault.index_path()}))?;
            } else {
                println!(
                    "Rebuilt index: {} note(s) at {}",
                    count,
                    vault.index_path().display()
                );
            }
            Ok(())
        }
        Command::Status => {
            let mut vault = open_vault(&ctx)?;
            let notes = vault.list_notes()?;
            let graph = vault.graph()?;
            let status = json!({
                "name": vault.name(),
                "vault_id": vault.config().vault_id,
                "root": vault.root(),
                "state_dir": vault.state_dir(),
                "index": vault.index_path(),
                "notes": notes.len(),
                "edges": graph.edges.len(),
                "unresolved_links": graph.unresolved.len(),
                "history_pruning": vault.config().settings.history_pruning.as_str(),
                "last_idle_sweep_ms": vault.config().settings.last_idle_sweep_ms,
            });
            if json {
                print_json(&status)?;
            } else {
                println!("{} ({})", vault.name(), vault.config().vault_id);
                println!("  root: {}", vault.root().display());
                println!("  index: {}", vault.index_path().display());
                println!("  notes: {}", notes.len());
                println!(
                    "  graph: {} edges, {} unresolved links",
                    graph.edges.len(),
                    graph.unresolved.len()
                );
                println!(
                    "  history pruning: {}",
                    vault.config().settings.history_pruning.as_str()
                );
            }
            Ok(())
        }
        Command::Policy { policy } => {
            let mut vault = open_vault(&ctx)?;
            vault.set_history_pruning(policy.into())?;
            if json {
                print_json(
                    &json!({"history_pruning": vault.config().settings.history_pruning.as_str()}),
                )?;
            } else {
                println!(
                    "History pruning policy: {}",
                    vault.config().settings.history_pruning.as_str()
                );
            }
            Ok(())
        }
        Command::Edge {
            note,
            from,
            to,
            kind,
        } => {
            let mut vault = open_vault(&ctx)?;
            let edge: Edge = vault.add_edge(&note, &from, &to, kind.into())?;
            if json {
                print_json(&edge)?;
            } else {
                println!(
                    "Added {} edge {} -> {}",
                    edge.kind.as_str(),
                    edge.from,
                    edge.to
                );
            }
            Ok(())
        }
        Command::Note { .. } | Command::Version { .. } | Command::Index { .. } => {
            unreachable!("nested commands are normalized before dispatch")
        }
    }
}

fn cmd_init(path: &Path, name: Option<&str>, json: bool) -> CliResult<()> {
    let vault = Vault::init_with_options(path, name, VaultOptions::default())?;
    if json {
        print_json(&json!({
            "root": vault.root(),
            "name": vault.name(),
            "vault_id": vault.config().vault_id,
            "index": vault.index_path(),
        }))?;
    } else {
        println!(
            "Initialised vault '{}' at {}",
            vault.name(),
            vault.root().display()
        );
        println!("  id: {}", vault.config().vault_id);
        println!("  index: {}", vault.index_path().display());
    }
    Ok(())
}

fn open_vault(ctx: &Ctx) -> CliResult<Vault> {
    let path = match &ctx.vault {
        Some(p) => p.clone(),
        None => discover_vault()?,
    };
    Ok(Vault::open_with_options(&path, VaultOptions::default())?)
}

fn discover_vault() -> CliResult<PathBuf> {
    let cwd = std::env::current_dir()?;
    let mut cur: &Path = &cwd;
    loop {
        if cur.join(".aswattha").join("vault.json").exists() {
            return Ok(cur.to_path_buf());
        }
        match cur.parent() {
            Some(p) => cur = p,
            None => {
                return Err(CliError::Message(
                    "no Aswattha vault found here or in any parent directory; run `aswattha init <path>` or pass --vault".into(),
                ))
            }
        }
    }
}

fn read_text(text: Option<String>, file: Option<PathBuf>, stdin: bool) -> CliResult<String> {
    let count = text.is_some() as usize + file.is_some() as usize + stdin as usize;
    if count != 1 {
        return Err(CliError::Message(
            "provide exactly one of --text, --file, or --stdin".into(),
        ));
    }
    if let Some(t) = text {
        return Ok(t);
    }
    if let Some(f) = file {
        return Ok(std::fs::read_to_string(f)?);
    }
    let mut buf = String::new();
    std::io::stdin().read_to_string(&mut buf)?;
    Ok(buf)
}

fn print_json<T: serde::Serialize>(value: &T) -> CliResult<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}

fn preview(text: &str, max_chars: usize) -> String {
    let one_line: String = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ⏎ ");
    let count = one_line.chars().count();
    if count > max_chars {
        let cut: String = one_line.chars().take(max_chars.saturating_sub(1)).collect();
        format!("{cut}…")
    } else {
        one_line
    }
}

fn describe_event(e: &SyncEvent) -> String {
    match e {
        SyncEvent::Created { note_id, path } => format!("created {path} ({note_id})"),
        SyncEvent::Updated {
            note_id,
            path,
            blocks_changed,
        } => format!("updated {path} ({note_id}) — {blocks_changed} block(s) changed"),
        SyncEvent::Moved { note_id, from, to } => format!("moved {from} -> {to} ({note_id})"),
        SyncEvent::RestoredFromDeletion { note_id, path } => {
            format!("restored deleted file {path} from document ({note_id})")
        }
        SyncEvent::TombstoneEnforced { note_id, path } => {
            format!("removed resurrected file {path} (tombstoned {note_id})")
        }
        SyncEvent::DuplicateId {
            note_id,
            path,
            kept,
        } => format!("duplicate id {note_id} in {path}; kept {kept}"),
        SyncEvent::Error { path, message } => format!("error in {path}: {message}"),
        SyncEvent::IndexRebuilt { notes } => format!("rebuilt index ({notes} notes)"),
    }
}

#[allow(dead_code)]
fn _assert_core_result_used(_: CoreResult<()>) {}
