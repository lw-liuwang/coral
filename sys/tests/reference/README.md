This directory keeps the remaining TypeScript reference code and migration tests. It is test-only. The executable, HTTP server, stdio MCP server, and browser tests use Rust. Some tests here also call the real Rust HTTP child.

Keep the reference behavior fixed. Remove a reference module only after native tests or independent fixed output cover its required contracts. Put new behavior and regression tests in `rust/`, native test targets, and the browser suite. Native parity tests use output captured from the old TypeScript server. Search integration tests use fixed result order and snippets, with TypeScript metadata as an independent oracle. A reference-only test does not validate Rust.

Move and rename tests use the real Rust MCP service through the SDK. The reference registry keeps the independent read and byte oracle. Put new relocation writers and recovery tests in Rust.

The duplicate update writer is removed. Its callers use Rust HTTP or MCP. External-editor fixtures write fixed bytes directly. Backup race and late-descriptor checks use Rust test hooks. Tests use the remaining reference create writer for fixtures and direct create checks. Move the direct checks to native tests before removing the writer. Trash operations use real Rust HTTP or MCP. Native Rust properties check grouped delete and restore failures.

The reference asset reader and its test call are removed. The existing Rust image test follows the rendered Wiki and Markdown image URLs through the router. It checks the exact bytes of `a%20b.png` and `a b.png`. Native Rust properties check Wiki targets outside protected code.

The duplicate reference backlink engine is removed. Native Rust properties check exact backlink source lists, local link resolution, and cache replacement after refresh and writes. The duplicate TypeScript link resolvers and Wiki target checks are removed. Native Rust properties check fixed target paths, decoding priority, and protected source. MCP rename tests keep fixed source and disk checks.
