# Rust backend

The Rust program provides HTTP, HTTP MCP, and stdio MCP. It contains the web resources and writing rules. It does not start Go, Node.js, Python, or a model service. Coral does not run Git for note operations. It preserves existing Git data.

## Source and build

The backend source is in `rust/`. `Cargo.toml` defines the program. `Cargo.lock` fixes the dependency versions. Source builds need Rust 1.89+, Node.js 22.13+, and npm. The release workflow uses Rust 1.100.1.

From `sys/`:

```bash
npm ci
npm run build
npm test
npm run test:browser -- --workers=1
npm run test:properties -- --cases=200
```

Set `CORAL_CARGO` if Cargo is not on `PATH`. Linux release builds need the `x86_64-unknown-linux-musl` Rust target. The DEB and portable archive contain a static executable. The target server needs no Rust toolchain or extra C runtime.

The backend and its native tests use Rust. The Go reference and its optional check command have been removed. No Go toolchain is required. The TypeScript reference remains in `tests/reference/` for browser code and migration checks. It is not a product dependency. Reference-only tests do not validate Rust.

## Writes and recovery

Web and MCP use the same registry and file operations. An application lock controls concurrent requests. A file lock also controls writes from other Coral processes. External editors remain independent of these locks.

Document versions use SHA-256 of the saved bytes. Updates reject an old version. They retain a backup and preserve the file permissions. File transfers capture public paths before removal. An exclusive link prevents a rollback from replacing a newer file.

Unresolved captures remain in `.coral-backups/transfer-<id>/`. Recovery details include the retained paths. Batch failures retain the details from each failed transfer. A partial recovery is not reported as a complete rollback. These checks do not establish automatic crash recovery or power-loss durability.

The program reads existing Markdown, vault registrations, backups, and trash records. The installation harness restores trash made by the older Go program after an upgrade. No data conversion step is required.

## MCP document CI

A submission without `ci_review` runs fixed checks and returns feedback with `saved: false`. The agent then reviews and edits the text. The next submission includes the full text and `ci_review`. The server checks the final text again before saving it.

The review contains the final text hash and five check groups. Chinese and English need checks for clarity and meaning. English also needs STE checks. The server checks the review record. It cannot establish that the agent's semantic judgment is correct. The program does not include the restricted STE dictionary.

## Runtime limits

Request headers have a 64 KiB limit and a 10-second read timeout. This timeout also applies between requests on a persistent connection. The former Go server used a separate 60-second idle timeout. HTTP shutdown allows five seconds for active requests.

Web, HTTP MCP, and stdio MCP share cached read results within one application process. The cache holds vault lists, scans, directory listings, and document text. Browser reload, MCP refresh, and Coral writes replace the cache. It does not expire with time. A request that needs an uncached vault scan still reads disk entries. Uncached directory listings still compute child-folder snapshots. No background scan runs.

Reload the browser page or call MCP `refresh_vaults` to read external changes immediately. There is no extra refresh button. A page left open does not reload itself. Lists and search results can retain content from before an external edit, deletion, or permission change until the cache is replaced. Selected document reads still check the current path, read access, file type, and 16 MiB size limit. Web downloads and MCP `download_document` read current file bytes directly.

Write operations use current file bytes and versions for conflict and recovery checks. After an operation returns, Coral replaces the full read cache on both success and error. New scopes from a direct `Registry::new` still read current disk state. App read scopes share the current read cache. Read-cache keys retain the requested vault and resolved path context.

Below the read cache, Unix parsed documents use file identity and change times for validation. Windows reads and hashes bytes before it can reuse a parsed document. A native NTFS check restored change time and write time while changing the bytes. Windows snapshot calculations also read file bytes instead of reusing a digest from matching metadata. Native metadata still supplies size, times, and identity.

Document copies share text allocations. Search tokens use a lazy cache for each cached document. The Wiki target cache retains its source body. It returns borrowed targets only when the public body uses that same allocation. A clone with replaced text gets fresh targets without changing the shared cache. A different file byte hash creates new text and new derived data.

## Performance evidence

The measurements in this section describe earlier source. They predate the 10-second read cache and do not measure its effect. See [note and directory performance](performance.md) for the later saved Windows comparisons and their source limits. That guide also records the earlier native Windows comparison for the ten-second cache and its controlled expiry results. The current cache has no time limit.

A local comparison used 500 synthetic notes, one HTTP client, and three alternating runs for each backend. Each case had three warm-up requests and 30 measured requests per run. Both programs ran without Git. The filesystem cache was warm. The host was WSL2 on an Intel Core Ultra 5 125H. These measurements do not cover concurrent load or all vault sizes.

The table gives the median of the three request medians, in milliseconds. The Go baseline includes the same MCP document CI.

| Operation | Go | Rust |
| --- | ---: | ---: |
| Process start to ready message | 73.17 | 15.56 |
| Vault catalog | 3.40 | 24.34 |
| Directory with 500 notes | 112.48 | 63.77 |
| Reading page | 6.34 | 40.61 |
| Search | 11.50 | 29.92 |
| First CI submission, 3 KiB text | 2.97 | 2.49 |
| Reviewed update with a backup | 7.91 | 7.14 |

Median resident memory after the workload was 58.2 MiB for Go and 26.8 MiB for Rust. Median peak resident memory was 58.2 MiB and 40.6 MiB, respectively. Faster startup and lower memory do not establish a general speed increase. Catalog, reading, and search requests remain slower in this workload.

The first Rust comparison found repeated root-path resolution and repeated search tokenization. Reusing the directory validation and document tokens reduced the search median from about 99 ms to 30 ms. Further work must preserve cache freshness and file protection.

`fast-anything` was used before the migration to inspect the Go workload. It identified an HTML link helper as a candidate. The complete migration uses native Rust and has no Go-to-Rust bridge. Profiler samples alone are not evidence of an application speed increase.
