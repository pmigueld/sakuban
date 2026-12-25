pub const SANS: &str = "Plus Jakarta Sans";
pub const SERIF: &str = "Source Serif 4";
pub const MONO: &str = "JetBrains Mono";

pub const FAMILIES: (&str, &str) = (SANS, MONO);

pub const FILES: &[&[u8]] = &[
    include_bytes!("../../fonts/plus-jakarta-sans-latin-wght-normal.woff2"),
    include_bytes!("../../fonts/jetbrains-mono-latin-wght-normal.woff2"),
    include_bytes!("../../fonts/source-serif-4-latin-opsz-normal.woff2"),
    include_bytes!("../../fonts/source-serif-4-latin-opsz-italic.woff2"),
];
