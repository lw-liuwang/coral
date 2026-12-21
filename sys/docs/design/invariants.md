# Invariants and verification

This guide describes the source tree's generated tests, counterexample checks, and optional solver models. Generated tests exercise finite inputs and schedules. Solver results establish the encoded formulas under their assumptions. Neither establishes that every historical bug has been converted into a property or that the whole program is correct.

The backend uses Rust. The Go reference and its optional check command have been removed. Current checks use Rust and browser/TypeScript tests. Earlier Go results below describe archived source. Finite Rust properties do not reproduce every removed Go fuzz input domain.

## Run the checks

Run commands from `sys/`, with the Node dependencies installed and Rust 1.89+ and Cargo. Use `npm.cmd` in Windows PowerShell. Set `CORAL_CARGO` when Cargo is not on `PATH`. Browser checks require Playwright Chromium or a local browser selected by `CORAL_BROWSER_EXECUTABLE`; see the [development instructions](../../../README.md).

| Command | What it runs |
| --- | --- |
| `npm test` | Builds the Rust program. Runs Rust unit and integration tests, then JavaScript tests and the frozen TypeScript reference. |
| `npm run test:properties -- --cases=100` | Builds the program. Runs Rust tests and every `tests/*.property.test.ts` file. The case count controls the Rust document-page generator. This command does not run a coverage-guided fuzz campaign. |
| `npm run test:browser -- --workers=1` | Builds and runs the full browser suite against temporary Rust servers, including the generated drawer and confirmation traces. |

The property command is in [check-properties.mjs](../../scripts/check-properties.mjs). Rust [native tests](../../tests/native.rs) check document bytes, UTF-16 pages, stale versions, writing CI, language families, search, moves, trash, permissions, large attachments, and symbolic links. The generated page test reports its seed on failure.

The writing page uses one Vditor IR surface. It has no writing, source, split,
or preview mode buttons. Its toolbar contains only headings, bold, italic,
link, list, check, quote, and code. The minified Vditor bundle produced by
`npm run build` is 154,393 bytes in this tree. This is a bundle-size result;
it is not a claim of a 100x end-to-end latency improvement.

The Rust [history properties](../../tests/history_properties.rs) add generated checks for Unicode resource paths, natural and document ordering, index files, public page limits, typed metadata, stale saves, and link source spans. A state model checks search, listings, and cached Wiki targets after external writes, replacements with the same modification time, invalid UTF-8, repair, deletion, and recreation. Old document snapshots must retain their original targets.

Three Wiki cache properties check public `Document` text changes in 34 real Registry fixtures. Four fixed bodies cover empty text, ordinary targets, Unicode targets, and code that contains hidden targets. Their 16 ordered replacement pairs run before and after cache initialization. Two more fixtures use safe `Arc::make_mut` before and after initialization. Fixed target tables define the expected result. Changed clones must return their current body's targets. Retained and fresh Registry documents must keep their original text, version, and targets. Disk bytes must remain unchanged.

Two independent public Rust API probes first reproduced stale targets after a clone's text changed and cache pollution by an uninitialized changed clone. Both probes changed the public raw text, body, size, and version together. No current production caller was found to replace those text fields. These probes do not establish a Web request path to the failure. Original evidence remains in workspace `tmp/document-wiki-cache-counterexample-20261209-122e111b/`.

With the new properties and the former cache implementation, all three tests failed. Each stopped at its first failing fixture. With the source guard described below, the same command passed all 34 fixtures. The complete history and library targets, scoped Clippy, formatting, and the corrected repository-root diff check also passed on Linux. Logs and source snapshots remain in workspace `tmp/wiki-target-cache-repair-verification-20261209-064e80f9/`. These checks cover that repair snapshot. They do not validate later combined source, Windows behavior, or performance.

A separate Linux check covers the combined Wiki repair and Windows byte-read optimization. With `--locked`, the library and six integration targets passed: history, snapshot, cache scope, stale documents, reads, and Web reads. Scoped Clippy and formatting also passed. Source fingerprints stayed unchanged during each check. Evidence remains in workspace `tmp/byte-wiki-combined-linux-verification/`. This Linux run does not exercise Windows-only code or measure performance.

The byte-read candidate was later rejected after its Windows navigation experiment showed no gain. The source retains the Wiki cache repair. The combined-source checks above remain evidence for their saved snapshot. They are not measurements of the retained source.

The [historical contract tests](../../tests/history_contracts.rs) check 256 owner-readable Unix permission modes, 32 recursive or damaged YAML inputs, and eight paired fixtures for damaged trash records and vault state. The mode check passed on Linux and does not run on Windows. Saves retain the tested permission bits. Rejected stale writes retain current bytes. Each YAML fixture stays readable as source. Each damaged trash fixture leaves healthy vaults visible and retains damaged records when valid entries are cleared. These checks do not cover ACLs, special permission bits, or arbitrary damaged records.

Another YAML generator checks 152 combinations. Recursive map and sequence aliases use zero to twelve nested containers. Truncated flow maps, flow sequences, and quoted strings use four length parameters. Each case combines Unicode with LF or CRLF and an optional BOM. The document body, raw source, content read, and download must retain the input bytes. An update with the current version and the same invalid source must return 400. All paths and file bytes below the temporary data root must remain unchanged after that refusal. These finite cases do not prove arbitrary nesting, alias graphs, or crash behavior.

The [lifecycle properties](../../tests/lifecycle_properties.rs) use six names and two line endings. Twelve plain-file sequences check move, rename, trash, and restore. They check exact bytes, occupied destinations, and stale restore versions. Ordinary `.en.md` files remain independent notes. Twelve directory moves check live-link changes while YAML, link titles, code, raw HTML, and binary attachments retain their bytes. Twelve repeated-create cases check that an occupied slug produces a different filename and retains both notes' bytes and metadata. These are sequential schedules. They do not cover arbitrary concurrent writers or crashes.

Another sixteen fixtures check the historical incomplete-scan guard for link maintenance. They combine invalid UTF-8 or damaged YAML, a root or nested peer, and moving or renaming a note or folder. Every rejected operation must return the specific incomplete-scan error and status 409. All directory paths and file bytes below the temporary data root must stay unchanged, including retained backups and trash. Repairing only the damaged peer must let the same operation succeed with the original source version. Fixed destination paths check the rewritten link and unchanged title, code, note, and attachment bytes. This finite matrix does not cover unreadable folders, language-family moves, concurrent writes, or crashes.

The [Git preservation properties](../../tests/git_history_properties.rs) check rename, move, delete, and restore in fresh, unborn, and committed repositories. Every Git metadata file must retain its exact bytes. Absent repositories must stay absent. Unrelated staged entries, staged changes, unstaged changes, and file bytes must remain intact. One case stages one version of an unrelated file and leaves a second version in the worktree. Creating and saving notes retain their no-Git contract. The [stdio MCP property](../../tests/stdio_transport_properties.rs) also checks create, update, rename, move, delete, and restore. On Unix, an isolated executable spy must record no Git invocation, even when Git would fail. These are finite contracts, not a Windows process-window test.

The stdio property now adds sixteen bilingual sequences to its eight
transport fixtures. Both source-language orders create a language version,
update both members, rename and move with `update_links=true`, then delete
and restore the family. Fixed path tables check both reference links.
After the final updates, rename and move must preserve both saved files.
Delete must remove both members. Restore must return their exact saved
bytes. The Unix Git spy and its positive control remain active for the
full sequence.
The original config, CI response, protocol output and EOF checks remain.
These cases do not cover existing Git repositories, arbitrary process
paths, or visible Windows popups. The current source already passes; no
pre-fix execution is claimed. Records remain in workspace
`tmp/client-startup-next-20261214/`.

A separate Windows CLI build uses the current Rust source and all current
Web assets. Eight plain-note MCP sequences pass with an independent
`git.exe` spy and a positive control. This check does not run the new
bilingual sequences on Windows. The runner uses `windowsHide=true`, so it
does not test visible windows. The installed program is unchanged.

The [language properties](../../tests/language_properties.rs) check valid and damaged family declarations in two vaults, including case variants of the same group ID. Generated two-language sequences check independent updates, whole-family moves, deletion, restoration, occupied targets, and stale family versions. External renames and deletions must leave surviving members discoverable. These checks do not cover arbitrary concurrent family rollback or every link rewrite.

A later page property passes a stale public `Document` to the real `Registry::document_page` method. Twelve fixtures combine three filenames, two line endings, and both language members. After a Registry update, the page must show current text and use the current reading-member, primary-deletion, and family versions. It must omit the old body. This preserves the stale-object entry point that an HTTP-only replacement cannot exercise. The complete six-test language target passed on Linux. No new native Windows result is claimed.

Two more language properties check paragraph indentation through ninety real renders and thirty language-creation fixtures. They combine LF and CRLF with missing or explicit settings. Missing English settings default to `2em`. Only the exact string `2em` enables an explicit setting; `none`, false, and zero stay disabled. A new Registry must read the saved English setting and supplied body. The source body and indentation setting stay unchanged. Language creation can add grouping metadata, so unchanged source raw bytes are not required. These properties replace the 61-line Go English indentation file from `217e2f3`, moved unchanged by `9b431c9`. Explicit indentation began in `80d2dae`. This migration did not reproduce a known pre-fix failure. Evidence remains in workspace `tmp/english-indent-contract-migration-20261210/`.

The [search properties](../../tests/search_properties.rs) check query reordering, repeated terms, case, whitespace, accent folding, and conjunction subsets against known document sets. Fixed examples check Chinese and punctuation rules, byte offsets, and long tokens with later searchable text. They exercise the current Rust search implementation.

Four later properties replace the reference rank, highlight, snippet, and primary-language search examples. Exact titles and filenames must rank before path hits and repeated body hits. Case, whitespace, extension case, and repetition variants must retain that order. All page sizes from one through five must reconstruct the fixed ordered result. Highlight checks retain token boundaries, escaped text, duplicate hits, and overlapping marked coverage. Snippets must include deep or nearby query groups and retain original LF/CRLF and frontmatter line numbers. Three filenames check primary-only indexing and logical-note pagination. These are finite checks of public Rust methods, not a proof over all Unicode text.

The [snapshot properties](../../tests/snapshot_properties.rs) compare directory versions and file counts with full byte reads. Generated changes include same-size writes with a restored modification time, replacements, deletions, hidden files, binary data, and renames. Attachments larger than the document limit must remain part of the version. Nine sibling directories in three creation orders check fixed natural order, empty and Unicode names, similar prefixes, cross-directory language families, and invalid UTF-8. Expected counts and document order use fixed tables. A retained writer changes an attachment among six visible directories before the next browse request. No flush, separate metadata read, or full snapshot occurs before that request. The full-byte comparison shares the production walker. It checks cache and scheduling behavior, not the walker independently. Unix cases also check that symlinks stay opaque and public reads reject them. Windows file-symlink coverage requires permission to create those links.

A four-order fixture adds 96 Markdown files to one directory. This crosses the parallel scan threshold. The property checks every returned path, body, and directory total against fixed values after reverse, rotated, and deterministic shuffled creation orders. The same documents must appear in the same natural order through `scan` and `browse`. This covers the observable ordering and completeness invariant of the parallel scan path. It does not prove thread scheduling, atomic external writes, or every filesystem failure.

The sibling fixture also browses `a`. Its only child must be `a/nested` with one primary note. Its direct document list must contain only `a/primary.md`. This adds a non-root count check without copying the counting algorithm.

Four root shapes cover an empty vault, one file, only files, and one nested subtree. Fixed tables check scan order, skipped documents, folder counts, and vault identity. The checks alternate two IDs for the same root. Web pages and MCP listings must retain the expected URIs. The final cursor field must exist and equal JSON null.

The [cache tests](../../rust/vault_cache_tests.rs) replace a vault root while its former directory handle stays open. A digest read through that handle must not pollute later requests to the new root. They also switch a root from A to B and back to A between a document's stamp lookup and byte read. Text from B must not remain cached for A. Cache fills take stamps before and after reading through the same file handle. Parsed-document fills require both stamps to match the initial lookup. A Windows matrix compares file size and modification time with standard metadata for 27 name, payload, and time combinations. When native file stamps are available, they must also match the fixed input size and 100 ns time. Ordinary-file snapshot queries reuse that stamp. Reparse points and unsupported queries retain the metadata fallback and path checks. These checks do not make a directory read atomic with concurrent external changes.

A separate native NTFS counterexample restores both `ChangeTime` and `LastWriteTime` after a same-size write. The complete production stamp then matches its old value while the bytes differ. The retained HTTP server returned stale text and its old version. Download and a new server returned the new bytes. Windows now reads and hashes bytes before parsed-document reuse and does not reuse directory digests from matching stamps. Two generated tests failed before this repair and passed after it on native Windows. The passing domain has three filenames and two request orders: document first and browse first. Fixed text and document hashes define the expected result. The directory-version oracle reads all bytes but shares the production walker. This finite schedule does not prove atomic reads during concurrent writes.

The [Markdown properties](../../tests/markdown_properties.rs) check unique heading IDs with the first available suffix, original byte offsets around Unicode HTML, overlapping Wiki and math syntax, and protected CJK emphasis. The CJK cases cover single, double, and triple stars, punctuation, scripts, whitespace, escapes, and code/HTML/math boundaries. Link and image destinations, titles, automatic links, and reference definitions retain their source. Explicit labels can contain emphasis. Collapsed and shortcut labels retain their reference identity. Table cases use the renderer's parser options. Raw HTML payloads inside long backtick and tilde fences must remain literal in both the rendered block and copied source. Math cases keep TeX inert, code literal, and ordinary currency visible. The editor properties check Unicode character counts after generated CodeMirror changes and inverse changes. A separate browser property checks submitted text, counts, and metadata dirty state. These checks exercise the current implementations.

The native math property now includes all short code literals from the removed finite Go generator. It keeps the longer native literals and both code markers. The CJK property chooses the label's first script independently from its surrounding scripts. Its 5,500 valid sources cover every input the removed Go seed loop can select. All twelve separate native examples remain. The complete twelve-test Markdown target, scoped Clippy, formatting, optional Go suite, and diff checks passed on Linux. These test changes remove 66 net source lines and change no runtime input. They do not establish complete Go/Rust equivalence. No new browser, native Windows, solver, or performance result is claimed. Evidence remains in `tmp/go-render-math-cjk-validation-20261210/` and `tmp/go-render-math-cjk-final-review-20261210/`.

The Markdown backlink property uses one, two, and fifteen repetitions in three fixtures. It checks both target-language pages. Fixed URI order and titles require each referring family to appear once through its primary note. Self-links and links inside inline or fenced code must not add entries. A referring translation sorts before its primary note. Its match must retain the family's first-seen position. This bounded contract remains after an experimental target-deduplication set was removed.

A resolver-priority property checks 864 real resolve results in twelve filesystem fixtures and two document orders. Fixed expected paths distinguish Wiki from relative-link priority, literal names from decoded names, aliases from paths, and current-note targets from missing targets. This property remains after the root-path-first resolver experiment was withdrawn. That experiment has no performance comparison: its assumed root-hit workload did not match the benchmark.

A separate backlink property uses six fixtures with source-local names, aliases and fragments, adjacent and interleaved missing targets, and distinct referring sources. It checks one, two, and fifteen repetitions against fixed expected URI order. The retained optimization skips only consecutive identical target strings within one source. It resets the previous target for each source. It adds five runtime lines and uses the same resolver. These finite cases check local resolution and outer backlink order; they do not prove every Markdown input or concurrent schedule.

A Unix-only [navigation cache property](../../tests/navigation_cache_properties.rs) checks twelve permission schedules. Three names combine file-read or parent-traverse denial with two cache-fill orders. A real file read must first fail with `PermissionDenied`. Both `Registry::document` and `Registry::read`, called through `App::execute`, must then return 404. After exact permission restoration, both calls must retain the old cached text until refresh. Explicit refresh must expose the new disk text. Each fixture restores permissions during cleanup. These checks do not cover Windows ACLs, cached listings or search, arbitrary permission races, or every Unix permission mode.

The retained backlink implementation and all three new properties passed the standard Linux `npm test`. The run passed all Rust targets and 194 TypeScript tests, with the existing ignored render benchmark. Formatting and all-target Clippy also passed. Source, embedded assets, and the release binary stayed unchanged during each check. Logs and input maps remain in workspace `tmp/backlink-target-final-validation/`. The later additions to this guide and the performance report change documents only. No new native Windows check or full browser run was made for these test additions.

A later preload candidate passed a full 144-case Linux browser run and native Windows library, runtime-property, and Markdown-property tests. The candidate was withdrawn after its navigation comparison failed the rule set before timing. The restored cache source then passed Linux build, standard tests, formatting, Clippy, and nine selected browser cases. A fresh input discovery matched the retained cache baseline's 162 paths. Runtime and embedded asset inputs matched that baseline. Documents and test inputs differ. This is source equivalence, not a new native Windows build. The [performance report](performance.md) gives the experiment and final check scope. Records remain in workspace `tmp/modulepreload-withdrawal-validation-20261209/` and `tmp/modulepreload-retirement-20261209/`.

The [cache scope properties](../../tests/cache_scope.rs) check multiple vault IDs with the same root and parent/child roots with the same physical file. The original alias cases keep one resolved canonical root fixed for each vault ID. A later property alternates nested roots for the same ID. Reads, scans, and search must return the requested vault's URI and relative path.

Alternating browse requests through three shared-root IDs check five child folders and nested document URIs. Matching physical paths must retain matching versions and counts. Directory words in the search index must use that relative path. The parsed-document cache key contains the vault ID and physical path. A cache hit now also requires the exact requested relative path. A different relative path takes the existing parse path and replaces the cached entry. This avoids extra key allocations and cache entries. It can repeat parsing when root contexts alternate.

A separate public `Registry::document_at` probe changed the root context for the same ID on Linux/WSL before this guard. Both calls selected the same physical file. The first used root `R` with `sub/a.md`. The second used root `R/sub` with `a.md`. The file retained all 39 bytes.

The shared Registry returned `coral://vault/alias/sub/a.md` and relative path `sub/a.md` for the inner request. A fresh Registry returned `coral://vault/alias/a.md` and `a.md`. Raw text, body, title, and unchanged-file checks passed. The final requested-context assertion failed with exit code 101. This records the behavior before the relative-path guard.

Source inspection predicts the same failure in HEAD, but that version was not run. This public API probe alone did not establish an HTTP or MCP trigger. Commands, output, source snapshots, and hashes remain in workspace `tmp/document-at-root-alias-execution-20261209/`.

A later Linux/WSL probe used the real CLI and HTTP endpoints. Its configured root path was one symlink. Between completed requests, the probe changed that link's target from `R` to `R/sub`. The configured path and all 39 file bytes stayed unchanged. The retained server's `/api/documents` response kept the outer URI and path `sub/a.md`. An `/api/document` request for the inner URI also returned that outer context and `language_info_incomplete: true`.

A fresh server using the same configuration returned `coral://vault/alias/a.md` and path `a.md`. Download returned the exact 39 file bytes. Both servers handled SIGTERM and exited with code zero without a forced kill. The saved CLI SHA256 is `102ebd0969c11b6e1be501340ff31f5710df10ba150597d5a5458e3d9f9e1b62`. The recorded tracked-source and asset fingerprints match. The build manifest used `git ls-files` and omitted untracked production inputs, including editor-count and desktop files. It does not bind the complete source tree. This limit does not change the recorded HTTP responses. A new build must record tracked and untracked authored inputs.

This establishes one real HTTP trigger on Linux/WSL before the guard. It does not verify HEAD, Windows junctions, or MCP. Script, build binding, complete responses, and process results remain in workspace `tmp/document-root-link-web-counterexample/`.

Two new properties failed before the relative-path guard and passed after it. They cover three filenames and both initial root orders. The direct public-API property checks 24 retained-Registry results. The Unix [Web router property](../../tests/web_read_properties.rs) checks 48 retained-App responses through independent request scopes. Complete lists, full raw reads, body search, and directory-word search must match fresh controls and fixed values. The filenames include Unicode and URI escape characters. Disk bytes must stay unchanged.

The complete library, cache-scope, Web-read, snapshot, stale-document, and search targets passed on Linux. All-target Clippy, formatting, and the diff check passed. All 149 recorded Rust and embedded-input hashes stayed unchanged within each run, including untracked inputs. Logs and input maps remain in workspace `tmp/cache-context-regression-candidate/`. This validation does not bind a frontend build or prove atomic reads during concurrent root changes. Windows junctions, MCP root changes, and a new CLI HTTP replay were not tested. The saved Windows `01b6` timings predate this guard.

The [runtime properties](../../tests/runtime_properties.rs) run the real CLI with generated host, port, flag, and environment inputs. URL output must follow configuration precedence and keep each HTTP address paired with its MCP address. Printing URLs must not bind an occupied port or open the data directory. Invalid inputs and the stdio conflict must fail before protocol output. Wildcard CLI checks use the machine's live addresses. Separate [binary unit tests](../../rust/main.rs) pass generated address sets to the same private URL function. They check empty discovery, all 256 subsets of eight fixed addresses, four hosts, four ports, permutations, and duplicates. Fixed URL hosts and family masks define the expected output. These checks retain the current Rust rules for broadcast and IPv4-mapped IPv6 addresses. They do not test adapter state, address reachability, or concurrent interface changes.

Thirty real-binary help/version cases combine five flags, three configuration states, and two environment states. They must ignore invalid configuration and avoid data writes and binds. Four occupied-listener cases combine two listen flags with absent or existing data paths. Normal HTTP CLI startup must fail with empty stdout and leave configuration, sentinel bytes, and directory entries unchanged. No connection may reach the occupied listener. The test failed before the bind moved before `App::new`, then passed. These startup checks do not cover the separate desktop entry point or arbitrary startup failures.

The generated Unix-only HTTP lifecycle case starts the real CLI on a random loopback port twice. Each run reads an HTTP 200 response with a nonempty embedded asset body until the connection closes, then sends one real signal: SIGINT or SIGTERM. Both signals require a successful exit within seven seconds. A Tokio listener must then bind the same address. The fixed CRLF and Unicode note bytes, configuration bytes, and a separate sentinel file must remain unchanged.

The complete runtime target passed on Linux after the SIGINT extension and configuration-byte assertion. The original SIGTERM-only verification remains in workspace `tmp/runtime-sigterm-verification-20261209-0c26fdf3/`. The later review is in `tmp/todo-date-and-signal-review-20261221.md`. This finite case does not cover stdio shutdown, Windows console signals, idle keep-alive connections, active request drain, or the desktop entry point.

The [writing CI properties](../../tests/writing_ci_properties.rs) check review gates, Markdown scope, source positions, and sentence limits. Fixed review tables require the current content hash, all five named groups, and a reason. Missing, unknown, extra, failed, blocked, and stale review inputs cannot pass. Generated Markdown forms combine known visible or excluded text with frontmatter, BOM, and LF or CRLF. Expected rule, line, and column tuples come from fixed examples. Other fixed tables check the 20-word procedural limit, 25-word descriptive limit, six-sentence paragraph limit, section modes, and note or warning profiles. These direct checker tests do not replace arbitrary UTF-8 fuzzing or validate an agent's evidence.

A later generated property calls the real MCP dispatcher in 74 fresh Registry schedules. It combines three document-write tools and two fixed bodies. A stale review hash, each failed or blocked named check, and content that fails fixed writing rules must be rejected. Language creation also rejects missing review. Every rejection must preserve all data-tree directory entries and file bytes. Corrected content and review must then save the fixed body and hash. Source and partner checks retain the required text and family links. This tests the review-gate feature from `9b431c9`; it does not reproduce a historical production incident. The finite schedules do not prove all review inputs or concurrent writes. Evidence remains in workspace `tmp/next-history-property-audit-20261210/`.

The [read properties](../../tests/read_properties.rs) check that downloads retain all byte values. Text reads must reject invalid UTF-8 with a client error. Fixed sequential UTF-16 page traces check content, offsets, totals, line numbers, versions, and termination. They follow returned offsets. They do not require arbitrary caller offsets to start at a Unicode scalar boundary.

The [download boundary properties](../../tests/download_boundary_properties.rs) check 112 unsafe URI inputs through `Registry::download`. Dot segments, hidden names, encoded path separators, control characters, empty segments, and malformed escapes must return 400. Sixteen valid download controls check raw bytes and metadata. A twice-encoded name must decode once and select its legal literal directory. Files inside and outside the vault must retain their bytes.

The [stale document properties](../../tests/stale_document_properties.rs) check 36 external-replacement schedules. They cover direct overwrites, restored modification times, and replacement files with the prior modification time. Each stale read and delete must return 409. Both operations run first in separate cases. Current reads and downloads must return the fixed replacement content and version. Existing backup and trash paths, file bytes, and public trash state must remain unchanged. These finite schedules do not cover a replacement during the operation's final write window.

The [serialization properties](../../tests/serialization_properties.rs) check 2,970 combinations of typed metadata and body text. Strings that resemble YAML values must remain strings. Nested values, control characters, Unicode, booleans, nulls, and integer and finite floating-point values must retain their JSON types and values. The eight fixed bodies do not start with LF and must retain their text. This input domain excludes the leading-newline counterexample below.

The [Web read properties](../../tests/web_read_properties.rs) send 70 GET requests through the production router. Fixed three-note results check initial and exhausted listing/search pages, including cursors near the signed machine maximum. Hand-written UTF-16 traces check heading content, line numbers, section-end empty pages, and out-of-range errors. These tests cover query parsing and the router. They do not use a TCP connection.

Two later properties call the public Rust search-return functions. Sixteen valid combinations check decoded queries, vault scope, cursors, result anchors, ignored-parameter removal, and edit return links. Seven fixed invalid targets must be rejected and leave a document URL unchanged. They replace the two TypeScript reference tests. The complete five-test Web-read target passed on Linux. Empty cursors, repeated parameters, nonhexadecimal anchors, and raw UTF-8 versus UTF-16 length bounds differ between the implementations. These properties do not establish equivalence outside the replaced tests' domain. The existing browser search/read/edit/save return scenario remains.

The [static asset property](../../tests/static_asset_properties.rs) makes 136 requests through the real App router. Eight resources cross GET and HEAD with eight request conditions, after eight baseline GET requests. Fixed expected status and header tables check strong and weak tags, lists, wildcard and stale tags, empty HEAD and 304 bodies, shell revalidation, one immutable compiled chunk, and frame policies. The selected chunk body must equal its compiled bytes. The property replaces the 34-line Go conditional-request example and separator from `217e2f3`, moved unchanged by `9b431c9`. It does not reproduce the retired Python editor failure from `d3c2686`. The matrix does not cover every asset, malformed tag, other HTTP precondition, TCP transport, or cache replacement across builds.

The [MCP number properties](../../tests/mcp_number_properties.rs) send raw JSON through the HTTP endpoint. The schema accepts mathematical integers written as `1`, `1.0`, and `1e0`. These forms must select the same page, offset, and limit. Schema-valid cursors and offsets above `usize::MAX` are capped at that maximum before the operation checks its bounds. They must not reset to a default. Oversized `limit` and `max_chars` values fail their schema limits. Invalid types, negative numbers, and numbers with a fractional part also fail schema validation. A direct internal-call check retains the former defaults for negative or fractional limits.

The Rust [recovery tests](../../rust/recovery_tests.rs) run selected external-editor schedules. They check source replacement, target replacement, changes through a retained inode, and cleanup failure. They also check failed translation creation with changed text or an existing recovery file. A 48-case wrapper matrix checks all combinations of transfer partial state and rollback conflict, with both `completed` values. Nine configured-root alias cases check nested recovery paths and retained original and external bytes. Successful transfers must leave no holding entry. These tests cover finite schedules. They do not establish power-loss durability or all filesystem races.

Failed link writes now have sixteen native schedules over four text seeds. They cover complete rollback, an external edit to an earlier rewritten file, and external replacement at the first or second link write. Original and external bytes, incomplete reports, retained backups, conflicts, and affected URIs are checked. Two failing-before runs found that Rust omitted the failing file from conflicts and omitted a known conflict from affected URIs. The fix records attempted writes and includes every conflict URI in the shared recovery wrapper. Three TypeScript fault tests were retired. The native control point is before the file replacement. It does not reproduce every operating-system failure or arbitrary concurrent schedule. Evidence remains in workspace `tmp/icon-mask-20261211/`.

Internal recovery callers create conflicts with string URI fields. The shared wrapper starts with the caller's affected list. For each conflict URI, it keeps the list if the URI is present. Otherwise, it appends that URI. Induction over the conflicts shows that the result contains every initial affected URI and every conflict URI. A unique initial list stays unique. Initial order and the first occurrence order of new URIs stay fixed. Five fixed list examples check this rule. This source argument is not a machine-checked filesystem proof.

The browser generators in [browser.spec.ts](../../tests/browser.spec.ts) check 384 drawer toggles with eight reloads, and 96 confirmation cycles involving repeated submissions, acceptance, cancellation, and page restoration. Their model checks immediate state and approval ownership. Frame performance and other browser behavior still need their existing scenario tests.

The same file has 24 generated draft ownership cases. They combine independent or copied editor URLs, either saving page, and peer actions before or after the save acknowledgment. The three peer actions are edit, reload and restore, or reload, discard, undo, and restore. Two text corpora include ASCII or Chinese, emoji, LF, and trailing spaces. Case parity selects the corpus. The corpus is not another full product dimension.

Each case uses two real editor pages and a real directory observer in one browser context. The server commits the submitted body S0. The test delays only its acknowledgment while the saving page receives later input S1. Native localStorage and storage events must retain each writer's draft. The test checks directory recovery links, exact download bytes, a real 409 conflict, and both recovered bodies.

Raw storage comparisons require stable native visibility checkpoints for each owner. Each checkpoint checks the recorded native visibility state against the current state. An owner can be visible or hidden. A changed visibility epoch records a harness failure and skips that old raw comparison. Fresh checkpoints permit later recovery checks but keep the recorded failure. The test does not force browser visibility or replace production storage handlers.

The normal 24-case domain passed with one worker and no retries. The standard `npm test` also passed. A complete 142-case browser run passed 141 cases, including all 24 draft cases. Its dense-directory case failed at the first `page.goto` with `net::ERR_NETWORK_CHANGED`. No business assertion ran in that case.

The failed navigation's only traced request had status -1. No console or page-error event was captured. The separate compiler check that includes browser test sources reported 11 diagnostics and did not pass. No full-suite pass is claimed.

Two isolated synthetic faults reached their designated business assertions. The first changed the save baseline from submitted S0 to current S1. Its selected case expected `草稿已存于本机` but received `已保存`.

The second fault removed other records for the resource before each draft write. Its selected case first found the peer body and confirmed distinct record and writer IDs. It then failed to find the original S0 draft: expected true, actual false. These were assertion failures, not startup or whole-test timeouts. Later assertions after each hard failure did not run.

Each fault used its own source, assets, executable, Cargo target, fixture data, and browser output. Both standard builds passed. Each designated case ran once with one worker and no retries. Test bytes matched the normal control. File manifests include tracked and untracked authored inputs. The active source, assets, and executable stayed unchanged during these runs.

The evidence retains earlier setup and zero-test selector failures. They are not business runs or fault detections. No test or server process remained after the final audit.

Normal logs, failed traces, input manifests, and fault results remain in workspace `tmp/draft-ownership-smoke-20261209T100955Z-8e713fcb/`. These results apply to that frozen candidate. The faults are synthetic contract checks, not exact historical source transplants. They do not test removal of the writer guard in `DraftStore.remove`. They do not prove every storage schedule, native Windows browser behavior, or every draft defect.

The copy properties in [installation.spec.ts](../../tests/installation.spec.ts) include every failure order for two and three distinct copy buttons. Each order uses Escape and Done to close the dialog. These 16 cases have 32 dialog sessions and 88 controlled failures. Each case starts with a DOM reading selection. A second session uses a sampled input or textarea selection. Form ranges contain emoji and Chinese text. The textarea range also spans a newline. The test uses real search buttons, the real manual dialog, and native selection and focus. It controls only the external Clipboard API promises.

Eight more cases combine one success and one failure, both completion orders, and either two distinct buttons or two clicks on the same button. Every case checks both input and textarea selections. The latest click owns each button's busy state and feedback. An older attempt on that same button must not open or change the manual dialog. A success on another button must retain the open dialog's text selection and focus. Closing a dialog must restore the original form range and focus. The combined domain has 24 cases, 48 selection sessions, and 120 controlled settlements. It does not cover three-attempt mixed batches, every selection-mode combination, feedback timeout boundaries, real OS Clipboard writes, or all asynchronous schedules.

The generated input case found a real selection failure. Focus returned, but bounds collapsed from 1..6 to 0..0 and direction changed. Restoring document ranges after the form selection caused that result. The fix restores document ranges first and form selection last. An initial DOM oracle used `Range.toString()`, which can retain different whitespace from `Selection.toString()`. The corrected oracle uses the latter before and after close. It also checks the range nodes, bounds, count, and focus.

Two isolated client variants test the oracle. Removing the historical checkpoint guard fails the DOM step. Restoring the previous operation order passes the DOM step and fails the input step. Normal route controls pass both cases. The variants change only the selected source guard or block order. Production source and assets remain unchanged during these runs. Evidence is in workspace `tmp/copy-schedule-mutation/`.

The standard Linux build and explicit test compiler check passed for the mixed extension. Its first browser attempt could not launch Chromium because `libnspr4.so` was not found. All 24 cases failed at browser launch, before their test bodies ran. Setting `LD_LIBRARY_PATH` to the existing browser libraries allowed the targeted run to pass all 24 cases. Both attempt logs and command results remain in workspace `tmp/copy-mixed-verification/`.

An earlier full 110-case browser run had 109 passes and one failure. The failed motion case could not load a KaTeX chunk because the browser reported `net::ERR_NETWORK_CHANGED`. An immediate retry of that unchanged case passed. Both logs remain in workspace `tmp/copy-schedule-properties/`. That run predates the mixed extension. No full-suite pass is claimed for this extension. These copy properties have not run in a native Windows browser. The earlier scan validation and solver results retain their frozen source scope.

The reading properties in [client-state.test.ts](../../tests/client-state.test.ts) use 12 finite traces. Four five-response sequences cover unchanged versions, file changes, note-signature changes, and HTTP 503. Three event orders rotate `focus`, `pageshow`, and `visibilitychange`. Each response must preserve the body, original versions, Unicode selection text, node content and bounds, and reading position. Checks must not navigate. Explicit Load Update must navigate once, show the new body, and restore the chapter position after an insertion. These tests use the real reading client and native localStorage. Dispatched events do not establish native focus, back-forward cache, or hidden-to-visible behavior. Concurrent responses and arbitrary response sequences remain outside this domain.

The formatting properties in [editor.property.test.ts](../../tests/editor.property.test.ts) use 52 inputs with both selection directions. The 104 traces cover bold, italic, link, and code commands, empty selections, Unicode, newlines, surrounding text, and four historical emphasis forms. Four repeated commands must alternate the expected text and selection bounds. The editor document, form text, counts, and dirty state must agree. Undo must restore the original text and bounds. Redo must restore the formatted text; it need not restore the first formatter selection. These checks use the mounted editor and real toolbar listeners. They do not cover native pointer or keyboard input, multiple selections, IME input, or arbitrary Markdown.

The standard `npm test` passed with the reading, formatting, compiler-probe, and Linux account properties. The targeted formatting run also passed. Rust formatting and all-target Clippy passed after these test additions. The first complete browser run passed 140 of 144 cases. One editor script request failed with `ERR_NETWORK_CHANGED`; three narrow-screen motion cases exceeded their existing limits. A selected exclusive run passed the mouse-selection case and all eight motion cases. A later exclusive Linux browser run passed all 144 cases with one worker, no retries, and unchanged time limits. Source, embedded assets, and the release binary stayed unchanged during that run. The original failures remain recorded in workspace `tmp/navigation-cache-validation/browser-full/`. The later full result is in `tmp/navigation-cache-validation/browser-full-exclusive-final/`.

Native Windows qualification passed its build, format, lint, library, and five selected property-test groups. A later isolated library command passed all 15 tests, including the independent ten-second TTL boundaries. Its offline audit matched 162 frozen, native, and live inputs at that check and passed 682 checks. The executable hash was taken after the combined compile-and-test command. These records are in workspace `tmp/windows-ttl-library-validation/`. Later changes affect documentation only and are outside that input-hash comparison. Unix-only filesystem cases remain outside the native run. Three earlier junction fixture failures remain unexplained. One native Windows Chrome smoke used real links and reloads. Warm links retained the old note and directory listing. Reloads showed the external changes within separate ten-second windows. This is a functional check, not a speed measurement. The corrected offline audit accepts valid static HTTP 304 responses and checks independently sampled time bounds. The first audit and its two rejected assumptions remain preserved; the smoke was not repeated.

Evidence is in workspace `tmp/navigation-cache-validation/`, `tmp/windows-navigation-cache-validation/`, and `tmp/windows-refresh-smoke-mm5lM0/`. The corrected smoke audit is in `tmp/windows-navigation-cache-ready-candidates/smoke-independent-audit-corrected.json`.

The [compiler-probe properties](../../tests/inno-compiler.property.test.ts) call the same probe as the Windows package script. They use known engine versions, three line endings, unrelated version text, absent banners, failed or interrupted processes, and launch errors. Only the external process is replaced. The fixed examples are synthetic inputs derived from commits `22f01cf` and `560629a`; no original compiler log was available. Actual Inno Setup, installer creation, the CI version pin, and receipt writes remain outside this domain.

The [Linux account properties](../../tests/preinst.property.test.ts) run the actual pre-install script through POSIX sh. Nineteen fixed account states cover valid service accounts and conflicting accounts or groups. Fixture commands supply external account-query results and reject listed account-write commands through a fixture PATH. This PATH is not a sandbox for arbitrary shell commands. This test passed as an unprivileged Linux user; it skips Windows and UID 0. It does not change real accounts or prove that the former passwd field names caused a fault. Malformed rows, NSS races, and post-install behavior remain outside this domain. These tests and the complete standard test command passed. Evidence is in workspace `tmp/navigation-cache-validation/installer-properties/` and `npm-test-contract-extensions/`.

The former cache TTL unit test checked independent ten-second boundaries. The user later removed that expiry rule. Its replacement checks shared scan identity across repeated read scopes and a new identity after explicit refresh. The browser note and directory cases now wait more than ten seconds before ordinary links. They require cached results until browser reload. These are finite checks of the new rule. Earlier Windows timing and TTL records retain their original source scope.

The adjacent-target source passed the standard Linux `npm test`, Rust formatting, and all-target Clippy. Five selected navigation, math, drawer, and local-asset browser cases passed. Six more cases checked reloads, bilingual backlinks, and language-version previews. Both runs used one worker and no retries. The earlier full 144-case browser pass belongs to the withdrawn root-path-first resolver candidate, before the adjacent change. A later complete run covers the retained adjacent source and the stdio migration below. The standard Linux command passed all Rust targets and 193 TypeScript tests without skips. The existing render benchmark stayed ignored. All 144 browser cases then passed with one worker, no retries, and unchanged time limits. Source, embedded assets, and the release binary stayed unchanged during each final command. Records remain in workspace `tmp/adjacent-wiki-final-validation-20261210/`. Later report edits change documents only.

The new native Windows qualification passed the normal release build, all-target Clippy, all fifteen library tests, and complete Markdown, static-asset, history, and language targets. The targets passed twelve, one, twelve, and five tests. All nineteen commands had actual zero exit codes. The independent audit passed 902 checks. All 96 embedded assets matched the retained cache program. This does not validate a native Windows JavaScript build, Windows browser behavior, or every filesystem schedule. The earlier root-path-first attempt returned null command exit codes and ran no tests. It remains failed evidence. The repaired adjacent run reused only isolated target dependencies and rebuilt Coral artifacts from new frozen source. Logs and bindings remain in workspace `tmp/adjacent-wiki-linux-validation-20261210/` and `tmp/adjacent-wiki-windows-validation-20261210/`.

Tests use temporary fixtures. Keep new tests independent of the user's running service and real notes.

The [stdio transport property](../../tests/stdio_transport_properties.rs) runs eight real Coral child processes. It combines two config entry points, LF/CRLF input, and two body pairs. One entry point uses an absolute `CORAL_CONFIG` path. The other uses a relative CLI path from another working directory. Both configurations contain relative data and external-Vault paths. File assertions require the external Vault to resolve from the config directory. They do not check the data-directory location. Each process checks initialization, guide access, search, and a versioned create/update/delete/restore sequence with the current writing review gate. Config bytes and the original external note stay unchanged.

Each response must be a complete JSON-RPC line with the expected ID. IDs alternate between numbers and Unicode strings. Blank lines and the initialized notification must not add responses. Each response must arrive while stdin is open. EOF must produce a successful child exit, empty stderr, and no extra stdout bytes. The test writes requests in two parts, including inside Unicode byte sequences. Pipe writes can be combined, so this does not cover every read boundary. The process guard closes stdin, kills and waits for a running child, and joins its readers on failure. That failure cleanup was reviewed in source; no injected timeout was run.

The complete new target, formatting, scoped Clippy, and type checking passed on Linux. The remaining reference TypeScript suite passed after the old stdio scenario and its sole nine-line entry point were removed. The first reference command failed in the tsx launcher with `EADDRINUSE` on a long temporary socket path, before any test body ran. The same suite passed with the short workspace temporary path. Both attempts remain in workspace `tmp/stdio-transport-properties-integration-20261210/`. The separate native SDK stdio test remains. This new target has not run on native Windows. It does not prove arbitrary protocol messages, signal shutdown, crash recovery, or every asynchronous schedule.

## Native boundary checks and shared link index

The Web recovery matrix checks 32 combinations of filename, operation, status, response format, and recovery state through the real private POST error presenter. Partial recovery must show the recovery ID, conflict text, and a return link without an operation retry form. Errors with `partial: false` retain the form and original version. JSON retains the error details. File bytes and versions stay unchanged. The MCP serializer matrix checks twelve recovery values and one error without details against fixed complete responses. These direct checks do not cause a real rollback failure through HTTP. Existing recovery tests cover error generation and retained files.

Preview, search, and language integration tests now call real Rust HTTP child processes. Their helper uses a temporary config and assigned loopback port, removes inherited `CORAL_*` settings, and waits for process and stream closure. The TS Registry remains a disk and metadata oracle. Fixed URI and page order define native search ranking: Rust puts the separated-body fixture before the split-title/body fixture; TS used the opposite order. The later search retirement replaces the live TS search oracle with fixed snippets and line numbers. Complete document fields still use TS note metadata. The SDK stdio test remains.

The search retirement moves all thirty search calls in the reference vault test to the real Rust HTTP API. Five extra calls fill the native cache before moves, renames, or recycling. Each search sends raw HTTP browser-reload headers to read external changes. Node `fetch` changes `sec-fetch-mode: navigate` to `cors`, so it cannot send this test request. The old search module, SQLite state, and database-only close calls are removed. Web/API/MCP search checks retain independent result order, full document metadata, snippets, original lines, and HTML escaping. They do not use native results as their expected values.

Three Linux language cases require real `EACCES` from directory enumeration. A readable note must retain its content and version, report incomplete language information, and refuse language creation without changing either original language file. The fix maps root-open, directory-open, and enumeration I/O errors to the directory error. Path validation, recursive errors, and single-file behavior retain their boundaries. The pre-fix run stopped before creation; all three corrected cases reached the refusal and file checks. These cases skip Windows and make no ACL claim.

A note page now constructs one link index from its immutable scan. Article rendering and backlinks borrow it. The public renderer keeps its signature and builds an index for callers that supply document slices. Both old constructors visit the same scan order. Path entries keep the first document. Each document contributes each name once, so name vectors keep scan order despite random set and map storage order. Resolution only reads these entries. The same target, source document, and relative-link flag therefore give the same result with a shared index. This local source argument does not mechanically verify Rust execution, allocation failure, or arbitrary concurrent schedules.

The existing backlink property adds three fixed article URI and fragment pairs across six fixtures. Three repetition counts and two interleaving modes use expected orders independent of the resolver. The Markdown target passed. All forty solver checks returned expected results: 27 UNSAT and 13 SAT. Only the source guard's moved constructor line changed. Adjacent-loop models and assumptions are unchanged. They do not prove shared-index equivalence; source correspondence remains manual.

The combined Linux snapshot passed build, standard tests, formatting, and all-target Clippy. Final tests passed all Rust targets and 195 TypeScript cases without skips; the existing render benchmark stayed ignored. All 144 browser cases passed with one worker, no retries, and unchanged limits. Source, assets, and release binary stayed unchanged during both final commands. Evidence, including earlier failures, is in workspace `tmp/native-http-boundaries-validation-20261210/`, `tmp/native-language-mcp-migration-20261210/`, `tmp/shared-links-candidate-20261210/`, and `tmp/shared-links-final-validation-20261210/`.

Native Windows release build, all-target Clippy with default features, the full Windows library, and the complete Markdown, language, snapshot, cache-scope, navigation-cache, and stale-document targets passed. The independent offline audit also passed. Three Unix-only declarations did not execute: opaque symlink snapshots, cached symlink replacement rejection, and current Unix permission checks. This run did not execute the TS chmod cases or establish Windows ACL behavior. It used Linux-generated embedded assets. It did not run a Windows JavaScript build, the full Rust suite, or a browser suite. Evidence is in `tmp/native-boundary-final-windows-20261210/`.

## Native Web and MCP reference retirement

The Web integration file now runs 31 scenarios against the Rust HTTP child. The old injected partial-recovery scenario has a native replacement in [relocation_http_tests.rs](../../rust/relocation_http_tests.rs). Three generated tests cover 24 real loopback HTTP cases across JSON, HTML, and MCP. A test-only control point applies one external edit after a move. The normal inventory check and recovery code produce the partial-recovery error. The tests check external bytes, original backups, partial operation state, and the recovery ID. HTML must omit the operation retry form. Removing the presenter guard in an isolated source copy produced the expected HTML failure. The cases cover two controlled schedules: a recreated source and a replaced destination. They do not cover arbitrary edit schedules or SDK faults.

The parity test uses fixed output captured from the old TypeScript HTTP server. The oracle retains read fields, the complete resource response, three ordered search result sets, BOM and CRLF download bytes, and the exact stale-write response. Twenty-one canonical hashes cover the complete common tool objects after the existing normalization rules. No new field is omitted. Native CI fields, display names, refresh, and todo tools have separate assertions. Native responses were not used as expected output. With these replacements, the unused Web/MCP adapters and guide loader were removed. The remaining reference document renderer still serves outline and language tests.

The [catalog and search properties](../../tests/catalog_search_properties.rs) use forty fixed scope and whitespace combinations. Blank scopes search all registered vaults. Padded IDs search only the selected vault. One to three unavailable vaults must appear by name in escaped feedback while readable results remain visible. A search limited to an unavailable vault returns 404. Three external IDs and two raw byte values cover active, recycled, and purged states. Removed vault trash pages must return to the catalog without a stale directory breadcrumb. Active vault trash pages keep their directory links. External source bytes and the default-vault sentinel must stay unchanged. All three tests fail with the earlier source files restored in an isolated, separately compiled package. The first scratch attempt reused the live binary; it is not used as failure evidence.

The final Linux source passed the complete standard tests, including all Rust targets and 194 TypeScript tests without TypeScript skips. The render benchmark stayed ignored. The complete browser suite passed all 144 cases with one worker, no retries, and unchanged limits. Source, assets, and release bytes stayed unchanged during both final commands. Formatting, all-target Clippy, and diff whitespace checks passed. The first standard-test attempt omitted the existing browser library path; all eighteen TypeScript failures were browser launch failures for missing `libnspr4.so`. The corrected runner changed no product or test source. Both attempts remain in workspace `tmp/native-web-mcp-root-validation-20261210/`.

Native Windows release build, all-target Clippy with default features, the complete twenty-test library, and all three catalog/search properties also passed. The library includes the three real partial-recovery HTTP tests. All ten commands had actual zero exit codes. No test in these two complete inventories was ignored or filtered. The offline audit checked 170 frozen inputs and the source, build, and executable bindings. The inputs and retained earlier evidence stayed unchanged. This run used Linux-generated embedded assets. It did not run the complete Windows Rust, TypeScript, or browser suites, or establish a new ACL result. Records remain in `tmp/native-web-mcp-final-windows-20261210/`.

The existing solver returned all forty expected outcomes: 27 UNSAT and 13 SAT. This rerun adds no model domain or mechanical source proof. Detailed migration, counterexample, and review records remain in `tmp/native-web-mcp-migration-implementation-20261210/`, `tmp/native-parity-frozen-oracle-20261210/`, `tmp/partial-recovery-http-20261210/`, `tmp/catalog-search-properties-20261210/`, and `tmp/native-web-mcp-retirement-final-review-20261210/`. The four broad goals remain incomplete.

## Todo text and version properties

The generated [todo tests](../../tests/todos.rs) retain the text and conflict contracts from `e02c70d`. Sixteen fixtures combine four text forms, two completion states, and two priorities. They call the real App router and public MCP dispatcher. Fixed expected strings cover spaces, LF, CRLF, mixed line endings, Unicode, and escaped textarea delimiters. Web edits normalize CRLF to LF. MCP writes retain the supplied text and title. Web edits keep the completion state and the other task. Two toggles restore the same data, version, and file bytes.

Each fixture then changes the file through MCP. All four stale Web actions must return 409 and keep the latest file bytes. A stale native form must retain its escaped draft. A stale MCP update must also fail. Reading through a reopened App must return the latest data. Four more Web inputs check outer title trimming while retaining inner spaces and markup as text.

The complete todo target passed on Linux. In an isolated source copy, the generated edit property rejected three separate faults: trimming task text, resetting completion during an edit, and bypassing the MCP version check. Each fault compiled and failed an assertion. The unchanged control passed. Product source, assets, and the release executable stayed unchanged. These are synthetic faults, not historical source transplants. Records are in workspace `tmp/todo-properties-20261210/`.

The fault runs shared a build directory. A later root check reused the last faulty test executable and failed. The failed log remains. After removing Coral's development build artifacts, the complete Rust suite, formatting, all-target Clippy, and diff check passed from the unchanged root source. Future fault runs must use separate build directories. No new npm or browser run was needed for this test-only change.

The generated [todo date properties](../../tests/todo_date_properties.rs) call the real MCP dispatcher and Web router. Thirty-two selected years span `0001` through `9999`, including leap-year and century boundaries. A fixed Gregorian table supplies the expected results. Each year stores the first day of every month, February 28, and each other month's last day. Leap years also store February 29. Reopening the data root must return the same dates and version.

The same target generates invalid month and day values, non-leap century February 29 values, other separators, whitespace, time suffixes, Unicode digits, and extended years. MCP creation and replacement must reject each value. Web editing must return 400. Each rejection must keep the data tree and file bytes unchanged. Reading must return the previous item and version. The first run found that Web editing accepted `+10000-01-01`. `TodoFile::validate` now requires a ten-byte date before parsing and comparison with the `YYYY-MM-DD` output. This property checks the observed failure and its repair.

These are finite sequential checks. They do not prove arbitrary Unicode inputs, concurrent writers, native Windows behavior, or browser DOM parsing. The existing browser examples for multiline edits, conflict drafts, and deletion without JavaScript remain. No new browser or Windows run is claimed for these test additions. The broader historical audit remains incomplete.

## Optional solver checks

Python and Z3 are maintainer dependencies; Coral does not need them at runtime. Create an isolated environment and install the pinned [verification requirements](../../verification/requirements.txt). Dependency installation needs an available package source or cache.

From `sys/` on Linux or macOS:

```bash
python3 -m venv ../output/coral-proof-env
../output/coral-proof-env/bin/python -m pip install -r verification/requirements.txt
../output/coral-proof-env/bin/python verification/prove_invariants.py --output ../output/coral-proof
```

From `sys/` in Windows PowerShell:

```powershell
python -m venv ..\output\coral-proof-env
..\output\coral-proof-env\Scripts\python.exe -m pip install -r verification\requirements.txt
..\output\coral-proof-env\Scripts\python.exe verification\prove_invariants.py --output ..\output\coral-proof
```

[prove_invariants.py](../../verification/prove_invariants.py) writes the SMT queries and `results.json` to the selected directory. A successful run expects **50 UNSAT results and 17 SAT counterexamples**. It also requires SAT for the fourteen session proof premise sets. The session queries and their source snapshot are in the `session` subdirectory. Without `--output`, the command prints results without proof files.

The former live selection queries and source fingerprint are retired
with the unused CodeMirror live module. The remaining queries do not
model Vditor, Lute conversions, `liveSnapshotHistory`, browser DOM
selections, or IME events. A successful solver run cannot establish
those properties.

| Queries | Expected result | Meaning and assumptions |
| --- | --- | --- |
| `page_bounds_32`, `page_bounds_64` | Two UNSAT | For every signed 32-bit or 64-bit input with nonnegative total/cursor and positive limit, capped remaining-count arithmetic stays within the page interval and advances when another page exists. |
| `rust_unsigned_page_bounds_32`, `rust_unsigned_page_bounds_64` | Two UNSAT | For every unsigned input, the current Rust page formula keeps `start <= end <= total` and `end - start <= limit`. With a positive limit, a remaining page advances. A cursor at or beyond the total returns an empty final interval. |
| `rust_zero_limit_no_progress_32`, `rust_zero_limit_no_progress_64` | Two SAT | With total 1, cursor 0, and limit 0, the formula returns another cursor of 0. The public listing and search validators must reject a zero limit. |
| `read_bounds_and_progress_32`, `read_bounds_and_progress_64` | Two UNSAT | Given `0 <= begin <= stop`, `0 <= offset <= stop-begin`, and `1 <= count <= 64000`, read bounds and the modeled surrogate-pair end adjustment stay within the section and make progress. A crossing pair is assumed to occur only at a nonempty interior end boundary. |
| `rust_unsigned_read_bounds_32`, `rust_unsigned_read_bounds_64` | Two UNSAT | In the encoded unsigned Rust model, `begin <= stop`, `offset <= stop-begin`, and `1 <= count <= 64000` keep read bounds and the surrogate-pair end adjustment within the section. Reads advance when unread units remain. The model assumes that a crossing pair can occur only where `first < last < stop`. |
| `rust_chunk_worker_bounds` | One UNSAT | With a nonnegative entry count and positive availability, the selected count stays between zero and four. It cannot exceed the entry count. Fewer than two entries cannot select two or more workers. |
| `rust_chunk_width_and_count_2/3/4` | Three UNSAT | For each selected count and `total >= count`, `div_ceil` gives a positive width. At most that many nonempty intervals cover the entries. |
| `rust_chunk_entry_coverage_2/3/4` | Three UNSAT | Every valid entry position belongs to its selected interval. Its interval starts at or above zero and ends within the total. |
| `rust_chunk_order_and_disjointness_2/3/4` | Three UNSAT | Nonempty intervals in increasing index order have increasing starts. Their ranges do not overlap. |
| `draft_remove_preserves_foreign_model`, `draft_replace_preserves_foreign_model` | Two UNSAT | A modeled removal or replacement preserves a foreign present entry. Integer-indexed arrays represent ownership and payloads; zero means absence. Replacement assumes a fresh absent ID and an old entry owned by the actor. |
| `old_cursor_overflow_32/64`, `old_heading_offset_overflow_32/64` | Four SAT | Maximum signed cursor/offset values provide counterexamples to the former addition-before-bounds-check arithmetic. |
| `draft_id_collision_counterexample` | One SAT | Reusing an existing foreign ID can overwrite its payload. The fresh-ID assumption is necessary; UUID uniqueness is not proved here. |
| `read_epoch_normal_read_initial`, `read_epoch_normal_read_inductive_step` | Two UNSAT | An initial normal read and an arbitrary next normal read retain the cache identity. Read counts and times are unbounded nonnegative integers. Induction extends identity retention to every finite sequence of normal reads, independent of time. |
| `read_epoch_explicit_refresh_invalidates` | One UNSAT | Explicit refresh replaces the cache identity and installs an empty read map. |
| `read_epoch_write_result_invalidates` | One UNSAT | A normally returned write resets the epoch and its cached read results. The result can be success or error. The model assumes that the operation acquired its file lock. |
| `read_epoch_write_lock_or_operation_result_invalidates` | One UNSAT | After the modeled write gate is acquired, a returned file-lock error or operation result installs a distinct empty read cache. |
| `read_epoch_old_lock_error_counterexample` | One SAT | The former early return after a file-lock error retains the old epoch. A real HTTP MCP fixture also reproduces this fault. |
| `read_epoch_retained_scope_isolation` | One UNSAT | A late fill through an old cache identity cannot change a different new cache identity. The identities represent distinct allocations. |
| `read_epoch_timer_expiry_mutant`, `read_epoch_success_only_reset_mutant`, `read_epoch_redirected_old_fill_mutant` | Three SAT | Synthetic changes can replace the cache after a time delay, retain read maps after a failed write, or fill the new map through an old scope. These violate the refresh contract. They are model mutations, not observed faults in the current code. |
| `rust_adjacent_backlink_initial`, `rust_adjacent_backlink_inductive_step` | Two UNSAT | Initialization and one arbitrary step preserve equal prefix `any` results. The predicate is stable for a fixed source, index, and target family. Equality means full target equality, and the previous target starts empty for each source. Induction extends the result to every finite sequence in this model. |
| `rust_adjacent_backlink_first_match_is_not_skipped` | One UNSAT | Under the same assumptions, a first matching target cannot equal a previous false target and be skipped. |
| `rust_adjacent_backlink_unstable_predicate_counterexample`, `rust_adjacent_backlink_cross_source_previous_counterexample` | Two SAT | Equal targets can change from false to true under an unstable predicate. Retaining the previous target across sources can also skip a match in the new source. These counterexamples show why stability and a reset for every source are required. |
| `rust_link_key_initial`, `rust_link_key_append_decision`, `rust_link_key_transition`, `rust_link_key_next_document` | Four UNSAT | For one arbitrary key, increasing unique Document identities make the last-entry check match the former per-document set. Initialization and each step preserve this rule. |
| `rust_link_key_reused_identity` | One SAT | Reusing a Document identity can skip a required key occurrence. The model requires distinct identities. |
| `rust_link_index_build_bounds_finite` | One UNSAT | For zero through four documents and one arbitrary key, every stored path or name position is within the owner scan. The path keeps the first match. The name vector keeps one position per matching document. |
| `rust_link_index_selected_owner_finite`, `rust_link_index_selected_positions_finite` | Two UNSAT | In the same finite model, a cache hit requires the requested Scan identity. A miss builds from the requested Scan. Both paths select that owner and the same bounded positions as a fresh requested index. Identity determines immutable length and key membership. |
| `rust_link_index_missing_scan_identity_counterexample` | One SAT | For the same vault entry, an index built from `[A,B]` resolves A to B when reused with `[B,A]` without the Scan identity guard. Both scans have length two, so a length check cannot prevent this error. |

The page and read queries cover all inputs that satisfy their preconditions at both machine widths. They do not sample integers. The chunk queries use mathematical integers, with the total bounded by the 64-bit `usize` maximum. The 32-bit totals are a subset. Coverage and disjointness establish one interval per entry position. Interval order does not prove thread completion or result-consumption order. These formulas do not verify Rust slice internals or every machine operation. The ownership queries use unbounded integer arrays. They describe one transition, not every browser/storage interleaving. These models do not prove storage atomicity, scalar alignment, encoding fidelity, cryptographic uniqueness, filesystem behavior, or application correctness.

The script checks the fingerprint of the current TypeScript draft module before solving. The historical signed arithmetic queries retain the former formulas without Go source fingerprints. Current Rust arithmetic has separate unsigned models. The script checks the exact Rust `page_bounds` function and the read arithmetic block. Two more source checks cover the private `ordered_chunks` worker policy and chunk-width expression. The Rust page and read queries cover unsigned formulas. The chunk queries cover integer partition formulas. The source checks detect selected source changes. They do not prove surrounding control flow. The read model assumes valid section bounds. It does not establish that heading extraction always supplies those bounds or that the text starts at a scalar boundary. A mismatch requires a source/model review before updating the expected source. Refreshing a digest alone does not validate a changed model. Caller preconditions also need review when callers change. The script does not translate source code mechanically. Source-to-model correspondence remains manually reviewed and property-tested. A solver timeout, `unknown`, or unexpected result fails the run.

The read-epoch models treat each transition as atomic. They use distinct logical cache identities and unbounded integer read counts and times. Normal reads keep their identity at any time. Explicit refresh and normally returned writes replace it. The write result can be success or error. These models do not prove clock behavior, scheduling, thread lifetime, deadlock freedom, panic handling, or filesystem freshness. Retained-scope isolation applies to the `ReadCache` allocation and its maps. It does not prove rendering validity or scan-identity matching. It does not cover the lower shared parsed-document and digest caches. Text guards bind the selected Rust cache field, initial allocation, scope acquisition, explicit refresh, write reset, and cached-scope construction to the manually reviewed models. They are not a mechanical source proof.

The adjacent-target models use an abstract predicate for one fixed source. A text guard checks the selected loop in `views.rs`. Resolver purity, string equality, source-to-model correspondence, and the outer backlink order still need manual source review and real implementation tests. The models do not prove these source properties mechanically or establish a speed gain.

The solver run on 2026-12-09 returned all 24 expected UNSAT results and 11 expected SAT results, with no unknown result. Checked source inputs stayed unchanged. Queries, models, and logs remain in workspace `tmp/navigation-cache-validation/proof/`. The eight former read-epoch queries added four UNSAT and four SAT results to the earlier run. The integrated run on 2026-12-10 added five adjacent-target queries and returned all 27 expected UNSAT and 13 expected SAT results. Its queries and results remain in workspace `tmp/adjacent-wiki-integrated-proof-20261210/`. These runs used the former ten-second cache rule. Their expiry conclusions do not apply to the current manual refresh rule. These are scoped model results, not a whole-program proof.

The integrated run before full Go removal on 2026-12-10 returned all 28 expected UNSAT and 12 expected SAT results, with no unknown result. The eight manual-refresh queries replace the former eight read-epoch queries. Other model queries remain unchanged. Checked source inputs stayed unchanged during the run. Queries, models, frozen inputs, and logs remain in workspace `tmp/manual-read-cache-proof-20261210/`. This run proves the stated transition models. It does not mechanically prove the full program.

## Selection, scan work, folder work, and ordering arguments

The following are manual mathematical arguments about the current algorithms. They are not solver results or mechanically checked source proofs. They assume valid Rust strings and successful allocation.

The private Wiki cache retains the original body `Arc`. Its lazy initializer parses only that retained body. `Document::wiki_targets` borrows cached targets only when `Arc::ptr_eq` confirms that the public body uses the same allocation. Safe Rust cannot change the retained text in place while both strong references exist. `Arc::make_mut` must separate changed text from the retained allocation. A different body allocation is parsed for that call and returns owned targets without filling the shared cache. Thus a changed clone cannot initialize or reuse targets for another body. This is a local ownership argument for this getter. It does not prove other caches, all public APIs, or arbitrary concurrent behavior.

For the adjacent-target check, fix the source note, immutable link index, and target family. Resolution and family membership then give a stable predicate for each full target string. The previous target starts empty. A different target is evaluated as before. If an equal target is reached, the previous evaluation must have been false; a true result would already have ended `any`. Skipping that equal target therefore preserves the prefix result. Resetting the previous target for every source preserves source-local resolution. The existing outer loop and family deduplication retain output order. The solver checks the abstract initialization and transition used by this induction. The connection to the real resolver and outer loop remains a manual argument, supported by the fixed resolver and backlink properties.

Primary-document selection traverses the same immutable sorted scan as `Scan::notes`. Its predicate requires an existing family whose primary URI equals the document URI. `Family::describe` does not change the document URI or relative path. It has no side effects. Filtering by path and selecting a page before description therefore gives the same output as describing every selected note first. Counts use the same sequence. Returned notes still describe the original scan document, which preserves its warning. Using the family's primary copy instead could change warnings for damaged groups. This argument permits less data work. It does not permit reuse of old file stamps: a shared request scan is not a filesystem or permission snapshot. A newly computed directory snapshot observes current files and retains its path checks. App read scopes can reuse that snapshot until the read cache is replaced.

Vault scans sort root entries before processing them. On Windows, root entries use `ordered_chunks`. Each chunk uses the same `scan_entries` path. Partial scans omit the root marker and merge in chunk order. Recursive scans remain serial. Other platforms use `scan_entries` directly at every level. The final document sort precedes language grouping. This preserves the scan result when filesystem observations stay fixed.

The final platform limit passed complete Linux `npm test`, the browser suite, formatting, and all-target Clippy. The Windows release build, selected tests, response comparison, freshness checks, and ReadData-denial checks also passed. The rebuilt Windows executable differs from the saved measured scan executable only in its COFF timestamp. Those saved timing results are not new measurements. The final Linux HTTP window is complete. Its gains vary by route and fixture, and it contains regressions against the prior folder-parallel program. Synthetic samples do not prove a uniform gain.

Folder work starts after the request obtains its scan and root handle. Entries retain their collected order, including entry errors. The worker count is at most four, the available processor count, and the entry count. The serial path runs when the worker count is below two. Otherwise, contiguous chunks cover each entry exactly once. Each chunk uses the former per-entry path, type, snapshot, and count rules. Results are consumed in chunk order. Thus ordinary errors retain collected entry order, and successful results reach the same final natural sort when filesystem observations stay fixed. A failed spawn runs its chunk on the calling thread. Spawn failure has not been injected in a test. Worker panics propagate instead of returning success.

The thread scope waits for all workers, including after an earlier chunk returns an error. Other workers can still read files and warm caches before that return. Digest-cache locks do not span file reads or hashing. The worker limit applies to each helper call. Concurrent requests have separate limits. External file changes can produce different observations and error choices from serial execution. This argument does not establish an atomic snapshot or equality under every concurrent-write schedule. Mutation guards still read full file bytes.

For natural order, split each string into maximal ASCII digit runs and individual other scalars. A number token has the key `(length after leading-zero removal, remaining digits)`. All-zero runs have the empty numeric key. A character token uses `simple_lower`. A scalar that is not an ASCII digit does not lowercase to an ASCII digit in the Rust Unicode table used for the check. This premise was checked for all 1,112,054 such scalars. Thus each character token sorts either below the entire ASCII digit band or above it. The normalized token keys have a total order. The implementation compares the token sequences in lexicographic order. When one sequence ends, an empty byte tail sorts before a nonempty tail. Equal normalized sequences use the original string to break ties. This gives a total order on the original strings.

For document order, give each path component a fixed key: `(0, natural key)` for a final index filename, and `(1, natural key)` otherwise. Compare these key sequences in lexicographic order. Each key depends only on its own path. Equal natural keys include the original component as a tie-breaker, so equal component keys have equal bytes. If one path then ends, it is a true prefix and has fewer bytes. The final length comparison therefore has the same result as the sequence prefix rule. The fixed key order gives antisymmetry, transitivity, and totality. It removes the former rule that depended on whether two paths shared a parent.

For heading IDs, the map contains every assigned ID. A new base is assigned only if absent. For an occupied base, the increasing suffix search stops only at an absent ID. That ID is then inserted. Induction over headings gives unique IDs. The saved suffix cursor passes only occupied or newly assigned IDs. Assigned IDs are never removed, so it still selects the first available suffix. The generated heading cases check collisions with both repeated and explicit suffixed titles.

## Historical coverage and current gaps

The following matrix names current Rust, TypeScript, and browser checks. The Go reference and its seventeen remaining fuzz targets have been removed. Earlier Go seed-test results do not validate Rust. The finite native properties do not establish complete equivalence with those open fuzz domains.

The old Go CLI and its two example tests were removed. Current Rust CLI properties cover their configuration precedence and URL-output contracts. The Go server adapter and its tests were removed later, with the old relocation validation examples and one unused vault wrapper. The optional Go suite passed before and after each removal. The three Go URL files remained at that snapshot. Their open fuzz domain was not replaced by the finite Rust URL matrix. They were removed in the final Go cleanup. The unused `BrowserURL` adapter was retired; equal Go and Rust URL rules are not claimed.

The Go conditional-request example and English indentation file were also replaced by the current Rust properties described above. Only those 95 lines were removed in this round. At that snapshot, the remaining Go Web, asset, and language modules still had consumers. Those finite replacements did not retire any open fuzz input domain or establish complete Go/Rust equivalence.

The remaining Go rendering-property file was later removed. Current Rust properties retain its order laws, numeric value and tie rules, all nine index-file/directory combinations, twelve language declaration cases, and inert fence contracts. Natural-order checks now include the old valid Unicode parts, four input orders, and numeric runs of every length from one through 120. Numeric corpora and permutations differ from the former Go random generator. Rust's comparator accepts valid UTF-8 strings. This does not cover arbitrary byte strings accepted by Go.

The language generator now uses 32 fixture seeds, two vaults, and four input orders for each declaration case. The inert-source generator includes all 96 former payloads and every backtick/tilde width and info choice. It checks both the former code body and the native body with an added short tilde fence. Native code blocks have one known copy button. An initial no-button assertion rejected that control. The corrected property permits exactly that copy button while keeping source text escaped and other active tags absent. No product rule changed.

The complete history, language, and Markdown targets passed on Linux. The optional Go suite passed before and after the deletion with the existing local Go toolchain. Formatting, scoped Clippy, and diff checks passed. Runtime and build-support source stayed unchanged. The deletion removes 358 lines; native tests add 125 net lines. The net reduction is 233 lines. No new browser, Windows, solver, or speed result is claimed. Evidence remains in workspace `tmp/go-rendering-retirement-20261210/`.

The [server properties](../../tests/server_properties.rs) check the real Rust server in eight fixtures. Two stop methods cover no connection, a completed close request, and one or two idle keep-alive connections. Fourteen GET requests must return the exact compiled client asset. Each retained connection completes two requests. Cancellation must return success, close idle connections, release the port for immediate reuse, and keep every fixture path and file byte. These checks passed on Linux and native Windows. Active request drain, partial headers, arbitrary schedules, signals, and desktop controls remain outside this finite domain.

The [server drain properties](../../tests/server_drain_properties.rs) add 24 real TCP schedules. They vary one-shot send or drop, one through three started requests, both release orders, and close or keep-alive connections. The server must stay pending while started requests are blocked. All requests must return complete binary or Unicode responses. The server must then exit normally and let the test bind the same address again. These checks pass on Linux. They do not cover new-connection rejection, partial headers, OS signals, Windows console behavior, or real save operations.

The same target adds 36 Linux-only Web save schedules. A test layer reports
entry into the real App router after the client sends complete headers
and part of an `/edit` body. The client then sends or drops the stop signal.
The server must stay pending, and the original file must stay unchanged.
The remaining request bytes must still produce a complete success response,
the exact submitted body, a matching saved version, and fresh cached reads.
The unchanged attachment and immediate port reuse are also checked.
The inputs vary plain, Unicode CRLF, and URL-escaped text; three body split
positions; both stop methods; and close or keep-alive connections.
An isolated runtime mutation replaces the final connection wait with
connection cancellation. The new property rejects its early successful
server return. This checks one fault, not a historical production incident.
These schedules stop before the save writes files. They do not cover
shutdown during filesystem writes, partial headers, new connections,
signals, or native Windows behavior.

The [relocation validation properties](../../tests/relocation_validation_properties.rs) retain the error order from `b0770ec`. Twelve filename, directory, and extension fixtures produce 72 internal tool rejections and 24 Web router rejections. Fixed status and message tables define the expected results. Every rejection must keep all data paths and file bytes, including backups, trash, and an existing nonempty write lock. These checks passed on Linux and native Windows. They do not check the public HTTP MCP schema, first-write lock setup, symlinks, permissions, timestamps, or concurrent writers. Evidence for both targets remains in workspace `tmp/server-relocation-windows-validation-20261210/` and the separate Linux target logs.

A later change classification covers all 39 files in `3ab2d91`, the next commit. Eleven files change runtime behavior or work. Sixteen change tests, seven change documents, three change manifests, and two add verification support. Current properties cover selected URI/read bounds, index types, token values, link spans, validation order, transfer recovery, drafts, browser state, archives, and URL sets. This classification adds no test result or family count. Finite output checks do not enforce asymptotic time or allocation bounds. Evidence remains in workspace `tmp/history-3ab2d91-audit-20261210/`.

A later source audit classifies all 107 change records in `9b431c9` and all 22 in `e02c70d`. These classifications add no test result or proof. They do not give every historical bug a property test. Evidence remains in workspace `tmp/history-migration-copy-todo-audit-20261210/`.

The 2026-12-01 audit of public history through `5aa06f6` recorded **47 active regression/contract families and seven retired families**. These are historical contract families, not a count of current Rust properties. Feature-introduced safeguards count as contracts; their presence does not establish that each failure occurred in production. The matrix below summarizes coverage rather than reproducing every historical test.

| Contract and commit evidence | Generated evidence | Remaining scope |
| --- | --- | --- |
| Resource paths, bytes, versions, and typed metadata: `c651c5c`, `816e59a`, `80d2dae` | [history properties](../../tests/history_properties.rs) for URI paths and stale updates; [read properties](../../tests/read_properties.rs) for exact downloads and sequential UTF-16 pages; [serialization properties](../../tests/serialization_properties.rs) for typed metadata and bodies | These finite Rust inputs do not reproduce the removed Go fuzz domains. Arbitrary symlink/reparse-point races and complete filesystem schedules remain outside them. |
| Numeric ordering and index precedence: `5863227`, `d7de640` | [history_properties.rs](../../tests/history_properties.rs): natural-order laws, long numeric values, and index filenames in scans, browse results, and reconstructed pages | Finite valid-string corpora and temporary filesystem fixtures, not a proof over every filesystem snapshot or raw filename encoding. |
| Language families and grouped operations: `fe0c841` | [language properties](../../tests/language_properties.rs) for vault-local partitions and bilingual lifecycles; [recovery tests](../../rust/recovery_tests.rs) for failed-language withdrawal | Malformed families, collisions, trash/restore, and failed-language withdrawal are bounded; crashes and arbitrary multi-process observations remain unproved. The former Go fuzz domains are not fully reproduced. |
| Search and link-preserving moves: `80d2dae`, `217e2f3` | [search properties](../../tests/search_properties.rs) for conjunctions, rank, pages, highlights, and snippets; [lifecycle properties](../../tests/lifecycle_properties.rs) and [history properties](../../tests/history_properties.rs) for link rewriting and opaque source | Native checks use finite fixture combinations. Full Unicode equivalence, the former Go fuzz domains, and the complete Markdown/alias grammar remain unproved. |
| HTML, Mermaid, math, and CJK delimiters: `a09016f`, `a74c72f`, `5863227` | [markdown_properties.rs](../../tests/markdown_properties.rs): inert raw HTML and fences, literal code/currency, and CJK delimiter boundaries | Browser sandbox/CSP and third-party renderer behavior require browser scenarios; their implementations are not formally verified. |
| Independent/copied-tab drafts, migration, and recovery: `80d2dae`, `217e2f3` | [drafts.property.test.ts](../../tests/drafts.property.test.ts): identity, ownership graphs, save resolution, and 12,288 modeled store transitions; 24 real browser ownership cases and two isolated synthetic fault detections described above | Arbitrary storage and visibility schedules, selection state, and native Windows browsers remain outside this finite domain. |
| Drawer preferences and fresh confirmation approval: `217e2f3`, `25e0bf5` | The two generated browser traces described above | Clipboard, focus, reading restoration, motion timing, and no-JavaScript behavior retain their scenario tests. |
| Move/trash/restore ownership: `80d2dae`, `fe0c841`, current counterexample fixes | [lifecycle properties](../../tests/lifecycle_properties.rs) for plain-note lifecycles; [recovery tests](../../rust/recovery_tests.rs) for transfer, wrapper, and batch recovery | Selected replacement/rollback schedules and private-namespace assumptions, not all interruptions or power failures. The removed Go concurrent-editor fuzz domain is not fully reproduced. |
| Offline package contents and usable interface URLs: `a89a545` | [archives.property.test.ts](../../tests/archives.property.test.ts): tar/ar checks, whitelist, determinism, and structural ELF rejection; [Rust CLI properties](../../tests/runtime_properties.rs) and private URL-set properties | Current Rust checks empty discovery, duplicates, permutations, and a fixed address catalog. Rust and former Go rules differ for broadcast, mapped IPv6, and adapter state. These checks do not establish executable loading, systemd installation state, arbitrary network discovery, or full former Go fuzz coverage. |
| Cache freshness, Git staging, forms/import outcomes, and service startup: `816e59a`, `217e2f3`, `a89a545` | Current cache/snapshot, Git, and [import outcome properties](../../tests/import_outcomes_properties.rs), regression and browser scenarios, finite real-binary help/version and occupied-port properties, cross-platform server cancellation properties, Linux [active request and partial save body drain properties](../../tests/server_drain_properties.rs), native stdio EOF lifecycle properties, and one Unix HTTP SIGINT/SIGTERM lifecycle case | Full generated coverage remains incomplete. Desktop initialization, stdio signal shutdown, Windows console signals, partial headers, new-connection rejection, shutdown during filesystem writes, and arbitrary filesystem schedules remain outside these checks. Release-language/branding requirements from `5aa06f6` also require editorial review. |
| Linux new-file sharing permissions: `af819863` | [stdio properties](../../tests/stdio_transport_properties.rs) create notes and directories under the packaged mask and the historical private mask | Finite Unix creation inputs, exact permission bits, owner IDs, group IDs, and bytes. No separate-user read, installed systemd service, ACL, or mount-policy check. |

Seven retired families concern the removed Python/LLM wiki, journals/jobs, templates/pins, old editor routes, and Docker build path. Their removal was recorded in the earlier rebuilds, including `c651c5c` and `3bca84a`; it is not code reduction achieved by this iteration. Remaining reference-only TypeScript tests do not by themselves validate Rust. Native HTTP scenarios in that directory exercise Rust directly.

## Counterexamples and recovery boundaries

| Observation | Current disposition |
| --- | --- |
| A failed link update preserved an external file but omitted it from recovery conflicts or affected URIs. | Native properties failed on both omissions before repair. Attempted link writes are checked after failure. The shared wrapper includes each conflict URI once in the affected list. Sixteen controlled schedules check file bytes, backups, reports, and recovery paths. |
| Extreme list cursors and heading offsets overflowed before validation. | Rust page bounds cap the remaining count before addition; read offsets are checked against the section span before addition. Rust helper and Registry properties and scoped solver models cover the arithmetic. Current Rust MCP HTTP properties check signed-maximum, unsigned-maximum, and larger integer values. Current Web router properties check exhausted pages and heading-offset errors near the signed maximum. Other Web tests reject invalid query forms. Earlier Go Web/MCP signed-maximum examples were removed with the Go reference. |
| Schema-valid MCP integers such as `1.0` and `1e100` reset cursors or offsets to zero. Float-form limits also used defaults. | The converter keeps exact unsigned integers and accepts finite nonnegative float values with no fractional part. Accepted cursors and offsets above the machine range are capped. HTTP properties check equivalent representations, final pages, read range errors, and continued schema rejection of invalid inputs. |
| An `index.md` directory received document-only precedence and moved its descendants ahead of numbered notes. | Index precedence now applies to files. Current Rust properties retain all nine former case/extension pairs and check scans, folder browse results, ordered page reconstruction, nested paths, and document order laws. |
| On Unix, `probe-\xff.md` and the valid UTF-8 filename `probe-�.md` became the same path after lossy conversion. | The original HTTP probe returned duplicate URIs and no skips. Scans now skip an unrepresentable visible entry and report it. Browse and collision matching do not use its replacement spelling. The new Unix properties first failed and then passed. A repaired release process passed real HTTP and MCP list, exact-read, and rejected-rename checks. The complete vault tree stayed unchanged. Original evidence remains in workspace `tmp/go-rendering-retirement-20261210/filename-probe.json`; repair evidence is in `tmp/filename-boundary-20261210/`. |
| Changing a file with an invalid-byte name could leave its directory version unchanged, even with different bytes and restored mtime. | A new property reproduced this before the repair. Snapshot recursion now retains the OS path and hashes the real bytes. Opaque path keys use encoded OS bytes in a JSON object. Valid string keys retain their previous form. Recovery inventory rejects paths that its string record cannot represent, before backup or recovery writes. |
| The Rust scan comparison had the cycle `01.md < a/chapter.md < index.md < 01.md`. | Document order now compares fixed keys for each path component. Generated order laws and filesystem cases check index precedence, nested directories, and index names used as directory components. |
| Lowercasing HTML content changed Unicode byte lengths and hid a following Wiki link. | HTML protection now uses closing-tag offsets in the original bytes. Generated Unicode cases check visible and protected targets. |
| A Wiki target containing backslash math syntax produced overlapping edits and an HTTP 500 response. | Source edits now use one forward pass. A containing Wiki edit owns its complete target. Generated cases check order, target bytes, and literal math inside the target. |
| Reading one vault ID polluted another vault ID's cached URI when both roots selected the same file. | Parsed document caches now include the vault ID in their key. Generated shared-root and nested-root cases keep each ID's resolved canonical root fixed. They check reads, listings, and search after external updates. |
| Before the relative-path guard on Linux/WSL, public `Registry::document_at` calls used the same ID with roots `R` and `R/sub` for one unchanged 39-byte file. The shared Registry returned the outer URI and relative path for the inner request. A fresh Registry returned the correct inner context. | Cache hits now require the requested relative path. A new direct property failed before the guard and passed all 24 context observations after it. The original probe alone did not establish an HTTP or MCP trigger. Its evidence remains in workspace `tmp/document-at-root-alias-execution-20261209/`. |
| Before the guard on Linux/WSL, one configured root symlink changed from `R` to `R/sub` between completed HTTP requests. The retained server returned the old outer URI and path through both `/api/documents` and `/api/document`. The latter also reported incomplete language information. | A fresh server returned the correct inner context. Download and disk retained the exact 39 bytes. The relative-path guard passed a new Unix router property with 48 retained-App responses and fresh controls. Concurrent root changes, Windows junctions, MCP, and a new CLI replay were not tested. Original evidence remains in workspace `tmp/document-root-link-web-counterexample/`; repair logs remain in `tmp/cache-context-regression-candidate/`. |
| A public `Document` clone returned old Wiki targets after a coherent text change. An uninitialized changed clone could also fill the shared cache with targets for different text. | The private cache retains its source body. Allocation identity guards borrowed cache results. Different text is parsed without filling the shared cache. Both original probes remain preserved. Three properties cover 34 finite Registry fixtures. This does not establish a Web trigger or prove all public API behavior. |
| Windows bulk directory information can retain old size and timestamps after a write returns while its handle stays open without a flush. | A native NTFS probe observed this before a per-file observer saw the new values. Bulk enumeration cannot replace the current per-file cache check. This optimization was rejected. |
| On local NTFS, explicitly restoring both change time and write time after a same-size write preserved the complete production stamp. The retained candidate server returned stale text and its old version. | Windows stamp equality cannot authorize content-cache reuse. Reads now hash document bytes before parsed reuse and hash file bytes for directory versions. Two native properties failed before the repair and passed after it. |
| Replacing a vault root after opening its directory handle could cache the old root's bytes with the new root's file stamp. | Cache fills now read bytes and stamps through the same file handle. Generated root replacements check that later browse requests match a full snapshot of the new root. |
| A root changed from A to B between a document's initial stamp and byte read, then returned to A. Text from B remained cached for A. | Parsed fills require the opened file's before and after stamps to match the initial stamp. Generated A-to-B-to-A schedules check that later reads return A after its original stamp is restored. |
| A failed HTTP startup can create data directories before reporting an occupied port. | A real-binary property reproduced new `absent-notes` before failure. Normal HTTP CLI startup now binds before `App::new`. The property passed after this change. The separate desktop entry point retains its earlier initialization order. Help/version cases already passed before the correction. |
| CJK single-star and triple-star emphasis stayed literal. Invalid whitespace and escaped closing stars could produce incorrect or unbalanced strong tags. | The current preprocessing checks both delimiter boundaries, escapes, and protected source. Generated punctuation/script cases and historical examples check all three star widths. |
| CJK emphasis preprocessing altered Markdown destinations, titles, and reference lookup labels. | Lazy source masks retain those spans. Generated link, image, and table cases check protected source and emphasis in explicit labels. |
| Inline angle Coral destinations were scanned twice, while link titles could be mistaken for additional targets. | Destination/title regions are masked after recognizing the inline link; nested image-label scanning remains available. Public relocation properties preserve link targets and opaque source bytes. |
| Replacing a source after its final digest check allowed an unchecked unlink to delete the replacement. | Public source and rollback-target paths are captured before deletion. Failed-language cleanup also uses safe withdrawal instead of its former check/unlink sequence. Properties cover replacement, recreation, late inode writes, and retained recovery state. |
| Reading `"😀"` at UTF-16 offset 1 returns U+FFFD. | Residual counterexample to arbitrary scalar-aligned starts. Sequential reads following returned `next_offset` avoid that boundary; the arithmetic proof does not establish scalar alignment. A page limit of one unit can return two units to keep an astral scalar intact. |
| Searching `中，文` for `中文` matches in the old TS search but not Rust. | A paired Linux HTTP probe confirmed the difference. Rust keeps the fullwidth comma as a token. No product rule changed. This is a counterexample to full search equivalence outside the retired examples. |
| A body with 100 emoji before `needle` gives forty leading emoji in the old TS snippet and eighty in Rust. | A paired probe confirmed UTF-16 versus scalar window differences. Both snippets contain the hit. The migrated deep-snippet examples use BMP text. |
| Overlapping phrases `alpha-beta` and `beta-gamma` cover all of `alpha beta gamma`. TS merges one range; Rust emits two adjacent marks. | A paired probe confirmed the different markup. Marked coverage agrees. The new property accepts adjacent marks while requiring the same complete coverage. The three probe records remain in workspace `tmp/reference-search-retirement-20261210/counterexamples.json`. |
| Formatting `plain` as `**plain**` selected UTF-16 bounds 2..7. Undo followed by redo selected 0..9. | Counterexample to the inferred claim that redo restores the first formatter selection. The existing history contract requires restored text. Generated checks retain that contract and check selection bounds for direct toggles and undo. No product change was made. Evidence remains in workspace `tmp/formatting-redo-selection-counterexample/counterexample.json`. |
| Repeated serialization of a body beginning `"\n\nbody"` produces `"\nbody"`, then `"body"`. | Residual counterexample to exact leading-newline preservation and serialization idempotence. The serializer explicitly removes one leading newline. Rename/download byte-preservation is a separate contract. |

Transfers keep a visible link while capturing the source into an owned `.coral-backups/transfer-<id>` directory. Identity/hash checks precede removal of captured paths; rollback restores public paths with exclusive links so a newer file wins. Unresolved captures and their `state.json` remain for manual inspection. Errors expose root-relative `retained_paths`, `from`, `to`, and `completed` through transfer recovery details, including nested batch recovery.

Failed language creation withdraws its new translation to `.coral-backups/<operation_id>/withdrawn-language.md`. Successful rollback still removes the translation from the public listing. A changed translation or an existing withdrawal backup is preserved and reported as a conflict. The original failure details and any transfer recovery details remain available in the returned error.

`completed: true` describes the individual transfer, including cases where its cleanup failed; it does not certify that the surrounding multi-file operation committed. Inspect retained files and the manifest through local filesystem access before manual recovery. The holding pathnames must remain owned by the transfer. Automatic crash recovery, hostile changes to that private namespace, and power-loss durability are not established.

## Maintain the evidence

When a failure appears, preserve its seed or minimized trace and the existing regression examples. State the independent expected behavior and its input domain before changing production code. A counterexample to a stronger inferred claim, such as arbitrary scalar alignment, is not automatically a regression in a documented contract.

After a correction, run the affected properties and the required build/unit/browser checks for the reviewed candidate. Record its revision, actual commands, fuzz bounds, skips, platforms, and solver results; a targeted passing run is not full verification. Selected rejected mutants demonstrate sensitivity to those mutations, not a project-wide mutation score or proof that every defect is detected.

## OS filename boundary

The Unix-only [filename properties](../../tests/filename_properties.rs) use three invalid byte sequences beside their valid replacement-character names. Thirty-six fixtures check scan and browse coverage, skipped counts, exact search targets, and unchanged file bytes. Twelve snapshot fixtures include hidden names, attachments, and nested files. A same-size write with restored mtime must change the directory version. Six collision fixtures also check 24 rejected document or directory renames with both link-update settings. The entire vault tree must remain unchanged. The first run failed in all three properties. The third property stopped at its collision assertion; its later rename checks did not execute before the repair.

Before hashing, string path keys and opaque object keys have different JSON types. The object retains the complete relative OS path as encoded bytes. Valid labels use the previous slash join, including on Windows. This source argument depends on the OS encoding and JSON contracts. It does not prove digest collision resistance, cross-platform version equality, or a coherent view during arbitrary filesystem changes.

Full Linux npm testing, the complete filename target, formatting, all-target Clippy, and the full browser suite passed. A first HTTP attempt used the wrong fixture directory and returned an empty list. Its failure and cleanup remain recorded. The corrected fixture passed real HTTP and MCP checks. Native Windows passed a fresh release build and all-target Clippy. The full library and five complete platform-enabled targets passed. These targets cover snapshots, cache scope, navigation caches, lifecycle, and relocation validation. These checks use separate data. The Unix-only filename target did not run on Windows. Malformed UTF-16 filenames, a Windows JavaScript build, and Windows browser behavior remain untested in this repair. Evidence remains in workspace `tmp/filename-boundary-20261210/` and `tmp/filename-boundary-windows-20261210/`.

## Recovery wrapper test retirement

The current Rust recovery-wrapper property now includes both original input pairs from the removed Go file. Five path/operation triples combine two statuses, two completion states, and four fixed Boolean rows. All eighty cases require the exact returned details, status, message, and unchanged original error. A partial transfer or a nonempty conflict list must report partial recovery. The other row must report a complete rollback. All earlier Rust input pairs remain.

This replaces the 29-line `FuzzRecoveryRetainsTransferDetails` file from `3ab2d91`. It does not reproduce a new runtime failure. The finite Rust matrix does not replace arbitrary Go byte-string fuzz inputs or prove the entire recovery process. The other Go transfer and language rollback fuzz targets remained at that snapshot. They were removed in the final Go cleanup. Full Go checks passed before and after that earlier removal. The complete Rust library, formatting, and Clippy for the library and tests also passed on Linux. No new browser, native Windows, solver, or performance run was made for these test changes. Evidence remains in workspace `tmp/recovery-wrapper-retirement-20261210/`.

## Rejected child-count model

A one-pass child-count candidate was rejected after its single performance comparison. Its runtime source was restored. The added non-root snapshot assertions remain. The [performance report](performance.md) records both gains and slowdowns.

Two proposed string-membership encodings returned `unknown` at the first new query. Both commands exited 1. The second partial report records the prior 28 expected UNSAT and twelve expected SAT results, then one unknown. Later new queries did not execute. Each query had a 60,000 ms timeout setting, but the logs do not record the reason for unknown. Do not report a confirmed timeout cause, a new proof, or a solver-found child-count counterexample.

The original forty SMT inputs match the prior successful inputs byte for byte and as parsed assertion ASTs. The live optional proof script was restored exactly to its prior version. The new models, failure records, pre-restoration source review, and manual count argument remain in workspace `tmp/browse-count-once-20261210/`. Source correspondence and the manual argument are not mechanical proofs.

## Retained property validation

After the count candidate was withdrawn, the final source passed the complete Linux `npm test`, formatting, all-target Clippy, and all 144 browser cases. The browser command used one worker, no retry, and unchanged limits. All 184 TypeScript cases passed without skips. The existing render benchmark stayed ignored. Source and embedded assets stayed fixed during each command. The normal npm build changed the release executable. The later browser command kept it fixed.

The final 132 release inputs match the prior successful no-expiry Windows build inputs exactly. This is source correspondence to a saved successful build. The newer candidate Windows qualification passed its complete library and four selected targets before runtime restoration. It ran both changed property files with candidate source. Neither changed integration target was rerun natively after restoration. The reference cleanup also passed the complete optional Go workflow, the TypeScript reference suite, and type checking. Evidence remains in workspace `tmp/browse-count-once-20261210/`, `tmp/browse-count-once-windows-20261210/`, and `tmp/next-reference-retirement-audit-20261210/`.

## Go page layer retirement

The finite Go HTTP and page assertions now run against the Rust program. The [native HTTP tests](../../tests/reference/web-mcp.test.ts) retain the first deletion receipt after a second deletion and restore from the form returned after result storage fails. The [native import properties](../../tests/import_outcomes_properties.rs) replace the former six-file mixed-upload example with generated per-input outcome checks. The native HTTP tests also retain form input and context, logical sibling order, translation selection, the four-page navigation matrix, shared Web/MCP writes, and cross-origin rejection. Existing native read properties retain the Web pagination bounds. The migration map records every old assertion and its current check.

The [concurrent HTTP properties](../../tests/concurrent_http_properties.rs) use three fixed content pairs and a real loopback server. Four Web reads, four MCP reads, and one versioned Web write start at a barrier. Each read must match a complete validated before or after response. Independent disk bytes fix the expected body and metadata. The tests check their hashes, public fields, final saved bytes, and stale-write rejection. Two preview lock states check that preview creates no write lock and completes while a separately opened file holds the OS lock. The complete data tree must stay unchanged.

These are finite schedules. A shared start does not enumerate every interleaving. The checks do not prove arbitrary concurrency, filesystem behavior, or equivalence of the complete former Go Web layer. At that snapshot, all seventeen remaining Go fuzz functions, lower Go implementations, independent metadata oracles, and optional proof inputs stayed unchanged. The separate Go concurrent-reader check remained. Two Go MCP tests started the same SDK handler directly with a fresh Registry and the old options; their tool calls and independent disk assertions stayed unchanged. These Go files were removed in the final cleanup.

The new Rust target, all 38 native HTTP cases, type checking, and the complete optional Go workflow passed on Linux. Complete Linux npm testing, formatting, all-target Clippy, and diff checks also passed. The full browser command passed 143 cases and failed one after a redirected document request returned `net::ERR_NETWORK_CHANGED`. That unchanged case passed in a selected followup. The first followup filter matched no tests; both followup records remain. This is not one full browser-suite pass. No new native Windows, solver, or performance run occurred. Records remain in workspace `tmp/page-layer-retirement-20261210/`. The source inventory removes 1,799 net lines after adding the native replacements. No release source or browser asset changed, and no program was deployed.

## Rust-only contract checks

The remaining Go source, module files, embedded reference assets, and optional check runner have been removed. The backend and native tests use Rust. The browser client and its TypeScript checks remain. The saved Go inputs and earlier results stay in workspace evidence outside the repository. The fixed metadata oracle remains in `tests/oracles/native-parity.json`; it does not need a Go process.

The [core contract properties](../../tests/reference_core_properties.rs) retain the original URI, byte-download, UTF-16 page, typed-metadata, MCP submission, numeric-cursor, and writing-rule seeds. The body-only update check also runs in a child process with an empty executable search path. The private URL-set properties keep the original port examples. The [read contract properties](../../tests/reference_read_properties.rs) check concurrent readers and fresh alias/backlink snapshots. The [vault contract properties](../../tests/vault_contract_properties.rs) check restart, legacy restore directories, exact deletion receipts, attachments, display names, dates, and empty metadata. Child-CLI [runtime properties](../../tests/runtime_properties.rs) check parent-relative config paths, environment and argument precedence, invalid config values, and an explicit missing config.

The [lifecycle contract properties](../../tests/reference_lifecycle_properties.rs) retain the original lifecycle, reference, path-limit, and registered-root examples. [Recovery unit tests](../../rust/recovery_tests.rs) inject failures at actual transfer and replacement phases. Each injected schedule checks that its phase was reached. They check rollback, newer external bytes, retained recovery paths, grouped operations, and language withdrawal. These hooks and their thread-local state compile only in test builds. They add no release option or background task.

The migration retains finite examples and generated schedules from all seventeen remaining Go fuzz roots. It does not reproduce coverage-guided mutation, shrinking, all byte-string combinations, or all operating-system schedules. Rust text inputs are valid UTF-8. Invalid file bytes are checked at the download and text-read boundary. Go private pointer identities and invalid byte strings are not native text contracts. App freshness follows the user's explicit cache rule above, rather than the former one-request lifetime.

The proof script now omits only the two fingerprints for the deleted Go files. The other source gates remain. All forty SMT query files and parsed assertions match the previous successful inputs. The current run returned the expected 28 UNSAT and twelve SAT results, with no unknown result. These results retain their previous model scope. They do not prove the new filesystem schedules or the whole program.

A separate native release probe found a counterexample to the stronger claim that every affected link occurrence has a known source span. Its input has `[located](docs/old.md)` and a multiline blockquote reference to the same target. Moving the note with link updates succeeded. The inline link changed to `archive/old.md`, but the blockquote destination stayed `docs/old.md` after the old path was removed. The fallback used a target-level set, so the located link suppressed the other fallback entry. Source review found the same set structure in the archived Go code. This inherited case remained unresolved at that snapshot. The follow-up below fixes its target-level suppression. The actual MCP calls, file bytes, and executable hash remain in workspace `tmp/rust-only-transition-20261210/mixed-reference-counterexample.json`. The finite migrated examples and the scoped solver results do not establish that stronger invariant.

The Rust-only removal snapshot passed complete Linux `npm test`, Rust formatting, and all-target Clippy. All 191 TypeScript cases passed with no skips. The existing render benchmark stayed ignored. The standard build produced a new release executable. Source and embedded resource bytes stayed fixed during the command. The complete browser command then passed all 144 cases with one worker and no retry. Source, assets, and executable stayed fixed during that command. These results include the three runtime repairs above. They are not a native Windows run or a new performance measurement.

## Reference occurrence repair

The relocation scanner now handles each inline link separately. Reference uses are grouped by the actual definition span returned by the existing Markdown parser. Equal destination strings do not establish equal source coverage. Shared uses of one definition are checked once, with link and image uses combined. The parser chooses the active definition and handles label case folding.

Only the chosen definition's source span is scanned. A candidate destination must parse as one complete link with the expected semantic destination. A definition in a protected source region remains unlocated. Unknown destinations are retained separately from located spans. If an affected unknown destination needs a rewrite, the move returns 409 before file changes. An unused definition or an unknown destination that needs no rewrite does not block the move.

The [reference lifecycle properties](../../tests/reference_lifecycle_properties.rs) now contain 24 mixed-reference refusal schedules, fourteen successful shared-definition controls, and four protected-HTML refusal schedules. They cover link and image uses, inline/reference/Wiki neighbors, order, Unicode source text, and line endings. Successful controls retain exact source bytes outside the one changed definition or inline destination. Rejection controls retain the complete data tree. This is finite regression evidence for the recorded counterexample and its repair. It does not prove every Markdown grammar form or filesystem schedule.

The original mixed-reference property failed against the unchanged prior source. An independent code review then found a protected-HTML regression in the first repair draft. Its new control also failed before correction. Both failure records remain in workspace `tmp/mixed-reference-repair-20261210/`. The final three related Rust targets passed. One intermediate control used the document-download helper for a PNG and failed with 404; it now checks fixed attachment bytes directly. No new solver or performance result is claimed.

The actual release program also refused the exact earlier mixed-reference fixture through stdio MCP. Its vault paths and file hashes stayed unchanged, and the old note remained at its original path. The complete Linux `npm test` passed for this repair, including the standard build, all Rust targets, and 191 TypeScript cases without skips. The existing render benchmark stayed ignored. Source and embedded assets stayed unchanged during the command. The standard build changed the executable. This does not add native Windows or performance evidence.

Rust formatting and all-target Clippy with warnings denied passed. The complete browser command passed all 144 cases with one worker and no retry. Source, assets, and the executable stayed unchanged during these three commands. Later edits updated only the validation text and snapshot wording in this guide and the performance guide. Records remain in workspace `tmp/mixed-reference-repair-20261210/`.

## Current-root path control

The retained [cache property](../../rust/vault_cache_tests.rs) changes the configured root after a document target and stamp have been read. It renames the backing directory and creates a different directory at the old canonical spelling. It then places a link to a hidden sentinel under the current root. The loader must reject that parent link, keep the parsed cache empty, and retain all three fixed file bodies.

Three fixed folder names cover ASCII, Chinese with a space, and emoji. Unix checks that directory identity stays equal while its canonical spelling changes. Its intermediate symlink stores relative `.private`; a direct confined read must reach the sentinel. Windows uses native junctions and an ordinary file-read control. The test does not assert Unix identity or raw capability behavior on Windows.

The corrected property already passed the unchanged prior runtime. It is a finite contract control. It is not a reproduced bug fix, a failing-before regression, or a formal proof. Equal directory identity is insufficient evidence that a saved canonical spelling still names that directory. Existing fresh path validation stays in the final source. No solver model changed.

The tested fresh-root runtime candidate was rejected under its fixed performance rule and was removed. This unit retains no speed gain. Native candidate tests passed before restoration; no native test was rerun afterward. The ACL probe remains failed because exact SDDL restoration was not confirmed. Parent Traverse did not execute. Its owned server and fixture were removed without another permission probe. The first fixture failure from an absolute Unix symlink and the initial zero-test filter remain recorded in workspace `tmp/scan-root-validation-20261210/`.

The final restored source passed complete Linux `npm test`, formatting, and all-target Clippy with warnings denied. All 191 TypeScript cases passed without skips. The complete browser command passed all 144 cases with three workers, no retry, and unchanged time limits. Source and embedded assets stayed fixed during each command. The normal npm build changed the executable; the browser command kept it fixed. These checks include the retained path property on Linux. They add no final native test or whole-program proof.

## Native configuration, rendering, and desktop controls

The duplicate TypeScript config loader, renderer, and math wrapper are removed. Of 110 mapped old assertions, 48 remain, 61 move to the real implementation, and one wrapper-equality assertion retires with both APIs. The retained config schema, resolver, backlink, and Wiki extractor bodies stay byte-identical. Seven real stdio cases check config selection, relative paths, data overrides, and omitted defaults. Their working directory differs from every expected data root.

The renderer now preserves decimal prose as a paragraph, renders single-line bracket display math, and highlights shared TypeScript tokens with the existing JavaScript grammar. Source and copied fence bytes remain exact. Escaped bracket openings remain literal. The math path retains protected-source checks. Its bracket pattern has two exclusive capture branches. A match reaches mask creation before replacement. These statements come from source review, not a mechanical proof. Reading and preview browser checks include three untrusted math commands, actual CSS rules, CSP, nonces, active markup, and external requests.

Image relocation checks the actual asset route. A regular file at a candidate path or an ancestor can hide the intended fallback image. Such a conflict now returns 409 before backup or writes. A directory at the final candidate still permits fallback. The regular-file set is populated after each mapping entry is inserted, so those files have mapping keys. This is a reviewed source argument. The new refusal cases compare source and asset bytes, or the blocking ancestor bytes, and require no destination folder. They do not compare the complete tree or cover all filesystem types.

The desktop entry point parses arguments once. Only successfully parsed configure or quit actions select silent errors. A config value with the same text does not select an action. Parse errors retain ordinary error UI. The native property checks 24 fixed Windows schedules with actual owned-child windows, exit code one, complete fixture path/hash snapshots, and fixture removal. Ten cases fail before the repair and all pass afterward. Three valid synthetic decision changes are detected. These are finite checks of desktop errors, not all Windows behavior.

No new solver result or whole-program proof is claimed. Earlier Go fuzz-domain limits and the failed ACL restoration record remain. Source reviews and failed development attempts remain in workspace `tmp/native-test-retirement-20261210/` and its linked unit records.

The complete Linux `npm test` passed after the runtime repairs, including the build, all Rust targets, and 182 TypeScript cases without TypeScript skips. The existing render benchmark stayed ignored. Source and assets stayed fixed; the standard build changed the executable. A later Clippy warning required only moving one test regex before its loop. The affected property, formatting, and all-target Clippy with warnings denied then passed on the new test hash. The complete browser command passed all 144 cases with three workers, no retry, and unchanged limits. Source, assets, and the executable stayed fixed during those later commands. The full npm result predates that test-only move. Final report edits change documents only.

## Vault lifecycle migration and file-kind controls

The duplicate TypeScript Vault lifecycle writer is removed. The map accounts for 74 old assertions: 69 move to the real Rust implementation and five independent metadata assertions stay unchanged. Two mixed external-removal cases create fixtures through actual HTTP/MCP calls and keep all 22 original assertions in order. Read, metadata, catalog, scan, and trash-list oracles remain.

The new nine-scenario [Vault lifecycle target](../../tests/reference_vault_lifecycle_properties.rs) found a real failure. A recycled managed Vault can have a legacy ID that differs from its directory name. Creating that directory again previously succeeded and blocked restoration. Creation now checks valid managed trash records for the proposed directory before any write. Three directory/ID pairs check 409, the complete data tree, and every file byte. The old Vault must restore with its original text. Purge permits reuse. An external-registration control keeps source bytes and allows later managed-directory reuse. These finite sequential schedules do not check timestamps or arbitrary concurrency.

The [reference-link property](../../tests/history_next_properties.rs) combines three reference forms, two extensions, two names, two line endings, and two definition positions. Its 48 fixtures make 192 real App-router GETs. Fixed URI, complete query, fragment, and body expectations distinguish local Markdown references from root Wiki links. The actual href is followed. Four fixed files retain their bytes. The original renderer before historical fix `816e59a` fails all 48 local-target checks; the original fixed renderer passes them. Those executions use current dependencies. They do not recreate the historical application or dependency installation. Current Rust already passes; this is added regression coverage, not a current runtime repair.

The Linux-only [file-kind property](../../tests/cache_file_kind_properties.rs) replaces a cached regular file with a FIFO. Twelve name, cache-fill, and read-entry cases require 404 before opening a FIFO reader. A nonblocking writer detects and releases a blocking-open attempt. Each case has a child-process time bound and kill/wait cleanup. The original runtime passes. The first all-platform delayed-stamp draft fails the intended control without timing out. The revised candidate retains the Unix pre-open type guard and passes. The later performance screen rejects that candidate; it was never applied to the main source.

No new solver result or whole-program proof is claimed. Managed state validation builds the root under the current data directory. The new guard runs before writes. Existing current-path and Unix file-type checks remain before unsafe opens. These are reviewed source arguments with finite controls. Earlier Go fuzz-domain limits and the failed exact SDDL restoration remain. Parent Traverse did not execute. Evidence remains in workspace `tmp/navigation-scan-next-20261210/` and its linked lifecycle and historical-source records.

The complete Linux `npm test` passed the build, all Rust targets, and 174 TypeScript cases without TypeScript skips. The existing render benchmark stayed ignored. Formatting and all-target Clippy with warnings denied passed. The complete browser command passed all 144 cases with three workers, no retry, and unchanged limits. Source and embedded assets stayed fixed during each command. The standard npm build changed the executable; the later checks kept it fixed. Final edits change documents only.

## Reading-title regression coverage

The [reading-title property](../../tests/history_following_properties.rs) adds 48 real App-router GET fixtures. Three fixed titles cross ATX or Setext H1, a leading H1 or a preceding paragraph, LF or CRLF, and BOM or no BOM before frontmatter. The titles use ASCII, Chinese, and inline code with punctuation. Expected IDs, fragments, heading HTML, and labels come from fixed tables.

The article and its outline must omit only the leading H1. The escaped frontmatter page title receives that H1's original anchor. An H1 after a paragraph must stay in the article and outline. The repeated H2 keeps its suffix. The later H1, body paragraphs, source note bytes, and binary sentinel bytes remain. The test calls the production App router and renderer without mocks. It covers these finite inputs, not arbitrary Markdown, browser scrolling, all layouts, or concurrent edits.

This property follows historical fix `d7de640`, whose parent duplicated the leading H1 and did not transfer its anchor. The original parent source fails the two declared title/article checks in all 24 leading-H1 cases. Its 24 paragraph-first controls pass. The original fixed source passes all 48 cases. These runs use current installed dependencies. An authorized external adapter replaces the unavailable historical math module with a no-op; no selected input contains math or a code fence. The unchanged historical math file is retained but not loaded. These executions do not recreate the historical application or dependency environment. Current Rust already meets the tested contract. The new property adds regression coverage and makes no runtime repair.

## Language writer retirement and failure schedules

The duplicate TypeScript `createLanguageVersion` method is removed from `tests/reference/src/vault.ts`. The seven retained scenarios in `tests/reference/note-languages.test.ts` create language versions through the real Rust MCP server. TypeScript metadata, family, read, and download code remains an independent oracle. External fixture changes are refreshed before native operations. Native setup completes before the TypeScript read fault hooks run.

The migration map accounts for 70 old assertions. Sixty-four remain in the seven mixed tests. Two of these expectations adopt explicit Rust behavior: English indentation is `2em`, and an invalid language family returns the native invalid-family error. These are declared expectation changes. The independent ambiguity warning and the exact one-warning HTTP check remain. The other six assertions move to the Rust recovery test below. This removes one duplicate writer; the three-file migration slice has a net increase of one line. It makes no speed or half-codebase claim.

The two fixed source-link failure fixtures in [recovery_tests.rs](../../rust/recovery_tests.rs) retain the original titles `Rollback` and `Concurrent`, filenames `rollback` and `concurrent`, source body `# Original`, translation body `# Translation`, and external target body `# External writing`. At `before-file-replace`, the test finds one source temporary file, checks its body, and removes it. Real source capture then succeeds. The real hard-link operation fails, and production recovery restores the source. Each fixture requires one hook call, error status 404, exact original source bytes, and one source-named backup with those bytes.

For `Rollback`, the translation is absent, `partial` is false, and conflicts are empty. For `Concurrent`, the external translation bytes remain, recovery is partial, and one conflict has the exact target URI `coral://vault/default/concurrent.en.md`. The TypeScript error class and injected message are not Rust error contracts. The distinct source backup names prevent the language operation's separate `original.md` backup from satisfying the capture check.

The older rollback property remains. Its 15 schedules combine five raw samples with three states: an owned translation, an external replacement, or an occupied recovery path. Its hook returns an error before source replacement. It checks retained source, translation, recovery bytes, error detail, and conflict URI. It supplements the two real link-failure fixtures. It does not establish their failure boundary by itself. Neither test covers every filesystem race or power-loss schedule.

## Backlink family membership counterexample

The backlink-index candidate was rejected by its performance screen. The original per-page backlink loop is retained. The [backlink properties](../../tests/backlink_cache_properties.rs) remain. They check source order across targets, source-family deduplication, self exclusion, cache refresh, completed writes, write errors, and old-scope isolation through real document pages.

A query family need not equal the family in a retained scan. A direct scope can keep a two-language scan. An external edit can remove the Chinese file's language metadata and change its size. A later Chinese family read then contains only that file, while the scope can still return the old two-member scan. A source that links only to the English file must stay absent from the now independent Chinese result. Four generated schedules vary LF or CRLF and the first queried language. Repeated queries retain this distinction. This refutes the family-equality assumption. It does not show a failure in the retained original loop.

The rejected index used exact resolved target URIs. A key based only on the old target primary would merge distinct targets in this counterexample. Its manual order argument fixes the ordered scan and group map. The first matching source index for each source family and exact target is stored. Query indices are gathered for the actual family-member URIs, sorted, and deduplicated by source primary. Under deterministic target extraction and resolution with the same source context, this chooses the original loop's first matching source and output order. Both paths exclude the actual query primary. This is a conditional source argument, not a machine-checked proof of Rust execution or all schedules.

No new solver result or whole-program proof is claimed. These finite properties do not cover every historical bug, file-system race, browser layout, or external permission change. Earlier Go fuzz-domain limits and failed ACL evidence remain. The cache has no time expiry or new refresh control. Browser reload, MCP refresh, and completed Coral writes replace the read cache.

## Final restored-runtime validation

After runtime restoration, the complete Linux `npm test` passed the build and all Rust targets. There were 227 Rust passes and one existing ignored rendering benchmark. All 172 TypeScript cases passed without skips. Formatting and all-target Clippy with warnings denied passed. Each command retained 273 source and embedded-asset inputs, unchanged during the command.

The first restored-runtime browser command passed 143 cases and failed the first confirmation-dialog assertion. Its trace records a required static JavaScript chunk failing with `net::ERR_NETWORK_CHANGED`. The test intercepted the resulting native POST and supplied its own response. This does not prove a Rust deletion without approval. The failed import supports an initialization explanation, but the trigger for the browser network error remains unknown. The original failed result, trace, and independent review remain. One unchanged complete followup passed all 144 cases with three workers, no retry, and unchanged limits. Source and embedded assets stayed fixed during each command. This is a separate pass, not a reclassification of the earlier failure.

Each native Windows arm passed a fresh GNU release build, formatting, all-target Clippy, the complete library, and eight selected integration targets. Each executed seventy tests without ignored or filtered cases. The restored runtime matches arm A. These checks do not qualify the full Windows application, installer, or ACL behavior. No new solver or ACL probe ran. Final repository edits change these two design guides and the local collaboration record only. No real note, running service, installed program, commit, push, PR, or deployment changed. Records remain in workspace `tmp/navigation-index-20261210/`.

## Directory marker and external-addition properties

The real-browser marker property in `tests/client-state.test.ts` checks 28 states across empty, one-row, 25-row, and 200-row directories. Only changed marker visibility may cause a hidden-attribute mutation. First and last selections, repeated refreshes, and a stale URI retain the required selected row, visible marker, resume title and URI, and next-reading URI. The previous source fails the mutation bound. The changed source passes. A separate full-client Windows check retains complete body, accessibility, and viewport screenshot equality. These are finite behavior and work checks, not a formal proof or a navigation speed ratio.

The Rust external-addition property in `rust/relocation_http_tests.rs` replaces the last TypeScript relocation filesystem mock. It uses the existing after-move hook and checks 24 combinations of three hidden or visible names, four byte sequences, and two link-maintenance options. Each case must return partial recovery, keep the exact external and original note bytes at the new location, leave the old directory absent, and report the moved URI in conflicts and affected URIs. The old `.external` / `Concurrent addition` example remains. The separate link-save fault test remains. The migration map records fixture and fault-location differences. Other TypeScript writer consumers remain. Evidence is in workspace `tmp/directory-marker-20261211/`.

## Partial language-move recovery

Relocation starts its expected inventory at the original paths. It updates that inventory only after each transfer returns success. If a later transfer fails, the current inventory can still match the completed moves. This lets rollback restore those members. An external edit found by that check prevents automatic move rollback. The edited bytes stay at that path.

The native property checks eight finite schedules. They cover move and rename, failure before the first or second transfer, and two external byte samples. The original bilingual paths, CRLF text, custom fields, and image bytes remain. The property also checks recovery flags, actual affected and conflict URIs, and complete family membership after clean rollback. It replaces two TypeScript fault tests. The migration map accounts for their thirteen assertion calls and fifteen expanded checks. The old Rust runtime failed the first clean second-transfer case before the repair. The final test adds the full former fixture and first-transfer cases; those additions did not run against the old runtime.

A scoped Z3 array model checks the inventory update step, unchanged paths, no-op behavior, and an inverse move with an empty target. It finds a counterexample to the old all-destinations guard. The model assumes distinct member paths, unchanged original items, and a transfer with no partial effect for its failed-step check. Exact source binding and directory subtree correspondence are manually reviewed. These results do not prove Rust, filesystem calls, partial transfer cleanup, or changes after the inventory check. Records remain in workspace `tmp/relocation-progress-20261211/`.

## Native relocation boundaries

A single document move or rename without link updates checks its source and destination. It does not read unrelated directories. Ordinary operations can continue when an unrelated directory cannot be read or contains a non-UTF-8 name. Those unrelated files must keep their paths and bytes. Moves of multiple language files, directory operations and link updates still require the full inventory. Full inventory checks still reject names that the operation record cannot represent.

Document relocation saves the validated file versions before it builds the inventory. The inventory must match each saved version. An external edit between version validation and inventory creation must return a conflict and keep the external bytes at the original path. The destination parent must be a directory. A file in that position must cause an input error before any write.

The reference move and rename tests now use the real Rust MCP service. The TypeScript registry remains an independent read and byte oracle. The duplicate relocation writer and link rewriter are removed. Native properties cover unreadable directories, grouped refusal, exact operation reports and late edits. The in-place transfer property uses a real hard link. Rust retains the changed source, destination and captures and reports partial recovery. The retired TypeScript test expected the destination to be removed. These recovery contracts are not equivalent.

The current inventory model has eight UNSAT checks and three SAT examples. It checks one successful step, inverse conditions, frozen version equality and preservation of unrelated paths by local rollback. SAT examples show the old partial-progress guard, an unbound late version and an unrelated external edit that a local guard allows. Selected source fragments and hashes bind the models to manual source review. The version model assumes equality values and does not prove digest collision freedom. The failure-step model assumes no filesystem effect. These results do not prove Rust, arbitrary editor schedules, inode identity, cleanup or crash durability. Records remain in workspace `tmp/relocation-writer-20261211/`.

## Document page selection

The reading page accepts a URI. Accepted URI spellings can differ from a document's canonical URI. For example, `%70lain.md` and `plain.md` select the same file. The page parses and encodes the URI before selecting its member from the current family. A successful family lookup checks that the selected URI and version exist. The selected member is borrowed while that family remains unchanged. The preliminary document lookup is removed. Current path, access, kind and size checks remain in the family read.

The [reading properties](../../tests/history_following_properties.rs) check twelve fixtures with plain and bilingual members, two line endings, and ASCII, Chinese and emoji filenames. Each fixture makes three real-router requests with known equivalent URI spellings. They must retain the selected member, primary URI, body, complete page and file bytes. The existing twelve stale-member fixtures still check current content and deletion versions after an update. These are finite contracts. The member-selection argument is manually reviewed. No new solver result, arbitrary-race equivalence or whole-program proof is claimed. Records remain in workspace `tmp/document-entry-20261211/`.

## Folder tree output and ownership

The [folder tree property](../../tests/folder_tree_properties.rs) checks
empty, wide, mixed and deep fixtures with forward and reverse creation
order. Each known directory is selected in turn. Links must follow the
known natural order, keep their path and label, escape the special name,
mark only the selected path, and open it and its parents when they have
children. Tag nesting must remain balanced. Source note bytes must remain
unchanged. The same
finite property passes on both the old and new renderer. It is not a new
historical bug reproduction.

For one successful directory scan that stays unchanged, each nonempty
directory has one strictly shorter parent. The child vectors keep scan
order. Borrowed keys and values retain the same bytes while the scan Arc remains alive. A leaf appends the
same link and tags as before. If each child appends the old child bytes, a
non-leaf appends the same prefix, children in order, and closing tags.
Induction on tree height gives the same output bytes. The root wrapper is
unchanged. Rust checks the path borrows. This is a manual argument, not a
mechanically checked source proof. It assumes successful allocation and a
recursion depth that fits the stack. It does not prove scan correctness,
filesystem races or all application invariants. No solver check is added.
Records remain in workspace `tmp/folder-tree-buffer-20261211/`.

## Link key ownership and identity

The [link key property](../../tests/links_properties.rs) checks three
filename samples, two alias orders and both Document orders. It covers
Unicode, duplicate aliases, aliases equal to path suffixes, non-string
aliases, basename ambiguity, exact paths and relative paths. Two distinct
Document objects with the same URI must keep an alias ambiguous. An exact
path must still select the first object. Fixture bytes must stay unchanged.
The corrected property passes on the old and new constructors. The first
fixture incorrectly assumed that H1 supplied the title. It was corrected
to use explicit YAML titles. That failure is not a runtime bug.

The uncached constructor borrows key strings from the immutable Document
slice. The cached constructor owns its keys. Both use the same index builder.
String and str use the same byte equality and hashing. The full stripped
path and each suffix after a slash have the same bytes as the old split
and join results. Slash is one ASCII byte, so each new suffix starts at a
UTF-8 boundary. Metadata aliases retain their string values. The paths map
still keeps the first exact match. Resolver branches are unchanged.

Fix one arbitrary key. All its occurrences for one Document are processed
before the next Document. The builder stores positions from `enumerate`.
The last stored position equals the current one exactly when the current
Document has already supplied that key. These unique increasing positions
represent the same objects as the old pointer-identity check. Both checks
append on the same occurrence. At the next Document, all stored positions
are earlier. Induction gives the same ordered matches for each key. Map
iteration order does not affect resolution.

Four UNSAT queries check initialization, append decisions, occurrence
transitions and the next-document step. One SAT query shows that reused
identities break the rule. Document slice positions are distinct live
objects with nonzero size. Pointer equality identifies those positions;
`enumerate` orders them. The model's -1 empty value represents Rust's `None`.
URI equality cannot replace object identity. The duplicate-URI runtime case
checks this boundary. The original link-key run returned 32 UNSAT and 13 SAT
results. All forty earlier query files and outcomes stayed unchanged in that
run.

The source digest guard covers the common index builder, its stored
positions, and both Link storage paths. The four UNSAT formulas and the SAT
boundary formula are unchanged. The correspondence to slice positions is a
manual argument. Rust checks the key borrows and bounds each indexed access.
The solver does not translate Rust or prove HashMap behavior, pointer
semantics, UTF-8 slicing, resolver
correctness, allocation, filesystem schedules or the complete application.
The owned index is held in the read cache with its Scan Arc. Reuse requires
the same Scan Arc, and explicit refresh replaces the read cache. An old
scope keeps its own cache. The source review checks these facts. The original
link-key queries do not prove scan-identity matching or cached index validity.
Original records remain in workspace `tmp/links-borrow-20261211/`.

The separate finite cache model fixes one vault cache entry and one arbitrary
key. Each scan has zero through four documents. Independent path and name
predicates describe whether each document supplies the key. A name predicate
combines repeated occurrences in one document. The link-key model above
checks that this combination matches the last-position rule. The cache model
builds the first path position and a compact vector of name positions.

Three UNSAT queries check every stored position, the selected owner, and
equality with a fresh requested index. An arbitrary valid vector slot covers
every stored name position. A Scan identity determines one immutable length
and set of membership predicates. A hit requires equal identities. A miss
uses a new index for the requested identity. These formulas cover both cache
branches within the stated finite range.

One SAT query uses old scan `[A,B]` and new scan `[B,A]` for the same vault.
Both lengths are two. The old path and name positions for A are zero. The
new positions are one. Without the identity guard, both lookups return B.
This is a synthetic model fault. It is not a fault observed in the current
runtime, whose guard rejects that reuse.

Text guards now bind `CachedLinks` and `Registry::links` to this model.
The existing digest binds the builder and both Link storage paths. The
integrated run on 2026-12-19 returned all 50 expected UNSAT results and 17
expected SAT results, plus fourteen SAT session premise checks. Records
remain in workspace `tmp/link-index-proof-20261219/`. These models do not
prove arbitrary scan lengths, Arc pointer semantics, Rust, HashMap behavior,
cache-fill schedules, resolver correctness, allocation, or filesystem
freshness. Source correspondence remains a manual argument.

## Static byte lifetime and response contracts

The [native asset property](../../tests/static_asset_properties.rs) now
visits all 96 embedded resources and the generated syntax CSS. Every GET
must return its exact fixture bytes. The eight conditional cases retain
GET/HEAD status and body rules, cache policy, MIME, nosniff and both frame
policies. The old and new body constructors pass. The first extended run
hit the old test collector's 1 MiB bound on an existing large script. Its
test-only limit is now 8 MiB; the largest current asset is 5257377 bytes.
The existing request time limit and byte assertions stay unchanged.

Each static byte source has process lifetime: include_dir bytes in the
executable or the LazyLock String returned by syntax_css. Rust checks the
static lifetime required by the Body conversion. The locked library path
uses Full and Bytes::from_static, which retain pointer and length. No
mutable owner or persistent response cache is added. This is a manual
source argument supported by Rust's type check and finite runtime checks.
It is not a full Rust source proof or a proof of dependencies, transport,
browser caching or all application invariants. No new solver query ran.

The in-process router also exposes an existing HEAD length counterexample.
client.js GET has 24437 body bytes and Content-Length 24437. HEAD returns
an empty body and Content-Length 0. RFC 9110 section 8.6 requires a supplied
HEAD length to equal the corresponding GET body length. The other five
sampled nonempty assets show the same mismatch. Both static body construction variants
have this defect. A separate isolated native TCP check confirms the mismatch
for client.js and coral.css on the pinned release. Exact GET bytes and
fixture state match; the server exits cleanly after SIGTERM. This is a
correctness check, not a TCP performance measurement. The HEAD response
length section below records the subsequent repair. Records remain in workspace
`tmp/static-body-borrow-20261211/head-length-observation.md`.

## HEAD response length

The handler now lets the locked Axum router calculate response length before
it removes a HEAD payload. Coral's earlier duplicate removal made nonempty
responses advertise zero. A static 304 already has an empty body, so Coral
now supplies the selected resource length in that response. ETag matching,
resource bytes, MIME, cache and frame policies stay in place.

The [asset property](../../tests/static_asset_properties.rs) checks every
embedded resource and generated syntax CSS. GET lengths must match exact
fixture bytes. GET and HEAD lengths must match in all eight conditional
cases, including 304. Another finite property crosses two text bodies and
two line endings with eleven HTML, JSON, download, image and 400/404/405
paths. Every HEAD has an empty payload and the complete GET headers.

Both properties fail on the old handler. Removing only the duplicate strip
makes the general property pass but leaves the 304 length assertion failing.
Adding the selected length makes both pass. The exact inputs, failures and
intermediate source remain. This is a reproduced protocol counterexample,
not a historical user incident or complete coverage of all former bugs.

A separate native TCP check reads raw responses until connection close.
It cannot conceal a HEAD payload through client-specific HEAD handling.
The old release has thirteen unconditional and four conditional HEAD length
violations. The new release passes all 34 response checks, including weak
ETags and stale conditions. Supplied lengths must match selected content;
304 may omit the field. Asset, download and image GET bytes match known
fixtures. Both servers retain all fixture paths and bytes and exit after
SIGTERM with code zero, without a forced kill. This checks HTTP correctness,
not navigation speed or Windows behavior.

The saved Axum RouteFuture source supports a manual argument: it preserves
an explicit length, otherwise takes the exact body size, and then removes
HEAD payloads. Normal Coral responses retain their body until this step;
304 responses carry the selected static length explicitly. Rust checks the
body types. This is not a full source or dependency proof. No new solver
query ran. Records remain in workspace `tmp/head-length-20261211/`.

## Native update contract migration

The duplicate TypeScript update and backup methods are removed. Eleven
former calls now use real MCP, and one uses the HTTP edit route. Three
external-editor fixtures write fixed bytes without replacing the live
server's read cache. Five other call sites move to native Rust properties.
Independent reads and disk-byte checks remain.

The backup property checks three names and two write windows: after the
final version check but before backup rename, and after that rename.
Each window must run once, return 409 and retain the external bytes.
The property also checks a successful update, at least three backup
batches, one scanned document, and a late write through an open descriptor.
That late write must reach a retained backup while the current document
keeps its new body.

An additional Unix property first confirms a real permission-denied read.
Ordinary and grouped document updates must still work. The grouped result
must report the incomplete language inventory and retain its note ID.
The primary language file must keep its exact bytes.

The two extra scheduling hooks compile only for tests. These finite cases
replace the corresponding Node filesystem mocks. They do not prove every
race, crash schedule or Windows permission rule. The migration map and
test records remain in workspace `tmp/native-update-writer-20261212/`.

## HTTP MCP errors and read-cache replacement

Two generated HTTP properties warm document, directory and search results
through Web and MCP reads. They then change note bytes and add a file
outside Coral. A stale delete must fail. Reads after that error must show
the new content without an explicit refresh. Four cases combine two text
pairs and both Web/MCP fill orders.

The second property blocks the managed state directory with a plain file.
The first case reproduced an old document title after the write-lock error.
The rejected request preserved the note, added file and complete data tree.
The fix replaces the cache before returning a file-lock error. Successful
lock acquisition keeps the file locked through the existing cache reset.
Both four-case properties pass after the fix. These are finite schedules.
The two solver queries model normal returns after gate acquisition.
Their source correspondence is manually reviewed. They do not prove
filesystem failures, panic behavior or all concurrent executions.
The integrated run returned the expected 33 UNSAT and 14 SAT results.
The first attempt stopped at a stale `ReadCache` source guard. Review
confirmed that the existing rendering map shares the same cache allocation.
The guard now includes that map. The model does not prove rendering validity.
Records remain in workspace `tmp/http-mcp-error-cache-20261212/`.

## Mouse selection paint

The [browser properties](../../tests/browser.spec.ts) extend the fixed
regression for `6837b59` to 24 cases. Three fixed text spans cross two
themes, two viewport widths and both mouse-drag directions. Expected text,
UTF-16 bounds and replacement text come from literal examples. Real mouse
input must produce the expected selection and a visible selection box.
The screenshot RGB difference at one background point must exceed 30.
Copy, replacement and undo must retain the fixed text results.

An isolated check serves the exact parent and fixed stylesheets to the
current application. All twelve light-theme cases fail with the parent
stylesheet at the pixel assertion, with difference zero. Their logical
selection and visible-box checks pass first. All twelve cases pass with
the fixed stylesheet. Each arm runs the first Chinese case once and the
other eleven cases once, without retries. The historical editor source is
identical in both commits, but these runs use the current editor bundle
and dependencies. They do not run the full historical application.

The dark-theme cases run only against the current application. These
finite tests check one painted point per selection. They do not prove
all pixels, Unicode, multiline input, fonts, device scale factors or
browser schedules. No new solver or whole-program proof is claimed.
Records remain in workspace `tmp/selection-paint-property-20261212/`.

## Nested trash rollback and native contract migration

A failed grouped deletion must keep the original files or a readable
recovery record. A complete rollback must not leave an invalid empty batch.
The former root-level fixture did not check nested parent directories.
The fixed Chinese CRLF fixture exposed a counterexample: the second transfer
failed, the first member returned to its original path, and an empty `docs`
directory blocked batch removal after the metadata file was deleted.
The next trash listing reported one skipped record. This first case failed
before the repair. Later cases were not reached in that failing run.

Cleanup now starts at each known member's parent and uses the existing
empty-directory removal helper. Each parent step stays within the batch.
The operating system refuses removal of a nonempty directory. This keeps
unrelated files and bounds the cleanup. This is a source argument about
cleanup calls. It does not prove arbitrary concurrent changes or crashes.

The native property crosses three fixed text suffixes with five schedules.
They cover clean delete and restore failures, recreation of the first live
path before transfer two, an edit of the first moved file before transfer
two, and an edit after all transfers. All fifteen cases pass after the repair.
Expected Chinese filenames, CRLF, custom fields, image text and image bytes
come from fixed inputs. Clean rollback requires `partial=false`. Partial
recovery requires a matching operation ID, a readable record with the exact
member set, and exact retained bytes. An occupied restore target must keep
both the replacement and original bytes. Retrying the other restore cases
must keep the saved or externally edited bytes.

The ordinary migration uses the real Rust MCP and HTTP interfaces. Directory,
trash and family action tokens come from Rust. Tests keep stale tokens before
external edits. The TypeScript registry keeps
independent file, document, directory and trash reads. Four old filesystem
fault tests have corresponding native assertions. No new solver query is
added. Records remain in workspace `tmp/native-trash-writer-20261212/`.

## Heading jumps after header size changes

The [browser properties](../../tests/browser.spec.ts) cover combinations of
two literal page titles, two width schedules and H2/H3 targets. Each case
opens a note through the native Rust server and changes viewport width
without a reload. The heading top must stay at or below the actual header
bottom, with a gap of less than 35 pixels. Its full height must fit in the
viewport without reaching the maximum scroll position. The article node
and HTML, document URI, browser time origin and note source bytes must stay
fixed at each successful checkpoint. The geometry check reads rectangles.
It does not read or set the product's offset variable.

All eight cases pass. Four long-title cases require a real header height
change. Four short-title cases are controls. A separate browser check runs
the exact same test bodies with symmetric overrides of only `client.js`.
One arm serves the original bytes. The other removes only the resize
subscription and keeps the initial measurement. The original passes all
24 checkpoints. All four long-title cases in the modified arm pass the
complete initial checkpoint. They fail the next geometry assertion after
the header height changes by 33.140625 pixels. The four short-title
controls pass. The failed gaps are about -16 or 50 pixels. The geometry
polls reach their existing 5000 ms assertion limit. Each failed checkpoint
stops before its article HTML and source-byte checks. No final fixture
source-byte check was recorded for those failures.

Exact historical code and CSS also reproduce four long-title counterexamples
in a shared browser fixture. The historical parent version already fails
its initial phase.
Four original Chinese-title cases do not meet that fixture's resize setup.
These historical fixtures are not complete historical applications. Current
Chinese H3 headings do not prove Chinese page-title wrapping. The finite
cases establish no universal layout, font or whole-program proof.
Records remain in workspace `tmp/heading-resize-property-20261212/`,
`tmp/heading-resize-initial-only-20261212/` and
`tmp/heading-resize-current-20261214/`.

## Drawer state ownership

The main client uses each drawer's own `inert` boolean as its closed state.
The root attributes also select the initial layout before the client loads.
Only the drawer apply function writes a drawer's own `inert` value in the
current product. Its completed calls set inert, root state and ARIA from
the same boolean. A click negates that boolean. A later open callback reads
the latest value. This argument also covers several clicks before the
callback runs.

The former `data-collapsed` value was a copy of the same boolean. Removing
it preserves these decisions after completed apply calls. The root CSS
already supplies the same closed styles for the three current drawer
names. This is a manual source argument with explicit ownership and name
conditions. It does not prove browser processing between statements or
whole-program equivalence. An external script that changes only `inert`
would break the former equality and can make the next click differ.
The removed attribute and its mutation records are observable DOM changes.

## Raw and escaped render values

The reviewed label and URI inputs stay raw until their HTML helper
escapes them. Escaped text must not re-enter a helper that escapes its own
input. For example, `escape("a&b")`
is `a&amp;b`; escaping that result gives `a&amp;amp;b`. The raw filename
therefore enters a note's accessible label before that complete label is
escaped. A folder's full accessible path and its visible filename also
have distinct purposes. They cannot share a value merely because they
are equal at root. These are counterexamples to broader substitutions.

The 2026-12-14 audit examines local reuse of pure string results. The
inputs stay immutable, and formatting borrows each reused String. Equal
results at the same output positions give a local argument for equal
HTML when both versions return normally. This does not establish equal
allocation timing, capacity, or failure behavior. The complete-response
screen checks 704 retained responses. For each route, the responses match
across A/B processes and samples. The candidate fails its
performance gates, so the baseline is restored. The runtime remains unchanged.

These arguments cover the stated transformations. They are not machine
checked proofs of compiled code or proofs of the complete application.
The source, counterexamples, rejected candidate, and response records
remain in `tmp/render-reuse-20261214/` in the development workspace.

## Owned browse and rendered-page contracts

The shared-result runtime candidate was rejected after its fixed Linux screen. All four runtime files were restored. No shared-result change remains in production code.

One retained property uses three filenames at two directory positions. It primes real App Web, MCP, and browse reads. It changes fields and clears collections in the public owned browse value. Later complete Web HTML, MCP output, and the serialized public browse view must stay equal to their prior values. The browse comparison does not include every internal document field. The source property is in `tests/navigation_cache_properties.rs`. The final disk assertion checks a marker. It is not a complete disk-byte proof.

The existing generated page property now also requires exactly one H1 and the Child outline link in its initial page. Its repeated complete-page equality checks require later cache hits to keep that output. The existing line-ending, title, indentation, refresh, write-failure, and stale-scope checks stay in place.

These finite properties test ownership isolation and page stability. They do not prove all implicit invariants or replace an independent metadata oracle. The rejected measurement and its full limits are in [performance](performance.md).

## Directory HTML cache boundaries

The directory HTML cache candidate was rejected. Its runtime, six new tests, and model changes were restored to baseline. Their source and results remain in workspace `tmp/directory-html-cache-20261214/`.

Review found a counterexample to rendering outside the map lock and then using `entry.or_insert`: two readers can both observe a miss and both render. Retaining one map value does not imply one render. The candidate used one OnceLock per full key. Under its standard contract and normal renderer completion, that slot permits one successful initialization. The candidate's finite eight-thread test passed in two epochs. It did not explore every schedule or panic.

The candidate tests also passed through real Web and MCP paths. They covered vault aliases, Unicode names, query notices, write and refresh epochs, retained scopes, direct calls, and a directory replaced by a file or link. For the tested cases, complete cached pages matched the candidate's uncached branch. That comparison was not an independent baseline oracle. The separate router series supplied finite baseline-to-candidate response equality.

The candidate solver ran 53 queries with 37 UNSAT results and 16 SAT results. All results matched their expected values. Six directory queries assumed one fixed epoch, exact full keys, independent entries, and deterministic rendering. Four were UNSAT validity or Boolean-gating checks. Two SAT examples showed a possible content mismatch after vault IDs are collapsed and a possible unchecked hit when access is denied. The availability flag meant initialized HTML, not an uninitialized slot. These queries did not prove Rust execution order, OnceLock, row rendering, path equality, memory bounds, or the complete program. The final repository keeps the earlier model set.

The separate diagnostic confirmed three first builds and no extra build for repeat or notice requests. Old-scope fills did not populate the new epoch. After the final old strong owner was dropped, its four Weak references could no longer upgrade. The Weak references were then dropped. This checks strong ownership, not allocator or OS memory release. Payload counts grow with visited directory keys; no fixed memory bound was proved.

## Immutable static resource tag slots

The tag table contains only file paths from the compiled include_dir
tree. Its construction visits each directory's files and then each child
directory. By induction on that finite tree, every embedded file returned
by get_file has a slot with its canonical file.path(). The request uses
that canonical path. It cannot add a key. The current build has 96 file
slots and one separate highlight.css slot. At most 97 tags can remain,
with 6402 ASCII tag bytes when all slots are filled. This count excludes
String, slot, table, and allocator overhead. It is not a measured memory
bound for the process.

The bytes selected for one file slot have a static lifetime and do not
change. The syntax CSS also has a process-lifetime LazyLock with fixed
inputs. Each successful slot initialization therefore derives the same
quoted SHA256 for that resource. Under the standard OnceLock contract,
concurrent readers share one successful initialization. Different slots
can initialize separately. A new process starts with its own compiled
bytes and empty slots. Vault refresh and note writes do not change these
resource bytes and do not need to discard these tags.

These are conditional source arguments. They assume normal allocation
and initializer completion, include_dir path behavior, the standard
synchronization contract, and the hash implementation. They do not prove
compiled Rust, panic schedules, OS memory release, or the complete app.
The fresh-process counter diagnostic observes one hash for eight first
requests to one resource and no hashes for later tested requests. The
all-assets property checks exact bytes and standard quoted SHA256 tags.
Neither finite result explores every concurrent schedule.

The same argument does not apply to mutable user assets. For example,
the byte strings `a` and `b` at one URL need different content tags after
a write. A
URL-only slot retained across that write would return the old tag for new
bytes. A map that inserts arbitrary complete request URLs can also grow
with distinct query strings. The current table avoids both assumptions:
its keys come only from the fixed embedded tree, and its values describe
only immutable compiled resources. User assets and downloads retain
their existing paths and behavior.

The evidence remains in workspace tmp/navigation-cost-profile-20261214/.
No new solver run or whole-program invariant proof is claimed.

## Closed menu subtree boundary

The rejected directory-menu prototype supplies finite behavior evidence.
It binds confirmation listeners before removing menu content. It restores
the original content during capture before the motion handler. This
keeps the form listeners on those nodes. A WeakMap does not establish
memory release: the document and an existing NodeList retain the menus.

Its final browser screen checks first mouse and keyboard opening, Tab,
direct delete cancellation from an unopened menu, exact cancelled file
bytes, zero POST requests, returned focus, and no approval field. It also
checks copy, move and rename links, repeated node reuse, accepted delete,
and the no-JS confirmation page. Both initial PNG and accessibility pairs
match. Complete DOM strings match after every menu has opened and closed,
without attribute normalization. Ordinary motion, initial open menus,
fast toggle schedules, and real BFCache remain outside this screen.

The performance gates reject the candidate, so its source and tests do
not enter the product. The records remain in workspace
tmp/directory-menu-subtree-20261214/. This is not a formal proof or a new
whole-program invariant claim. Existing no-Git properties still apply to
unchanged write paths. They do not observe the installed Windows popup.

## Borrowed sidebar boundary

The rejected sidebar candidate relies on a local projection argument.
Family::describe changes note_uri, language, note_version and
language_versions. The sidebar and reading neighbors use only URI,
title and relative path. Borrowing those source documents preserves that
projection when selection and order stay the same. The helper retains
Option presence separately: Some(empty) still creates the empty notes and
chapter drawers. Public layout retains caller order and secondary notes.
This is a conditional source argument, not a formal Rust proof.

A baseline test supplies a counterexample to a different assumption:
declaring an English version coral_primary=true does not make it the
navigation primary when a valid family also contains Chinese. group_notes
prefers Chinese. The corrected finite test keeps that declaration and
expects the Chinese URI. Both baseline and candidate pass. No product bug
or change to the family rule is inferred from the initial test error.

The fixed performance gates reject the candidate, so these new tests stay
in workspace tmp/note-sidebar-borrow-impl-20261214/. No new solver result
or whole-program proof is claimed. A current-source Linux stdio regression
uses a Git spy with a positive control. It observes no Git invocation in
the tested write sequences. This does not observe the installed Windows
program or prove that its visible popup has stopped.


## Delayed formula completion and reading ownership

A finite browser domain holds the real KaTeX module until a chosen input
checkpoint. Ten wheel, touch, pointer, and navigation-key cases run before
completion. The same ten run after completion. No input, an ordinary key,
and an element-root readiness event provide three controls. Independent
heading rectangles check the viewport. A fixed paragraph padding change
keeps the original heading margins. An earlier sibling-spacer fixture
failed its geometry assertion and remains in the records.

The original client passes all 23 cases. Three separate client mutations
remove the user guard, root guard, or readiness subscription. They cause
10, one, and 13 expected business-assertion failures. The other cases pass.
The same test bodies run with the same frozen Rust executable. Complete
upstream and delivered client bytes, readiness checkpoints, and normal
server and browser closure are retained for all 92 observations. Expected
failures stop before the final content and navigation assertions. Those
assertions therefore apply only to cases that reach them. A restoration
failure also stops an after-input case before that later input is sent.

The domain comes from the guard introduced in commit 217e2f3. It does not
run the complete historical application. Touch can also emit pointerdown.
The element-root event is synthetic and does not run the complete editor
preview. This coverage is finite. It does not prove all reading states.

## Trash reader retirement

The affected trash tests now use real Rust MCP actions and listings. Raw disk
IDs, fixed paths, note and attachment bytes, and saved record bytes define
separate expectations. Collisions, stale and unconfirmed requests, and
other-vault isolation keep their file checks. The duplicate TypeScript
trash reader and its private validation closure are removed. Other
reference readers remain. The four-file change removes 47 net source
lines. This is not a full equivalence proof or a half-codebase result.

## Link model retirement

The duplicate TypeScript link model and its unused decoding helper are
removed. Native Rust properties keep fixed path, alias, ambiguity,
relative-link and protected-code expectations. The path table also has
the exact collision between docs/a%20b.md and docs/a b.md. Both
docs/a%20b and docs/a%2520b must select docs/a%20b.md. It checks both
document orders, with and without a current document. A real wiki folder
and a root Origin.md coexist. wiki/Origin must select wiki/Origin.md.

The real MCP special-name rename tests keep fixed complete source strings,
target paths and file bytes. Existing native rendering tests separately
check fixed link URIs and HTTP image bytes. The refused move keeps its
error and unchanged-disk checks. The original independent heading check
remains. These finite cases allow removal of one duplicate model. They
do not prove all Markdown forms, crash schedules, or every invariant.

## Legacy live editor model retirement

The application uses the [editor session](editor-session.md). Its adapter
captures complete IR structure. The old incremental source projection,
normalization state, and CodeMirror snapshot-history modules are removed.
Their last consumers were adapter fixtures. The writing page no longer
used those APIs after the session integration.

The retained session properties cover the user contracts: one content
history, selection restoration, branches, display changes outside content
history, saved frames, exact source checkpoints, and deferred exports.
Adapter browser cases use structure captures and complete vendor snapshots.
They retain fixed source and selection expectations where applicable.
The removed patch, effect-order, reconfiguration, and mutable-snapshot
properties described the retired implementation.

The [export properties](../../tests/vditor-export.property.test.ts)
retain raw boundary examples and generated contribution edits. They check
that trimming occurs before U+200B removal. Protected edge spaces, CR,
NBSP, BOM, and UTF-16 code units have separate expectations. Direct export
still uses the checked compatibility grammar and complete Lute fallback.

The retired history extension had an unsupported input counterexample:
historical `A -> AB`, nonhistorical source-only `AB -> ABC`, then undo.
It threw a change-set length error; CodeMirror alone restored `AC`.
No ordinary host producer was established for that trace. The historical
records remain in workspace `tmp/history-source-boundary-a530a5b/`.
This is not a current-session failure or a proof of all browser schedules.

The [IR capture document](ir-document.md) describes the current snapshot,
selection, and export boundaries. The session model below does not prove
Vditor, Lute, DOM equality, or the retired CodeMirror extension.

## Structured editor session

The [session properties](../../tests/editor-session.property.test.ts)
check mixed live and source edits against an independent history stack.
They cover undo, redo, branches, selection updates, no-op captures,
saved frames, copied selection paths, and deferred export. Fixed cases
retain Unicode and exact CRLF or CR source checkpoints.

The live adapter captures immutable display and content values. Known
preview, expansion, table-of-contents, and resolved-image changes do not
change content identity. Other source markers and attributes remain in
that identity. The [adapter cases](../../tests/vditor-editor.spec.ts)
exercise these rules with real DOM and Lute, including normalized text
selection paths and large lists.

A separate browser probe checks 1,000 finite DOM and selection changes
against full vendor snapshots. Display and selection agree in that run.
An injected preview span inside link text supplies a boundary
counterexample: changing its text retains content identity but changes
Lute export. Fixed Markdown-import and HTML-paste probes do not produce
that shape. Content equality is not a general invariant for arbitrary DOM
injection. Records remain in workspace `tmp/structure-review-20261217/`.

The [session browser cases](../../tests/editor-session.spec.ts) exercise
the actual writing page. They check live input and document-property
history, frontmatter, exact saved bytes, and input after a submitted save.
The [composition cases](../../tests/editor-session-composition.spec.ts)
check the engine-load failure fallback through Chromium's composition
interface. The normal writing page has no source, split, or preview tabs.
These are finite checks. They do not establish native Windows IME
behavior, constant input cost, or a formal proof of the session.

An independent session probe checks 16,384 compatible history steps and
85,504 retained-frame reads. It also supplies API boundary counterexamples.
Attaching unmatched live content can retain old raw source. Passing changed
content as selection does not commit that change. External mutable frames
can change later reads or dirty checks. Reordered save acknowledgements
can restore an older baseline. The current host imports before attaching,
captures selection before content changes, keeps submitted frames, and
serializes saves. These producer rules are model preconditions, not
properties of arbitrary API calls. Records remain in workspace
`tmp/structured-production-20261217/session-invariant-audit.md`.

The [session transition model](../../verification/prove_session.py) checks
selected session rules through the same solver entry point. It requires
fourteen UNSAT proof results and a separate SAT result for each premise
set. Removing compatible attachment or snapshot-pure export gives two SAT
counterexamples. A source digest guard binds the model to the reviewed
session implementation after normalizing UTF-8 line endings. Source
correspondence remains a manual review.
The model assumes immutable owned frames, compatible representation
changes, snapshot-pure export, and ordered save acknowledgements. History
joining is an arbitrary Boolean. The model does not prove the TypeScript
implementation, Lute, DOM equality, IME, or input grouping. Earlier records
remain in workspace `tmp/structured-production-20261217/session-proof/`.

## Generated Vditor link removal

The application browser suite crosses four link labels with six selections.
Labels include plain text, strong and emphasis, code and strike, Chinese,
and emoji. Selections include three caret positions, both directions,
and the destination. Fixed visible text checks the selected label.
The plain label cases also check both toolbar branches through the actual
selection ancestry.

The real toolbar must remove only the link wrapper. A separate literal
gives the complete expected Markdown label, including its inline marks.
Each case checks undo, redo, draft reload, saved source, and UTF-8 download
bytes. This finite domain does not prove arbitrary labels or selections.

## Generated Vditor table editing

The application editor file includes 12 generated table cases.
Run them with `npm run test:browser -- tests/live-editor.spec.ts`.
They are not part of `npm test` or `npm run test:properties`.

The cases cross two or three columns with empty text, ASCII words,
Chinese, emoji, combining characters, and text beside inline formatting.
Headers and two body rows use known cell values. Header and body cells
vary their padding. Separator cells use plain hyphens without tab padding.
Frontmatter and text before and after the table have independent values.

Each case checks the original source before an edit. Real pointer and
keyboard input selects a known cell. The test checks the selected literal,
row, and column before replacement. It checks all cell contents and an
independent expected Markdown string after replacement. The Markdown
comparison allows table padding, separator width, and the existing
table-spacing normalization. It does not call Lute to produce its oracle.
The exact converted result is then used for undo and redo comparisons.
A second edit selects another row and column after undo and redo.

Three cases also add a row with Tab. They check undo, redo, local draft
reload, saving, UTF-8 download bytes, and reopening. These storage checks
compare the complete source that already met the independent edit oracle.
The cases check inline strong and code nodes as well as semantic cell text.
IR marker text is excluded from that text check. An empty cell can contain
no text or one ASCII space used by Vditor as a placeholder.
The empty selection must still be collapsed.

This finite domain does not replace every old table input domain.
It does not cover CRLF, uneven or nested tables, Wiki links, escaped pipes,
math, HTML, references, arbitrary selection schedules, or native IME.
The first fixture run exposed a counterexample to accepting all cell
padding in a separator row: tab-padded separators rendered as paragraph
text in the current Lute path. The final corpus excludes that separator
form. It does not fix or prove support for that input.
Records remain in workspace `tmp/vditor-retirement-20261215/`.

## Historical live Markdown source and presentation

This section records the former CodeMirror decoration editor. Its unused
module and direct tests are retired. Their records remain in Git history
and the workspace evidence directories. The server preview API still exists.
The former widget, cell-editing, and composition rules below do not
describe the Vditor DOM.

`EditorState.doc` is the only Markdown source for saves, drafts, counts,
and version checks. The live, source, split, and preview modes share that
document and its history. Mode and decoration changes do not change its
text. HTML is not converted back to Markdown. A task checkbox changes the
original `[ ]` or `[x]` marker through a text transaction with its own undo
boundary.

The Rust preview response takes block HTML from the same whole-document
render as its complete HTML. References, heading IDs, and captions keep
that document context. Block and cell ranges use UTF-16 positions in the
original submitted Markdown, including any BOM and frontmatter. Preparation
steps map their ranges back to that source. A math block range can include
the original closing marker line and its newline. The map does not add or
change source text.

Server-rendered table cells require exact boundaries through every preparation step.
If one replacement crosses cell boundaries, or the parser infers a missing
cell, the response omits all cell ranges for that table. Clicking the table
then opens its whole source block. An explicit empty cell can retain an
exact zero-length insertion point. Cell ranges omit outer ASCII spaces and
tabs, but retain nonbreaking spaces and code. These rules avoid guessing
an edit range from rendered text.

A successful asynchronous preview can replace widgets only while its
source and language snapshots still match the editor. A text change
removes touched widgets but retains their mapped source ranges until the
next response. These ranges suppress internal client decorations without
showing the old HTML. Untouched blocks retain their mapped widgets.
Cursor movement does not request another preview. Equal widget content
and an unchanged reveal selection retain their existing DOM and decorations.
Client syntax decorations stay outside server block ranges, including a
block opened for editing. Its complete Markdown markers stay visible when
the client and server parse CJK emphasis differently.

Composition start freezes the current decorations. Text transactions map
them until CodeMirror finishes composition. A later composition cancels
the pending end timer. The document still accepts text transactions.
Widget destruction cancels pending math work and removes HTML frame
observers. Leaving split or preview mode also clears the separate preview
DOM, so its hidden frames do not remain active.

The [native preview tests](../../tests/live_preview.rs) check Unicode,
LF and CRLF, final newlines, preparation maps, whole-document rendering
context, exact empty cells, and whole-table fallback. Their API fixtures
also check unchanged file bytes. The
`inferred_missing_table_cells_keep_the_whole_table_edit_path` and
`table_cells_that_split_one_preparation_edit_keep_a_whole_block_edit_path`
cases check the two fallback rules. The retired live Markdown tests
checked keyboard edits, one-step task undo, stable widget DOM, cell
replacement, exact CJK source after a block click, ordinary inline
rendering outside the block, source edits before a new response, mode
changes, and synthetic composition in
`live Markdown keeps one editable source, stable widgets and undo`. The existing
[editor properties](../../tests/editor.property.test.ts) retain source,
counts, dirty state, formatting, undo, and redo checks.

The recorded native target and targeted frontend checks passed for their
saved source snapshots. Logs and hashes remain under workspace
`tmp/wysiwyg-editor-20261214/`: `rust-source-freeze.json`,
`rust-targeted-cell-fallback.log`, and `frontend-cjk-input-final/`.
These records do not certify later combined source. The source arguments
and finite tests are not a formal proof. They do not verify a real Windows
Chinese IME, every editing schedule, or every historical bug. Complex
blocks use source editing in the main CodeMirror document.

## Historical live editor selection intervals

The index, direct tests, and solver models below belonged to the former
decoration editor and are retired. Their archived results do not describe
Vditor selections or `liveSnapshotHistory`.

Reveal ranges and selections use closed overlap. A cursor at either end
must reveal that item. Item IDs and server block IDs have separate ranges.
The index must return their sorted union across all selections. Each
subtree stores its greatest end position. A subtree can be skipped only
when that maximum is less than the selection start. A node and its right
subtree can be skipped when its start exceeds the selection end. The left
subtree must be checked before that second test.

The former selection models checked tree
partition and progress, subtree maxima, pruning, set union, ID separation,
empty queries, integer bounds, and the frontmatter body boundary. One run
had 17 UNSAT selection checks and five expected SAT mutant examples.
These are mathematical integer models with stated bounds. The bounds
keep the modeled integer arithmetic within JavaScript's exact range.
They do not model IEEE floating-point operations, array allocation, parser
output, the StateField cache, or the full application.

The frontmatter model assumes a complete source node. Its reveal range
ends one character before the body boundary. The compact widget still
replaces the complete node with non-inclusive boundaries. A note with
only properties has no compact widget. The full-reveal mutant's SAT
example is an abstract interval, not an executed parser fixture.

The retired generated selection queries compared the real index with an independent
linear overlap rule. They cover empty and multiple selections, shared
endpoints, nested ranges, and long outer intervals. The solver records and
source binding remain in workspace
`tmp/goal-next-20261214/selection-proof-current/`. Finite tests and these
models do not prove every editing schedule or every implicit invariant.

The retired EditorView properties added 32 finite transaction traces. They
compared cached membership with the linear rule and cached decorations
with a fresh build. They checked document edits, mapped and pending blocks,
server responses, parser updates, modes, multiple selections, and frozen
composition state. A long-note check completed parsing and waited for the
plugin update. Fixed DOM checks retained properties, emphasis, table
content, and widget identity. Composition effects in these checks do not
exercise an operating system input method.

## Source formatting and native preview ranges

These rules apply to CodeMirror source commands and Rust preview ranges.
They do not specify Vditor DOM formatting.

New code blocks apply to complete selected lines. A selection ending at
the next line's start excludes that line. The fence is longer than any
backtick run in the selected source. Repeated toolbar commands restore
the original text and selection direction. Generated formatting checks
also require a real FencedCode node with the expected code text. They
retain count, dirty-state, undo, and redo checks. Existing language fences
outside the operation keep their bytes.

Fence removal uses the actual markers of complete top-level blocks that
start at the beginning of a line. It deletes the opening and closing
ranges separately. The inverse ChangeSet restores the original markers
and language line without replacing the retained body. Selection mapping
and history keep positions within that body. Fixed cases include long
fences, a longer closing marker, a language line, empty content, and a
final empty line. Quoted, listed, and indented fences retain the existing
wrapping path. Their container prefixes are outside the new removal
rule. These checks do not establish complete formatting behavior within
all Markdown containers.

The native preview properties generate LF and CRLF tables, Unicode,
explicit empty cells, references, and prepared syntax. Positions recorded
when each input is built define the expected source cells. A cell edit
must replace only those original bytes through its UTF-16 range. A
prepared Wiki alias that crosses cells must retain whole-table source
editing. These finite checks use the real Rust preview renderer.

## Historical direct table editing

The following rules describe CodeMirror table decorations. Vditor tables
use a different editable DOM and conversion path. The retired direct
module tests remain archived evidence for the former path only.

Ordinary top-level rectangular tables use the root CodeMirror document.
Line decorations retain rows. Outer mark decorations retain columns when
inline formatting or search adds marks inside a cell. Explicit empty
slots have a widget at their source insertion point. They do not own a
second document. Input, history, drafts, and saving use the root document.
The server preview cannot replace a table that has this local layout.

The client builds slots from Lezer delimiter positions, including empty
slots that have no TableCell node. Leading and trailing ASCII spaces and
tabs remain source text. Home and End move the cursor to the content
boundaries. Tab and Shift-Tab move between cells. Tab from the last cell inserts one empty
row as a separate history operation. Source mode retains ordinary text
editing. Composition maps the decoration sets and applies a requested
mode change after composition ends.

This path requires a direct Document child and equal explicit cell counts
in each row. A Wiki alias can split one Lezer cell sequence while the Rust
preparation step combines it. Even a rectangular Lezer result can differ
from the Rust result. Wiki links, images, math, HTML, automatic links,
reference links, entities, and escapes retain the server block path.
Their rendered content is not represented by the local inline decorations.
An asterisk outside a parsed emphasis marker, code, link destination,
or link title also retains that path. This includes CJK emphasis that the server
prepares but Lezer does not parse, and unmatched literal asterisks.
Uneven rows and tables in lists or quotes also retain that path.
Container prefixes are not cell text. An unescaped pipe inside inline
code can still be a delimiter. Escaped pipes retain server rendering.
EditorState normalizes CRLF input to LF. Its positions count UTF-16 units.
Raw CRLF offsets and Unicode scalar counts are not valid substitutes.

The retired generated table checks
built 36 finite tables and recorded source positions as each input was
written. Their expected positions do not come from the production parser.
The domain included explicit empty slots, ASCII padding, explicit links,
inline code, strong text, combining characters, emoji, Chinese, and CRLF
input. The checks exercised exact edits, undo and redo, mode changes,
preview responses, cell navigation, row insertion, and column geometry.
Separate fixed fixtures checked complex-table fallback and its server
preview. Separate application cases checked rendered Wiki links, images,
math, and CJK emphasis before opening the source and saving an exact edit.

Each root child must include its visible vertical space in its measured
height. CodeMirror measures the child rectangle. Vertical margins are
outside that rectangle. A real browser case found that margins on the
properties widget, server block, and table rows could make a cell click
select a later paragraph after undo. These elements use padding for
vertical space. Server blocks also remove the last child's bottom margin.
The regression checks the selected text before it sends replacement input.

The application browser cases use real pointer and keyboard input. They
cover desktop and narrow screens in both color themes, an empty cell,
row insertion, one-step undo, delayed preview, draft reload, and saved
Markdown. Selection-cache traces compare all three decoration sets with fresh
construction and map each set during synthetic composition. These are
finite checks. They do not prove every Markdown table, all editing
schedules, or a native Windows input method.

Historical records remain in workspace `tmp/live-table-20261215/`.
At that snapshot, the interval models used a source fingerprint for the
former runtime. Those models and their binding are now retired.
They did not model native tables or layout. Browser geometry and finite
editor traces checked those separate boundaries.

## Editor startup handoff

The eager client creates one session while the native textarea is in use.
The textarea stays editable while the editor module and Vditor load.
Observed input, selections, composition and undo use this same session.
The mount reads its initial source from the session after the engine is ready
and observed composition has ended. It does not import an earlier source
snapshot while the engine loads. The handoff still waits for source input and
checks the current source again. Input after the first read can require another
import. Direct adapter callers can still supply a fixed source string.
The editor module statically imports the source editor and its CodeMirror
dependencies. The normal path does not create a CodeMirror view. An explicit
source command, such as formatting or search during loading, creates the view
when needed. A Vditor JavaScript or stylesheet failure also creates it.
An editor module failure leaves the native textarea and form submission available.

The session keeps the saved source separate from later input. Early edits
stay dirty and prevent automatic recovery from replacing them. Attaching
a live snapshot replaces the current frame without adding an undo step.
It retains the source and earlier history. If the replaced frame was the
saved frame, the saved reference moves with it. A save response marks the
submitted frame as saved. It does not mark later input as saved.
Undo and redo can return to source frames made before Vditor was ready.
Those frames are imported into the live editor when restored.

Textarea selection positions use UTF-16 units and LF line endings.
Backward selections keep their anchor and head direction. An untouched
textarea starts at the body boundary. Observed focus retains a cursor at
zero, including after focus moves to another control. The session can
keep recovered CRLF source while the textarea displays LF. An unchanged
textarea value does not replace that source. A real native edit uses the
textarea value and therefore uses LF.

The live handoff reads the latest session source and selection after
composition ends. It maps body positions through the Vditor importer.
A point is exact only when the caret probe gives one point and, after
probe removal, both the imported DOM and exported Markdown equal their
unmarked baselines. Expansion classes are excluded from the DOM check.
Syntax positions that have no exact point use a bounded search of nearby
positions. If that search fails, the point moves to a body edge. These
projections do not exactly retain the original source range.

The mapper can reuse the raw IR returned by the most recent body import.
The stored Markdown must equal the normalized body exactly. A different
body uses a new Lute import. The adapter consumes this stored result on
its first source selection capture and clears it on snapshot restore.
It never uses rendered live HTML as the mapper baseline. The detached
DOM parse, normalization, baseline export, caret imports, and equality
checks still run. This reuse assumes the same Lute instance and converter
settings. The browser cases compare cached and fresh mapping, reject a
different source key, and check real selections and unchanged exports.
These finite cases do not prove all Lute inputs or native input schedules.

Wiki preview children and the preview node class belong to display only.
The Wiki code marker remains part of content. Rendering a preview must not
create an undo step or clear redo. Generated browser cases check Unicode
targets and labels, preview changes, source edits, export and restoration.

A selection wholly before the body, with frontmatter present, moves to
the document properties selection. The dialog opens automatically only
if the source editor still has focus. Otherwise the selected control
keeps focus, and the properties selection waits for the dialog to open.
For a range that crosses metadata and body, its metadata endpoint projects
to body offset zero. This does not exactly retain the original range.
Only an active source editor transfers focus to the live editor.

The initial live toolbar state is read after the live snapshot is restored
and the pending editor is removed, before the surface reports ready.
Generated browser cases check all four format states at that boundary.
They also check forward and backward Unicode ranges, a caret, focus,
and exact source. These finite cases do not prove all editor schedules.

Composition delays both editor module mounting and the live handoff.
The wait includes a task after composition ends and checks for a new
active composition before it continues. Composition input forms one
history group, including selected text replacement and final input.
The listeners cannot identify a composition that started before the
eager client ran. They cannot reconstruct unobserved native undo history.
Synthetic events and Linux Chromium CDP input do not verify a native
Windows input method or every browser input schedule.

The targeted Linux Chromium run checks delayed module and engine loading,
early typing and history, forward and backward selections, metadata and
body ranges, focus on another control, and draft recovery. It also checks
CDP composition append and replacement, a delayed save response, CRLF
draft reload, and JavaScript or stylesheet loading failures. These finite
cases passed in workspace
`tmp/editor-startup-next-20261218/browser-r2.log`.

Historical textarea-to-CodeMirror records remain in workspace
`tmp/editor-handoff-20261215/`. That older implementation did not transfer
the native textarea's earlier undo history. Its results do not establish
the current textarea-to-live handoff.


## Historical reuse of live presentation analysis

This cache and its direct tests are retired with the unused CodeMirror
live module. Their archived results do not establish reuse or typing
latency in Vditor.

The live editor can reuse analysis for an unchanged top-level syntax block.
It requires the same underlying Tree in the current complete parse.
The complete block and its boundary lines must also fit within one
unchanged text gap. Old and new positions must have the same offset.
These lines include the adjacent characters read by inline and table analysis.
Each block is analyzed through its actual syntax node and parent links.
A table still requires a direct Document parent.

Frontmatter is always rebuilt because its compact view depends on the
end of the document. Buffered nodes without a Tree are also rebuilt.
When parsing is incomplete, analysis runs on the available tree without a cache.
Composition clears the cache and retains mapped decorations until composition ends.
Later parser progress still updates presentation without a text edit.
Static table decorations can be reused for a nonempty table list.
The old and new lists must have the same length and the same object at each position.
A shifted or rebuilt table rebuilds the layout.
Server preview data, selection visibility, drafts, history,
and saving keep their existing paths.

The retired presentation properties
compared cached results with full analysis after finite generated edits.
They compared inline ranges, reveal intervals, widgets, table data,
static table layout, and all three displayed decoration sets.
The cases included fences, list and quote context, frontmatter, Setext
headings, duplicate blocks, indentation, link boundaries, table widths,
rich tables, paragraph merges, references, and Unicode text.
They also checked disjoint changes, undo, redo, composition, parser progress,
and mode changes. Separate checks required actual reuse and known DOM output.

The former interval and frontmatter formulas are also retired.
Their archived results do not prove block
partitioning, parser identity, text-gap correspondence, offset mapping,
or cache invalidation. The retired properties were finite browser checks.
They do not prove arbitrary Markdown or native Windows input methods.
Records remain in workspace `tmp/typing-latency-20261215/`.

## Mixed-parser fragment reuse

CodeMirror still uses this parser for source editing. This result does
not establish Vditor parsing behavior or live input latency.

The editor parses YAML properties and Markdown through one mixed parser.
When its structural cursor searches for reusable fragments, the cursor must
retain the host node of each mounted tree. Entering the mounted tree can
remove that host from the cursor's ancestor chain. A later fragment search
can then miss unchanged Markdown.

An internal trace found this counterexample in `@lezer/common` 1.5.3.
After a tail insertion and deletion in 1600-section notes, the cursor entered
the mounted Markdown document and lost the Body host. The inner Markdown
parser received no fragments. This occurred with plain text, inline marks,
and tables, with both string input and CodeMirror DocInput.
Version 1.5.7 includes the upstream IgnoreMounts fix at that cursor step.
It retains the host and reuses remote block trees in these cases.

The [parser properties](../../tests/parser-fragments.property.test.ts)
compare incremental syntax with a separate parse that has no fragments.
They check exact source, remote tree reuse, Unicode edits, metadata
delimiters, shifted positions, and multiple disjoint changes.
They also stop parsing before the document ends, retain open fragments,
and check continuation and later edits against a complete fresh parse.
The old version fails the long-note deletion reuse check. The new version
passes it. The reuse check uses object identity, not elapsed time.
These are finite tests. They do not prove all mixed-parser behavior or
the third-party parser. The existing solver formulas do not model this
cursor or its mounts. Records remain in workspace
`tmp/parser-fragments-20261215/`.

## Existing format markers and selection expansion

The following argument applies to the CodeMirror source commands.
Vditor live formatting uses its own DOM commands and compatibility codec.

For a complete inline content or construct selection, a format command
must use the markers in the parsed node. The source can use `__` or `_`,
and a link can have a URL and title. Fixed default markers do not identify
all these forms. On the previous source, cancelling these formats added
another wrapper. The generated editor properties and three application
cases reproduce this counterexample.

The command now reads direct EmphasisMark children, or LinkMark children
of a Link with a URL. It removes the selected construct's actual wrapper.
Nested content and other source bytes stay unchanged. An immediate second
toggle uses the inverse edit to restore the original wrapper and selection.
Reference links, Wiki links, partial content selections, and whitespace
rules are outside this change.

Each marker expansion pass visits only the current selection range.
The following argument assumes a fixed finite tree and a nonempty selection.
A marker interval
M=[a,b] strictly overlaps I=[f,t] when a<t and b>f. A rule replaces I with
the smallest interval that contains I and the marker's supported parent.
The rule applies only if I does not already contain that parent.

Every rule moves an endpoint outwards to a tree boundary. There are finitely
many such boundaries, so expansion ends. Lezer 1.5.7 visits nodes whose
intervals overlap the requested range, including its endpoints. A final
pass with no expansion therefore checks every applicable marker rule.
Its result is closed under all these rules.

Let J be any closed interval that contains the initial selection. Suppose
the current I is contained in J. Any marker that strictly overlaps I also
overlaps J. Because J is closed, it contains that marker's supported parent.
The next expansion is thus contained in J. Induction shows that the result
is contained in every such J. Both the full-tree scan and the bounded scan
therefore reach the same least closed interval.

The requested bounds are fixed at the start of each pass. If a pass expands
the selection, the next pass visits the new range. This repeated pass is
required. An empty selection skips expansion, as before. This argument is
about expansion on the supplied tree. It does not prove the parser, format
rendering, or the whole editor. It also does not establish an input latency
gain. Diagnostic and verification records remain in workspace
`tmp/editor-format-20261215/`.

## Unused Vditor outline work

A hidden outline does not imply that its render call has no effect.
The call also updates heading IDs. A ToC block uses its returned HTML.
Skipping the complete call would leave heading targets out of date.
The fork keeps the original ID update for each top-level heading.
The suffix uses that child's index among all children, including paragraphs.
It writes the ID only when the value changes.
Writing the same ID creates an attribute mutation in Chromium.
The document model would then copy that unchanged heading again.
Generated browser checks require stable IDs to create no ID mutations.
Real paragraph input checks also require no copies of unchanged headings.
It skips heading HTML conversion only when there is no outline or ToC consumer.
The former full-document preview also needed a complete consumer search.
A preview hook could remove its ToC while the editable ToC still needed updates.
That panel and its instance API are now removed. The remaining consumer
check uses the IR root.
Showing the outline builds its current content before it can be used.
The standalone outline API still takes the complete render path by default.

The source-fork browser tests check repeated, Chinese, and emoji headings
in IR, the fork's only editable mode. They also check child-index changes,
outline reopening, navigation, ToC updates, and the standalone API.
These finite cases and the source argument do not prove all Vditor behavior.
They do not establish that existing ToC clicks or outline folding work
under every host policy.

## Vditor compatibility scans with no matching fields

The DOM Wiki encoder must process existing Wiki wrappers before it tests
ordinary containers. Invalid wrappers still need to become plain content.
In a container with no preview descendant, `readField` collects the same
text as `textContent`. Both omit WBR markers and comments from that text.
If this text has no `[[`, the Wiki finder returns no spans.
The later text-node scan and replacement loop would then make no change.
The same reasoning permits the emphasis encoder to skip its text-node
scan after its punctuation finder returns no spans.

This argument does not permit a test on the raw HTML string.
`[<wbr>[Target]]` and encoded brackets are counterexamples to that test.
It also does not permit the same text shortcut with preview descendants.
`readField` omits their text, but `textContent` includes it.
Preview text can separate brackets that are adjacent in the editable field.
Those containers keep the original complete check.
This local text rule does not specify Lute's complete export behavior.
Artificial preview spans can export their text. Fixed old-version examples
disprove a test assumption that any such span is omitted from Markdown.
Code, reference, pipe, break, and source encoding steps keep their paths.
The source-fork tests use the real DOM codec and Lute for finite generated
encodings and repeated conversions. This is a conditional source argument,
not a formal proof of DOM semantics, the parser, or the whole codec.

## Live snapshot initialization

Runtime reconfiguration can supply a new public snapshot initializer.
It must retain that snapshot even when no content edit occurs.
Inverse effects still use the starting snapshot and history HTML.
The public snapshot and canonical history HTML can therefore represent
separate versions during that transaction. A private reducer that always
uses the starting snapshot can discard the new initializer.
A fixed reconfiguration case reproduces this counterexample. It checks
later live edits, undo, and redo. Another case reads inverse effects before
the transaction state is first requested. It checks repeated restoration
and both extension orders. The generated history cases still check source
changes, effect order, and nonhistorical display drift. These finite tests
do not prove every CodeMirror configuration or history.

## Fragment export does not always compose

Whole-note export is not always a join of independent block exports.
In a middle `<p> leading</p>`, complete export retains the leading space.
The standalone fragment export trims it. Empty paragraphs, reference and
footnote definitions, and tables also have context-dependent separators.
The isolated native-DOM conversion checks retain these counterexamples in
workspace `tmp/vditor-export-next/`. Certifying one normalized baseline does
not certify a later changed block. Keep complete export until the changed
block and its context have a valid composition rule.

## Native export of a restricted IR document

The [native exporter](../../src/vditor-export.ts) reads a complete document.
It accepts paragraphs, ATX headings, plain rectangular tables, and a fixed
set of IR inline wrappers. It checks tags, attributes, markers, and text before it returns
Markdown. Unsupported input keeps the complete compatibility conversion.
The reader does not change its input DOM, including when it stops early.

This rule depends on Coral's current Lute configuration. In particular,
Protyle WYSIWYG mode stays off. With that mode on, Lute can convert literal
`<br>` text to a line break. The native rule does not cover that option.
Lists, rich or uneven tables, Setext headings, previews, formulas, HTML,
Wiki links, line-break elements, and uncertain whitespace keep complete
conversion.

The accepted IR inline wrappers already contain their Markdown markers.
Lute reads each such wrapper as text. It does not parse that text as new
Markdown syntax. Paragraphs and ATX headings use whole-document newline
rules. A nonempty block adds one LF if it ends with LF, or two otherwise.
The first empty paragraph adds two LFs. Each later empty paragraph adds one.
An empty heading still has a nonempty marker. The native path retains each
block's text after the cleanup below. It applies the space, tab, and LF trim
only to the complete document.

Cleanup order is part of this rule. Bare WBR elements disappear before text
nodes are joined. WBR elements with an attribute whose name starts with
`data-v-` remain until the later cleanup step. They can still affect text
adjacency. Existing zero-width spaces disappear first. Formatting nodes can
then add temporary zero-width spaces to protect edge whitespace until after
document trim.
For example, `<p><span data-type="strong"><strong> leading </strong></span></p>`
must retain both spaces. A simple text flatten followed by trim loses them.
Also, `<p>  <wbr>  code</p>` becomes indented code in the complete converter.
The native validator rejects it after it joins the adjacent text.

The browser properties compare generated accepted trees with the real
complete Lute exporter. They also check that accepted inputs skip complete
conversion, unsupported inputs call it, and all inputs stay unchanged.
Separate isolated probes compare with the frozen prior compatibility layer.
These are finite checks. The source argument depends on the pinned Lute
cleanup and rendering rules. It is not a formal proof of either HTML parser,
all Lute options, arbitrary DOM trees, or the whole editor.

Document assembly collects blocks and joins them once. It does not inspect
the complete growing prefix after each block. Its separator rule preserves
the invariant that each completed block ends with LF. Thus a nonempty
current block determines its own final character. An empty block uses the
presence of an earlier block. Induction over the blocks gives the same
complete text before document trim.

ASCII trim uses two boundary indices. It removes only the maximal prefix
and suffix in the supplied character set. It preserves NBSP and other
Unicode whitespace. A paragraph with `a`, a long internal space run, and
`b` is a counterexample to cheap trimming with a ` +$` suffix search:
the search can try each start in that run. Boundary scans do not search
the interior. These bounds cover document assembly and boundary scans.
They do not prove linear cost for arbitrary nested trees or the whole editor.

### Plain tables

The table rule checks the complete structure before it returns Markdown.
A table has one THEAD with one TR. It can have one TBODY. Each row has the
same nonzero cell count. Header cells use TH; body cells use TD. These
containers and cells have no attributes. TABLE permits only `data-block`
with value `0` and `data-type` with value `table`. Unknown structure or
attributes keep complete conversion.

Each accepted cell contains only text and WBR elements that the existing
inline cleanup can read. The reader keeps the cleanup order above. For
example, `a<wbr data-v-caret> <wbr data-v-caret>b` becomes `ab`, because the
space-only node disappears before the attributed WBR elements. Removing
all WBR elements before that check would incorrectly produce `a b`.
After cleanup, a cell with controls, DEL, the caret sentinel, brackets,
backslashes, pipes, or ASCII spaces at either edge keeps complete conversion.
Rich cells, alignment, merged cells, and uncertain syntax use that path too.

With automatic spacing off, the pinned Lute formatter counts an ASCII
scalar below 127 as one unit and every other Unicode scalar as two units.
This is its Markdown column rule. It is not a browser font measurement.
The native reader counts the same cleaned cell text. It uses each column's
maximum count for right padding. The unaligned separator uses at least one
hyphen, including for a column with no text. Emoji and combining marks
follow this scalar rule too.

Lute inserts an empty paragraph before each TABLE while it builds its AST.
The native writer emits this event with the same empty-paragraph rule as
above. It then writes header, separator, and body rows, each ending with LF.
A table with a following root node adds another LF. The complete document
still receives just one final trim. Induction over these paragraph, heading,
and table events preserves the text before that trim within this checked
grammar and fixed configuration. The table properties compare complete
mixed documents, adjacent tables, empty paragraphs, Unicode cells, and WBR
boundaries against the pinned complete exporter. They do not prove arbitrary
HTML repair, other engine options, native IME, or the whole editor.

The persistent document model uses this same table reader. A table unit
contributes two leading LFs when first, or one otherwise. It contributes
the complete formatted table and one trailing LF if another root node
follows. These are exactly the empty-paragraph, table, and following-node
events above. For each root position, the unit contribution equals those
events. Induction over the root positions therefore preserves their joined
raw source, under the checked grammar and fixed Lute rules. Changed reads
recompute the position contribution even for clean retained tables.
Cell changes refresh the whole table because a column maximum can change
padding in other rows. This argument does not prove mutation replay.

Live DOM can contain structures that HTML parsing cannot produce. Direct
table reads reject namespaced attributes, WBR children, and noncanonical
WBR names. Each raw text run between WBR elements must have paired UTF-16
surrogates. Adjacent Text nodes can split a pair within one run. A bare WBR
between its halves is a counterexample: direct cleanup joins the emoji,
but serialized complete Lute export damages the separated surrogates.
The same refusal applies to an attributed WBR between the halves and to
isolated halves.

Paragraphs, headings, and inline elements apply the same raw-run rule.
Every non-Text node ends a run, before WBR cleanup. Validation also runs
before U+200B removal. Otherwise, a high surrogate followed by U+200B and
a low surrogate would become an accepted pair only after cleanup. The
complete exporter does not perform that repair. Adjacent and empty Text
nodes remain in one run and can split a valid pair. The boundary property
checks these cases with pending and delivered mutation records, selection
directions and endpoints, complete export, and fresh recovery after
refusal. These are constructed DOM cases. They do not establish that
ordinary keyboard input can create the malformed structures.

Generated model checks cover first and last positions, moves, row and
column changes, Unicode selections, these refusals, and fresh recovery.
Each accepted read checks complete source and snapshot output, retained
states, patches, and inverses. These are finite checks, not a proof of
arbitrary live DOM, input methods, history schedules, or the whole editor.

### Attribute and DOM input boundaries

Class validation uses JavaScript `split(/\s+/).filter(Boolean)`. Its whitespace
set has 25 characters: U+0009 through U+000D, U+0020, U+00A0, U+1680,
U+2000 through U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, and U+FEFF.
Empty tokens do not count. An empty class, whitespace-only class, and
duplicate allowed tokens therefore pass. Each nonempty token must match
the fixed class pattern. Attribute order does not grant extra permissions.
Unknown attributes still cause refusal.

`classList` has different separator rules. For example,
`vditor-ir__node\u00a0vditor-ir__marker` contains two accepted tokens under
the current rule. A class-list scan sees one token with NBSP and rejects it.
U+0085 is not a JavaScript whitespace separator, while U+FEFF is one.
A Unicode whitespace property is therefore not a replacement either.

The production entry parses an HTML string into a private, detached
template fragment. Projection reads that fragment synchronously. It does
not change the DOM or call application code. These conditions and the
pinned Lute options define the source argument. They do not describe every
DOM that application code can construct.

Ordinary element validation requires the HTML namespace. WBR cleanup has
two exceptions before that validation: a bare element with `tagName` equal
to `WBR`, and such an element with an attribute name that starts with
`data-v-`. These checks do not inspect the namespace. The table-cell check
still rejects a foreign WBR.

A counterexample uses `createElementNS` with SVG, MathML, or
`urn:coral-fixture` and the uppercase name `WBR`. The name is uppercase
because the fixture copies an HTML element's `tagName`. When a bare node
is placed between `Alpha` and `Beta`, the projector joins them as
`AlphaBeta`. Complete Lute conversion of the serialized artificial tree
retains an HTML `<wbr/>` fragment. Serialization and HTML parsing do not
preserve this artificial tree's namespace and name. Thus serialized Lute
output is not an oracle for every synthetic DOM.

The [boundary tests](../../tests/vditor-editor.spec.ts) use real complete
Lute output and fallback-call checks for HTML inputs. Synthetic namespace
cases use fixed expected projection or refusal, plus unchanged-tree checks.
The class cases include every whitespace character above, empty and
duplicate tokens, and separators that JavaScript does not accept. These
finite cases support the stated boundaries. They are not a formal proof
of the HTML parser, arbitrary DOM trees, or the whole editor.

## Linux service creation mask

Historical commit `af819863` changed the Linux service mask from `0077` to
`0022`. The [stdio properties](../../tests/stdio_transport_properties.rs)
now bind the current contract to the packaged service's unique `UMask`
setting. A shell sets that mask only in the real Coral child process.
The test process does not change its own mask.

Each mask uses the same generated domain: three names, three directory
depths, two bodies, and two creations with the same name. Unicode names
and bodies, explicit directories, implicit parent creation, and the `-2`
collision suffix are included. After clean stdio EOF, all 36 files and
42 new directories must have the fixture owner's user and group IDs.
The packaged `0022` mask must produce `0644` files and `0755` directories.
The historical `0077` mask produces `0600` files and `0700` directories.
That observed private-mode result is a counterexample to shared access
through the usual group and other permission bits.

Every stored file must match the complete bytes read through MCP. Each
body must also match its independently generated input. The complete-byte
snapshot does not independently specify the generated date fields.
Both mask cases passed in an isolated Unix fixture. A separate local user
did not read these files, and systemd did not launch the child. ACLs,
mount policies, installed-service identity, and all OS schedules remain
outside this finite check. This closes one historical coverage gap.
It does not establish complete coverage of fixed bugs.

## IR patch input length

`unitChanges` keeps `from` at the end of the processed old units.
It starts at zero. Each accepted anchor adds the lengths of the removed
units, then the anchor unit. Old indices only increase. Skipped anchors
leave this value unchanged. The final anchor is the old unit count.
It adds every remaining old unit and has no anchor text of its own.
Thus the final `from` is the complete old text length for either field.
The patch builder can use it without another complete length scan.

This argument requires the private node index to refer to the same old
unit array. It also requires exact integer length arithmetic. The browser
properties check complete source, display, patch lengths, and inverses
through block changes and moves. They do not prove arbitrary DOM behavior
or the complete editor. The work check counts selected array operations;
it does not measure total work or input latency.

## IR snapshot normalization

Snapshot capture must retain complete cleaned HTML and optional selection
endpoints. It must not change live nodes, their order, or browser selection.
Anchor and focus remain separate, so a backward selection stays backward.
No range, or either endpoint outside the editor, omits the selection.

Capture uses a deep clone of the editor. For internal selection endpoints,
it creates separate collapsed live Range objects in that clone before
cleanup. Cleanup removes empty style attributes and style elements below
`.coral-editor-preview`. Normalization then joins adjacent Text nodes and
removes empty Text nodes. The browser updates the clone's Range endpoints
during these changes. Capture reads their final paths and offsets only
after cleanup and normalization. Neither operation changes the live editor.

Raw paths are not sufficient. In `<p>` with Text nodes `A` and `BC`, a
point in the second Text at offset one becomes a point in the first Text
at offset two. An empty Text before that paragraph also changes its root
index. Element and empty Text endpoints can move to a different node type
under normalization. Saving the original paths and offsets would therefore
not preserve the snapshot contract.

The [browser property](../../tests/vditor-editor.spec.ts) checks all 32
partitions of one fixed six-code-unit Unicode string, with and without
empty Text nodes. Partitions can split its emoji surrogate pair.
Literal HTML and point expectations check collapsed, forward, and backward
selections. Adding a temporary empty style attribute must produce the same
complete snapshot after cleanup. Fixed cases check comments, ancestor
indices, cleanup, outside endpoints, and no range. Capture must preserve
live node and Range identities as well as their values. These finite checks
cover ordinary, synchronously stable IR DOM. They do not prove browser
Range behavior, custom-element clone reactions, arbitrary DOM, or native IME.

## Generated import outcomes

Historical commit `217e2f3` replaced aggregate import counts with one result
for each input file. The native [import properties](../../tests/import_outcomes_properties.rs)
check the real multipart extractor, router, saved result, rendered report,
and successful document routes.

The five-file catalog contains two identical filenames with distinct
bodies, invalid YAML, invalid UTF-8, and an unsupported extension.
All 120 input orders run for two names and two directories.
Forty further cases block result storage and require the complete result
in the immediate response. Twenty-four cases place a file of exactly
16 MiB + 1 in each batch position. Each fixture preserves an existing
same-name note and an attachment. Successful imports must keep their
independent input bodies and use the expected collision suffix in input
order. The download and API must return the complete saved bytes.

The source from before the historical change drops individual rejection
details. A separate Rust mutation restores that loss while retaining
the current transport. The generated property rejects this mutation.
This is a sensitivity check, not execution of the historical Go binary.
The checks replace one fixed mixed-upload scenario. The other upload
scenario still checks `.markdown`, Unicode names, and typed metadata.
These finite inputs do not prove arbitrary multipart parsing, storage
failures, filesystem schedules, crashes, or native Windows behavior.

## Internal JSON replacement permissions

`save_json` writes a complete JSON value to a same-directory temporary file and
then renames it over the target. When the target already exists as a regular
file, its permissions are copied to the temporary file before the rename. A
new target still uses the process creation mask. This keeps replacement
metadata at the same access boundary as the file it replaces.

The [history contract](../../tests/history_contracts.rs) sets an existing
state file to eight owner-readable Unix modes from `0400` through `0755`,
replaces it through the real `save_json` function, and checks both exact mode
and bytes. A pre-fix run failed at `0400`, producing `0644` under the current
process mask. The retained implementation passes all eight cases. This is a
Unix mode property; ACLs, Windows security descriptors, crashes between the
temporary write and rename, and concurrent permission changes remain outside
its scope.
