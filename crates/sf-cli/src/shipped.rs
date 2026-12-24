// What a project gets of the Stackforge packages, shared by build.rs (which embeds them) and
// template.rs (which reads them from `--packages`): included in both, so no `//!` here.

/// The folders of packages/ a project installs: `@stackforge/sdk`, `@stackforge/build`, and what
/// they depend on. A test checks that no dependency is missing.
pub const SHIPPED_PACKAGES: &[&str] = &["blocks", "build", "contracts", "host-core", "sdk", "testing"];

/// Whether a file or folder of a package goes into a project: its code, not its tests nor the
/// configuration of this repository.
pub fn shipped_file(name: &str) -> bool {
    !(name.starts_with('.')
        || matches!(name, "node_modules" | "moon.yml" | "tsconfig.json" | "dist")
        || name.ends_with(".test.ts")
        || name.ends_with(".test.tsx"))
}
