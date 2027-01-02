//! Aswattha's command-line interface: a scriptable surface over the same core
//! operations the local HTTP API and MCP server will expose.

use std::io::Read;
use std::path::{Path, PathBuf};

use clap::{Parser, Subcommand, ValueEnum};
use serde_json::json;

use aswattha_core::{
    AswatthaError, BlockKind, BlockTreeNode, BondKind, BranchTier, EchoOptions, Edge, EdgeKind,
    ExportOptions, ImportOptions, MarkKind, MomentKind, NewNote, PruningPolicy,
    Result as CoreResult, SyncEvent, Vault, VaultOptions,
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
    /// Import Markdown files, or a versioned vault bundle, into the vault
    Import {
        files: Vec<PathBuf>,
        #[arg(long)]
        dry_run: bool,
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
    /// Show a note as a sentence-block tree
    Tree {
        note: String,
        #[arg(long)]
        all: bool,
    },
    /// Branch a new child block under a block
    Branch {
        note: String,
        parent: String,
        text: String,
    },
    /// Branch from a grain/shoot span inside a block
    BranchSpan {
        note: String,
        parent: String,
        start: usize,
        end: usize,
        /// grain (word) or shoot (phrase)
        tier: String,
        text: String,
    },
    /// Set a block's kind/sigil (plain, question, claim, definition, evidence, contrast, fleeting, aside, step, branch, branch-span)
    Kind {
        note: String,
        block: String,
        kind: String,
    },
    /// Indent a block under its previous sibling
    Indent { note: String, block: String },
    /// Outdent a block so it becomes a sibling of its parent
    Outdent { note: String, block: String },
    /// Split a block into sentence blocks
    SplitSentences { note: String, block: String },
    /// Fold or unfold a block (view state only; never changes content)
    Fold {
        note: String,
        block: String,
        #[arg(long)]
        unfold: bool,
    },
    /// Apply an inline mark to a byte range (or --find substring) of a block
    Mark {
        note: String,
        block: String,
        #[arg(long)]
        start: Option<usize>,
        #[arg(long)]
        end: Option<usize>,
        #[arg(long)]
        find: Option<String>,
        #[arg(long, value_enum, default_value_t = MarkArg::Highlight)]
        kind: MarkArg,
        #[arg(long)]
        color: Option<String>,
        #[arg(long)]
        target: Option<String>,
    },
    /// Remove all inline mark syntax from a block
    Unmark { note: String, block: String },
    /// List tokens for a note (or one block)
    Tokens {
        note: String,
        #[arg(long)]
        block: Option<String>,
        #[arg(long)]
        with_embeds: bool,
    },
    /// Show inline mark spans for a note
    Marks { note: String },
    /// Word usage from the token index
    Word { word: String },
    /// Insert an embed block referencing another note, heading, or block
    Embed {
        note: String,
        target: String,
        #[arg(long, default_value_t = 0)]
        index: usize,
    },
    /// Show embeds in a note, expanded live from their sources
    Embeds { note: String },
    /// Resolve a link/embed target from a note
    Resolve { note: String, target: String },
    /// Notes that embed a note
    Embedders { note: String },
    /// Notes that transclude a specific block
    EmbeddersOfBlock { block: String },
    /// Suggest link/embed targets from all notes, headings, and block ids
    LinkSuggest {
        prefix: String,
        #[arg(long, default_value_t = 20)]
        limit: usize,
    },
    /// Parse a note: parts of speech, connectives, reasoning chains
    Parse {
        note: String,
        #[arg(long)]
        block: Option<String>,
    },
    /// List auto-detected bonds between blocks (or explain one)
    Bonds {
        #[arg(long)]
        note: Option<String>,
        #[arg(long)]
        kind: Option<String>,
        #[arg(long)]
        min_score: Option<f64>,
        #[arg(long)]
        explain: Option<String>,
        #[arg(long)]
        recompute: bool,
    },
    /// List idea clusters (communities over the bond graph)
    Clusters {
        #[arg(long, default_value_t = 1)]
        min_size: usize,
    },
    /// Echo: suggestions from your own writing for the text before the cursor
    Suggest {
        /// Text before the cursor (reads stdin when omitted)
        context: Option<String>,
        #[arg(long, default_value_t = 9)]
        limit: usize,
        #[arg(long)]
        include_sources: bool,
        #[arg(long)]
        exclude: Vec<String>,
        #[arg(long)]
        accept: Option<String>,
        #[arg(long)]
        reject: Option<String>,
        #[arg(long)]
        stats: bool,
    },
    /// Time-travel: growth per day, or the vault as of a date (--at DATE)
    Growth {
        #[arg(long)]
        from: Option<String>,
        #[arg(long)]
        to: Option<String>,
        #[arg(long)]
        at: Option<String>,
    },
    /// Show the vault as it was at a date (YYYY-MM-DD or RFC3339)
    At { date: String },
    /// Export the vault as a versioned aswattha-vault/1 bundle
    Export {
        path: PathBuf,
        #[arg(long)]
        no_store: bool,
        #[arg(long)]
        no_sidecars: bool,
    },
    /// Export a note (or the whole vault) in the .asw stream language
    ExportAsw {
        /// A note (title, path or id), or "vault" for every note
        #[arg(default_value = "vault")]
        target: String,
        /// Output file (note) or directory (vault); default stdout / ./asw-export
        out: Option<PathBuf>,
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
    Branch,
}

impl From<EdgeArg> for EdgeKind {
    fn from(e: EdgeArg) -> Self {
        match e {
            EdgeArg::DerivedFrom => EdgeKind::DerivedFrom,
            EdgeArg::VersionOf => EdgeKind::VersionOf,
            EdgeArg::Branch => EdgeKind::Branch,
        }
    }
}

#[derive(Clone, Copy, Debug, ValueEnum)]
pub enum MarkArg {
    Bold,
    Italic,
    Code,
    Highlight,
    Color,
    Link,
}

impl From<MarkArg> for MarkKind {
    fn from(m: MarkArg) -> Self {
        match m {
            MarkArg::Bold => MarkKind::Bold,
            MarkArg::Italic => MarkKind::Italic,
            MarkArg::Code => MarkKind::Code,
            MarkArg::Highlight => MarkKind::Highlight,
            MarkArg::Color => MarkKind::Color,
            MarkArg::Link => MarkKind::Link,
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
        Command::Import { files, dry_run } => {
            let mut vault = open_vault(&ctx)?;
            let mut bundle_reports = Vec::new();
            let mut outcomes = Vec::new();
            for f in &files {
                if is_bundle_file(f) {
                    let report = vault.import_bundle_with(
                        f,
                        &ImportOptions { dry_run },
                    )?;
                    if json {
                        bundle_reports.push(report);
                    } else {
                        println!(
                            "{} {} bundle{}{}",
                            if dry_run { "Dry-run import of" } else { "Imported" },
                            report.format,
                            report
                                .migrated_from
                                .as_ref()
                                .map(|from| format!(" (upgraded from {from})"))
                                .unwrap_or_default(),
                            if dry_run { " — nothing written" } else { "" }
                        );
                        println!(
                            "  notes: +{} added, {} updated, {} unchanged, {} skipped",
                            report.notes_added,
                            report.notes_updated,
                            report.notes_unchanged,
                            report.notes_skipped
                        );
                        println!(
                            "  boards: {} imported, {} unchanged, {} conflicted",
                            report.boards_imported, report.boards_unchanged, report.boards_conflicted
                        );
                        println!(
                            "  metadata: {} imported, {} unchanged, {} conflicted; {} tombstone(s); {} checksum(s) verified",
                            report.metadata_imported,
                            report.metadata_unchanged,
                            report.metadata_conflicted,
                            report.tombstones_imported,
                            report.checksums_verified
                        );
                        for w in &report.warnings {
                            println!("  warning: {w}");
                        }
                        for d in &report.dropped {
                            println!("  dropped: {d}");
                        }
                    }
                } else {
                    outcomes.push(vault.import_file(f)?);
                }
            }
            if json {
                if bundle_reports.is_empty() {
                    print_json(&outcomes)?;
                } else if outcomes.is_empty() && bundle_reports.len() == 1 {
                    print_json(&bundle_reports[0])?;
                } else {
                    print_json(&json!({"bundles": bundle_reports, "markdown": outcomes}))?;
                }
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
        Command::Tree { note, all } => {
            let mut vault = open_vault(&ctx)?;
            let tree = vault.tree(&note)?;
            if json {
                print_json(&tree)?;
            } else {
                println!("{}", tree.title);
                for root in &tree.roots {
                    print_tree_node(root, 0, all);
                }
            }
            Ok(())
        }
        Command::Branch { note, parent, text } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.branch_block(&note, &parent, &text)?;
            if json {
                print_json(&view)?;
            } else {
                println!(
                    "Branched block {} under {} (depth {})",
                    view.id,
                    view.parent.as_deref().unwrap_or("-"),
                    view.depth
                );
            }
            Ok(())
        }
        Command::BranchSpan {
            note,
            parent,
            start,
            end,
            tier,
            text,
        } => {
            let mut vault = open_vault(&ctx)?;
            let tier = BranchTier::parse(&tier).ok_or_else(|| {
                CliError::Message(format!("unknown tier '{tier}' (grain or shoot)"))
            })?;
            let view = vault.branch_span(&note, &parent, start, end, tier, &text)?;
            if json {
                print_json(&view)?;
            } else {
                println!(
                    "Branched {} block {} under {} at {start}..{end} (depth {})",
                    tier.as_str(),
                    view.id,
                    view.parent.as_deref().unwrap_or("-"),
                    view.depth
                );
            }
            Ok(())
        }
        Command::Kind { note, block, kind } => {
            let mut vault = open_vault(&ctx)?;
            let kind = BlockKind::parse(&kind)
                .ok_or_else(|| CliError::Message(format!("unknown block kind '{kind}'")))?;
            let view = vault.set_kind(&note, &block, kind)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Set block {} kind to {}", view.id, view.kind.as_str());
            }
            Ok(())
        }
        Command::Indent { note, block } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.indent_block(&note, &block)?;
            if json {
                print_json(&view)?;
            } else {
                println!(
                    "Indented block {} under {} (depth {})",
                    view.id,
                    view.parent.as_deref().unwrap_or("-"),
                    view.depth
                );
            }
            Ok(())
        }
        Command::Outdent { note, block } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.outdent_block(&note, &block)?;
            if json {
                print_json(&view)?;
            } else {
                println!(
                    "Outdented block {} (parent {}, depth {})",
                    view.id,
                    view.parent.as_deref().unwrap_or("-"),
                    view.depth
                );
            }
            Ok(())
        }
        Command::SplitSentences { note, block } => {
            let mut vault = open_vault(&ctx)?;
            let views = vault.split_sentences(&note, &block)?;
            if json {
                print_json(&views)?;
            } else {
                println!("{} block(s):", views.len());
                for v in &views {
                    println!("  [{}] {}", v.id, preview(&v.text, 100));
                }
            }
            Ok(())
        }
        Command::Fold {
            note,
            block,
            unfold,
        } => {
            let mut vault = open_vault(&ctx)?;
            vault.fold(&note, &block, !unfold)?;
            let folded = vault.folded_blocks(&note)?;
            if json {
                print_json(&json!({"folded": folded}))?;
            } else if unfold {
                println!("Unfolded block {block}");
            } else {
                println!("Folded block {block}");
            }
            Ok(())
        }
        Command::Mark {
            note,
            block,
            start,
            end,
            find,
            kind,
            color,
            target,
        } => {
            let mut vault = open_vault(&ctx)?;
            let mark_kind: MarkKind = kind.into();
            let (start, end) = if let Some(needle) = find {
                let view = vault.read_note(&note)?;
                let b = view
                    .blocks
                    .iter()
                    .find(|b| b.id == block || b.id.starts_with(&block))
                    .ok_or_else(|| CliError::Message(format!("block not found: {block}")))?;
                let pos = b.text.find(&needle).ok_or_else(|| {
                    CliError::Message(format!("text not found in block: {needle}"))
                })?;
                (pos, pos + needle.len())
            } else {
                match (start, end) {
                    (Some(s), Some(e)) => (s, e),
                    _ => {
                        return Err(CliError::Message(
                            "pass --find TEXT or both --start and --end (byte offsets)".into(),
                        ))
                    }
                }
            };
            let view = if mark_kind == MarkKind::Link {
                let t = target.as_deref().ok_or_else(|| {
                    CliError::Message("--kind link requires --target URL".into())
                })?;
                vault.mark_link(&note, &block, start, end, t)?
            } else {
                vault.mark_block(&note, &block, start, end, mark_kind, color.as_deref())?
            };
            if json {
                print_json(&view)?;
            } else {
                println!("Marked block {} ({})", view.id, mark_kind.as_str());
                println!("  {}", preview(&view.text, 140));
            }
            Ok(())
        }
        Command::Unmark { note, block } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.unmark_block(&note, &block)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Removed marks from block {}", view.id);
                println!("  {}", preview(&view.text, 140));
            }
            Ok(())
        }
        Command::Tokens {
            note,
            block,
            with_embeds,
        } => {
            let mut vault = open_vault(&ctx)?;
            if with_embeds {
                let rows = vault.index_tokens(&note)?;
                if json {
                    print_json(&rows)?;
                } else {
                    for t in &rows {
                        println!(
                            "{}  {}  {}  [{}..{}]{}",
                            t.block_id,
                            t.kind,
                            t.text,
                            t.start,
                            t.end,
                            if t.embedded { "  (embedded)" } else { "" }
                        );
                    }
                }
            } else if let Some(b) = block {
                let bt = vault.block_tokens(&note, &b)?;
                if json {
                    print_json(&bt)?;
                } else {
                    for t in &bt.tokens {
                        println!(
                            "{}  {}  {}  [{}..{}]",
                            t.kind.as_str(),
                            t.text,
                            t.norm,
                            t.start,
                            t.end
                        );
                    }
                }
            } else {
                let all = vault.tokens(&note)?;
                if json {
                    print_json(&all)?;
                } else {
                    for bt in &all {
                        println!("block {}", bt.block_id);
                        for t in &bt.tokens {
                            println!(
                                "  {}  {}  [{}..{}]",
                                t.kind.as_str(),
                                t.text,
                                t.start,
                                t.end
                            );
                        }
                    }
                }
            }
            Ok(())
        }
        Command::Marks { note } => {
            let mut vault = open_vault(&ctx)?;
            let marks = vault.marks(&note)?;
            if json {
                print_json(&marks)?;
            } else {
                for bm in &marks {
                    for m in &bm.marks {
                        println!(
                            "{}  {}  {}  [{}..{}]{}",
                            bm.block_id,
                            m.kind.as_str(),
                            m.text,
                            m.start,
                            m.end,
                            m.color
                                .as_deref()
                                .map(|c| format!("  colour={c}"))
                                .unwrap_or_default()
                        );
                    }
                }
            }
            Ok(())
        }
        Command::Word { word } => {
            let mut vault = open_vault(&ctx)?;
            let usage = vault.word_usage(&word)?;
            if json {
                print_json(&usage)?;
            } else if usage.is_empty() {
                println!("No usage of '{word}'.");
            } else {
                for u in &usage {
                    println!(
                        "{}  block {}  x{}{}",
                        u.note_id,
                        u.block_id,
                        u.count,
                        if u.embedded { "  (embedded)" } else { "" }
                    );
                }
            }
            Ok(())
        }
        Command::Embed {
            note,
            target,
            index,
        } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.add_embed(&note, index, &target)?;
            if json {
                print_json(&view)?;
            } else {
                println!("Inserted embed block {} at position {}", view.id, view.position);
                println!("  {}", view.text);
            }
            Ok(())
        }
        Command::Embeds { note } => {
            let mut vault = open_vault(&ctx)?;
            let embeds = vault.embeds(&note)?;
            if json {
                print_json(&embeds)?;
            } else if embeds.is_empty() {
                println!("No embeds.");
            } else {
                for e in &embeds {
                    println!(
                        "{}  [{}]  {}",
                        e.raw,
                        e.status.as_str(),
                        e.source_note_title.as_deref().unwrap_or("-")
                    );
                    if !e.content.is_empty() {
                        println!("  {}", preview(&e.content, 120));
                    }
                    for c in &e.children {
                        println!(
                            "  nested: {} [{}]{}",
                            c.raw,
                            c.status.as_str(),
                            if c.cycle { " (cycle)" } else { "" }
                        );
                    }
                }
            }
            Ok(())
        }
        Command::Resolve { note, target } => {
            let mut vault = open_vault(&ctx)?;
            let resolved = vault.resolve_reference(&note, &target)?;
            if json {
                print_json(&resolved)?;
            } else {
                println!(
                    "{} -> {} (note {}, block {})",
                    resolved.reference.syntax(),
                    resolved.status.as_str(),
                    resolved.note_title.as_deref().unwrap_or("-"),
                    resolved.block_id.as_deref().unwrap_or("-")
                );
            }
            Ok(())
        }
        Command::Embedders { note } => {
            let mut vault = open_vault(&ctx)?;
            let embedders = vault.embedders(&note)?;
            if json {
                print_json(&embedders)?;
            } else if embedders.is_empty() {
                println!("No embedders.");
            } else {
                for e in &embedders {
                    println!(
                        "{}  {}  {}  x{}",
                        e.from_title, e.from_id, e.kind, e.count
                    );
                }
            }
            Ok(())
        }
        Command::EmbeddersOfBlock { block } => {
            let mut vault = open_vault(&ctx)?;
            let embedders = vault.embedders_of_block(&block)?;
            if json {
                print_json(&embedders)?;
            } else if embedders.is_empty() {
                println!("No embedders.");
            } else {
                for e in &embedders {
                    println!(
                        "{}  {}  {}  x{}",
                        e.from_title, e.from_id, e.kind, e.count
                    );
                }
            }
            Ok(())
        }
        Command::LinkSuggest { prefix, limit } => {
            let mut vault = open_vault(&ctx)?;
            let suggestions = vault.suggest_links(&prefix, limit)?;
            if json {
                print_json(&suggestions)?;
            } else if suggestions.is_empty() {
                println!("No suggestions.");
            } else {
                for s in &suggestions {
                    println!("{}  {}  {}", s.kind, s.target, preview(&s.preview, 60));
                }
            }
            Ok(())
        }
        Command::Parse { note, block } => {
            let mut vault = open_vault(&ctx)?;
            if let Some(b) = block {
                let analysis = vault.parse_block(&note, &b)?;
                if json {
                    print_json(&analysis)?;
                } else {
                    println!("block {}  role={}", analysis.block_id, analysis.role.map(|r| r.as_str()).unwrap_or("-"));
                    for t in &analysis.tokens {
                        println!(
                            "  {:<11} {:<16} {}{}",
                            t.pos.as_str(),
                            t.text,
                            if t.lemma != t.norm { format!("→{}", t.lemma) } else { String::new() },
                            t.role.map(|r| format!("  [{}]", r.as_str())).unwrap_or_default()
                        );
                    }
                    for c in &analysis.connectives {
                        println!(
                            "  connective: {}  ({})  [{}..{}]{}",
                            c.text,
                            c.role.as_str(),
                            c.start,
                            c.end,
                            if c.initial { "  initial" } else { "" }
                        );
                    }
                    if !analysis.noun_phrases.is_empty() {
                        println!("  phrases: {}", analysis.noun_phrases.join(" · "));
                    }
                    for ch in &analysis.chains {
                        println!(
                            "  chain: {} {} -> {}  ({})",
                            ch.role.as_str(),
                            ch.block_id,
                            ch.target_block_id.as_deref().unwrap_or("-"),
                            ch.suggested_edge
                                .as_ref()
                                .map(|e| format!("{} -> {} [{}]", e.from, e.to, e.kind))
                                .unwrap_or_else(|| "sentence-level".into())
                        );
                    }
                }
            } else {
                let parse = vault.parse_note(&note)?;
                if json {
                    print_json(&parse)?;
                } else {
                    println!("{} — {} block(s), {} chain(s)", parse.title, parse.blocks.len(), parse.chains.len());
                    for b in &parse.blocks {
                        let counts = {
                            let mut m: std::collections::BTreeMap<&str, usize> = std::collections::BTreeMap::new();
                            for t in &b.tokens {
                                *m.entry(t.pos.as_str()).or_insert(0) += 1;
                            }
                            m.into_iter()
                                .map(|(k, v)| format!("{k}:{v}"))
                                .collect::<Vec<_>>()
                                .join(" ")
                        };
                        println!(
                            "  [{}] role={} kind={}  {}",
                            b.block_id,
                            b.role.map(|r| r.as_str()).unwrap_or("-"),
                            b.kind_suggestion.map(|k| k.as_str()).unwrap_or("-"),
                            preview(&b.text, 70)
                        );
                        println!("      {counts}");
                        if !b.connectives.is_empty() {
                            let cs: Vec<String> = b
                                .connectives
                                .iter()
                                .map(|c| format!("{} ({})", c.text, c.role.as_str()))
                                .collect();
                            println!("      connectives: {}", cs.join(", "));
                        }
                    }
                    for ch in &parse.chains {
                        println!(
                            "  chain: {} {} -> {}  ({})",
                            ch.role.as_str(),
                            ch.block_id,
                            ch.target_block_id.as_deref().unwrap_or("-"),
                            ch.suggested_edge
                                .as_ref()
                                .map(|e| format!("{} -> {} [{}]", e.from, e.to, e.kind))
                                .unwrap_or_else(|| "sentence-level".into())
                        );
                    }
                }
            }
            Ok(())
        }
        Command::Bonds {
            note,
            kind,
            min_score,
            explain,
            recompute,
        } => {
            let mut vault = open_vault(&ctx)?;
            if let Some(id) = explain {
                let bond = vault.explain_bond(&id)?;
                if json {
                    print_json(&bond)?;
                } else {
                    println!(
                        "{}  {}  score {:.2}  confidence {:.2}  {}",
                        bond.id,
                        bond.kind.as_str(),
                        bond.score,
                        bond.confidence,
                        if bond.cross_note { "cross-note" } else { "same-note" }
                    );
                    println!("  {} ({}) -> {} ({})", bond.from_block_id, bond.from_note_id, bond.to_block_id, bond.to_note_id);
                    println!("  why: {}", bond.evidence.explanation);
                }
                return Ok(());
            }
            if recompute {
                let report = vault.recompute_bonds()?;
                if json {
                    print_json(&report)?;
                } else {
                    println!(
                        "Recomputed bonds over {} block(s): {} bond(s) ({} same, {} similar, {} contrasts), {} cluster(s), provider {}",
                        report.blocks,
                        report.bonds,
                        report.same,
                        report.similar,
                        report.contrasts,
                        report.clusters,
                        report.provider
                    );
                }
                return Ok(());
            }
            let mut bonds = match &note {
                Some(n) => vault.bonds_for_note(n)?,
                None => vault.bonds()?,
            };
            if let Some(k) = &kind {
                let want = BondKind::parse(k).ok_or_else(|| {
                    CliError::Message(format!("unknown bond kind: {k} (bond|similar|contrasts)"))
                })?;
                bonds.retain(|b| b.kind == want);
            }
            if let Some(min) = min_score {
                bonds.retain(|b| b.score >= min);
            }
            if json {
                print_json(&bonds)?;
            } else if bonds.is_empty() {
                println!("No bonds.");
            } else {
                for b in &bonds {
                    println!(
                        "{}  {}  score {:.2}  conf {:.2}  {} -> {}  ({})",
                        b.id,
                        b.kind.as_str(),
                        b.score,
                        b.confidence,
                        b.from_block_id,
                        b.to_block_id,
                        if b.cross_note { "cross-note" } else { "same-note" }
                    );
                    println!("  why: {}", b.evidence.explanation);
                }
            }
            Ok(())
        }
        Command::Clusters { min_size } => {
            let mut vault = open_vault(&ctx)?;
            let clusters: Vec<_> = vault
                .clusters()?
                .into_iter()
                .filter(|c| c.size >= min_size)
                .collect();
            if json {
                print_json(&clusters)?;
            } else if clusters.is_empty() {
                println!("No clusters.");
            } else {
                for c in &clusters {
                    println!(
                        "{}  {} block(s)  {} note(s)  cohesion {:.2}  keywords: {}",
                        c.id,
                        c.size,
                        c.note_ids.len(),
                        c.cohesion,
                        if c.keywords.is_empty() { "-".into() } else { c.keywords.join(", ") }
                    );
                    println!("  blocks: {}", c.block_ids.join(", "));
                }
            }
            Ok(())
        }
        Command::Suggest {
            context,
            limit,
            include_sources,
            exclude,
            accept,
            reject,
            stats,
        } => {
            let vault = open_vault(&ctx)?;
            if let Some(text) = accept {
                vault.echo_accept(&text)?;
                if json {
                    print_json(&json!({"accepted": text}))?;
                } else {
                    println!("Accepted '{text}'");
                }
                return Ok(());
            }
            if let Some(text) = reject {
                vault.echo_reject(&text)?;
                if json {
                    print_json(&json!({"rejected": text}))?;
                } else {
                    println!("Rejected '{text}'");
                }
                return Ok(());
            }
            if stats {
                let st = vault.echo_stats()?;
                if json {
                    print_json(&st)?;
                } else {
                    println!(
                        "Echo is learning your voice — {} word(s) from {} note(s), {} block(s), {} phrase(s), {} n-gram(s) ({} source block(s) excluded)",
                        st.words, st.notes, st.blocks, st.phrases, st.ngrams, st.source_blocks
                    );
                }
                return Ok(());
            }
            let text = match context {
                Some(c) => c,
                None => {
                    let mut buf = String::new();
                    std::io::stdin().read_to_string(&mut buf)?;
                    buf
                }
            };
            let opts = EchoOptions {
                limit,
                include_sources,
                exclude,
            };
            let suggestions = vault.echo_suggest_with(&text, &opts)?;
            if json {
                print_json(&suggestions)?;
            } else if suggestions.is_empty() {
                println!("No suggestions.");
            } else {
                for (i, s) in suggestions.iter().enumerate() {
                    println!(
                        "{}. {}  ({}, score {:.2}, n={}){}",
                        i + 1,
                        s.insert,
                        s.kind,
                        s.score,
                        s.count,
                        if s.replaces_partial {
                            format!("  [completes: {}]", s.text)
                        } else {
                            String::new()
                        }
                    );
                }
            }
            Ok(())
        }
        Command::Growth { from, to, at } => {
            let mut vault = open_vault(&ctx)?;
            if let Some(date) = at {
                let view = vault.vault_at(&date)?;
                if json {
                    print_json(&view)?;
                } else {
                    println!(
                        "Vault at {}: {} note(s), {} block(s), {} word(s), {} bond(s), {} cluster(s), {} concept(s)",
                        view.date,
                        view.counts.notes,
                        view.counts.blocks,
                        view.counts.words,
                        view.counts.bonds,
                        view.counts.clusters,
                        view.counts.concepts
                    );
                    for n in &view.notes {
                        println!("  {}  [{}]  {}  ({} blocks)", n.id, n.state, n.title, n.block_count);
                    }
                    for w in &view.warnings {
                        println!("  warning: {w}");
                    }
                }
                return Ok(());
            }
            let report = vault.growth_range(from.as_deref(), to.as_deref())?;
            if json {
                print_json(&report)?;
            } else {
                println!(
                    "Growth: {} note(s), {} block(s), {} word(s), {} bond(s), {} cluster(s), {} concept(s)",
                    report.totals.notes,
                    report.totals.blocks,
                    report.totals.words,
                    report.totals.bonds,
                    report.totals.clusters,
                    report.totals.concepts
                );
                for d in &report.days {
                    println!(
                        "  {}  notes +{}  edited {}  blocks +{}  words +{}  bonds +{}  concepts +{}",
                        d.date,
                        d.notes_created,
                        d.notes_edited,
                        d.blocks_created,
                        d.words_added,
                        d.bonds_formed,
                        d.concepts_reached
                    );
                }
            }
            Ok(())
        }
        Command::At { date } => {
            let mut vault = open_vault(&ctx)?;
            let view = vault.vault_at(&date)?;
            if json {
                print_json(&view)?;
            } else {
                println!(
                    "Vault at {}: {} note(s), {} block(s), {} word(s), {} bond(s), {} cluster(s), {} concept(s)",
                    view.date,
                    view.counts.notes,
                    view.counts.blocks,
                    view.counts.words,
                    view.counts.bonds,
                    view.counts.clusters,
                    view.counts.concepts
                );
                for n in &view.notes {
                    println!("  {}  [{}]  {}  ({} blocks)", n.id, n.state, n.title, n.block_count);
                }
                for w in &view.warnings {
                    println!("  warning: {w}");
                }
            }
            Ok(())
        }
        Command::Export {
            path,
            no_store,
            no_sidecars,
        } => {
            let mut vault = open_vault(&ctx)?;
            let report = vault.export_bundle_with(
                &path,
                &ExportOptions {
                    include_store: !no_store,
                    include_sidecars: !no_sidecars,
                },
            )?;
            if json {
                print_json(&report)?;
            } else {
                println!(
                    "Exported {} — {} file(s), {} note(s), {} block(s), {} document(s), {} board(s), {} bytes",
                    report.path,
                    report.files,
                    report.notes,
                    report.blocks,
                    report.documents,
                    report.boards,
                    report.bytes
                );
            }
            Ok(())
        }
        Command::ExportAsw { target, out } => {
            let mut vault = open_vault(&ctx)?;
            let whole_vault = matches!(target.to_ascii_lowercase().as_str(), "vault" | "all" | "*");
            if whole_vault {
                let dir = out.unwrap_or_else(|| PathBuf::from("asw-export"));
                let written = vault.export_asw_dir(&dir)?;
                if json {
                    print_json(&json!({
                        "dir": dir.display().to_string(),
                        "files": written.iter().map(|p| p.display().to_string()).collect::<Vec<_>>(),
                    }))?;
                } else {
                    println!(
                        "Exported {} note(s) as .asw to {}",
                        written.len(),
                        dir.display()
                    );
                }
            } else {
                let text = vault.export_asw(&target)?;
                match out {
                    Some(path) => {
                        if let Some(parent) = path.parent() {
                            if !parent.as_os_str().is_empty() {
                                std::fs::create_dir_all(parent)?;
                            }
                        }
                        std::fs::write(&path, &text)?;
                        if json {
                            print_json(&json!({
                                "note": target,
                                "path": path.display().to_string(),
                            }))?;
                        } else {
                            println!("Exported {} to {}", target, path.display());
                        }
                    }
                    None => print!("{text}"),
                }
            }
            Ok(())
        }
        Command::Note { .. } | Command::Version { .. } | Command::Index { .. } => {
            unreachable!("nested commands are normalized before dispatch")
        }
    }
}

fn print_tree_node(node: &BlockTreeNode, indent: usize, all: bool) {
    let pad = "  ".repeat(indent);
    let sigil = match (node.block.kind, node.block.step) {
        (BlockKind::Step, Some(step)) => format!("{step}. "),
        (kind, _) => kind.sigil().map(|s| format!("{s} ")).unwrap_or_default(),
    };
    println!(
        "{}{}[{}] {}{}",
        pad,
        sigil,
        node.block.id,
        preview(&node.block.text, 100),
        if node.folded { "  (folded)" } else { "" }
    );
    if node.folded && !all {
        if !node.children.is_empty() {
            println!(
                "{}  … {} child block(s) folded",
                pad,
                node.children.len()
            );
        }
        return;
    }
    for child in &node.children {
        print_tree_node(child, indent + 1, all);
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

/// A vault bundle is a tar archive (ustar magic at offset 257) or has a
/// `.tar` / `.aswattha-vault` extension.
fn is_bundle_file(path: &Path) -> bool {
    let name = path.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if name.ends_with(".tar") || name.ends_with(".aswattha-vault") || name.ends_with(".aswattha") {
        return true;
    }
    if let Ok(bytes) = std::fs::read(path) {
        if bytes.len() >= 263 && &bytes[257..262] == b"ustar" {
            return true;
        }
    }
    false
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
