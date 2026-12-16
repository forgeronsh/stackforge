//! The command line: `stackforge [name]`.

fn main() {
    let name = std::env::args().nth(1).unwrap_or_default();
    println!("{}", stackforge_core::greet(&name));
}
