# Note and directory performance

## Current Linux benchmark, 2026-12-21

The current release build was measured with the existing `scripts/benchmark.mjs`
against isolated loopback data. The fixture had 2,000 Markdown notes, 200
English versions, ten 1 MiB attachments, and ten directories. The process used
the workspace `tmp` directory for temporary data.

| Request | First response, ms | Warm median, ms | Response bytes |
| --- | ---: | ---: | ---: |
| Open document | 217.5 | 6.7 | 105,284 |
| Change directory | 18.0 | 11.1 | 421,394 |
| Open vault root | 23.2 | 2.1 | 25,614 |
| Search | 163.6 | 27.4 | 19,787 |

The browser mode used 500 notes and the same ten 1 MiB attachments. Plain
reading reached `DOMContentLoaded` in 114 ms and recorded one 70 ms long task.
Math reading reached `DOMContentLoaded` in 42 ms, rendered formulas by 350 ms,
and recorded two long tasks of 53 ms and 51 ms. Both readings had a maximum
frame interval of 17 ms and no frame over 33 ms. These results are one Linux
run. They do not establish a 100x gain, Windows behavior, cold-disk latency,
or the complete browser interaction cost. Raw results are in
`tmp/benchmark-current-20261221.json` and
`tmp/benchmark-browser-current-20261221.json`.

## Parallel vault scan, 2026-12-21

The vault scan now loads root entries in ordered worker chunks. A subdirectory
uses workers only when it has at least 64 entries. Small directories keep the
single-thread path. The final document order and directory order still use the
existing sort rules.

The standard 2,000-note fixture reduced the first catalog response from
270.9 ms to 95.6 ms and the first document response from 217.5 ms to
134.0 ms. Warm response medians stayed within the same range: catalog 4.0 ms
to 3.0 ms, document 6.7 ms to 5.4 ms. A one-directory fixture measured the
large-subdirectory path. Its first catalog response fell from 214.3 ms to
117.2 ms and its first document response fell from 220.4 ms to 164.0 ms.
Complete response bytes matched in each comparison. Raw results are in
`tmp/benchmark-parallel-final-20261221.json`,
`tmp/benchmark-one-group-baseline-20261221.json`, and
`tmp/benchmark-one-group-20261221.json`.

These are two Linux loopback runs. They do not establish Windows behavior,
cold-disk latency, tail latency, or a 100x gain. The implementation passed the
full Rust target suite, Windows-feature Clippy, formatting, and diff checks.

Directory reading markers now change their hidden attribute only when visibility changes. A full-client Windows A1/B1/B2/A2 check over 200 rows records 400/0/0/400 marker mutations with no saved reading position and 399/1/1/399 with a saved position. Complete body bytes, accessibility snapshots, and viewport screenshots match within each state. These are work counts, not navigation times. The first fixture run failed because it omitted the generated highlight stylesheet. One separate run with that resource restored passed. Records remain in workspace `tmp/directory-marker-20261211/`. This unit adds no measured navigation speed ratio and adds 104 net source lines for property coverage after test retirement. The four broad targets remain incomplete.

The backlink-index screen was rejected. Both runtime files were restored byte for byte. This unit removes a duplicate TypeScript language writer and adds Rust contract tests. Fresh discovery counts 145 authored files and 41,851 physical source lines, including 1,282 blanks. This unit adds 434 net source lines and no retained speed gain. The final section records its measurements and validation. Evidence remains in workspace `tmp/navigation-index-20261210/`.

The earlier root-check screen was rejected. Runtime source was restored exactly. One retained path property adds 89 test lines. Fresh discovery counts 141 authored files and 40,363 physical lines, including 1,246 blanks. This step adds no speed gain or code reduction. Records remain in workspace `tmp/scan-root-validation-20261210/`.

The reference-occurrence repair reduces the Rust relocation file by nineteen lines and adds 132 test lines. Fresh discovery counts 141 authored files and 40,274 physical lines, including 1,244 blanks. This is a net increase of 113 lines from the Rust-only removal snapshot under the same source boundary. It fixes a recorded link-update counterexample and adds no speed measurement. Current evidence is in workspace `tmp/mixed-reference-repair-20261210/`.

The remaining Go reference and its optional check command have been removed. The backend uses Rust. This removal does not provide a new speed result or establish full equivalence with the former Go implementation. Current Rust tests cover the contracts described in the [invariants guide](invariants.md). The former open Go fuzz domains are not reproduced in full by finite Rust properties. At the Rust-only removal snapshot, discovery counted 141 authored files and 40,161 physical lines, including 1,241 blank lines. That step removed 5,748 net lines from the preceding 45,909-line snapshot after adding native contract tests and the required repairs. The source boundary is unchanged. The half-codebase target remains incomplete. The inventory and migration records are in workspace `tmp/rust-only-transition-20261210/`.

The last inventory before full Go removal counted 173 authored source files and 45,909 physical lines. Removing the old Go HTTP and page layer, with its required native test replacements, removed 1,799 net lines under the same source boundary. That step did not change the Rust program or browser assets and provided no new speed result. Its inventory remains in workspace `tmp/page-layer-retirement-20261210/recount.json`.

The preceding retained property additions and small reference cleanup counted 178 authored source files and 47,708 physical lines. They added 164 net lines. That inventory remains in workspace `tmp/browse-count-once-20261210/recount.json`.

The preceding no-expiry change counted 178 authored source files and 47,544 physical lines. It removed twelve net lines. Its inventory remains in workspace `tmp/manual-read-cache-20261210/recount.json`.

The preceding recovery-test retirement counted 178 authored source files and 47,556 physical lines. It removed 29 Go test lines and added six Rust test lines, a net reduction of 23. Release source and assets did not change. That step provided no speed result. Evidence remains in workspace `tmp/recovery-wrapper-retirement-20261210/`.

The preceding filename repair counted 179 authored source files and 47,579 physical lines under the same source boundary. It added 230 lines in one Unix property target and 29 net runtime lines. It fixed filename aliasing and missing content changes in directory versions. It provided no new speed measurement. The half-codebase target remains incomplete. Records remain in workspace `tmp/filename-boundary-20261210/`.

The preceding test retirement removed 358 Go test lines and added 125 native test lines, a net reduction of 233. That step changed no runtime or build-support source. Its records remain in workspace `tmp/go-rendering-retirement-20261210/`.

The measurements below were recorded from 2026-12-08 through 2026-12-10. The main targets were opening a note and changing a directory. Tests used separate data and random loopback ports. They did not change the installed service or user notes. No performance candidate is installed.

The archived Windows HTTP and scan-browser tables below predate the byte-hash cache repair. Their timings do not apply to that repair. The saved `01b6` comparison below measures the Wiki guard and byte-hash repair together. It predates the relative-path guard and the read cache described below. The original-versus-cache comparison measures both later changes with the other retained optimizations. The adjacent-target comparison measures a later five-line backlink change against the retained ten-second cache program. The shared-index comparison measures internal `App::execute` time. Its values cannot be combined with the HTTP or browser results.

## Current read cache

Document pages accept a URI and load the selected family without a preliminary document lookup. They first convert accepted URI spellings to the canonical form. The page borrows its selected member from that family. Path, access, file-kind, size and family-version checks remain.

An isolated Linux router probe compares 24 responses before and after this change. Status, headers and complete HTML match after replacing only the exact application nonce. In repeated successful requests, selected `document_at` and `load_document` calls each fall from two to one. The selected cached-validation branch also runs once instead of twice. Raw-byte reads do not increase. These are executed work counts, not syscall totals or navigation times. This change has no new Windows or latency measurement. Records remain in workspace `tmp/document-entry-20261211/`.

Web, HTTP MCP, and stdio MCP reuse read results within one application process. The cache holds vault lists, scans, directory listings, and document text. It does not expire with time. Browser reload, MCP `refresh_vaults`, and Coral writes replace it. A request that needs an uncached vault scan still reads disk entries. An uncached directory listing still computes child-folder snapshots. No background scan runs.

Reload the browser page to read external changes immediately. There is no extra refresh button. MCP clients can call `refresh_vaults`. A page left open does not reload itself. Lists and search results can retain text from before an external edit, deletion, or permission change until the cache is replaced.

Opening selected document text still checks its current path and read access. The opened handle must refer to a file within the 16 MiB limit. These checks do not require reading the cached text again. Web downloads and MCP `download_document` read current file bytes directly.

Coral writes use current file bytes and versions for conflict and recovery checks. After a write operation returns, Coral replaces the full read cache even if the operation returns an error. This also covers partial changes made before an error. The next read can see completed changes through any vault alias. New scopes from a direct `Registry::new` still read current disk state. App read scopes share the current read cache.

The user removed the ten-second expiry requirement. Ordinary navigation after an idle period can keep the same cached scan and listings. The first request for uncached data and the first request after refresh still read disk. Earlier ten-second measurements below describe their frozen programs. They do not measure this new policy.

## Rejected root-check candidate

One native Windows A/B/B/A comparison tested a fresh-root document reader. Each document used one new root handle for its path checks and file open. The two programs used the same generated assets and no-expiry cache policy. The metric ended after complete content, visible drawer controls, and two later animation callbacks. Primary samples used a real browser reload. Ordinary link clicks were separate warm controls.

| Route | Reload median A / B, ms | Warm median A / B, ms |
| --- | ---: | ---: |
| Document | 1058.30 / 858.95 | 122.70 / 127.60 |
| Subdirectory | 1129.80 / 965.55 | 151.15 / 171.75 |
| Root | 1970.25 / 1511.45 | 101.50 / 123.60 |

The candidate failed the rule fixed before the run. Its subdirectory reload values overlapped the original values. Warm subdirectory and root medians rose 13.63 and 21.77 percent, above the five percent limit. The candidate was rejected without another attempt. Runtime source was restored exactly. This unit retains no speed gain.

At each of 25 schedule positions, all four complete bodies match after replacement of the recorded nonce only. All 100 raw bodies remain. Three seed samples lack paint entries; those values remain null. The independent offline check found valid evidence and the same rejection. This is one synthetic comparison. It does not establish production latency, cold-disk behavior, stable tail latency, or 100x speed.

Both native release builds and the candidate's selected complete tests passed. Those tests preceded restoration and were not rerun natively afterward. The separate ACL probe failed its SDDL restoration check. Its effective ReadData observations remain, but exact descriptor restoration is unverified and parent Traverse did not execute. The owned fixture and server were removed.

After restoration, the complete Linux `npm test`, formatting, and all-target Clippy passed. The npm command includes the normal build, all Rust targets, and 191 TypeScript cases without skips. The complete browser command passed all 144 cases with three workers, no retry, and unchanged time limits. Source and assets stayed fixed during each command. The normal npm build changed the executable; the later browser command kept it fixed. Evidence remains in workspace `tmp/scan-root-validation-20261210/`.

## Rejected one-pass child counts

A local candidate counted primary notes for all immediate child folders in one pass. The old implementation scans primary notes separately for each child. The candidate adds a map and removes repeated prefix tests. It adds work when no child needs a count. The complete directory snapshots and file-byte checks remain in both programs.

One Linux A/B/B/A series compared the saved implementation A with candidate B. Only `rust/vault.rs` differed between product inputs. Each fresh process created four fixtures with 0, 1, 10, and 256 child folders. Each fixture had 2,000 primary notes and 200 translations below the measured directory, plus 42 primary notes outside it. Each endpoint used a fresh App, one first read after refresh, and three cached reads. The timer covered the real App browse call or home HTML generation. It excluded fixture creation, refresh, output serialization, hashing, and evidence writes. No other build, test, solver, or measurement from this work ran during the series.

The first medians below use two values per program and shape. The warm changes use six values per program and shape. Positive changes mean more time for B. Times are milliseconds.

| Children | Endpoint | A first median | B first median | First time change | Warm time change |
| ---: | --- | ---: | ---: | ---: | ---: |
| 0 | browse | 84.894 | 110.241 | +29.86% | +12.35% |
| 0 | home | 93.500 | 116.169 | +24.25% | +22.79% |
| 1 | browse | 105.108 | 115.671 | +10.05% | +14.08% |
| 1 | home | 121.167 | 104.327 | -13.90% | +1.27% |
| 10 | browse | 93.590 | 88.894 | -5.02% | +0.64% |
| 10 | home | 91.377 | 92.842 | +1.60% | +11.25% |
| 256 | browse | 94.657 | 97.972 | +3.50% | -6.19% |
| 256 | home | 103.271 | 97.154 | -5.92% | +0.81% |

The result does not show consistent improvement. Both simple browse shapes were slower. The candidate was rejected, and the runtime file was restored byte for byte. The series was not repeated. No preset performance threshold selected the result. These small samples do not establish the cause of the variation, statistical confidence, Windows behavior, HTTP or browser time, cold-disk performance, production latency, or a 100x gain.

All 128 successful output bodies are retained and match across programs and cache states for each endpoint and shape. Browse results also match fixed fixture counts. Home HTML has no separate fixed count oracle. The actual runner and all four drivers exited zero. Fixture bytes and modification times, method inputs, source inputs, and executables stayed fixed during measurement. The later runtime restoration is recorded separately. A pre-run correction also states that a failed browse assertion could precede full output capture.

The first driver build reused a shared Cargo artifact and was excluded before execution. Corrected builds cleaned the Coral release package before each arm and required fresh library and driver artifacts. The original build records remain. Evidence and all raw first and warm values remain in workspace `tmp/browse-count-once-20261210/measurement/`.

After restoration, the complete Linux `npm test`, formatting, all-target Clippy, and all 144 browser cases passed. The browser command used one worker and no retry. Source and embedded assets stayed unchanged during each final command. The normal npm build changed the release executable; the later browser command kept it unchanged. The final 132 release inputs also match the earlier successful no-expiry Windows build inputs byte for byte. This is source correspondence, not a new final native build. The later candidate Windows qualification ran before restoration. It passed the complete library and four selected targets, including both retained property changes. Those new properties were not rerun natively after restoration. Records remain in workspace `tmp/browse-count-once-20261210/` and `tmp/browse-count-once-windows-20261210/`. No candidate was deployed and no user note changed.

## Windows navigation without cache expiry

The user requested removal of the automatic cache expiry. One native Windows comparison used the retained ten-second program as A and the program without time expiry as B. Four separate processes, fixtures, and Chrome contexts ran in A/B/B/A order. Each fixture had 2,000 primary notes, 200 translations, and ten 1 MiB attachments on a local Windows drive. No other build, test, benchmark, or profiler from this work ran during the measurement window.

The main measure starts at a trusted link click after at least 10.5 seconds with no application request. It ends when the complete requested content and drawer controls are visible, followed by two animation callbacks. Each program contributes two values per page. The table retains both values. Times are milliseconds.

| Page | A values | B values | A median | B median | Less time |
| --- | --- | --- | ---: | ---: | ---: |
| Subdirectory | 946.800, 764.500 | 129.300, 161.500 | 855.650 | 145.400 | 83.01% |
| Note | 879.900, 810.800 | 127.700, 163.800 | 845.350 | 145.750 | 82.76% |
| Vault root | 1361.400, 1128.700 | 113.100, 95.700 | 1245.050 | 104.400 | 91.61% |

All twelve main samples meet their recorded cache conditions. Application requests finish before each idle interval. No application request starts or remains pending during that interval. The main request is first after idle, has no refresh header, and returns network HTTP 200. The bound A source expires after ten seconds. The bound B source has no time expiry. Its three measured page handlers completed before the controls, with no refresh or write from that setup through each main request. This is source and request evidence for cache reuse. It is not instrumentation of every cache lookup.

Each main sample has a later visit to the same page through ordinary links. These controls keep the same cache. For A, the measured upper bound on cache age stays below ten seconds. For B, no refresh or write occurs. The medians below use the two values per program. They are separate from the idle results.

| Page | A warm median, ms | B warm median, ms | B time change |
| --- | ---: | ---: | ---: |
| Subdirectory | 127.500 | 119.350 | -6.39% |
| Note | 112.300 | 106.900 | -4.81% |
| Vault root | 93.200 | 96.850 | +3.92% |

The warm root values are slower for B in this small sample. No performance threshold selected this policy. It follows the user's refresh requirement. Two values per page and program do not establish stable tail latency or statistical confidence. These synthetic headless Chrome results do not measure production notes, a cold disk, physical display, or a 100x gain. Initial scans and reads after cache replacement still access disk.

The records retain all 120 link clicks, four initial loads, request headers, long tasks, complete main response bodies, and visible content. The same visible content matches at each schedule position across the four runs. Missing paint timestamps remain null and do not set the main metric. All child processes and streams closed. Each isolated server records SIGTERM and a null exit code. This is not a zero-exit shutdown check. Fixture inputs and executable hashes stayed unchanged. Temporary fixtures were removed. The launcher and native Node process returned actual zero exit codes.

An independent offline review recomputed all main and warm control values. It checked every saved main response body, the before and after input bindings, and visible content at each schedule position. It also checked the retained null paint values and the slower warm root result. The review adds no new product test or measurement.

Release Rust inputs differ only in `rust/web.rs`. Two embedded MCP text files also differ. Their hashes remain in the binding; this schedule sends no MCP request. All 96 embedded Web assets match. This compares the two complete executables. Evidence remains in workspace `tmp/no-expiry-navigation-method-20261210/` and `tmp/no-expiry-navigation-analysis-20261210/`.

The new rule passed the complete Linux `npm test`, formatting, and all-target Clippy. During `npm test`, only the invariant guide changed; the normal build also updated the binary. The later full browser attempt had one `page.reload` failure with `net::ERR_NETWORK_CHANGED`. The other 143 cases passed, including both waits beyond ten seconds. The unchanged failed case then passed in a selected run with one worker, no retries, and unchanged limits. A first selected command matched no tests because its filter was anchored incorrectly. All records remain. This is not a single complete browser-suite pass. The browser commands kept source, assets, and binary unchanged.

Native Windows passed the normal release build, formatting, all-target Clippy, the complete library, and the complete navigation-cache, cache-scope, and stale-document targets. Its 171 frozen inputs and five fresh executable artifacts match the retained records. This is selected native qualification, not the full Windows browser or test suite. Validation remains in `tmp/manual-read-cache-20261210/` and `tmp/manual-read-cache-windows-20261210/`. No candidate was deployed and no user note changed. The four broad goals remain incomplete.

## First-read diagnostic

A separate native Windows diagnostic used 2,000 primary notes and 200 translations. One instrumented process ran twelve serial internal App calls. Each route had two pairs of first and warm reads, with an explicit App refresh before each pair. Only the first document call started with an empty parsed-document cache.

| Route | First calls, ms | Warm calls, ms |
| --- | --- | --- |
| Document | 756.277, 515.059 | 8.427, 8.455 |
| Subdirectory | 623.770, 701.391 | 3.758, 3.914 |
| Root | 1096.535, 1090.489 | 0.772, 0.812 |

Each first call read all 2,200 Markdown files. Only the process-first call parsed all of them. Warm calls did not read or parse Markdown. Main-thread scan-directory self time was about 549 and 496 ms in the two first document calls. This includes waits for four scan workers. Worker rows record 2,220 root canonicalizations and root opens per first document call. Worker elapsed sums overlap each other and the main-thread wait. They do not measure CPU time or shares of request wall time.

The diagnostic supports further scan analysis. It includes instrumentation overhead and establishes no speed gain. Fixture preparation can warm operating-system caches. The frozen source includes the shared link index and earlier native-boundary fixes. It excludes the later search and trash fixes and test migrations. All six first/warm output size and digest pairs match. All refresh-to-end bounds are below ten seconds. The first instrumentation version was rejected after build and before execution because it changed root-open error conversion. The corrected version preserves that conversion. Evidence remains in workspace `tmp/first-read-profile-v2-20261210/`.

A separate scratch comparison raised the shared worker cap from four to eight. It used one A/B/B/A series on the saved combined source. Document first-call values were 763.2004 and 1023.5194 ms for A, and 729.3096 and 767.0443 ms for B. The aggregate time fell by 16.25%, but the samples overlap. The frozen rule required both B values below both A values. That condition failed; the other six conditions passed. The candidate was rejected. The live source keeps the cap of four.

An independent audit checked the builds, native input and executable bytes, all 252 output records, cache bounds, and aggregate rules. The largest refresh-to-end bound was 1.3610884 seconds. First-call aggregates use the two process values per variant. Warm aggregates use twenty samples per process and then the two process medians. There are only two first values per route and variant. This experiment does not establish HTTP or browser gains, statistical confidence, or 100x speed. The shared helper also affects other platforms. Evidence remains in `tmp/scan-cap8-matched-windows-20261210/` and `tmp/scan-cap8-independent-audit-20261210/`. The experiment was not repeated to seek a passing result.

An isolated Linux screen added a three-line early return when `wiki_targets` finds no literal `[[`. Two fixed corpora each used one A/B/B/A series. The plain corpus replaced every Wiki opener without changing file sizes. Its first note-call mean fell from 219.650202 to 114.843146 ms. Both candidate values were below both controls. However, six other ratios exceeded the preset 1.05 limit. The thirteen-condition rule rejected the candidate. The guard was not applied to live source, and the series was not repeated.

The independent audit checked all 504 saved full HTML bodies, eight fixture manifests, exits, source bindings, and serial intervals. Outputs match within each corpus and route. The largest refresh-to-end bound was 0.361506670 seconds. There are only two first values per variant and route. The plain and Wiki corpora are synthetic extremes. These direct App calls establish no Windows, HTTP, browser, production, cold-filesystem, or 100x result. Evidence remains in `tmp/wiki-target-guard-linux-screen-20261210/` and `tmp/wiki-target-guard-linux-independent-audit-20261210/`.

## Rejected URI encoding change

A new isolated native Windows candidate used the existing percent-encoding library. It replaced per-byte temporary strings and the path-component vector in two URI functions. The candidate would remove ten runtime lines. It was not applied to live source.

Two fresh native release builds used 172 frozen files each, including the same navigation driver. Only `rust/content.rs` differed between A and B. An untimed check compared encoded outputs for all 1,112,064 Unicode scalar values in fixed surrounding text. Their digest matched. Fixed reserved-character, Unicode, control-character, and slash cases also passed. This finite check and the identical escape sets support the change's output contract; they do not prove arbitrary application behavior.

One A/B/B/A series used 2,000 notes, 200 translations, and ten 1 MiB attachments. Each route had one refresh, one first call, and twenty warm calls. The rule required at least five percent less first-call time for both notes and subdirectories. Both B first values also had to be below both A values. Root first calls and every warm route could regress by at most five percent.

| Route | A first mean, ms | B first mean, ms | A mean of warm medians, ms | B mean of warm medians, ms |
| --- | ---: | ---: | ---: | ---: |
| Note | 984.933 | 1110.030 | 19.271 | 17.362 |
| Subdirectory | 606.008 | 607.618 | 8.404 | 7.277 |
| Root | 928.503 | 942.341 | 1.006 | 0.976 |

Note first values were 1154.4543 and 815.4116 ms for A, and 1184.2437 and 1035.8172 ms for B. Subdirectory first values were 634.3970 and 577.6181 ms for A, and 605.5891 and 609.6464 ms for B. Four conditions failed. The candidate is rejected. Do not change the rules or repeat this series to seek a pass. The variation does not establish a cause.

All 252 returned size and digest pairs match by route. Full HTML bodies were not retained. The maximum refresh-to-end bound was 1.5550335 seconds. The records bind native source, fresh artifacts, executed binaries, command exits, and fixture cleanup. These direct App calls do not establish HTTP, browser, production, cold-filesystem, statistical confidence, or 100x results. Evidence remains in workspace `tmp/uri-encoding-windows-screen-20261210/`.

## Rejected sibling description change

A later native Windows comparison removed the language-family description step for note-sidebar entries. Source review found that their consumers read only URI, title, relative path, order, and presence. The candidate retained the owned document type. It was not applied to live source.

Two fresh native release builds used the saved 170-file final Web/MCP source. A/B each added the same driver. Only one product line differed. One A/B/B/A series used the fixed 2,000-note fixture, 200 translations, and ten 1 MiB attachments. Each route had one refresh, one first call, and twenty warm calls. Full HTML writes occurred after each timer and could affect later samples.

Warm note time changed from 9.002725 to 8.667550 ms, or 3.72 percent less time. A process medians were 8.355950 and 9.649500 ms. B medians were 8.715000 and 8.620100 ms. The preset five-percent gain and strict separation rules both failed. Subdirectory and root conditions passed. Reject the candidate. Do not repeat the series to seek a pass.

The first dispatch attempt failed before creating any measurement record. PowerShell converted UTC strings to local `DateTime`, then compared local ticks with `UtcNow`. A separate amendment changed only that preflight guard to `DateTimeOffset`. A native conversion check and a Python timestamp check confirmed the cause and repair. The original freeze, failed attempt, and both builds remain unchanged. The amendment and complete series have separate bindings.

The offline audit passed 12,439 checks over 859 bound inputs. All 252 full HTML bodies are equal by route. Four manifests match all 2,211 independently rebuilt fixture file records. Native source, executable, output copies, actual exits, and serial intervals passed readback checks. The maximum refresh-to-execute-end bound was 1.222209500 seconds. The audit code came from a separate review agent; root completed its timestamp-amendment support and runner after the parallel service stopped. There was no further independent agent review of those additions.

Evidence remains in `tmp/sibling-description-matched-windows-20261210/`, `tmp/sibling-description-timestamp-amendment-20261210/`, and `tmp/sibling-description-independent-audit-20261210/`. These are internal App calls on one synthetic fixture. They establish no HTTP, browser, production, cold-filesystem, or 100x gain. Live runtime source remains unchanged.

## Shared link index performance

A native Windows profile placed both link-index constructors together at about one quarter of warm note-page time, but below half a percent of first-call time. These diagnostic elapsed spans exclude destruction. The matched comparison below uses uninstrumented internal `App::execute` calls.

Both builds use saved adjacent-target source. Only `rust/markdown.rs` and `rust/views.rs` differ. Later Web, MCP, and directory-error changes are absent. Four new processes and fixtures run in A/B/B/A order with 2,000 notes, 200 translations, and ten 1 MiB attachments. Each route uses one refresh, one first call, and twenty warm calls. Fixed fixture times permit complete HTML output digest comparisons. Setting those times opens metadata before timing, so this is not a cold-filesystem measurement.

The preset rule requires at least 5% less note time, both B note medians below both A note medians, and at most 5% more time for each directory route.

| Route | A warm median, ms | B warm median, ms | B/A |
| --- | ---: | ---: | ---: |
| Note | 12.062600 | 9.252075 | 0.767005 |
| Subdirectory | 3.650125 | 3.817600 | 1.045882 |
| Root | 0.784375 | 0.808050 | 1.030183 |

Each cell is the median of two process medians, each using all twenty warm samples. Note time fell by 23.30%. Both B note medians are below both A note medians. Subdirectory time rose by 4.59%, close to the preset 5% limit. Root time rose by 3.02%. All four retention conditions passed. First calls remain in the records but outside this metric. First document calls still took about 750 to 868 ms; this result does not establish a reduction in the main first-read cost.

The independent raw audit recomputed both median levels and the retention decision. Frozen/native source, executable, and build/run/output bindings passed. All 252 output byte counts and SHA256 records match for each route. Full HTML bodies were not saved for independent digest recomputation. All refresh-to-execute-end bounds are below ten seconds, at most 1.223005 seconds. The frozen serial source and conservative bounds support one refreshed read epoch per route. App epoch IDs are not exposed.

This four-process comparison does not establish HTTP or browser gains, production latency, statistical confidence for other workloads, lower peak memory, or 100x application speed. Do not multiply it by earlier cache or browser ratios. The older matched method was rejected before execution because different fixture times would change folder-version output. Its frozen record remains available. Profile evidence is in workspace `tmp/links-index-profile-v2-20261210/`. The matched method and raw results are in `tmp/shared-links-matched-windows-v2-20261210/`. The independent audit is in `tmp/shared-links-matched-independent-audit-20261210/`.

The saved source inventory counts 185 authored files and 47,547 physical lines, including 1,462 blank lines. It uses the existing source boundary and includes tracked and non-ignored untracked files. The Go and TS reference paths contain 17,529 lines. Some TS tests in those paths now call native Rust, so that path-based count is not a frozen-implementation count. The inventory is in `tmp/code-size-recount-shared-links-candidate-20261210.json`. It does not show a half-codebase reduction. The broad speed, deletion, historical-property, and whole-program proof targets remain incomplete.

## Windows browser results for adjacent Wiki targets

The retained backlink change skips repeated resolution of consecutive identical Wiki target strings within each source note. The previous target resets for every source. The resolver, target order, and family order stay the same. The change adds five runtime lines. The frozen binding says six; a separate line-count correction preserves that original evidence.

The native Windows comparison used 2,000 synthetic notes on local NTFS in A/B/B/A order. A was the retained ten-second cache program. B added the backlink change. Only `views.rs` differed among release source inputs. All 96 embedded assets matched. Each run used a new fixture, server, browser context, and random loopback origin. No build, test, probe, or other benchmark ran during the window.

The measure starts at a trusted product-link click. It ends after the expected content and drawer controls are visible, followed by two animation callbacks. Each run median uses all five normal repeated samples for that action. Each program value is the median of its two run medians.

| Action | Cache baseline A, ms | Adjacent targets B, ms | Time change |
| --- | ---: | ---: | ---: |
| Change subdirectory | 113.25 | 113.10 | -0.13% |
| Open note | 117.80 | 107.85 | -8.45% |
| Open root directory | 78.00 | 78.15 | +0.19% |

The rule set before the native build and timing required at least 5% less note time. Both B note run medians also had to be below both A note run medians. Directory and root time could each increase by at most 5%. All conditions passed. B note run medians were 107.60 and 108.10 ms; A values were 109.80 and 125.80 ms.

All 120 link samples and four root seeds remain. All twelve expired and twelve warm controls have independent request-clock checks. Normal repeated samples make no shared-cache-period claim. Twelve samples retain null paint values, and all four recorded long tasks remain. No page, console, observer, or cleanup error was recorded. All four server children exited and closed their streams with SIGTERM and null exit and close codes. The Node runner returned zero.

The independent offline audit passed all 922 checks. All 589 bound input paths and hashes matched before and after timing. Fixture scratch was removed. The audit checks saved file lists and hash records; it cannot read those removed bytes again. The raw records, frozen method, and binding remain in workspace `tmp/adjacent-wiki-navigation-method-20261210/`. Analysis remains in `tmp/adjacent-wiki-navigation-analysis-20261210/` and `tmp/adjacent-wiki-independent-analysis-20261210/`.

This experiment has two runs per program. It does not establish a confidence interval, tail latency, production-vault latency, or physical display timing. Do not multiply this gain by the earlier 15.43x original-versus-cache note result. The windows have different programs and conditions. Neither establishes a 100x application gain.

## Saved Windows browser results for the 10-second cache

In this native Windows comparison with 2,000 notes, opening a note changed from 3,574.10 to 231.70 ms. Opening the root directory changed from 6,789.40 to 143.45 ms. These values compare the complete candidate with the saved original program. They do not measure the cache change alone.

The comparison used separate 500-note and 2,000-note windows on local NTFS. Each size ran original, candidate, candidate, original. No build, test, probe, or other benchmark ran during either window. Each run used new data, a server, a browser and context, and a random loopback origin. Each program served its own embedded assets. Normal browser and server caches remained enabled. No Playwright routing was installed.

The main measure starts at a trusted click on a product link. It ends when the requested content and drawer controls are visible, followed by two animation callbacks. The table uses all five normal repeated samples per endpoint and run. Each program value is the median of its two run medians. This phase does not establish that the candidate requests stayed within one cache epoch. The original has no shared read epoch.

| Notes | Action | Original, ms | Candidate, ms | Original / candidate |
| ---: | --- | ---: | ---: | ---: |
| 500 | Change subdirectory | 897.90 | 128.60 | 6.98x |
| 500 | Open note | 1,024.70 | 139.15 | 7.36x |
| 500 | Open root directory | 1,714.40 | 114.15 | 15.02x |
| 2,000 | Change subdirectory | 3,095.80 | 245.15 | 12.63x |
| 2,000 | Open note | 3,574.10 | 231.70 | 15.43x |
| 2,000 | Open root directory | 6,789.40 | 143.45 | 47.33x |

The next table keeps the candidate's controlled reads separate. Each cell is the median of two samples, one from each candidate run. All 12 expired and 12 warm candidate samples satisfy their recorded cache conditions. Each expired sample followed 10.5 seconds with no application request. No application request was pending. Its main request was the first one after that interval. The response came from the network without an explicit refresh header. Each warm sample had no intervening reset. Its response headers arrived less than ten seconds after the earlier expired click began. Those two Node clock events give a conservative bound on cache age.

| Notes | Action | Candidate expired, ms | Candidate warm, ms |
| ---: | --- | ---: | ---: |
| 500 | Change subdirectory | 403.15 | 117.85 |
| 500 | Open note | 458.20 | 140.30 |
| 500 | Open root directory | 643.70 | 119.65 |
| 2,000 | Change subdirectory | 1,524.35 | 247.60 |
| 2,000 | Open note | 1,378.65 | 250.25 |
| 2,000 | Open root directory | 2,274.55 | 148.95 |

All 240 link samples and eight initial root seeds remain. No run or sample was retried or dropped. Seed, first-recorded, normal repeated, setup, expired, and warm values remain separate. Both control values are retained for each program. All link samples have the main ready measure. Paint entries remain null for all eight seeds. They also remain null in one first-recorded candidate sample and one candidate setup sample at 2,000 notes. The corrected offline audit matched saved inputs, executable hashes, fixture expectations, visible content, clock arithmetic, cache conditions, and aggregates. The first offline audit expected the page title inside the article. The title is outside the article, so the corrected audit no longer requires it in the article. Both audits remain.

All eight server records show child exit and closed output streams. Exit and close codes are null with SIGTERM. Both Node runners returned zero. Successful fixture scratch was removed. The fixture audit uses saved hashes and known fixture bytes; it cannot read those removed files.

These are local headless measurements with synthetic notes. They do not establish production-vault latency, cold startup, or physical display timing. No operating system cache reset was made. The two original 2,000-note root run medians were 5,939.50 and 7,639.30 ms. Alternating program order does not remove this drift. Two runs per program do not establish a stable confidence interval or tail estimate. These results do not establish a 100x gain for the full application.

Raw records remain in workspace `tmp/navigation-cache-performance-500-VCvYaQ/` and `tmp/navigation-cache-performance-2000-wOs9U4/`. The combined summary and analysis are in `tmp/windows-navigation-cache-performance/summary-both-windows-01.md` and `analysis-both-windows-01/`. `backend-binding.json` in the same directory identifies the saved original and the measured native cache candidate. The tables below describe earlier candidates and retain their own source and executable scope.

## Saved 01b6 Windows browser comparison

The retained candidate includes the Wiki target-cache guard and Windows byte-hash repair. The three byte-read simplifications from the rejected experiment were removed. The saved original executable was compared with candidate `01b6`. Each executable served its own embedded assets. No Playwright routing or asset replacement was installed. Normal HTTP cache behavior was enabled.

Separate 500-note and 2,000-note windows used original/candidate/candidate/original order. No build, test, probe, or other benchmark ran during either window. Every run used a new synthetic NTFS fixture, process, browser context, and random loopback origin. After one root seed, six link cycles opened the subdirectory, note, and root. Cycle zero was recorded separately. Each run median uses all five remaining warm samples for one action.

The table gives the median of the two warm run medians for each program. The metric starts at a trusted click. It ends after complete content and drawer controls are visible, followed by two animation callbacks.

| Notes | Action | Original, ms | Saved 01b6, ms | Original / candidate |
| ---: | --- | ---: | ---: | ---: |
| 500 | Change subdirectory | 453.60 | 281.70 | 1.61x |
| 500 | Open note | 549.85 | 289.00 | 1.90x |
| 500 | Open root directory | 908.45 | 474.45 | 1.91x |
| 2,000 | Change subdirectory | 1,520.95 | 867.85 | 1.75x |
| 2,000 | Open note | 1,700.25 | 859.60 | 1.98x |
| 2,000 | Open root directory | 3,241.90 | 1,815.50 | 1.79x |

Each size retains all 72 link samples, 60 warm samples, and four root seeds. All link samples passed the recorded HTTP and readiness checks. All warm samples have the main ready metric. At 500 notes, paint entries are missing in two first-recorded samples and all four seeds. At 2,000 notes, they are missing in one warm sample and three seeds. First-paint and first-contentful-paint have the same missing counts; these values remain null.

Page, console, observer, and cleanup errors were empty. Saved fixture checks report unchanged bytes. The offline audits matched the raw run files and rebuilt every metric from raw navigation, click, paint, and readiness records. They then recomputed all warm run medians and both aggregate tables. All eight server records show process exit and closed output streams. Their exit codes are null and their exit signals are SIGTERM; only the Node runner has a recorded exit code of zero.

Both timing windows used native Windows candidate SHA256 `01b6f74f745b939bf40c13609fe70bdad2a4b3adea7753ed1dc4450bfb0bc58b`. Its release build, all-target Clippy, full library tests, and full history properties passed. That validation did not rerun freshness or ACL probes. It did not execute snapshot, cache-scope, stale-document, read, Web-read, or runtime targets. Clippy compiled those targets. Earlier probe results retain their original binary identities.

Each program has two runs and ten related warm samples per action at each size. Run medians varied. These samples do not establish a stable confidence interval or tail estimate. The headless local fixtures and warm caches do not establish production-vault latency or cold startup. Animation callbacks do not prove physical display or stable pixels. The results do not establish a 100x application gain or isolate the Wiki guard's cost.

Raw records remain in workspace `tmp/final-overall-navigation-500-pBTVN3/` and `tmp/final-overall-navigation-2000-5vTLi9/`. Independent CSV files, results, and hash manifests remain in `tmp/windows-final-overall-navigation/analysis-500/` and `analysis-2000/`. Keep these windows separate from the earlier `b229`, rejected byte-read, routed icon, and scan-gate experiments.

## Earlier repaired Windows browser comparison

An earlier native Windows comparison used the saved original program and the repaired `b229` build. This repaired build predates the Wiki target-cache correction and the byte-read simplification. It does not measure the current source candidate. Each program served its own embedded assets. No Playwright routing or asset replacement was installed. Normal HTTP cache behavior was enabled.

The order was original/repaired/repaired/original. Every run used a new synthetic 2,000-note NTFS fixture, process, browser context, and random loopback origin. After one root seed, six link cycles opened the subdirectory, note, and root. Cycle zero was recorded separately. Each warm run median uses the other five cycles. The table gives the median of the two warm run medians for trusted click to complete visible content and drawer controls, followed by two animation callbacks.

| Action | Original, ms | Repaired b229, ms | Original / repaired |
| --- | ---: | ---: | ---: |
| Change subdirectory | 3,219.55 | 1,632.00 | 1.97x |
| Open note | 3,418.65 | 1,551.90 | 2.20x |
| Open root directory | 6,248.10 | 3,132.15 | 1.99x |

All 72 link samples and four root seeds passed the recorded HTTP and readiness checks. All 60 warm samples have ready and paint entries. Page, console, and cleanup errors were empty. Input bytes stayed unchanged. All four servers exited and closed their output streams. Scratch data was removed. An independent offline audit matched the four raw run records and recomputed every reported warm metric.

Each program has two runs and ten related warm samples per action. Run medians varied. These samples do not establish a stable confidence interval or tail estimate. The headless local fixture and warm caches do not establish production-vault latency or cold startup. Animation callbacks do not prove physical display or stable pixels. These results must not be combined with the routed icon experiment or the older scan-gate tables.

## Changes

- Document copies share their source and body allocations. Scans and language groups no longer copy all body bytes.
- An unchanged body computes its Wiki targets once. Backlinks and link checks use that result. The cache retains its source body. A public clone with replaced text parses its current body without changing the shared cache. Loading changed file bytes creates new text and new derived caches.
- Backlink checks skip consecutive identical target strings within one source. A new source starts with no previous target. Other target strings still use the existing resolver.
- App read requests share immutable scans until the read cache is replaced. Direct Registry request scopes share scans only within one request. Link resolution borrows the selected document instead of copying its metadata for each link.
- Listings select a directory or page before they build language descriptions. Counts use primary-document references. Note pages build descriptions only for their directory sidebar. Returned fields, warnings, order, and file checks remain the same.
- On Windows, an uncached content read reads and hashes file bytes before it can reuse a parsed document. Matching file identity and timestamps cannot establish that bytes are unchanged. Reparse points keep the byte-read path and its existing path checks.
- Windows reads size, time, and identity through one file handle. Snapshot walking reuses that metadata for ordinary files. Directories, reparse points, and failed native queries keep the metadata fallback. Path checks remain active. Computing a Windows directory version hashes file bytes. Cached directory listings can reuse that version within the read-cache period. Other platforms keep their existing digest cache rules. Mutation guards still compute a full snapshot from file bytes. Large attachments use stream reads.
- On Windows, a root scan can process entries in up to four worker threads. Each worker scans its subtrees in sequence. Other platforms use the serial scan. Root results keep entry order before the global document sort and language grouping.
- A directory request can compute snapshots of child folders in up to four worker threads. Each worker handles a contiguous group of entries. Results retain entry order before the final natural sort. Failed thread creation falls back to the calling thread. The limit applies to each request, not to all requests together.
- Parsed document caches use both the vault ID and physical path. A cache hit also requires the exact requested relative path. A different context reparses and replaces that entry. New direct public-API and Unix router properties failed before this guard and passed after it. They cover nested root changes for one ID, exact content and identity, and path search terms. The current-cache comparison measures the complete candidate with this guard; see [invariants and verification](invariants.md).
- Cache fills check the same file handle before and after a read. Parsed-document fills also compare both stamps with the initial lookup. Replacing a vault root must not leave text or digests cached under another root's stamp.
- Natural sorting borrows digit ranges. Document sorting uses consistent path-component keys, including index-file precedence.
- Markdown rendering uses increasing heading suffixes, original HTML byte offsets, and one forward pass for Wiki and math edits. Protection masks are built when the syntax needs them.
- Editor changes update the Unicode character count from the changed ranges. Line counts use CodeMirror state. Dirty checks compare the editable fields with their saved values.
- Normal HTTP CLI startup binds the listen address before it opens application data. An occupied port must fail without data writes or a startup banner. The separate desktop entry point retains its earlier initialization order.

## Windows HTTP results

Native Windows Node and the Rust program ran on local NTFS. Each fixture contained ten folders and ten 1 MiB attachments. Each note contained 15 sections, code, and Wiki links. The 500-note fixture had 50 additional translations. The 2,000-note fixture had 200 additional translations.

The paired comparison used the saved original program, the folder-worker candidate, and the saved root-scan candidate. Each size ran in original/prior/scan/scan/prior/original order. Every run used a new fixture. Each endpoint had one first request and five warm requests. No build, test, or other benchmark ran in parallel. The table gives the median of the two warm medians per program.

| Notes | Request | Original, ms | Folder prior, ms | Saved scan, ms | Original / scan | Prior / scan |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 500 | Change subdirectory | 308.10 | 64.40 | 47.10 | 6.54x | 1.37x |
| 500 | Open note | 357.35 | 47.25 | 39.55 | 9.04x | 1.19x |
| 500 | Open root directory | 589.70 | 132.30 | 109.20 | 5.40x | 1.21x |
| 2,000 | Change subdirectory | 1,217.15 | 134.70 | 93.05 | 13.08x | 1.45x |
| 2,000 | Open note | 1,943.25 | 135.25 | 93.50 | 20.78x | 1.45x |
| 2,000 | Open root directory | 2,275.00 | 430.65 | 390.35 | 5.83x | 1.10x |

The archived scan gate candidate enabled root-scan workers only on Windows. Its later native executable passed that candidate's checks. Its entire file differed from the measured scan executable only inside the four-byte PE COFF build timestamp. All other bytes, including code and resources, were equal. The timestamp mapping was checked separately. The table records measurements of the saved scan executable. Neither that mapping nor these timings apply to the later Windows byte-hash repair.

A first endpoint request can follow other requests that warmed the same caches. It is not a system cold-start measurement. Times include the HTTP request and response read. They exclude browser layout and paint. Individual warm samples were not saved in this older HTTP window. All endpoint response byte counts matched. Equal counts do not prove equal bytes.

Separate same-fixture comparisons checked the folder prior against the archived Linux scan gate candidate, and the saved scan against the archived Windows scan gate candidate. Each program received 53 requests over 52 distinct Web and API routes. Cases included damaged language groups, translations across directories, similar path prefixes, and initial or exhausted pages. Status codes and normalized response SHA256 values matched. Only the random editor-style nonce was normalized. Note and attachment bytes stayed unchanged. These finite checks do not establish equality for all inputs.

The archived Windows scan gate candidate passed 22 freshness checks. The fixture had seven visible child directories, so browse used the worker path. Cases included same-size writes with restored modification times, atomic replacement, deletion and recreation, search updates, and backlink updates. These checks did not explicitly restore both `ChangeTime` and `LastWriteTime` with `SetFileInformationByHandle`. Retained-writer schedules included writes without a flush or handle close. HTTP checks ran before a separate metadata observer. Attachments also changed the directory version. Junctions could not expose outside files through reads, search, or cached folder snapshots. File-symlink creation failed with `EPERM`, so that case was skipped.

A later native NTFS check restored both times after a same-size write. The complete production stamp matched its old value while the bytes changed. The retained candidate server returned the old document and version twice. Download and a new server returned the new bytes. The saved original program returned the new document in its retained server. Stamp equality cannot authorize Windows content-cache reuse. The repair reads and hashes document bytes and does not reuse directory digests from matching stamps.

A separate ACL check of the archived scan gate candidate also used seven visible child directories. It first loaded a note and folder into the caches. It then denied the current user ReadData while leaving ReadAttributes available. The first HTTP browse returned 500. The following document read returned 404 without the cached body. A later direct byte read confirmed that the deny rule took effect. Restoring the exact original ACL restored both HTTP requests to 200. A parent Traverse deny could not block direct reads with the current token, so that boundary remains untested. These results apply to this local NTFS setup and the tested schedules. They do not establish atomic snapshots during external changes.

The archived candidate validated every descendant file for each root page. That page was slower than a subdirectory or note request. A native Windows probe rejected a faster bulk-directory approach. After an unflushed write returned while its handle stayed open, bulk enumeration could still return the old size and timestamps. A direct file query saw the new values. The source keeps direct per-file metadata checks. The separate time-restoration counterexample also requires Windows content reads to check the bytes.

## Windows browser results

These saved browser measurements also predate the Windows byte-hash repair. They do not establish the repaired candidate's latency.

A separate native Chrome 158 comparison used the same three saved Windows programs and the same alternating order. Every run used new NTFS data and a new browser context. After an initial root load, six cycles followed actual links to a subdirectory, a note, and the root breadcrumb. The first cycle was recorded separately. Each warm run median uses the other five cycles. All raw samples remain in the reports. No build, test, probe, or other benchmark ran during either size's window.

The endpoint is the time from a trusted click to visible expected content and drawer controls, followed by two animation callbacks. The script checked the destination URL, click marker, ten root rows, the expected primary-note rows, and fifteen headings and code blocks. The table gives the median of two warm run medians. These callbacks do not prove that a physical display showed stable pixels.

| Notes | Action | Original, ms | Folder prior, ms | Saved scan, ms | Original / scan | Prior / scan |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 500 | Change subdirectory | 450.25 | 127.20 | 110.70 | 4.07x | 1.15x |
| 500 | Open note | 476.70 | 135.45 | 118.30 | 4.03x | 1.14x |
| 500 | Open root directory | 842.05 | 226.55 | 210.55 | 4.00x | 1.08x |
| 2,000 | Change subdirectory | 1,896.65 | 321.55 | 219.30 | 8.65x | 1.47x |
| 2,000 | Open note | 1,992.80 | 328.85 | 229.50 | 8.68x | 1.43x |
| 2,000 | Open root directory | 4,075.10 | 674.70 | 560.90 | 7.27x | 1.20x |

All 108 recorded clicks at each size passed the content and readiness checks. Each size has 90 warm samples. Paint entries were present for all 90 warm samples at 2,000 notes and 86 at 500 notes. Missing entries remain null. They were not replaced with zero. The ready-time table has complete coverage. Input bytes stayed unchanged, child processes exited, and scratch data was removed. An independent audit checked all 2,000-note raw records. A separate author audit checked the 500-note raw records and both aggregate tables.

These results use synthetic data and warm application caches. They do not measure production-vault latency or cold startup. Two runs per program do not establish a stable confidence interval. HTTP and browser windows are separate experiments. Do not multiply their ratios or attribute all original-to-scan gains to root-scan workers.

## Initial icon template experiment

A scratch frontend candidate used SVG templates for the first icon pass. It was not adopted. Production keeps `createIcons`. A DOM oracle passed 48 exact cases. These cases support equality only for the tested inputs and fallback boundaries. They do not prove equality for arbitrary HTML. Initial JavaScript grew from 37,122 to 37,797 bytes: 675 bytes or 1.82%.

One native Windows comparison used the same repaired backend for both frontend variants. The order was control/candidate/candidate/control. Each run used a new synthetic 2,000-note fixture, process, browser context, and random loopback origin. The table gives the median of two warm run medians for trusted click to ready. Each run median uses five samples. Ready uses the same visible-content and two-animation-callback rule as the browser tables above.

| Action | Control, ms | Candidate, ms | Change | Click-to-responseStart change, ms |
| --- | ---: | ---: | ---: | ---: |
| Change subdirectory | 1,349.15 | 1,309.15 | -2.96% | -38.10 |
| Open note | 1,277.80 | 1,193.30 | -6.61% | -76.55 |
| Open root directory | 2,835.75 | 2,778.95 | -2.00% | -58.35 |

The total decreases were 40.00, 84.50, and 56.80 ms. The changes before responseStart were close to those totals. ResponseStart includes more than server processing. The experiment cannot assign these differences to icons. Separately aggregated medians do not add, so subtracting these changes does not give an icon cost.

Each variant has only two runs and ten related warm samples per action. These values do not establish significance, a stable tail estimate, or a stable confidence interval. Both variants used the same static routing. Routing disabled HTTP cache, so this is not a natural-cache baseline. All 72 link samples and four root seeds remain in the local reports. No sample was removed. The limited result does not justify the added code and bytes.

Ready values cover all 60 warm samples. Paint and first-contentful-paint entries are each missing in 26 warm samples. They remain null. This experiment does not establish paint latency.

## Byte-read simplification experiment

A later native Windows test compared the saved `b229` control with a combined `b88` candidate. The candidate included both the Wiki body-source cache guard and three byte-read changes. Those changes used exact raw-byte equality for cache reuse and removed the extra before/after stamp checks around Windows reads. Initial stamps and path checks remained. This comparison does not isolate the byte-read changes.

The synthetic 2,000-note test used control/candidate/candidate/control order. Each run had a new fixture, process, browser context, and random loopback origin. Each executable served its own assets. No Playwright routing was installed. Normal HTTP cache behavior was enabled. The table gives the median of two warm run medians for the same click-to-ready rule. Each run median uses all five warm samples for that action.

| Action | Control, ms | Combined candidate, ms | Change |
| --- | ---: | ---: | ---: |
| Change subdirectory | 859.70 | 986.35 | +14.73% |
| Open note | 850.65 | 898.85 | +5.67% |
| Open root directory | 1,774.15 | 2,075.25 | +16.97% |

The candidate's second run was slower than its first. Its run medians were 826.00 and 1,146.70 ms for the subdirectory, 858.70 and 939.00 ms for the note, and 1,808.40 and 2,342.10 ms for the root. The cause of this variation is not established. The difference cannot be assigned to the byte-read changes alone. This finite result does not support their adoption. The three byte-read changes were withdrawn. The Wiki guard remains.

All 72 link samples and four root seeds passed the recorded HTTP and readiness checks. All 60 warm samples have ready values. One warm sample lacks paint entries, which remain null. Page, console, and cleanup errors were empty. Fixture files stayed unchanged. All servers exited and closed their output streams. Scratch was removed. An independent offline audit matched the raw runs and recomputed the warm metrics. Two runs and ten related warm samples per program and action do not establish a stable tail estimate or confidence interval. The shared observer and animation callbacks do not prove physical display or stable pixels.

## Backlink target deduplication experiment

A later Windows experiment added a set of raw Wiki targets for each source note. Repeated targets skipped repeated link resolution. The control was the ten-second cache candidate. Both programs used their own embedded assets and normal HTTP caching. Each 2,000-note window used control/candidate/candidate/control order with a new fixture and process per run.

In the repeated-target fixture, proven warm note click-to-ready changed from 170.40 to 158.20 ms. The corresponding HTTP-to-headers value changed from 35.65 to 23.40 ms. Proven warm directory and root times increased from 169.10 to 181.10 ms and from 109.60 to 117.30 ms. Ordinary repeated navigation also increased for all three actions. One candidate run was slower across the actions. These results do not establish a stable overall gain or identify the cause of the variation.

A second fixture gave each repeated link a distinct fragment. This kept the resolved note fixed while making all 15 raw targets distinct. Its main comparison could not be established. One candidate idle interval lasted 10,499.916 ms, below the method's fixed 10,500 ms threshold. The following expired and warm note samples remain unverified. Ordinary repeated times decreased in this window, but one control run was slower across the actions. Those samples do not establish a proven cache-hit comparison.

The offline audits retained all 120 links, four seeds, and 24 controlled samples in each window. Both audits passed their integrity checks. Only the first window met the main comparison gate. Some paint values remain null. All servers exited and closed their streams with SIGTERM and null exit codes. These are two-run-per-program synthetic measurements, not production latency or stable tail estimates.

The set was removed because the results did not show a stable gain. This decision does not assign the timing variation to the set's lookup or allocation cost. The backlink property remains. It checks fixed source-family order, repeated targets, language versions, self-links, and code-only decoys through real document pages. The saved experimental executable and local solver model describe the withdrawn source. They do not describe an adopted optimization.

After removal, the retained source passed Linux `npm run build`, standard `npm test`, formatting, and all-target Clippy. The test run also included twelve new Unix cached-read permission schedules and sixteen incomplete-scan relocation fixtures. These test additions do not change production behavior. No new native Windows or full browser check was run for them. The earlier cache measurements retain their saved source scope.

## Root-path-first resolver experiment

A later resolver candidate tried the vault-root path before other Wiki lookups. It was withdrawn before performance measurement. The benchmark has no root `00.md`. All fifteen Wiki targets in each note resolve through its local directory. The assumed root-hit workload therefore did not apply. No performance comparison was run for this candidate.

The resolver was restored to the exact retained source. The new resolver-priority property remains. It checks 864 real resolver results in twelve filesystem fixtures and both document orders. Fixed expected paths cover Wiki and relative-link priority, raw and decoded names, aliases, current-note targets, and missing targets.

The resolver candidate passed all 144 Linux browser cases before withdrawal. That run preceded the five-line adjacent-target change. The later adjacent candidate has the separate checks described below. The withdrawal record remains in workspace `tmp/root-path-first-candidate-20261210/withdrawal.json`.

## Module preload experiment

A later experiment added head links for the client module and its static import. Editor and math modules kept their dynamic imports. Both arms used the ten-second cache. A separate Windows run used 2,000 notes in A/B/B/A order. Every endpoint had five normal repeated samples per run. Each value below is the median of two run medians.

| Action | Cache baseline, ms | Preload candidate, ms | Time change |
| --- | ---: | ---: | ---: |
| Open directory | 111.60 | 116.35 | +4.26% |
| Open note | 116.25 | 110.70 | -4.77% |
| Open root | 78.45 | 91.65 | +16.83% |

The rule set before timing required at least 5% less time for all three actions. Both candidate run medians also had to beat both baseline run medians for notes and directories. Neither condition passed. The preload code was removed. These results do not establish the cause of the variation. Do not combine them with the earlier original-versus-cache results.

The offline audit and a separate raw-sample calculation agreed. All 120 links and four seeds remain. Page, console, observer, and cleanup errors were empty. Input hashes stayed unchanged. The last baseline root control idled for 10,499.7487 ms, below the fixed 10,500 ms threshold. Its expired and warm samples remain unverified. Root controlled comparisons are therefore unavailable. Other controls retain eleven proven expired and eleven proven warm samples. First paint and FCP each remain null in six samples. Server exit codes remain null with SIGTERM signals. Temporary fixtures were removed.

The candidate passed Linux build, standard tests, formatting, Clippy, and the full 144-case browser suite before withdrawal. Native Windows release build, Clippy, and the complete library, runtime-property, and Markdown-property targets also passed. Windows Rust embedded Linux-generated assets. This did not validate a native Windows asset build. These checks retain their candidate source scope. The timing method, results, audit, and withdrawal record remain in workspace `tmp/modulepreload-navigation-method-v2-20261209/`, `tmp/modulepreload-navigation-analysis-v2-20261209/`, and `tmp/modulepreload-retirement-20261209/`.

After withdrawal, Linux build, standard tests, formatting, and all-target Clippy passed. Nine selected browser cases passed with one worker and no retries. They checked reload after external note and directory changes, drawer state, reading, formulas, and local assets. This was not another full browser run. The resource rebuild removed only the generated preload file. All other embedded assets matched the cache baseline. All runtime inputs in its qualification manifest also matched. A separate discovery check found the same 162 input paths. This comparison is not a new native Windows build or timing. Logs and input maps remain in workspace `tmp/modulepreload-withdrawal-validation-20261209/`. Later report edits change documents only.

## Deferred menu icon experiment

A later candidate kept closed menu icons as placeholders until the first open. Lucide still generated the SVG elements. Copy feedback restored icons only within its button. The candidate passed selected browser cases for mouse, keyboard, and programmatic menu opening, node reuse, and copy feedback. The first group had one new-test failure because its role locator excluded a closed menu. Only that locator changed, and the new test then passed. This was not a full browser run.

A normal Windows release build embedded the Linux-generated assets. The only release input difference from the cache baseline was `client.js`. The same 2,000-note fixture ran in A/B/B/A order. Each value below is the median of two run medians, with all five normal repeated values per endpoint and run.

| Action | Cache baseline, ms | Deferred icons, ms | Time change |
| --- | ---: | ---: | ---: |
| Open directory | 111.30 | 104.15 | -6.42% |
| Open note | 109.90 | 117.15 | +6.60% |
| Open root | 85.45 | 93.90 | +9.89% |

The rule set before timing required at least 5% less time for notes and directories, with both candidate run medians below both baseline run medians. Root time could increase by at most 5%. The note and root conditions failed. The candidate and its added browser test were withdrawn. These samples do not establish a stable slowdown or explain the variation.

The independent analysis and a separate raw calculation agreed. All 120 links and four seeds remain. All twelve expired and twelve warm controls have complete proofs. The idle timer reached the same 10,500 ms lower bound through a deadline loop. This change did not alter normal navigation. Ordinary repeated values do not claim a shared cache epoch. Eight samples have null first paint and FCP values. No page, console, observer, or cleanup error was recorded. Server exit codes remain null with SIGTERM signals. Bound inputs and fixture bytes stayed unchanged, and temporary fixtures were removed.

After withdrawal, standard Linux tests, formatting, all-target Clippy, the optional Go suite, and selected browser checks passed. The standard command rebuilt the program. Current runtime and embedded inputs match the retained cache release; documents and tests differ. This source comparison is not a new native Windows build. Method, analysis, and withdrawal evidence remain in workspace `tmp/lazy-menu-icons-navigation-method-20261210/`, `tmp/lazy-menu-icons-navigation-analysis-20261210/`, and `tmp/lazy-menu-icons-withdrawal-validation-20261210/`.

## Linux results

The first root-scan variant enabled workers on both platforms. It regressed on Linux. All six 2,000-note endpoints were slower than the folder prior. Note time rose from 38.80 to 56.95 ms, subdirectory time from 32.30 to 39.60 ms, and root time from 31.35 to 38.40 ms. The 500-note concurrent requests also regressed. Those results caused the Windows-only gate. They are not results for the final source.

The final Linux program uses serial scans and retains folder workers. It ran under WSL against the folder prior and saved original program. Each size used original/prior/current/current/prior/original order in a separate exclusive window. Fixture sizes and sampling matched the Windows HTTP comparison. Each run used separate data. All five raw warm samples per endpoint remain in the reports. The table gives the median of the two warm medians per program.

| Notes | Request | Original, ms | Folder prior, ms | Current, ms | Original / current | Prior / current |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 500 | Change subdirectory | 36.35 | 15.65 | 17.15 | 2.12x | 0.91x |
| 500 | Open note | 103.60 | 18.10 | 18.15 | 5.71x | 1.00x |
| 500 | Open root directory | 53.20 | 14.80 | 13.50 | 3.94x | 1.10x |
| 2,000 | Change subdirectory | 139.65 | 38.30 | 38.90 | 3.59x | 0.98x |
| 2,000 | Open note | 356.35 | 47.75 | 42.70 | 8.35x | 1.12x |
| 2,000 | Open root directory | 174.90 | 33.60 | 35.85 | 4.88x | 0.94x |

Response byte counts matched for all measured endpoints. These times measure HTTP requests and response reads. They exclude browser layout and paint. They are not directly comparable with native Windows times. The paired runs and concurrent samples remain in the local report. Their variation does not establish exact performance equality with the folder prior.

The 500-note subdirectory median was 9.6% slower than the folder prior. The 2,000-note root median was 6.7% slower. With concurrent document, version, and search requests at 2,000 notes, the search samples were 298.3 and 114.9 ms. Their median was 206.60 ms, compared with 88.30 ms for the folder prior. Concurrent document and version medians also rose from 72.35 to 97.10 ms and from 59.45 to 76.60 ms. These few samples show a remaining performance concern. They do not identify its cause. The gate removes Linux root-scan workers, but it does not establish that all Linux paths avoid regressions.

A separate concurrent experiment checked that concern with more samples. It used only the folder prior and final Linux program at 2,000 notes. The order was prior/current/current/prior, repeated three times. Each run used a new process and fixture. After the same six-endpoint warm-up, each run made twenty batches of three concurrent requests. Each program has six runs and 120 samples per endpoint. All samples remain in the reports.

| Concurrent request | Prior median of run medians, ms | Current median of run medians, ms | Prior pooled p95, ms | Current pooled p95, ms |
| --- | ---: | ---: | ---: | ---: |
| Open note | 55.58 | 67.00 | 76.70 | 81.20 |
| Version check | 41.25 | 48.75 | 54.30 | 60.70 |
| Search | 61.88 | 73.78 | 80.20 | 87.60 |

The three medians of run medians rose by 20.6%, 18.2%, and 19.2%. The earlier 298.3 ms search sample did not recur in this window. Its absence does not remove the earlier result or the repeated regression. The p95 uses nearest rank over each program's 120 samples. Those samples share six processes and fixtures. They are not 120 independent runs. Response sizes matched, all child processes exited, and all scratch directories were removed. This experiment does not identify the cause of the regression. A source review found no new scan threads or filesystem checks on these three Linux routes.

A later isolated experiment changed serial scans to consume their entry vector. The control kept the scan gate source. The test patch changed only entry ownership at the shared loop. It kept the same reads, checks, locks, and worker policy. Neither variant included the later clipboard correction. Both passed Rust checks and a comparison of 53 requests over 52 routes. The patch was not applied to the main source.

Each of the 500-note and 2,000-note tests used control/patch/patch/control order three times. Each program had six fresh processes and 120 concurrent samples per endpoint at each size. No other build, test, or probe ran during this window. All 1,440 concurrent, 720 warm, and 144 first samples remain in the reports. File hashes matched before and after each run. Reading these hashes before startup warmed the OS file cache. The first samples are not cold-start measurements.

| Notes | Concurrent request | Control median of run medians, ms | Patch median of run medians, ms | Control pooled p95, ms | Patch pooled p95, ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 500 | Open note | 14.60 | 14.60 | 19.0 | 19.6 |
| 500 | Version check | 9.00 | 9.20 | 13.4 | 13.1 |
| 500 | Search | 14.90 | 15.05 | 19.0 | 20.6 |
| 2,000 | Open note | 61.35 | 60.23 | 107.3 | 115.8 |
| 2,000 | Version check | 46.68 | 42.33 | 80.6 | 90.8 |
| 2,000 | Search | 68.20 | 66.88 | 118.4 | 132.3 |

The patch gave no clear gain at 500 notes. At 2,000 notes, the note and search medians improved by less than 2%, while all three p95 values rose. The runs varied. This evidence does not justify the patch or identify the cause of the earlier regression. The main source keeps the scan gate. The first attempt reused a Cargo output from the wrong source path. Its patch checks are invalid. A separate target directory forced a fresh patch build for all results above. Original records remain in `tmp/scan-owned-entry-experiment/` in the workspace.

## Rendering and editing results

The original and earlier optimized Linux programs served the same read-only Markdown fixtures through `/api/preview`. Each program ran five times per fixture, in alternating order. The table gives median request times. All six fixtures produced matching HTML SHA256 values between the programs.

| Fixture | Before, ms | After, ms | Ratio |
| --- | ---: | ---: | ---: |
| Ordinary 210 kB article | 30.509 | 22.285 | 1.37x |
| 5,000 inline HTML elements | 175.282 | 57.810 | 3.03x |
| 5,000 repeated headings | 1,375.550 | 12.570 | 109.43x |
| 10,000 Wiki links | 111.170 | 57.146 | 1.95x |
| 2,000 links with large target documents | 115.185 | 15.067 | 7.64x |
| 200 highlighted code blocks | 40.126 | 37.370 | 1.07x |

This earlier repeated-heading fixture was 109.43x faster. The rendering workload was not rerun on the final candidate. These results do not establish a 100x gain for the application.

A separate Chromium check dispatched changes in a document with 1,000,000 UTF-16 units. It used 200 samples per program in old/new/new/old order. The median changed from 74.1 to 16.1 ms. The 95th percentile changed from 122.6 to 29.1 ms. Other builds ran during this check. This measures synchronous editor dispatch, not complete user input latency.

The tests also found three old correctness failures: a cycle in document order, a Unicode HTML boundary that hid a later Wiki link, and overlapping Wiki/math edits that returned HTTP 500. Generated tests now cover those cases. Shared-root tests found another old failure: one vault could receive another vault's cached URI and search path.

## Reproduce the request workload

Run from `sys/`. First save a baseline executable, then build the changed source. Set `TMPDIR` to a separate workspace directory on Linux. On Windows, use a local NTFS temporary directory and a native executable.

```sh
node scripts/benchmark.mjs --binary ../output/baseline/coral --notes 500 --output ../output/performance/old-500.json
node scripts/benchmark.mjs --binary dist/coral --notes 500 --output ../output/performance/new-500.json
```

Repeat with 2,000 notes and reverse the program order. The script accepts 10 to 10,000 notes. The output includes first and warm times, response byte counts, and concurrent request times. It also measures the vault root directory, where every child folder needs a version. The optional `--browser` mode checks a separate reading fixture. It was not part of the request tables above.

The ignored Rust render benchmark can be run separately:

```sh
cargo test --release --test markdown_performance -- --ignored --nocapture
```

## Verification and remaining targets

The adjacent-target source passed the standard Linux `npm test`, Rust formatting, and all-target Clippy. Five selected navigation, math, drawer, and local-asset browser cases passed. Six more cases checked reloads, bilingual backlinks, and language-version previews. Both browser runs used one worker and no retries. After the stdio migration below, the standard Linux command passed all Rust targets and 193 TypeScript tests without skips. The existing render benchmark stayed ignored. The complete browser suite then passed all 144 cases with one worker, no retries, and unchanged time limits. Source, embedded assets, and the release binary stayed unchanged during each final command. These results are in workspace `tmp/adjacent-wiki-final-validation-20261210/`. Later report edits change documents only. Native Windows passed the normal release build, all-target Clippy, the full library, and complete Markdown, static-asset, history, and language property targets. All nineteen commands returned actual zero exit codes. A separate audit passed 902 checks. All 96 embedded assets matched A; this does not validate a native Windows JavaScript build. Evidence remains in workspace `tmp/adjacent-wiki-linux-validation-20261210/` and `tmp/adjacent-wiki-windows-validation-20261210/`.

The earlier root-path-first native attempt returned null command exit codes and ran no tests. It is failed evidence, not qualification. The repaired adjacent run reused only dependencies from that isolated Cargo target. It removed and rebuilt Coral artifacts from the new frozen source. The build records show `fresh: false` for Coral artifacts. The failed records and retained binaries remain unchanged.

The earlier cache source passed the standard Linux `npm test`, including the reading, formatting, compiler-probe, and Linux account properties. Rust formatting and all-target Clippy also passed. The first full browser run passed 140 of 144 cases. A selected follow-up passed the mouse-selection case and all eight motion cases. A later exclusive Linux browser run passed all 144 cases with one worker, no retries, and unchanged time limits. Source, embedded assets, and the release binary stayed unchanged during that run. The earlier failures remain recorded. The measured native Windows cache candidate passed release build, formatting, Clippy, full library tests, and five selected integration targets. A later native library run also passed the independent ten-second boundary test. The real Chrome reload smoke passed. These finite checks do not establish every filesystem or browser schedule. See [invariants and verification](invariants.md) for source scope and test limits.

The archived scan gate candidate passed `npm test`, Rust formatting, and Linux Clippy for all targets. All 95 browser scenarios passed with this candidate. They covered directory navigation, bilingual sidebars, editing and return paths, external updates, and recovery. Its then-current native Windows release build, all-target Clippy, library, snapshot, cache-scope, and runtime targets passed. The earlier scan executable also passed binary, language, history, search, Web-read, and writing CI targets. Those earlier results retain their original source scope. The source and saved release binaries for those checks stayed unchanged during that check window.

A later clipboard property found that closing the manual copy dialog could lose an input selection. The fix restores document ranges before form selection. Its standard Linux build and all 16 generated copy cases passed. A full browser run had 109 passes and one KaTeX chunk load failure with `net::ERR_NETWORK_CHANGED`. The unchanged failed case passed on a targeted retry. No single full-suite pass is claimed. The later Linux binary has no new Windows validation or performance result. Earlier scan measurements and checks retain their earlier source scope. See [invariants and verification](invariants.md) for the finite copy domain and isolated fault checks.

The earlier direct writing CI properties cover finite review gates, Markdown source positions, and sentence profiles. The private URL-set properties cover empty discovery, address subsets, permutations, and duplicates. They keep the current Rust address rules. These direct checks do not replace arbitrary fuzzing, complete persisted MCP write sequences, adapter-state checks, or all network discovery. The later generated dispatcher schedules are described in [invariants and verification](invariants.md). Typed serialization, Web pagination and heading offsets, recovery error combinations, configured-root aliases, unsafe downloads, and stale read/delete schedules remain in the tests.

The archived Windows freshness and ACL experiments passed with seven visible child directories. File-symlink creation lacked permission, and the token could not enforce a parent Traverse deny. An older Windows runtime child timed out at five seconds; unchanged retries passed with no established cause. The archived native runtime target passed. A later simultaneous time-restoration check found stale cached content. The two new native regression tests failed before the Windows byte-hash repair and passed after it. Each passing test checked three filenames. The repaired native release build, all-target Clippy, library, snapshot, cache-scope, runtime, and stale-document targets passed. Its freshness and ReadData checks also passed. The same file-symlink and Traverse limits remain. The probe controllers exited successfully; the old probe scripts did not record separate server exit codes. Those checks apply to `b229`, whose browser comparison appears above. They are not new probe results for `01b6`. The repair also passed Linux formatting, all-target Clippy, library, snapshot, cache-scope, and stale-document tests.

Generated Rust and editor tests cover the changed paths. Folder properties use nine siblings in three creation orders, six-directory retained-writer cases, and three vault IDs sharing one root. Scan properties cover four fixed root shapes with repeated vault aliases. They include empty roots, loose files, a single subtree, and index precedence. Other mixed-tree properties cover three creation orders, language groups, scoped IDs, paths, and page boundaries. The first fixed ordering table put `empty` before `emoji`; correcting that test oracle made the target pass without a production change. Thread-spawn failure has a source-level fallback argument but no injected failure test. Ordinary errors retain collected entry order when filesystem observations stay fixed. Workers can continue reads after an earlier chunk fails. Concurrent external changes can therefore produce different observations from a serial run.

The earlier scan models returned twenty expected UNSAT results and seven expected SAT counterexamples. The read-epoch extension returned 24 UNSAT and 11 SAT results. The ten worker queries cover bounds and contiguous partition width, coverage, order, and disjointness. They use mathematical integers up to the 64-bit entry-count maximum and positive available parallelism. These models do not prove startup, worker scheduling, or filesystem behavior.

Five adjacent-target models are now part of the repository solver. The integrated run returned all 27 expected UNSAT and 13 expected SAT results. Its induction assumes a stable predicate for one fixed source, index, and target family, full target-string equality, and a previous target that resets between sources. It preserves prefix `any` results and the first match for finite sequences. Counterexamples remove predicate stability or retain a previous target across sources. These are model proofs with manually reviewed source correspondence. They do not mechanically prove resolver purity or the outer output. Evidence remains in workspace `tmp/adjacent-wiki-integrated-proof-20261210/results.json`. See [invariants and verification](invariants.md) for assumptions and remaining gaps. These results do not prove the whole application or convert every historical bug into a property.

The occupied-port startup property failed before the correction because startup created `absent-notes`. It passed after HTTP CLI startup moved the bind before `App::new`. Four real-binary cases cover two listen flags and absent or existing data paths. Thirty help/version cases passed before and after the correction. The desktop entry point and arbitrary startup failures remain outside this no-write contract.

The adjacent-target inventory on 2026-12-10 has 182 authored files and 46,929 physical lines, including 1,447 blank lines. This snapshot predates the later stdio test migration. It discovers tracked and non-ignored untracked paths. Frozen Go and TypeScript references hold 17,525 lines, or 37.3%. The count excludes generated bundles, vendor files, dependencies, lockfiles, documents, and local work records. See workspace `tmp/code-size-recount-adjacent-wiki-20261210.json`.

Relative to the earlier 46,468-line inventory, this round adds 556 lines and removes 95: a net increase of 461 lines. The removals are the 34-line Go conditional-request example and separator, and the 61-line English indentation test file. Current Rust properties replace their finite contracts. They make 136 real-App asset requests, ninety renders, and thirty language-creation and fresh-Registry reads. The five-line runtime change, resolver and backlink properties, and solver additions are included in the net count. This is not a 50% reduction.

Earlier removals deleted the 152-line Go CLI, 183 lines from the Go server adapter and relocation examples, a three-line unused vault wrapper, and a fourteen-line unused TypeScript entry point. Their replacement tests and optional Go checks retain their recorded source scope. The open Go URL fuzz domain remained at that snapshot. Its later removal does not establish equivalent Rust input coverage. Gross removal is not net code reduction or a runtime speed result. The overall 100x speed, every historical-bug property, and all-program invariant proof targets remain incomplete.

A later stdio property adds 374 lines and uses eight real native child processes on Linux. It replaces the old TypeScript stdio scenario, unused imports, and sole nine-line entry point: 42 removed lines. The separate SDK native test remains. This test migration changes no release source or embedded asset. Fresh discovery then counts 182 authored files and 47,261 physical lines, including 1,458 blank lines. Frozen references hold 17,483 lines, about 37.0%. The migration adds 332 net lines. See workspace `tmp/code-size-recount-stdio-transport-20261210.json`. These counts do not establish the half-codebase target.

The later Web/MCP retirement removes three unused adapter and guide files with 512 physical lines. Unused reference pages and helpers remove another 187 lines. The retained document renderer and its reachable bindings keep their earlier source text, apart from two removed `export` modifiers. The Web scenarios now use the real Rust HTTP child. A fixed independent oracle retains the old server's common contracts. New native properties cover real partial recovery and three search and trash regressions. Four unused direct development dependencies were also removed. These changes do not establish a runtime speed gain.

For this retirement step, fresh discovery counts 184 authored files and 47,473 physical lines, including 1,451 blank lines. Compared with the shared-index inventory above, new test files add 527 lines, deleted files remove 512, and retained files shrink by 89. The net reduction is 74 lines. The reference paths now contain 16,910 lines. The source boundary is unchanged. See workspace `tmp/code-size-recount-native-web-mcp-retired-20261210.json`. This is not a half-codebase reduction.

The final retirement source passed the complete Linux `npm test`, with all Rust targets and 194 TypeScript tests without TypeScript skips. The existing render benchmark stayed ignored. All 144 browser cases passed with one worker, no retries, and unchanged limits. Source, embedded assets, and the release binary stayed unchanged during each final command. Formatting, all-target Clippy, and the existing forty solver checks also passed. The first standard-test attempt omitted the existing browser library path and failed to launch Chromium. That failed attempt and the corrected run remain in `tmp/native-web-mcp-root-validation-20261210/`.

The same retirement source then passed native Windows release build, all-target Clippy with default features, the complete twenty-test library, and all three catalog/search properties. All ten commands had actual zero exit codes. The offline audit checked 170 frozen inputs, exact test inventories, executable bindings, and retained earlier evidence. These inputs stayed unchanged during the run. This selected qualification did not run the complete Windows Rust, TypeScript, or browser suites. It used Linux-generated embedded assets and established no new ACL result. Evidence remains in `tmp/native-web-mcp-final-windows-20261210/`. The four broad goals remain incomplete.

The later math and CJK test migration adds seven Rust lines and removes 73 Go lines. Runtime inputs are unchanged. Fresh discovery counts 184 authored files and 47,407 physical lines, including 1,449 blank lines. Reference paths contain 16,837 lines. This step removes 66 net lines. The complete Markdown target, scoped Clippy, formatting, optional Go suite, and diff checks passed on Linux. Earlier full browser and native Windows results predate these test extensions. See `tmp/go-render-math-cjk-validation-20261210/` and `tmp/go-math-cjk-retirement-recount-20261210/`.

The later views and search-return migration removes two complete TypeScript reference modules and their replaced search-return test file. Page checks now use the real Rust HTTP child. A native property passes stale public documents to the current page renderer. Two native search-return properties retain the old tests' input domain and add Unicode query combinations. No runtime input changes. The implementations have known differences outside the migrated domain; this step does not claim full equivalence or a speed gain.

The complete language and Web-read property targets, scoped Clippy, formatting, type checking, and remaining reference suite passed on Linux. The last reference run passed 142 cases without skips. These are reference test results, not another browser run. Earlier full browser and native Windows checks predate these test changes. Logs remain in `tmp/reference-views-retirement-validation-20261210/` and `tmp/reference-web-context-retirement-validation-20261210/`.

Fresh discovery now counts 181 authored files and 47,353 physical lines, including 1,440 blank lines. Deleted files remove 179 lines. Retained files add 125 net lines, so this step removes 54 net lines. Reference paths contain 16,663 lines, about 35.2 percent. Runtime and build-support source remain unchanged. See `tmp/reference-views-web-context-recount-20261210/`. The four broad targets remain incomplete.

The next search retirement removes the remaining TS search module, its replaced direct tests, and SQLite state from the reference vault. All thirty search calls in the reference vault tests now use real Rust HTTP. Five added queries fill the native cache before a move, rename, or recycle operation. Four new Rust properties cover rank and pagination, escaped highlights, deep and nearby snippets, and primary-language indexing. Web/API/MCP search checks keep fixed order, snippets, and line numbers, with TS note metadata as an independent oracle. No runtime source changes or new speed result come from this step.

Three paired Linux probes found limits to TS/Rust equivalence: fullwidth Chinese punctuation, snippet windows around emoji, and adjacent highlight marks for overlapping phrases. The input and output records remain. Product rules did not change. The new properties preserve the required examples within their stated domains.

Fresh discovery counts 179 authored files and 47,373 physical lines, including 1,426 blank lines. Deleted files remove 175 lines; retained files add 195 net lines. This step adds twenty net lines. Reference paths contain 16,412 lines, about 34.6 percent. All 71 runtime and build-support source files keep their earlier bytes. These results do not meet the half-codebase target. Inventory, probes, consumer closure, and checks remain in `tmp/reference-search-retirement-20261210/`.

The final search-retirement source passed complete Linux `npm test`, including all Rust targets and 184 TS cases without TS skips. The existing render benchmark stayed ignored. All 144 browser cases passed with one worker, no retries, and unchanged limits. Formatting and all-target Clippy also passed. Recorded source, assets, and the release binary stayed unchanged during each final command. Earlier failed runs remain: one test-helper header error, one missing browser-library path, and one browser socket path that was too long. The corrected environment passed a separate launch check before the final complete runs. No new native Windows qualification, speed measurement, or deployment is claimed. The four broad targets remain incomplete.

## Native contract migration and renderer repairs

The later test migration removes the duplicate TypeScript config loader, Markdown renderer, and math wrapper. Required checks now use the real Rust stdio child, HTTP server, or browser. Independent schema, resolver, backlink, and Wiki extraction code remains. The unused `@mdit/plugin-katex` development dependency and its exclusive helpers are removed. Current first-party backend source and native tests remain free of Go code and Go build entries. The browser client still uses TypeScript.

The new tests exposed decimal caption, single-line display math, shared TypeScript token, image relocation, and Windows error-display failures. The source repairs retain the fixed regression inputs. TypeScript fences use the existing JavaScript grammar for shared tokens; this is not full TypeScript grammar support. Native Windows desktop validation covers 24 error-display schedules, with ten failures before the repair and all passing afterward. It is not a complete Windows or installer run.

Fresh discovery counts 140 authored files and 40,872 physical lines, including 1,267 blanks. The prior snapshot had 141 files and 40,363 lines. This unit adds 509 net lines after the runtime repairs and replacement tests. Removing 169 duplicate renderer lines and fourteen loader lines is gross removal, not net reduction. The source boundary is unchanged. No new speed measurement or solver result was made. The four broad goals remain incomplete. Records remain in workspace `tmp/native-test-retirement-20261210/`.

The complete Linux `npm test` passed after the runtime repairs, including the build, all Rust targets, and 182 TypeScript cases without TypeScript skips. The existing render benchmark stayed ignored. Source and assets stayed fixed; the standard build changed the executable. A later Clippy warning required only moving one test regex before its loop. The affected property, formatting, and all-target Clippy with warnings denied then passed on the new test hash. The complete browser command passed all 144 cases with three workers, no retry, and unchanged limits. Source, assets, and the executable stayed fixed during those later commands. The full npm result predates that test-only move. Final report edits change documents only.

## Rejected delayed-stamp candidate

A later isolated candidate skips an unused stamp on a Windows parsed-document cache hit. It keeps fresh path, open, metadata, file-type, and size checks. Unix retains the pre-open stamp and type guard because a FIFO replacement exposed a blocking-open error in the first all-platform draft. Neither draft was applied to the main repository.

Both native Windows arms passed fresh release build, formatting, all-target Clippy, the complete 26-test library, and five selected integration targets. Each arm executed fifty tests and binds 271 frozen input files. All 96 embedded assets match. Runtime source differs only in `vault.rs`; two private cache-test calls adapt to its changed signature. The independent audit passes. An isolated Linux candidate check also passes the library and four selected targets. These are selected checks, not complete Windows, installer, browser, or ACL qualification.

One frozen ABBA performance screen used 2,000 primary notes, 200 translations, and a 10 MiB attachment. Each process contributes the median of five warm clicks; each arm takes the median of its two process medians. Before timing, both note and subdirectory clicks required at least ten percent improvement and both B process medians below both A medians. Root clicks could regress by at most five percent. Reload remained descriptive.

| Warm click | A median (ms) | B median (ms) | B/A |
| --- | ---: | ---: | ---: |
| Subdirectory | 153.50 | 162.80 | 1.06059 |
| Note | 127.35 | 132.55 | 1.04083 |
| Root | 101.40 | 105.80 | 1.04339 |

The candidate fails the rule and is rejected. Timing was not repeated. Independent raw analysis validates all 100 complete main bodies at 25 positions after replacing only the recorded nonce. One null paint remains null. Four server exit codes remain null with SIGTERM; child exit and stream closure were observed. This is not a graceful-shutdown pass. Owned fixtures and shared scratch are absent. The retained `vault.rs` and cache-unit source match this unit's baseline exactly. This unit adds no speed gain and establishes no production, cold-disk, stable-tail, statistical-confidence, or 100x result.

The retained runtime change fixes a managed Vault restore-path conflict found by the lifecycle migration. The duplicate TypeScript lifecycle writer is removed; independent read oracles remain. First-party Go removal remains complete within the audited source and build-entry boundary. Browser code remains TypeScript. Fresh discovery counts 143 authored files, 41,417 physical lines, and 1,276 blanks. This unit adds 545 net lines: 802 new test lines and 257 net lines removed from retained source. The prior inventory's zero-line-count regex move was already in this unit's baseline. This does not meet the half-codebase target. All four broad goals remain incomplete. The cache has no time expiry or new refresh control.

The complete Linux `npm test` passed the build, all Rust targets, and 174 TypeScript cases without TypeScript skips. The existing render benchmark stayed ignored. Formatting and all-target Clippy with warnings denied passed. The complete browser command passed all 144 cases with three workers, no retry, and unchanged limits. Source and embedded assets stayed fixed during each command. The standard npm build changed the executable; the later checks kept it fixed. Final edits change documents only.

Records remain in workspace `tmp/navigation-scan-next-20261210/`. Earlier sealed timing and failed ACL records stay unchanged. No new solver or ACL run, deployment, service change, or real-note edit occurred.

## Rejected backlink index and language test migration

One native Windows A/B/B/A screen compared the original per-page backlink loop with an index cached by shared scan identity. Both programs used the same no-expiry read cache and 96 identical embedded web assets. Runtime source differed only in `vault.rs` and `views.rs`. Each process used a fresh server and browser with 2,000 primary notes, 200 translations, and 10 MiB of attachments.

The fixed rule required at least ten percent improvement for warm document clicks, with both B process medians below both A medians. For each warm route, each process contributed the median of five clicks. The arm value was the median of its two process medians. Each reload route used one observation per process and the median of its two process values per arm. The other five rows allowed at most five percent regression. All six rows had to pass.

| Route | Warm A / B, ms | Reload A / B, ms |
| --- | ---: | ---: |
| Document | 120.05 / 115.50 | 832.65 / 847.60 |
| Subdirectory | 138.35 / 151.55 | 901.45 / 900.35 |
| Root | 93.80 / 100.55 | 1462.05 / 1507.75 |

The candidate failed. The document ratio was 0.96210 and the process medians did not separate. Warm subdirectory and root ratios were 1.09541 and 1.07196. The three reload controls passed. There was no repeat to seek acceptance. Both runtime files were restored byte for byte from the unit baseline. The rejected source, builds, raw samples, and failed preparation records remain in workspace `tmp/navigation-index-20261210/`. This unit adds no retained speed gain.

Offline analysis recomputed all six rows and checked 100 complete main bodies at 25 corresponding positions. Only the recorded nonce was normalized. Five null paint observations remain null. All four servers recorded null exit codes with SIGTERM, followed by closed streams. These are not graceful-shutdown passes. All owned fixtures and shared scratch were removed. The launcher and Node process returned zero. Inputs stayed fixed through the run. This is one synthetic screen, with only two process medians per arm. It does not establish production speed, stable tail latency, cold-disk performance, or a 100x gain.

The duplicate TypeScript language writer is removed. Seven retained scenarios now create language versions through real Rust MCP operations. Independent TypeScript metadata and read code stays. The seventy-assertion map retains 64 checks and moves six to two real Rust source-link failure fixtures. English indentation and the invalid-family error adopt the declared Rust behavior; these are explicit expectation changes. The three-file migration slice adds one net line. One further native assertion checks the exact recovery conflict URI. A separate property adds 48 real-router reading-title fixtures for a historical bug. These are finite contracts, not complete equivalence with the retired implementations.

Fresh discovery counts 145 authored files and 41,851 physical source lines, including 1,282 blanks. Compared with the previous 41,417-line inventory, two new properties add 432 lines and retained source adds two net lines. The result is an increase of 434 lines. The source boundary is unchanged. This is not a half-codebase reduction. No first-party Go source, module file, or Go build/test entry was reintroduced. The four broad goals remain incomplete.

## Final restored-runtime validation

After runtime restoration, the complete Linux `npm test` passed the build and all Rust targets. There were 227 Rust passes and one existing ignored rendering benchmark. All 172 TypeScript cases passed without skips. Formatting and all-target Clippy with warnings denied passed. Each command retained 273 source and embedded-asset inputs, unchanged during the command.

The first restored-runtime browser command passed 143 cases and failed the first confirmation-dialog assertion. Its trace records a required static JavaScript chunk failing with `net::ERR_NETWORK_CHANGED`. The test intercepted the resulting native POST and supplied its own response. This does not prove a Rust deletion without approval. The failed import supports an initialization explanation, but the trigger for the browser network error remains unknown. The original failed result, trace, and independent review remain. One unchanged complete followup passed all 144 cases with three workers, no retry, and unchanged limits. Source and embedded assets stayed fixed during each command. This is a separate pass, not a reclassification of the earlier failure.

Each native Windows arm passed a fresh GNU release build, formatting, all-target Clippy, the complete library, and eight selected integration targets. Each executed seventy tests without ignored or filtered cases. The restored runtime matches arm A. These checks do not qualify the full Windows application, installer, or ACL behavior. No new solver or ACL probe ran. Final repository edits change these two design guides and the local collaboration record only. No real note, running service, installed program, commit, push, PR, or deployment changed. Records remain in workspace `tmp/navigation-index-20261210/`.

## Folder tree output buffer

The directory tree appends each branch to one output buffer. Its child map
borrows directory paths from the unchanged scan. It no longer copies each
complete child subtree into a new string for every ancestor. Local link
strings, escaping and output-buffer growth can still allocate.

One isolated Linux release probe ran in A/B/B/A process order. Each process
used a warm request scan. All seven shapes had identical complete HTML in
all four processes. The probe checked all fixture paths and file bytes.
The allocation count includes allocation, zeroed allocation and reallocation
requests. Requested bytes include each reallocation's new size. They do not
measure copied bytes or peak live memory.

| Shape | Allocation requests, before / after | Requested bytes, before / after |
| --- | ---: | ---: |
| empty | 65 / 65 | 4295 / 4240 |
| shallow21 | 915 / 830 | 64084 / 46028 |
| wide200 | 8081 / 7280 | 566774 / 390426 |
| deep8 | 482 / 433 | 89042 / 28303 |
| deep32 | 1835 / 1627 | 1612233 / 164424 |
| deep128 | 7615 / 6768 | 56183027 / 1879191 |
| deep256 | 15653 / 13928 | 391857625 / 6160039 |

The fixed gate required no increase in allocation request counts for any
shape and at least a 50% reduction in requested bytes for deep128 and
deep256. It passed.
Instrumented warm timings are descriptive. Shallow process medians overlap
and do not establish a stable latency gain. Deep256 process medians were
9.73 / 9.22 ms before and 1.76 / 1.54 ms after. These values cover only the
folder_tree call, not a full HTTP request, browser paint or Windows. The
older 2000-note workload has only 21 shallow directories. This probe does
not explain its main delay or establish a 100x navigation gain.

The final Linux build, full test and browser suites, formatting, and
all-target Clippy checks passed. The browser run used three workers, zero
retries and existing limits in a child network namespace. No new Windows
check was run.

The first isolated build omitted an embedded guide. The first probe omitted
root preparation. The next probe compared hidden metadata directories with
the visible scan and stopped. Those records remain. The final probe uses
an independent snapshot of all paths and file bytes. Product code and the
acceptance gate stayed fixed through these fixture corrections. Records
remain in workspace `tmp/folder-tree-buffer-20261211/`.

## Borrowed link index keys

Each document page still builds a fresh Links value. Its exact paths,
suffixes and aliases now borrow strings from the input Documents. One local
insertion rule removes duplicate keys for each Document. The constructor
no longer copies these keys or creates a split vector and HashSet for each
Document. Link resolution and the read-cache lifetime stay unchanged.

A separate release diagnostic used real App read scopes and Registry page
renderers. It crossed 200 and 2000 generated notes, plain and special
titles, and root, folder and document pages. Each fixture also had two
root notes. At 2000 generated notes, Links::new made 14033
allocation requests and requested 1625634 bytes in each document corpus.
It accounted for 39.85% / 37.49% of page allocation requests and
58.49% / 52.93% of requested bytes. Both corpora met the fixed 20% diagnostic
threshold. These shares measure allocation work, not CPU time.

The candidate used separate A and B release packages. Allocation builds
had a probe-only System allocator wrapper. Timing builds had no custom
allocator. Both modes ran in A/B/B/A process order. Each timing process
retained seventeen warm samples per page after five warm calls. All twelve
complete page outputs matched across the eight processes without
normalization. Fixture paths, bytes and modification times stayed unchanged.

| Document corpus | Allocation requests, before / after | Requested bytes, before / after |
| --- | ---: | ---: |
| 200 plain | 4781 / 3773 | 376654 / 321652 |
| 200 special | 5017 / 4009 | 406603 / 351601 |
| 2000 plain | 35218 / 25210 | 2779180 / 2158258 |
| 2000 special | 37434 / 27426 | 3071159 / 2450237 |

Root and folder allocation counts and requested bytes stayed equal. The
fixed gate required no increase on any page and at least 20% fewer requests
on both 2000-note document corpora. It passed. Those document pages made
28.42% / 26.74% fewer requests and requested 22.34% / 20.22% fewer bytes.
Requests include allocation, zeroed allocation and reallocation. Bytes
include the new size requested by each reallocation. They do not measure
actual copies or peak live memory.

The table gives process medians in milliseconds, rounded to three decimal
places. A1/B1/B2/A2 is the execution order. All raw samples remain.

| Notes and title corpus | Page | A1 | B1 | B2 | A2 |
| --- | --- | ---: | ---: | ---: | ---: |
| 200 plain | root | 0.087 | 0.110 | 0.090 | 0.088 |
| 200 plain | folder | 0.235 | 0.248 | 0.174 | 0.223 |
| 200 plain | document | 0.324 | 0.247 | 0.240 | 0.227 |
| 200 special | root | 0.106 | 0.094 | 0.096 | 0.104 |
| 200 special | folder | 0.391 | 0.291 | 0.301 | 0.291 |
| 200 special | document | 0.295 | 0.210 | 0.195 | 0.245 |
| 2000 plain | root | 0.085 | 0.091 | 0.084 | 0.146 |
| 2000 plain | folder | 1.397 | 1.474 | 1.629 | 1.496 |
| 2000 plain | document | 2.455 | 2.183 | 2.167 | 3.297 |
| 2000 special | root | 0.196 | 0.090 | 0.095 | 0.111 |
| 2000 special | folder | 3.160 | 2.625 | 2.786 | 2.751 |
| 2000 special | document | 3.962 | 2.238 | 3.061 | 3.259 |

These are warm synthetic Linux App renderer calls. The 2000-note plain
folder control is slower in B than A1, and B2 is slower than both A runs.
Other medians overlap. These descriptive samples do not establish a stable
latency ratio, a Windows gain, HTTP or browser performance, or 100x faster
navigation. The accepted result is the fixed allocation-work reduction.

The first comparison failed because fresh fixtures had different directory
modification times. Root HTML includes versions derived from those times.
That failed series and all its outputs remain. A separately documented
followup fixes every fixture file and directory time and checks times in
the snapshots. It keeps product code, page fixtures, sample counts and the
acceptance gate unchanged. No HTML field is masked for acceptance.

The final Linux build, complete npm and browser suites, formatting and
all-target Clippy passed. There were 240 Rust passes and one existing
ignored rendering benchmark. All 165 TypeScript cases and 144 browser
cases passed. The browser run used three workers, zero retries and existing
limits in a child user/network namespace. A scheduled weekly-sync check
overlapped part of this regression run. That automation run was stopped
before staging, commit or push. It supplied no candidate performance data.
No new native Windows check was run.

Fresh discovery counts 188 first-party paths, 133 source files and 41244
physical source lines with the same seven-extension boundary. This unit
adds 155 net source lines: runtime minus one, tests plus 117 and the proof
script plus 39. First-party Go source, module/work files and active Go
build/test commands remain absent. The four broad goals remain incomplete.
Records remain in workspace `tmp/links-borrow-20261211/`.

## Static response body ownership

Static responses now pass immutable embedded bytes directly to Body.
They no longer copy each payload into a Vec. The generated syntax CSS
also has process lifetime and uses the same path. The locked body library
converts the static slice to Bytes::from_static. MIME, ETag, conditionals,
cache policy and frame policy stay unchanged.

A separate Linux release diagnostic uses the real App router through a
Hyper service adapter on a serial current-thread runtime. Its interval
includes router construction, response handling, body collection and
header readback. It excludes setup, five warm calls, fixture checks and
report output. The response body accounts for 61.34% of requested bytes
for client.js and 73.41% for coral.css. Both meet the fixed 50% diagnostic
threshold. These are allocation shares, not CPU-time shares.

The separate acceptance series uses A/B/B/A process order. Its eighteen
rows cross six assets with GET, HEAD and conditional GET. Complete statuses,
all headers and complete bodies match in all four processes. Fixture paths
and bytes stay unchanged. No output is normalized.

| GET asset | Body bytes | Allocation requests, before / after | Requested bytes, before / after |
| --- | ---: | ---: | ---: |
| client.js | 24437 | 93 / 92 | 39837 / 15400 |
| coral.css | 42447 | 93 / 92 | 57819 / 15372 |
| katex/katex.min.css | 23827 | 93 / 92 | 39229 / 15402 |
| largest sampled JavaScript chunk | 575095 | 93 / 92 | 590599 / 15504 |
| largest embedded font | 63632 | 93 / 92 | 79076 / 15444 |
| generated highlight.css | 18194 | 93 / 92 | 33608 / 15414 |

The fixed gate requires no count or byte increase on any row and at least
one body length fewer requested bytes for the client.js and coral.css GETs.
It passes. Each unconditional GET and HEAD saves one allocation request
and one payload length. Conditional 304 counts and requested bytes stay
equal. Counts include allocation, zeroed allocation and reallocation;
bytes include the new size of each reallocation. They do not measure
copies or peak live memory.

This change applies when a static response would construct a body, including
first loads and resource updates. Ordinary 304 responses already avoid that
copy. No timing, Windows, real TCP, browser navigation or 100x speed result
is claimed. The large Mermaid script is covered by the byte property, but
is outside the six-asset allocation sample.

The first A/B series stops because independently created Apps use different
random CSP nonce values. Its complete bodies and statuses match. All raw
outputs and the failed checker remain. A separate followup sets the public
App nonce to a fixed value before requests. It compares complete headers
without masking and keeps product code, assets, request cases and the gate
unchanged. Records remain in workspace `tmp/static-body-borrow-20261211/`.

## Repeated Markdown rendering diagnostic

One separate instrumented Linux release process checks the real App router.
The copied source adds entry/drop timers and call counts to Markdown render,
prepare and code highlight. Product runtime files do not change. Nested
stage times are reported separately and must not be added to render time.
Each path has five warm requests and fifteen saved samples. The wall
interval includes router construction, response handling and complete body
collection. Fixtures, validation, hashing and output stay outside.

The synthetic fixture has 500 or 2000 notes in ten folders. Other notes
contain short local Wiki links. The selected note is short, long prose,
code or math. Complete statuses, headers and bodies match the warmed
response in every sample. All fixture paths and bytes stay unchanged.

| Notes | Selected content | Median document call, ms | Render share of total sampled wall time |
| ---: | --- | ---: | ---: |
| 500 | Short | 0.62 | 1.51% |
| 500 | Long prose | 9.90 | 87.19% |
| 500 | Code | 9.55 | 88.80% |
| 500 | Math | 1.01 | 32.10% |
| 2000 | Short | 2.37 | 0.65% |
| 2000 | Long prose | 12.31 | 65.02% |
| 2000 | Code | 12.70 | 72.28% |
| 2000 | Math | 2.82 | 12.28% |

Every measured document call runs the Markdown renderer once. Code notes
run syntax highlighting forty times on every call. Highlighting accounts
for 86.58% and 70.20% of sampled document wall time in the two code rows.
Preparation accounts for 39.76% and 30.07% in the long prose rows. These
component shares are contained in the render share.

Both prose and code exceed the fixed 50% diagnostic threshold at both
corpus sizes. An experiment with a render cache tied to the read epoch is
eligible. No cache is implemented or accepted by this diagnostic. Such a
cache must preserve metadata, links, headings and the current write/refresh
invalidation rules before any speed comparison can qualify it.

All eight directory controls record zero render, preparation and highlight
calls. Their median complete App call ranges from 0.41 to 1.55 ms. The
sampled directory body is 109008 or 416759 bytes. This diagnostic supplies
no directory speed gain. Directory navigation still needs its own native
Windows and browser measurement. Do not subtract these Linux App times
from earlier Windows navigation results.

This is one synthetic process with unmeasured timer overhead.
It measures neither real TCP nor browser paint, Windows, user notes,
production latency, peak memory, an optimization speedup or 100x faster
navigation. No original target is complete. Raw samples, complete bodies,
instrumented source and the executable remain in workspace
`tmp/render-cost-diagnostic-20261211/`.

## Reuse rendered notes within the read epoch

Note pages now reuse their Markdown output within the existing read epoch.
The private cache retains the exact scan that supplies link targets.
Reuse requires the same scan allocation. Each page gets an owned copy,
so removing its first heading does not change the cached output.
Selected-file checks, link indexing, backlinks and sidebars keep their
existing flow. Direct Registry reads still render without this cache.

When a Coral write operation returns, the epoch is replaced on success
or error. Browser reload and MCP refresh replace it too. External edits follow that refresh rule.
There is no timer, expiry, refresh button, new setting or dependency.

The Linux comparison uses shared frozen fixtures, modification times and nonce.
It sends one request at a time through the real App router and Hyper
adapter. Each timed call includes router construction, response handling
and body collection. Both groups use A/B/B/A order, a first request,
five warm calls and fifteen saved warm samples per path. Timing binaries have no stage
counter or replacement allocator. Separate binaries count calls and Rust
allocation requests. Source and binary hashes match before and after each
run. Complete statuses, headers and bodies match without normalization.
All fixture files and their recorded times stay unchanged.

The table uses the mean of each arm's two process medians. The ratio is
old divided by new. Values below one show a slower new observation.

| Notes | Content | Path | Old, ms | New, ms | Ratio |
| ---: | --- | --- | ---: | ---: | ---: |
| 500 | short | document | 0.8038 | 0.7776 | 1.034 |
| 500 | short | directory | 0.6735 | 0.6050 | 1.113 |
| 500 | prose | document | 9.7959 | 0.8827 | 11.098 |
| 500 | prose | directory | 0.4966 | 0.6247 | 0.795 |
| 500 | code | document | 10.1864 | 0.9536 | 10.682 |
| 500 | code | directory | 0.4982 | 0.5490 | 0.907 |
| 500 | math | document | 1.1208 | 0.9384 | 1.194 |
| 500 | math | directory | 0.5721 | 0.5492 | 1.042 |
| 2000 | short | document | 2.9469 | 2.9907 | 0.985 |
| 2000 | short | directory | 1.8065 | 1.9882 | 0.909 |
| 2000 | prose | document | 13.0016 | 3.0927 | 4.204 |
| 2000 | prose | directory | 1.6642 | 1.6009 | 1.040 |
| 2000 | code | document | 13.8298 | 3.4638 | 3.993 |
| 2000 | code | directory | 1.7841 | 1.6925 | 1.054 |
| 2000 | math | document | 3.4970 | 3.0887 | 1.132 |
| 2000 | math | directory | 1.5265 | 1.8446 | 0.828 |

All four long-prose and code document rows pass the fixed twofold gate.
Every warm document changes from one render and preparation to zero.
Code highlighting changes from forty calls to zero. Every warm path has
no increase in allocation calls or requested bytes. All directory paths
keep zero render calls. Their timing varies in both directions. This
change supplies no stable directory gain. Short notes and first requests
do not qualify for a timing-gain claim. All first-request values remain
in the full report. Fixture hash reads warm the OS file cache. Other
fixtures can initialize process state before a later first request.
These are first App requests, not cold-start measurements.

The first statistics version used thread-local counters and missed the
blocking worker. Its control gate fails. Corrected process-wide counters
run in separate packages. The valid plain timing runs are reused. All
failed statistics and their source bindings remain. No timing run is
repeated to obtain a passing result.

The cache grows with the notes viewed before epoch replacement. Single-note
extra retained Rust requested bytes are 499 for short, 310134 for prose,
164754 for code and 67134 for math in the 500-note fixtures. The same values
appear at 2000 notes, except one prose trial retains 79934 more bytes.
That trial also retains 79934 more aggregate bytes after refresh.
The extra bytes released by refresh are 310134 in both prose trials.
An extra offline assertion for equal aggregate memory fails. Analysis
keeps both trials and reports their range. The cause of this difference
is unassigned. These samples do not give a general memory bound, peak RSS,
a multi-note stress result or proof that every extra process allocation
is gone after refresh.

Two new finite properties pass before and after the runtime change.
They cover full repeated pages, headings, indentation, link targets,
write results, refresh, file-kind and size rejection. The Unix root case
keeps note bytes and version fixed while an alias moves to another target.
An isolated URI-only cache fails that case. These are preservation tests,
not new historical bug reproductions or an all-program formal proof.

This comparison measures synthetic Linux App work. It does not establish
Windows, TCP, browser paint, first-load, directory, production or 100x
performance. Native Windows and browser phase measurements remain open.
Raw timing, work counts, first requests, memory trials, complete responses,
source copies and executable bindings remain in workspace
`tmp/render-epoch-cache-20261211/`. The four original goals remain active.

## Current Windows directory phases

A fresh native Windows GNU release now includes the retained render cache
and the removal of automatic Git saving. Its input set contains the current
Rust source, Cargo lock, writing guide and all embedded web files. Only the
isolated build copy changes the package name. The library and binary keep
the name `coral`. The build copies an old dependency target into a new owned
directory. It does not write the old target. Source and tool hashes match
before and after the build. Native release and formatting pass. This is
not a full Windows test, Clippy, installer, ACL or visible-popup check.

Two separate current-baseline processes each record sixteen real browser
navigations. The second also records nine traces. Both use 2000 primary
notes, 200 translations, ten folders and 10 MiB of attachments. File bytes
and modification times stay fixed. Chrome uses a fresh context, normal
HTTP caching, a 1280 by 900 viewport and zh-CN. The retained observer checks
trusted clicks, complete content, visible drawer controls and two later
animation frames. No installed program or real note is used.

These are diagnostic observations. The two processes are not A/B arms.
The table retains both same-epoch repeated directory clicks per process.
All thirty-two samples, including first requests, notes, root pages,
setup clicks and reloads, remain in the records.

| Process | Repeated click | Request to response start, ms | Body, ms | Response end to ready, ms |
| --- | ---: | ---: | ---: | ---: |
| Observer | 1 | 20.7 | 10.1 | 163.7 |
| Observer | 2 | 18.4 | 18.0 | 163.4 |
| Trace | 1 | 7.2 | 15.5 | 74.4 |
| Trace | 2 | 5.7 | 15.8 | 101.8 |

Every sample's browser phase sum matches its recorded total. The first
root request takes 2057.1 and 1347.0 ms from request to response start.
The six reload controls take 817.3 to 1834.9 ms in that phase. These values
remain visible. Browser timing does not separate server work from transport.
No phase is subtracted as avoidable work.

All nine traces match their renderer, navigation and readiness marks.
Three fail the original Network clock limit of less than 0.11 ms absolute
residual. Their trace-window attribution is withheld. The failed residuals
are -0.1211 ms for the second root click, +0.1120 ms for directory reload
completion, and -0.1110 ms for root reload origin. The limit is unchanged.
One trailing unmatched synchronous begin occurs after the first directory
window. It has no inferred duration. Its raw index stays in the report.
The second directory trace has a -27 microsecond CPU sample delta. Its CPU
window counts are withheld. The raw delta is not changed. CPU samples from
the other qualified windows remain counts, with no conversion to time.

The two qualified directory windows have 73.020 and 99.131 ms of renderer
task coverage inside 74.4 and 101.8 ms response-to-ready windows. Client
module evaluation spans 29.248 and 38.348 ms. These spans include nested
work and must not be added to layout or script totals. Observer callbacks
contain 13.635 and 21.086 ms of style/layout interval union. The observer
can force this work. Those values are not measured removable overhead.

Each directory response has 421394 bytes. The final page has 10730 elements
and 1242 icons. The raw HTML has 6036 elements before icon expansion.
It contains 204 closed tools menus. Their subtrees contain 4258 elements
and 1014 icon placeholders. Reducing repeated menu structure is a possible
next experiment. This diagnosis proves no benefit from that change.
Earlier rejected icon and startup-order changes remain rejected.

Optional source-map generation fails an exact JavaScript-byte check before
use. No generated map is served or used to assign source costs. The first
two offline analyzers reject unsupported trace records; a third stops at
the original clock gate. Each failed script and log stays unchanged. The
qualified follow-up reports all rejected windows and preserves that gate.

Page, request, console and cleanup error checks pass for both processes.
Input hashes match before and after. Fixtures pass byte and metadata checks
before guarded removal. Node, PowerShell and launcher exit codes are zero.
The owned servers report null exit codes with SIGTERM after requested
termination. This does not prove graceful shutdown. No runtime, test or
asset changes in this unit. Prior complete Linux checks cover identical
inputs. Records remain in workspace `tmp/directory-phase-20261212/`.
This unit establishes no speed ratio or 100x result. All four original
goals remain active and incomplete.

## Rejected action-decoration reduction

A candidate removed decorative icons from copy, rename, move and delete
controls. It kept their text, attributes, forms and confirmation behavior.
Complete product tests passed. The native Windows A/B/B/A screen kept
100 real navigation samples with the same fixtures and readiness rule.
Every body matched after only its recorded nonce and the exact deleted
icon nodes were removed. All fixture and input checks passed.

The directory response fell from 421394 to 380340 bytes. Its final DOM
fell from 10730 to 6906 elements, and icons fell from 1242 to 437.
This did not establish a stable navigation gain.

| Path | A process medians, ms | B process medians, ms | B/A mean median | Gate |
| --- | --- | --- | ---: | --- |
| Warm directory | 160.800, 110.500 | 110.900, 111.700 | 0.8205 | Fail stability |
| Warm note | 133.700, 91.700 | 107.800, 120.200 | 1.0115 | Pass |
| Warm root | 113.600, 93.500 | 94.800, 94.200 | 0.9126 | Pass |
| Reload directory | 1262.500, 870.800 | 846.600, 837.000 | 0.7892 | Pass |
| Reload note | 1460.200, 819.800 | 816.700, 817.200 | 0.7166 | Pass |
| Reload root | 2219.700, 1380.000 | 1376.900, 1464.600 | 0.7894 | Pass |

The primary gate required a ten-percent mean gain and both B medians
below both A medians. Each control could rise by at most five percent.
The last A directory median is below both B values. The candidate fails
the fixed primary gate. The large A process variation has no assigned
cause. The series is not repeated. Runtime and assets are restored to A.
Keep the rejected source, executables, first requests, controls and raw
records in workspace `tmp/menu-decoration-20261212/`. Do not repeat this
candidate unchanged. No speed gain or 100x result is retained.

## Client setup diagnostic

One native Windows diagnostic adds timing marks to a separate client bundle.
Product JavaScript stays unchanged. Each row uses five repeated clicks.

| Page | Module span, ms | Icons, ms | Drawers, ms | Confirmation, ms |
| --- | ---: | ---: | ---: | ---: |
| Directory | 32.2 | 13.9 | 10.9 | 0.4 |
| Note | 11.1 | 1.1 | 9.0 | 0.0 |
| Root | 4.7 | 1.7 | 2.0 | 0.2 |

These are separate stage medians. Their sum need not equal the module median.
Directory confirmation takes 1.24% of the module median. It fails both
fixed screens: 5 ms and 10%. Keep the current confirmation implementation.
All 25 samples, including first clicks and reloads, remain in workspace
`tmp/confirmation-setup-20261212/`. Independent offline review checks their
12 measures, 24 marks, response bytes and input hashes.

The diagnostic route disables normal HTTP caching. Timing marks have
unmeasured overhead. The module span excludes imported module setup,
later callbacks and deferred work. The retained native release has only
isolated Cargo package identity and test-only source differences.
The fixed method omitted the Cargo identity detail; its separate source
comparison records it. No native rebuild or A/B comparison ran.
This diagnostic establishes no speed gain or production latency.

## Rejected complete inline SVG output

A separate candidate made Rust emit all SVG shapes in the page HTML.
The HTML parser built the final icons. This used neither external SVG
symbols nor client templates. It removed both client icon passes.

The fixed Windows A/B/B/A screen rejected it. Warm directory medians
rose from 128.70 to 190.90 ms. The two A process medians were 127.80 and
129.60 ms; B medians were 222.90 and 158.90 ms. The primary gate required
at least ten percent improvement and both B medians below both A values.
All five controls also exceeded their five percent regression limit.
Directory HTML grew from 421394 to 913918 bytes. This screen does not
isolate the cause or establish production latency.

The candidate passed its finite behavior checks but failed the speed gate.
Source and assets were restored. Do not repeat this candidate unchanged.
The original records remain in workspace `tmp/navigation-next-20261211/`.
The later source-only check in `tmp/navigation-next-menu-audit-20261212/`
confirms that this was complete inline SVG, not a symbol or template variant.

## Copy feedback reset

Copy feedback now restores the saved button markup without another
whole-page icon pass. The initial synchronous pass already converts URI
button icons before the copy listener runs. The saved markup contains the
complete SVG. Code-copy buttons, including live editor previews, use plain
text and need no icon conversion.

The removed Lucide call also selected existing SVGs and rebuilt their
child nodes across the page. Removing it avoids that repeated work after
each feedback reset. The initial icon pass and the 1800 ms feedback delay
remain. This change provides no measured elapsed-time ratio and does not
reduce initial navigation work.

A controlled browser check serves the old or current `client.js` bytes
through the same override procedure. Both arms use the same current Rust
HTTP program. All other resources, including generated syntax CSS, use
real HTTP. The check covers nine fixed copy and reset scenarios. Eight
scenarios pass in both arms. A separate follow-up passes the two remaining
overlap cases after correcting host sampling. The old failed run remains;
there is no single eighteen-case passing run.

Across these records, the old asset replaces outside SVG nodes after each
copy reset. The current asset preserves them. Both arms restore the original
button and live-status snapshots. The navigation case shows no outside
SVG replacement in either arm. The checks use natural feedback timers and
real clipboard success paths. They do not inspect the installed Windows
program or measure speed. Records remain in workspace
`tmp/copy-reset-20261212/`.

## Rejected directory stylesheet experiment

A candidate omitted the syntax and math stylesheets from directory pages.
It also set the math counters in the main stylesheet. The browser check
completed 12 of 26 planned pairs. Nine passed. Three failed the
strict PNG comparison. DOM, accessibility, measured styles and geometry
matched at all completed checkpoints. The pixel differences have no
established cause. They do not establish a visible product defect.

The candidate was rejected. Source and all generated assets were restored.
No timing comparison ran. The saved Windows candidate build is unused.
These results establish no speed gain. The failed and incomplete runs
remain in workspace `tmp/directory-document-styles-20261212/`.

## Remove the drawer state mirror

The client no longer copies each drawer's closed state to `data-collapsed`.
Its two decisions use the existing `inert` boolean. Two duplicate CSS rules
are removed. Root layout state, preference writes, accessibility updates,
callback order and geometry reads keep their existing flow.

This removes one attribute write per rendered drawer at setup and on each
toggle. A directory page has one drawer. A reading page can have three.
This is a source operation count. No timing comparison establishes a
navigation, style or layout gain. Records remain in workspace
`tmp/navigation-reduction-20261214/`.

## Local render reuse rejection

Checked on 2026-12-14. A candidate reuses escaped labels, vault names,
folder paths, duplicate-title filenames, directory URIs, and creation
queries within each render. It removes 13 source lines. The candidate is
rejected because it fails the fixed timing gates. Its exact source and
all observations remain in `tmp/render-reuse-20261214/` in the development
workspace. The production render source is restored to its baseline bytes.

The Linux comparison uses the real App router in memory. Two fixed
fixtures have 500 and 2000 notes. Four new processes run in A/B/B/A order.
In each process, each row has five untimed warmups and fifteen timed samples. The
reported time is the mean of the two process medians for each arm.
Each primary nested-directory ratio must be at most 0.95. Each other
control ratio must be at most 1.05. No row or sample is removed.

| Notes | Route | A ms | B ms | B/A | Gate |
| ---: | --- | ---: | ---: | ---: | --- |
| 500 | root-directory | 0.2209 | 0.2123 | 0.960832 | pass |
| 500 | nested-directory | 0.5278 | 0.5018 | 0.950789 | fail |
| 500 | root-note | 0.6169 | 0.5953 | 0.964981 | pass |
| 500 | nested-note | 0.6982 | 0.7919 | 1.134245 | fail |
| 2000 | root-directory | 0.2373 | 0.2580 | 1.087311 | fail |
| 2000 | nested-directory | 1.4389 | 1.3661 | 0.949442 | pass |
| 2000 | root-note | 2.0327 | 2.1411 | 1.053302 | fail |
| 2000 | nested-note | 3.0276 | 2.8774 | 0.950397 | pass |

Four of eight timing gates fail. The 500-note nested directory improves
by 4.9211%, which does not meet the 5% primary gate. No threshold is changed
after measurement. The slowest control has an observed 13.42% increase.
This series is not repeated to seek a pass. These observations do not
establish the cause of each change or a stable confidence interval.

For each route, the retained A/B responses match in status, header values,
and body bytes. The comparison checks 704 complete responses.
The fixed nonce needs no normalization. Each fixture includes same-folder
duplicate titles, names with all five escaped characters, Unicode, spaces,
headings, code, links, math, search, and return parameters. Source, listed
tools, binaries, and fixture maps match at the recorded boundaries. This
is a finite Linux result. Its special filenames cannot run on Windows.
It excludes TCP, browser rendering, display, cold-disk behavior, and user
input. It supplies no Windows, browser, memory, or 100x speed result.

A separate single-scan escape candidate is also rejected. All 1,151,190
output checks pass, including every legal Unicode scalar and all strings
of length zero through six over the five escaped characters. It is slower
in ten of 51 timed inputs. The largest observed increase is 37.62%. Fewer
allocator requests do not ensure less elapsed time. Production `escape`
is unchanged. Its local output argument is not a machine checked proof.

The rejected render candidate passed the normal build, fmt, all-target
Clippy, and complete npm tests. Rust reports 247 passes and one existing ignored
benchmark. TypeScript reports 160 passes with no skips. The complete
browser command retains the isolated namespace, three workers, zero
retries, and existing limits. All 175 cases and the final suite summary
report success. Playwright records `passed`. The wrapper result is missing,
so its exit code is unknown. Recovery input and tool maps match startup,
but are not immediate post-run maps and do not prove successful shutdown.
No replacement exit code or later passing rerun is supplied.

The four original goals remain incomplete.

## Rejected shared browse and rendered results

One Linux A/B/B/A screen compared the saved runtime (A) with shared `Browse` and `Rendered` results (B). The public Rust browse return type stayed owned. Page code borrowed cached HTML and copied page headings. Web and MCP directory consumers used a private shared result. The four release source differences were `forms.rs`, `mcp.rs`, `vault.rs`, and `views.rs`. All 96 web assets matched.

Each process used the real in-memory App router with fixed 500-note and 2000-note fixtures. The four routes were root directory, nested directory, root note, and nested note. Selected bodies mixed prose, code, math, headings, and special characters. Each route had one first request, five warmup requests, and fifteen warm samples. Each arm value was the mean of its two process medians. These fixtures had no translations or attachments.

The fixed rule required at least five percent less time for all six warm note and nested-directory rows. Both B process medians also had to be below both A process medians. Two warm root controls and all eight route-first controls allowed at most five percent regression.

| Notes | Route | Warm A / B, ms | B / A | Primary gate |
| --- | --- | ---: | ---: | --- |
| 500 | Nested directory | 0.573931 / 0.502761 | 0.87600 | Pass |
| 500 | Root note | 0.649860 / 0.638696 | 0.98282 | Fail |
| 500 | Nested note | 0.827986 / 0.791843 | 0.95635 | Fail |
| 2000 | Nested directory | 1.524723 / 1.453989 | 0.95361 | Fail |
| 2000 | Root note | 2.316845 / 2.463271 | 1.06320 | Fail |
| 2000 | Nested note | 3.134748 / 3.272965 | 1.04409 | Fail |

The combination failed five primary gates. All ten controls passed. All four measured processes returned zero. Offline audit directly compared 704 complete responses by corresponding route, with no normalization. Status, all header values, and body bytes matched. Source, tool, binary, and fixture bindings stayed fixed through the series. The audit command returned zero because the evidence checks passed. It retained `all_gates_passed: false`.

All four runtime files were restored to their saved bytes. This unit retains no runtime optimization or speed gain. The new tests keep one owned-browse isolation property across six fixtures and two page assertions. The property checks that caller changes to an owned browse result cannot change later complete Web HTML, MCP output, or the serialized public browse view. It does not compare every internal document field. These are finite contracts, not a proof for all inputs.

The result measures a combined candidate. It cannot assign costs to either shared type alone. It excludes TCP, browser parsing, layout, Windows, production data, and cold disk. Route-first requests can reuse caches filled by earlier routes. No memory or allocation cost was measured. Two process medians per arm give no stable-tail or statistical-confidence result. Records remain in workspace `tmp/navigation-content-cost-20261214/`. Do not repeat this combination unchanged. The four original goals remain incomplete.

## Rejected directory HTML cache

A directory file-list cache was tested on 2026-12-14. It kept one HTML value for each full browse key in a read epoch. The key used the vault ID, checked directory path, and exact relative path. Each request still ran the browse access checks. Notices, page layout, and query state stayed outside the cache. A per-key OnceLock prevented duplicate successful initialization. Direct Registry calls did not retain HTML.

One fixed Linux A/B/B/A series used the real in-memory App router and two fixtures with 500 and 2000 notes. Each route had one first request, five warmups, and fifteen warm samples. The warm value was the mean of the two process medians for each arm. Both primary nested-directory rows passed. Their B/A ratios were 0.36188 and 0.25046. These are observations from a rejected candidate, not retained speed gains.

Three of fourteen controls failed the fixed five-percent regression limit. With 500 notes, nested-directory first-request time increased by 27.95%, warm root-note time by 13.06%, and warm nested-note time by 7.28%. The first-request values used one observation per process. They do not establish stable first-load performance. All sixteen rows remain in the records. The series was not repeated and no limit was changed.

All four processes returned zero. Offline audit directly compared 704 complete responses. Status, all header values, and body bytes matched without normalization. The source, tool, fixture, and binary bindings passed. The audit returned zero for valid evidence and kept `all_gates_passed: false`.

A separate diagnostic ran four processes and compared 24 complete response pairs. With three visited keys, the candidate retained 147,566 HTML payload bytes for 500 notes and 469,836 for 2000 notes. The retained old scope had four keys and up to 897,290 bytes. These counts exclude container and allocator costs. Observed RSS ranges were 6,336–20,528 KiB for A and 6,200–20,648 for B at 500 notes; 6,364–54,768 for A and 6,196–54,820 for B at 2000 notes. These ranges are not the cache size. Reported VmHWM decreased in some steps on this host, so it supplies no reliable monotonic peak result. No memory threshold was defined.

The five candidate source and test files were restored to their saved baseline bytes. No directory HTML cache, its six new tests, or its six model queries remain in the repository. The rejected source and checks remain in workspace `tmp/directory-html-cache-20261214/`. This result excludes TCP, browser rendering, Windows, production data, and cold disk. It gives no retained application speed gain or 100x result.

The restored source passed the full npm tests, formatting, and all-target Clippy with warnings denied. A new complete browser run passed all 175 cases in the existing isolated user/network namespace, with three workers, zero retries, and unchanged limits. The wrapper exited with code zero. The normal build reproduced the saved Linux release and all 96 assets. No Windows or installed-program check ran in this unit. The four original goals remain incomplete.

## Immutable static resource tags

Static resource tags now use one process-lifetime OnceLock per embedded
file. A fixed table contains the canonical paths from include_dir. A
separate slot serves generated highlight.css. Each slot derives the same
quoted SHA256 as before. The first embedded request builds the slot table
without hashing unrequested resources. CSS generation starts only when
highlight.css is requested. MIME, methods, conditional rules, cache
policy, payload bytes, and frame policies stay the same.

One fixed Linux A/B/B/A series compared the saved runtime with this change.
The release packages used identical assets and a fixed test nonce. Each
warm row had five warmups and 21 batches of 100 requests. The table uses
the mean of the two process medians per arm. Time includes the probe's
request and Router construction, router call, body collection, and header
value copies. Production can reuse an existing Router.

| Resource | Request | A, microseconds | B, microseconds | B/A |
| --- | --- | ---: | ---: | ---: |
| client.js | get | 16.165 | 3.464 | 0.21430 |
| client.js | head | 16.549 | 3.410 | 0.20605 |
| client.js | conditional | 16.410 | 3.398 | 0.20708 |
| coral.css | get | 26.265 | 3.425 | 0.13039 |
| coral.css | head | 25.919 | 3.431 | 0.13237 |
| coral.css | conditional | 25.720 | 3.613 | 0.14047 |

All six primary rows pass the fixed five-percent improvement rule and
process-median separation rule. All sixteen warm controls pass the fixed
five-percent regression limit. Controls include small JavaScript, syntax
CSS, the largest chunk, a font, Mermaid, and a missing path. The summed
first-request sequence has B/A 0.91929 and passes the same regression
limit. It has only one observation per process and does not establish
stable cold-load behavior.

All four measured processes return zero. The 1876 retained responses
match in status, all header values, and exact body bytes without
normalization. Fixture paths and bytes stay unchanged. Tags are also
checked against SHA256 of the expected bytes. Immutable chunks can be
served from the browser cache without reaching this code. These results
exclude TCP, browser parsing, layout, Windows, and production data. They
do not establish a navigation gain or the overall 100x target.

A separate fresh-process instrumented diagnostic checks actual digest
calls. Eight concurrent first requests to client.js cause eight hashes in
A and one in B. Later conditional requests, mixed GET and HEAD requests,
and 32 query variants cause no new hashes in B. Four different new
resources each hash their own bytes once. Missing resources hash nothing.
Unrelated requests no longer call syntax_css. The 140 saved diagnostic
responses match completely. These counters are work evidence, not timing
or memory measurements.

The all-assets property now derives the expected tag from the expected
bytes. A new concurrent property checks 24 requests across two Apps,
three resources, and four conditions. Both Apps use the same test nonce
so their complete headers can be compared. This property does not assume
that process-wide slots are cold. The saved-runtime property run passes.

The normal build and full npm suite pass: 249 Rust tests and 160
TypeScript tests, with one existing ignored Rust benchmark and no skipped
TypeScript tests. Formatting and all-target Clippy with warnings denied
pass. All 175 browser cases pass in the existing isolated namespace, with
three workers, zero retries, and unchanged limits. The wrapper exits zero.
The final audit checks source, assets, saved responses, and prior records.
The source inventory grows by 141 lines: 16 runtime lines and 125 test
lines. This unit does not reduce the codebase. The fixed method,
source maps, raw responses, timings, and diagnostic records remain in
workspace tmp/navigation-cost-profile-20261214/. No installed program,
real note, refresh rule, dependency, Git history, or publication changes.
The four broad goals remain incomplete.

## Closed directory menu subtree rejected

A later prototype removes the contents of closed row menus from the
connected DOM before the first icon pass. It keeps the original nodes
and restores them on first open. Confirmation listeners bind before
removal. The product source is not changed by this prototype.

One fixed Linux browser series uses A/B/B/A at 500 and 2000 notes across
ten folders. It completes with 200 navigations and 64 first menu openings.
The warm directory median changes from 68.050 to 67.300 ms at 500 notes,
and from 114.150 to 104.350 ms at 2000 notes. Both fail the fixed B/A
limit of 0.90. All ten controls pass. Reject this candidate. Do not repeat
the series or change its gates. The durations run from trusted click to
DOMContentLoaded plus two frames, with reduced motion and normal HTTP
cache. They do not measure Windows or the complete app.

All 150 main response body comparisons match literally. Status and all
headers except transport Date match. Raw Date values remain saved. Each
run records 144 wire 304 responses. Five selected Network event types are
saved. These records do not classify every resource cache path.

The separate functional screen passes at 1280 light and 390 dark. Initial
PNG and accessibility output match. Complete DOM strings match after
every menu has opened once and closed. Two tool failures remain saved.
One counts the summary icon. The other records screenshot caret styling
on connected inputs. A reload before functional actions removes that
tool effect without normalizing the DOM. No timing run is repeated.

The source, fixed method, raw results, reviews, and rejection remain in
workspace tmp/directory-menu-subtree-20261214/. This unit retains no new
runtime code, property test, or speed claim. The installed program and
real notes stay unchanged. Automatic Git saving remains absent from
current source. Windows popup behavior remains unverified. The four
broad goals remain incomplete.

## Borrowed note sidebar rejected

A separate candidate borrows sibling documents for the note sidebar. It
keeps the public owned layout API. The tested full-page responses match
the baseline. The two direct behavior tests pass on both copies after
correction of one baseline test assumption. No candidate runtime or test
enters the product.

One fixed Linux in-memory App A/B/B/A series completes 7104 requests.
Each of the 1728 saved responses matches its corpus and route reference
in status, header names and value bytes, and body bytes. The probe also compares every warmup and batch response with
its row's first response. Fixture bytes and modification times stay fixed.

Both 2000-note nested-note primaries pass: thin metadata changes from
3.643 to 3.141 ms and rich metadata from 5.260 to 4.250 ms per request.
Two controls fail the fixed B/A limit of 1.05: thin-2000 nested-directory
has ratio 1.064200835, and rich-500 root-directory has ratio 1.050010275.
The latter still fails before rounding. Reject this candidate. Do not
repeat it or turn the passing local rows into an accepted speed claim.
These are complete App request times. They exclude TCP, browser paint,
Windows and production data.

The first build is rejected because Cargo reuses a library artifact. A
separate extension, bound before timing, cleans only the Coral release
package before each build. Both library and probe then compile freshly.
The original freeze, failure and performance gates stay fixed. The normal
product build restores the original release and assets. Unchanged runtime
and test inputs retain the earlier complete checks. Current Linux MCP
and Git-state regressions also pass. The installed Windows program is not
updated, and visible popup behavior remains unverified. Records remain in
workspace tmp/note-sidebar-borrow-impl-20261214/. The four broad goals
remain incomplete.


## Query allocation diagnostic

A scratch candidate avoids the query helper's map for one or two input
pairs. The existing form serializer still produces the output. The
fallback for three or more pairs keeps the original map. Both copied
packages build fresh native library and probe artifacts. All 602 complete
outputs match an independent UTF-8 byte oracle and the other arm.

Each observed two-pair call uses two fewer allocation requests and 432
fewer requested bytes. Each observed one-pair call saves two requests and 400
bytes. Other observed arities have equal counts. Direct allocator controls
pass, and measured calls leave zero tracked live bytes. These figures do
not measure RSS, route time, browser time, or Windows performance.

The candidate stays in workspace tmp/remaining-contracts-20261214/query-screen/.
No runtime change is adopted from this allocation-only screen. The first
scratch clean failure is retained. Its separate preparation recovery adds
only the missing target cache tag before the required clean. Each arm
then has one observation. This supplies no new application speed or 100x
result. The original four goals remain incomplete.

## Query route screen

The same query candidate has one fixed Linux App A/B/B/A comparison.
Both scratch arms retain the original Cargo manifest and lockfile. Both
native libraries and probes build freshly. The fixture has exactly 500
or 2000 notes. Its measured directory has 49 or 199 direct notes and one
child folder. Directory rows have no pagination. Every warm row uses 21
batches of five requests. All 3552 complete responses match in status,
all header value bytes, and body bytes without normalization.

Both warm directory primaries fail the fixed B/A limit of 0.95 and the
strict process-separation rule. At 500 notes, A takes 0.575138 ms and B
takes 0.576507 ms per request. At 2000 notes, A takes 2.234601 ms and B
takes 2.415712 ms. Their unrounded ratios are 1.0023811697202842 and
1.0810483429054378. Eight of the fourteen controls also fail. The
candidate is rejected. The series is not repeated and runtime stays
unchanged. Saved allocation savings do not establish a route speed gain.

These times cover the in-memory App route and full body collection.
They exclude TCP, browser rendering, Windows, and production data. Later
route-first requests can reuse earlier reads. Two process observations
per arm do not establish stable tails. Source, tools, binaries, fixture
bytes and modification times remain fixed during the series and audit.
Records remain in workspace tmp/query-route-screen-20261214/measurement/.
This comparison supplies no new 100x or whole-application speed result.

## Historical live editor selection index

The former CodeMirror live editor indexed source reveal intervals.
A balanced interval tree skipped subtrees that could not intersect a
selection. Text, parser, and server block changes rebuilt the index.
Cursor changes could reuse it. This module is now retired.

One fixed Chromium A/B/B/A comparison uses 30, 300, and 3000 generated
sections. Both versions use the same CodeMirror EditorView, complete
syntax trees, CSS, and viewport. The baseline is Coral 3.4.1. Each section
contains a heading, emphasis, link, list, task, and quote. The large note
has 48001 presentation items. Paired source, selection, item counts,
decorations, and DOM text match after each workload.

| Large-note operation | Baseline median, ms | Indexed median, ms |
| --- | ---: | ---: |
| Cursor movement within plain text | 5.0 | 2.7 |
| Movement across a format boundary | 7.3 | 6.7 |
| Open and complete parsing | 141.7 | 146.6 |
| Text edit and complete parsing | 84.0 | 86.2 |

The plain-text cursor median improves by 1.85 times. Its sampled p95
changes from 6.0 to 3.6 ms. All controls pass the fixed limit: candidate
median and p95 must not exceed baseline times 1.10 plus 0.5 ms. Opening
and editing the large note are slightly slower. The comparison measures
synchronous EditorView work. It excludes the application update listener,
network, storage, browser paint, Windows, and native IME input. It does
not establish a whole-application speedup or a 100-fold result.

The method, all samples, source hashes, and paired outputs remain in
workspace `tmp/goal-next-20261214/selection-benchmark/`. The unchanged-source
execution record is in `selection-benchmark-run/` beside that directory.

## Vditor input scans

The fork skips unused outline conversion but keeps heading ID updates.
It also skips Wiki and emphasis text-node scans when there are no matches.
It keeps the complete DOM parse and Lute conversion.

One fixed Linux Chromium A/B/B/A series compares this change with local
commit `771b68f`. Each version runs twice. Each run uses plain text,
inline formatting, and tables, with 100 or 1600 sections.
Each section has one heading.
Each case has five warm insertion/Backspace pairs and 30 measured pairs.
The statistics pool 60 measured samples per version, case, and operation.
They use the conventional median and nearest-rank p95. Profiling is off.

The following medians measure trusted keydown to the first complete
canonical Markdown update. Times are in milliseconds.

| 1600-section note | Old insert | New insert | Old Backspace | New Backspace |
| --- | ---: | ---: | ---: | ---: |
| Plain text | 344.35 | 199.70 | 349.35 | 204.35 |
| Inline formatting | 804.65 | 685.95 | 862.20 | 702.00 |
| Tables | 616.70 | 395.70 | 636.80 | 393.65 |

All six long-note medians meet the fixed 10 percent improvement gate.
All short and long controls meet the fixed ceiling: candidate median
and p95 must not exceed baseline times 1.10 plus 2 ms, for both canonical
update and the next animation frame callback.
The formatted note's insertion p95 still rises from 1016.8 to 1047.4 ms.
Its next-frame p95 rises from 1030.0 to 1069.5 ms.
Passing the ceiling does not mean that every tail improves.
The formatted note still has a clear input delay.

Every sample uses a trusted key, retains the expected tail, and has a
stable complete output hash for its operation. Every Backspace returns
the exact original source. Complete operation hashes match across versions.
An insertion can normalize Markdown formatting beyond the typed character.
This workload is not a one-byte update. Each version's executable and
embedded assets stay fixed. Workspace sources and dependencies stay fixed
within each phase. A2 uses candidate workspace files with the frozen
baseline executable and embedded assets.

The animation frame callback does not prove physical paint.
These finite headless Linux samples do not measure native Windows IME,
production notes, or arbitrary tail latency. They do not establish a
100-fold or whole-application speedup. The four broad goals remain open.
The frozen method, all samples, and source records remain in workspace
`tmp/vditor-input-next/`.

## Retire the unused CodeMirror live editor

The Vditor application no longer imports the old live decoration module.
This step removes its 617 runtime lines and 30 CSS lines. It keeps the
five CodeMirror startup fallback rules. Source editing and shared history
still use CodeMirror.

Four retired direct test files contain 1,207 lines. Their interval index,
decoration cache, and table layout assertions describe the former editor.
The application browser file adds 129 lines for 12 generated Vditor table
cases. These check real selection, edits, undo, redo, and a subset of draft
and save flows. They do not migrate every old input domain.
The solver removes 197 net lines for the retired selection models and
source binding. The remaining 33 UNSAT and 14 SAT results match their
expected outcomes. They do not prove the Vditor editor.

Fresh discovery with the existing authored-source rules counts 161 files
and 48,782 physical lines, including 1,504 blank lines. The local baseline
had 166 files and 50,704 lines. Runtime and CSS remove 647 lines; retired
tests remove 1,207; proof support removes 197 net lines; new browser cases
add 129. The net reduction is 1,922 lines, or about 3.79 percent of this
baseline. Vendor, generated assets, and documents stay outside this count.
This result does not meet the half-codebase target.

Only `coral.css` differs among the 111 rebuilt assets when compared with
the local baseline. The JavaScript assets are unchanged. No new latency
measurement was made. This retirement does not establish a speed gain.
Source inventories, failed fixtures, checks, and proof records remain in
workspace `tmp/vditor-retirement-20261215/`. The four broad goals remain open.

## Rejected Lute list guard and shared history calculation

This candidate tested list type before table-cell ancestor searches in Lute.
It also calculated the ordinary live history state once per transaction.
Runtime snapshot reconfiguration kept its original initialization rule after
a focused original-versus-candidate test exposed a regression.

One fixed A1/B1/B2/A2 application series used plain, formatted, and table notes
with 100 and 1,600 sections. A is the baseline. B is the candidate.
Edits were at the end of each note. Each phase had five warm and fifteen
measured insert/Backspace pairs per case. Each variant has thirty measured
samples per case and operation. CPU profiling was off. The main measure runs
from a trusted keydown to the first canonical Markdown update. The separate
animation-frame measure ends before physical paint. Statistics use the
conventional pooled median and nearest-rank p95. Times below are milliseconds.

| 1,600-section note | Operation | A median | B median | A p95 | B p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| Plain | Insert | 190.00 | 195.60 | 207.50 | 216.40 |
| Plain | Delete | 196.00 | 200.25 | 214.70 | 242.30 |
| Formatted | Insert | 784.55 | 590.05 | 985.10 | 705.20 |
| Formatted | Delete | 797.45 | 616.90 | 1018.50 | 831.20 |
| Tables | Insert | 412.00 | 332.15 | 488.30 | 422.70 |
| Tables | Delete | 410.75 | 333.30 | 477.10 | 431.70 |

The geometric mean of the six long-note median ratios is 0.85849.
However, plain-note deletion p95 fails both preset control gates.
Canonical p95 rises from 214.70 to 242.30 against a 238.17 limit.
Next-frame p95 rises from 219.10 to 248.30 against a 243.01 limit.
The candidate is rejected. Both runtime files are restored to the baseline.
The series was not repeated and its gates were not changed to accept it.
These samples do not establish the cause of the tail increase or a separate
gain from either change.

All recorded output hashes agree across variants. Every deletion returns
the exact original source. The candidate's complete 340-path source snapshot,
111 generated assets, binary, and installed manifest match after timing.
A1 working source changed during preparation, while its frozen baseline
binary and embedded assets stayed fixed. Runtime asset records cover loaded
JavaScript, not every served resource. The method was written before A1;
the phase reports do not independently anchor its earlier hash.

Keep the new original-runtime table/list differential cases and snapshot
initialization and inverse-read cases. The rejected source, full samples,
counterexamples, and validation records remain in workspace
`tmp/vditor-export-next/`. This step retains no new speed gain. Finite headless
Linux samples do not establish native Windows, IME, physical display latency,
or a 100-fold gain. The four broad goals remain open.

## Restricted native IR export

The live editor previously sent each changed document through the complete
compatibility and Lute conversion. The new writer reads checked paragraph,
ATX heading, inline, and plain rectangular table IR directly. Other content
keeps complete conversion. It does not debounce canonical Markdown updates.

Two earlier performance candidates remain rejected. The first used a
growing string and repeated suffix checks. Its fixed comparison had a long
canonical geometric ratio of 1.075017 and failed 14 numeric controls. The
later segmented writer passed its primary ratio at 0.680654, but failed all
eight long-table controls. Its long-table insertion and deletion canonical
medians rose from 359.65 to 400.70 ms and from 349.50 to 418.20 ms. Neither
candidate was retested to obtain acceptance.

A separate table diagnostic found short root enumeration calls on one
detached DOM. That result does not establish the cause of the application
regression or rule out allocation effects in another heap state. Sampled
application profiles still put substantial work inside complete Lute
conversion. The current candidate changes the table algorithm: it reads
plain cells, computes complete column widths, and writes the whole document
under the pinned engine's spacing rules. It does not export and join
independently trimmed table fragments.

Correctness checks compare exact strings with the pinned complete engine.
The production probe covers 8061 inputs, including 4746 accepted inputs with
no output differences. An independent table corpus covers 1717 inputs,
including 1012 accepted inputs with no output differences or DOM changes.
Generated browser properties check native output, complete fallback, and
the untouched input DOM. Standard unit checks and all 340 browser cases
passed. The browser suite used one worker. No native Windows check was run
for this change.

Keep the failed earlier checks. An earlier segmented writer's five-worker
browser command passed 332 cases and failed six. The retained triage records
startup waits, request errors, and timeout order. Later passes do not erase
those failures or establish their cause. Its records remain in workspace
`tmp/vditor-linear-export/browser-c-failures/`.

One fixed A1/B1/B2/A2 application series compares the restricted writer with
local commit `646635f`. Each phase uses fresh fixtures and browser contexts.
It covers plain text, inline formatting, and tables, with 100 or 1,600
sections. Each case has five warm and fifteen measured insert/Backspace
pairs per phase. Each variant therefore has thirty measured samples per
case and operation. All 960 raw samples remain, including the warm samples.
No build, test, profiler, or other timing ran during the series.

The following times run from a trusted keydown to the first complete
canonical Markdown update. Statistics use the conventional pooled median
and nearest-rank p95. Times are milliseconds.

| 1,600-section note | Operation | Old median | New median | Old p95 | New p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| Plain | Insert | 212.95 | 120.95 | 240.70 | 140.40 |
| Plain | Backspace | 212.85 | 123.55 | 238.50 | 140.20 |
| Formatted | Insert | 602.80 | 272.45 | 1315.80 | 343.40 |
| Formatted | Backspace | 622.85 | 290.40 | 783.80 | 366.40 |
| Tables | Insert | 337.60 | 196.15 | 362.70 | 263.70 |
| Tables | Backspace | 335.90 | 204.25 | 364.70 | 245.10 |

The six long-note median ratios have a geometric mean of 0.539089.
All 48 controls pass the fixed limit: candidate median and p95 must not
exceed baseline times 1.10 plus 2 ms. The controls cover both operations,
both note sizes, all three content kinds, canonical updates, and the next
animation frame callback. Both long-table canonical medians also pass the
additional strict improvement gates. Every sampled median and p95 is lower
in this series. These finite samples do not establish arbitrary tail bounds.

Every sample uses a trusted key and the expected tail. Complete canonical
hashes are stable per operation and equal across variants. Every Backspace
restores the exact original text. Each static response matches its frozen
variant's assets. The generated highlight CSS bodies were collected from
the two retained executables before the method was frozen. The method,
preflight, complete source, generated assets, installed manifest, and both
executables stay fixed through all four phases. Separate durable records
retain the actual launch and exit of every phase and the wrapper.

An independent reader recomputes the results from all raw samples and
checks the frozen bindings. The final result and limits remain in workspace
`tmp/vditor-table-export/`. These headless Linux Chromium tail edits do not
measure native Windows IME, physical input or display delay, every cursor
position, or production notes. This is no whole-application or 100-fold
speed result. The four broad goals remain open.

## Rejected direct live DOM export and mutation cache

Candidate F added direct live DOM reads and a mutation cache to accepted
candidate E. In its frozen application A1/B1/B2/A2 series, the six primary
median ratios have a geometric mean of 0.913679, below the 0.95 limit.
Both long-table canonical medians also passed their strict improvement
gates. Nine of the 80 fixed controls failed, all at p95. For 1,600 plain
sections, insertion canonical p95 rose from 131.00 to 154.40 ms against a
146.10 ms limit. For 100 sections with an early unsupported block,
deletion canonical p95 rose from 21.20 to 42.90 ms against a 25.32 ms
limit. F is rejected. These Linux Chromium samples do not establish the
cause of the tail increases. The series was not rerun and its gates were
not changed.

An independent reader reproduced the decision from all raw records and
verified the frozen source, assets, output bytes, responses, and exit
records. The separate static engine-read series passed its evidence
checks. It has no numeric acceptance gate and does not override the
application rejection.

F passed the standard checks before timing. After rejection, the source
was restored to E. Checks matched all 341 source files. A fresh build
matched all 111 generated assets, the installed manifest, and E's retained
executable byte for byte. The full test suite was not rerun after
restoration. The rejected source, raw samples, and validation records
remain in workspace `tmp/vditor-direct-dom/`. No new speed gain is retained.

## Rejected definition-presence input guard

Candidate G is rejected. It added a definition-presence guard to accepted E.
It skipped the IR input innerText check and two empty collection loops
when the editor had no reference or footnote definitions. A separate
instrumented trace found no innerText layout trigger in 18 ordinary tail
edits. The selection layout remained. Removing that trigger did not
establish an application speed gain.

One frozen A1/B1/B2/A2 series kept the original ten cases and added four
reference and footnote cases at 100 and 1,600 sections. Each phase used
five warm and fifteen measured insert/Backspace pairs per case. All 2,240
raw records remain: 560 warm and 1,680 measured. Each variant has thirty
measured values per case and operation. Timing had no profiler.

Sixteen of the 112 fixed controls failed, all at p95.
The six primary canonical median ratios have a geometric mean of
0.9717406778, above the 0.97 limit. The 1,600-section table deletion
canonical median also failed its strict improvement gate: it rose from
184.85 to 189.20 ms. Its canonical p95 rose from 226.90 to 316.30 ms,
against a 251.59 ms control limit. These samples do not establish the
cause of the increases. The series was not rerun and its gates were not
changed.

An independent reader found the evidence consistent and reproduced the
numeric rejection. It found no evidence-check failures. The aggregate
command exited with code one.

The first new definition fixture failed exact deletion recovery on
accepted E when definitions preceded the tail. Before timing, only the
four new fixtures moved those definitions after the tail. The original
ten constructors and all numeric gates stayed fixed. The old failure
remains an accepted-E counterexample. The fixture correction did not
repair the runtime behavior.

After rejection, all 341 source files were restored to the E baseline.
A fresh build succeeded and matched all 111 generated assets, the installed
manifest, and E's retained executable byte for byte. The full test suite
was not rerun after restoration of this same verified baseline.

The rejected source, fixture failures, complete raw samples, mechanism
trace, and validation records remain in workspace
`tmp/vditor-definition-guard/`. No new speed gain is retained. These finite
Linux Chromium tail edits do not establish native Windows IME behavior,
physical display delay, arbitrary latency bounds, or a 100-fold gain.

## Rejected source view lifecycle candidate

Candidate H kept the complete canonical EditorState and history in one
transaction owner. It removed the hidden source EditorView in ready live
and preview modes. Write, split, and loading fallback modes created a
source view from that same state. H changed only `src/editor.ts` at runtime.
The history reducer, Markdown exporter, live adapter, and backend stayed fixed.

H passed build, unit tests, all 351 browser cases, formatting, Clippy, and
the existing solver checks. The solver models do not cover the new state
owner or source view lifecycle. Source review and finite lifecycle cases
do not prove a memory bound or native Windows IME behavior.

One frozen A1/B1/B2/A2 series retained 2,240 input records and 960 mode
switch records. All 112 input controls, 24 mode controls, and four strict
primary median gates passed numerically. The four primary median ratios
have a geometric mean of 0.7270521073, below the fixed 0.90 limit. These
numbers do not qualify H for acceptance.

In 183 mode records, both animation-frame timestamps were equal. This
violates the frozen evidence rule. Both variants
and all four phases contain such records. The actual callback times from
`performance.now()` stayed ordered, and their elapsed values matched the
recorded differences. This distinction does not repair the failed rule
or establish its cause.

Both the aggregate and the independent reader rejected the evidence.
H is rejected. The series was not rerun, and no gate or frozen tool was
changed. The numeric results are retained as diagnostics only. No speed
gain from H is kept.

The rejected source, tests, complete records, and failed checks remain in
workspace `tmp/vditor-state-view/`. The earlier full browser failure also
remains. Its search test added native DOM focus after selecting a match.
A separate E/H diagnostic found selection loss after that action on both
versions. The final test checks the selected match and exact replace,
undo, and save results. H does not repair the native focus behavior.

After rejection, both changed source files were restored to the accepted
E runtime and tests. All 341 source files matched the baseline before this
report changed. A fresh build matched the retained E executable, all 111
generated assets, and the installed manifest. The full test suite was not
repeated for the same restored inputs.
Production remains 3.4.1. The four broad goals remain open.

## Rejected parsed IR traversal candidate

Candidate I removed temporary attribute, child-node, and filtered class
arrays from the parsed IR exporter. It kept the same grammar and fallback.
Its final build, unit, browser, formatting, Clippy, differential, and
existing solver checks passed before timing. The solver models do not
prove the exporter or the whole editor.

The one frozen performance series stopped in A1. All fourteen cases failed
the fixture source check before any input sample. The endpoint preflight
created notes with an `Endpoint` title. The formal tool used `Timing`.
Coral writes that title into frontmatter. The input body files match, but
the complete note hashes differ. The failed tool did not save its downloaded
notes before the check. The diagnosis distinguishes that missing observation
from the title difference established by source and retained preflight files.

A1 and the series exited with code one. B1, B2, and A2 did not start.
The independent reader also rejected the incomplete evidence. No speed
ratio was calculated. The series was not rerun, and the frozen method and
tools were not changed. I is rejected; no speed gain is retained.

The rejected source, checks, failed series, and diagnosis remain in workspace
`tmp/vditor-iterator-export/`. Both changed files were first restored to E.
All 341 baseline source files matched. A fresh build matched all 111 assets,
the installed manifest, and the retained E executable. The new boundary
properties are verified separately on E. They do not retain the rejected
runtime change. Production remains 3.4.1.

## Rejected IR snapshot clone candidate

Candidate J read complete IR HTML without a deep clone when no cleanup
was needed. It mapped nonempty Text endpoints to normalized paths and
UTF-16 offsets. Cleanup, Element points, and empty Text points kept the
original clone path. The runtime change is rejected.

The differential check compared 8,102 captures with the retained engine.
It found no snapshot, live DOM, or live selection differences in its
finite domain. Build, unit tests, formatting, Clippy, and the complete
344-case browser recheck passed before timing. The first complete browser
run failed one reading-page math case. Five static requests, including
`client.js`, reported `ERR_NETWORK_CHANGED`. The document returned 200.
The underlying network cause is unknown. The unchanged targeted case
and complete recheck passed. The original failure remains in the records.

One frozen A1/B1/B2/A2 series retained all 2,240 input records: 560 warm
and 1,680 measured. It covered seven note kinds at 100 and 1,600 sections.
Each variant has thirty measured values per case and operation. Complete
canonical source, first setter output, definition text, and caret points
matched the untimed oracle. Backspace restored the exact original bytes.

The marks-1600 canonical medians fell from 254.25 to 240.35 ms for insertion
and from 270.60 to 249.35 ms for deletion. Their geometric ratio was
0.9333238687, below the fixed 0.95 limit. Both strict median gates passed.
These diagnostic improvements do not override the failed controls.

Six of the 112 fixed controls failed, all at p95:

| Case and operation | A canonical | B canonical | A next frame | B next frame |
| --- | ---: | ---: | ---: | ---: |
| refs-1600 insert | 216.00 ms | 305.70 ms | 220.70 ms | 312.10 ms |
| refs-1600 delete | 214.50 ms | 304.40 ms | 219.10 ms | 310.30 ms |
| footnotes-1600 delete | 236.90 ms | 288.60 ms | 241.80 ms | 296.20 ms |

Each control required `B <= 1.10 * A + 2 ms`. Both independent readers
verified the complete evidence and reproduced the rejection. The series
was not rerun, and its frozen tools and gates were not changed. These
headless Linux Chromium samples do not establish the cause of the p95
increases, native Windows IME behavior, or physical display latency.

The rejected source, binary, full records, and checks remain in workspace
`tmp/vditor-snapshot-capture/`. The Unicode snapshot property is retained
without clone-count requirements. It checks observable capture behavior.

A fresh build after restoration matched all 111 accepted E assets, the
installed dependency manifest, and the retained E executable. Only this
guide, the invariant guide, and the browser property differ from the
baseline sources. The invariant guide changed during that build. Runtime
sources and the property did not change during it.

On restored E, the standard build and unit checks and the complete Vditor
editor browser file passed. Sources, assets, the dependency manifest, and
the executable stayed unchanged during those checks. The complete
application browser suite was not rerun after restoration. Its 344-case
result above applies to J. Only this result paragraph changed after the
retained checks. No new runtime speed gain remains from this experiment.

## Directory draft refresh work

Directory draft recovery now ignores storage events for reading positions,
reading lists, drawer preferences, and unrelated application keys. Events
for v2 drafts, saved-draft markers, and storage clear still refresh the list.
Recovery on `pageshow` remains. Each draft record is parsed once per refresh.

A real two-tab browser probe uses sixteen draft records. One unrelated
reading-position event previously caused sixteen draft reads, thirty-two
JSON parses, and one list replacement. All three counts are now zero.
Recovery links, their order, and hidden state match through draft changes,
saved markers, and storage clear. In this probe, initial mount and initial
page show still perform two refreshes. Their total parse count falls from
sixty-four to thirty-two. These are work counts. No navigation-time ratio
is established.

The browser test covers zero, one, and sixteen drafts.
It checks peer additions and removals, saved markers, clear, `pageshow`
recovery, and stable nodes for unrelated events. Separate reverted-listener
and duplicate-parse controls both fail this case. The ownership, writer,
fingerprint, and recovery-graph code is unchanged. The solver source hash
was updated after that review; its proof domain did not expand. Evidence
remains in workspace `tmp/draft-navigation-audit-20261217/`.

## Reading version checks

The reader uses `GET /api/document/version?uri=...` on page show, focus,
and return to a visible tab. The response contains only `version` and
`note_version`. The old `GET /api/document?max_chars=1` request still
allocated UTF-16 units and extracted headings from the complete document.
The new route skips this work. The content-reading API keeps its existing
pagination contract.

The new route uses the same document access checks, read epoch, and family
description as the content-reading API. Application writes reset the read
epoch. Browser reload and MCP refresh discover external changes. A failed
family description still returns the selected file version with an empty
`note_version`. Successful responses use `Cache-Control: no-store`.

A frozen Linux loopback HTTP A/B/B/A comparison uses the same four files.
Each variant has 64 measured requests per file. All 512 measured requests
and 128 warmups remain in the record. Timing ends after the full response
body arrives and before JSON parsing. No build or test runs during timing.
Median and p95 use the nearest-rank rule.

| File | Old median, ms | New median, ms | Old p95, ms | New p95, ms |
| --- | ---: | ---: | ---: | ---: |
| Small ASCII, 13 KB | 1.234 | 0.830 | 1.643 | 1.052 |
| Large ASCII, 6.94 MB | 9.821 | 0.839 | 11.207 | 1.152 |
| Small CJK, 33 KB | 1.218 | 0.841 | 1.580 | 1.038 |
| Large CJK, 16.67 MB | 17.851 | 0.846 | 19.564 | 1.334 |

The large-file median gains are 11.70 and 21.10 times. Both large cases
meet the fixed twofold gain rule. Small cases meet the fixed limits of
1 ms added median time and 2 ms added p95 time. New responses are 160 bytes
for these fixtures. Old responses range from 1,582 to 6,548 bytes.

This measures a warm version request. It does not measure first open,
directory navigation, typing, native Windows input, or whole-application
speed. The evidence remains in workspace `tmp/reading-version-20261218/`.

## Initial live toolbar state

The live handoff now reads the initial format state after it restores the
snapshot and removes the pending editor. It still updates the toolbar
before it reports ready. The old order read selection before restoring the live snapshot. Twelve
generated browser cases found an unpressed format button at readiness,
although the live selection was inside that format. The corrected order
passes those cases. This is a behavior fix, with no measured speed gain.

Production CPU profiles first identified the early selection read as a
possible cost. Those profiles include sampling and automation costs.
They do not establish a native layout cause or a speedup.

A separate, frozen Linux Chromium A/B/B/A comparison completed all 96
planned starts: 16 warmups and 80 measured starts. Each version has ten
measured starts per file. All content, focus, history and transport checks
passed. No sample was retried, removed, trimmed or replaced in that run.
The following values use nearest-rank median and p95. With ten samples,
p95 is the largest value in each group.

| File | Old median, ms | New median, ms | Old p95, ms | New p95, ms |
| --- | ---: | ---: | ---: | ---: |
| Short plain | 188.4 | 201.4 | 243.1 | 243.6 |
| Plain, 1600 paragraphs | 347.8 | 369.0 | 488.2 | 544.3 |
| Rich inline, 1600 paragraphs | 1507.8 | 1586.1 | 1751.0 | 2540.8 |
| Long frontmatter and body | 371.3 | 394.1 | 421.8 | 503.8 |

Every new median is slower in this run. The rich-file old block medians
also drift from 1409.9 to 1677.0 ms. The new block medians are 1664.2 and
1503.4 ms. This finite run does not isolate the cause of the slow samples
or establish that the change has no performance cost.

Timing starts before the held real Lute request is released. It ends at
the ready attribute notification. Save keeps focus and no text is entered.
The interval includes automation and loopback costs. The next animation
frame is also recorded. Neither value measures physical paint. Early
typing, Windows input, directory navigation and whole-application speed
are outside this comparison.

An earlier comparison failed because the copied candidate program had no
execute permission. It retained 48 old-version starts and 48 unattempted
candidate records. That failed run remains separate. No earlier sample is
used in the complete comparison. Evidence remains in workspace
`tmp/startup-cpu-20261218/`. The complete comparison is in
`performance-confirmation/run-01/`; the failed one is in
`performance/run-01/` below that evidence directory.
