use clap::Parser;

use aswattha_cli::{run, Cli};

fn main() {
    let cli = Cli::parse();
    if let Err(err) = run(cli) {
        eprintln!("aswattha: {err}");
        std::process::exit(1);
    }
}
