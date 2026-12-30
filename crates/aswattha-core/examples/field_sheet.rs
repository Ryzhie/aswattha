//! Print a Field Sheet template as standalone SVG.
//!
//!     cargo run -p aswattha-core --example field_sheet -- a5 > docs/field-sheet-a5.svg

use aswattha_core::fields::{render_template_svg, SheetPaper};

fn main() {
    let paper = std::env::args().nth(1).unwrap_or_else(|| "a5".to_string());
    print!("{}", render_template_svg(SheetPaper::parse(&paper)));
}
