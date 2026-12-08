# Invariants and verification

This guide describes the source tree's generated tests, counterexample checks, and optional solver models. Generated tests exercise finite inputs and schedules. Solver results establish the encoded formulas under their assumptions. Neither establishes that every historical bug has been converted into a property or that the whole program is correct.

## Run the checks

Run commands from `sys/`, with the Node dependencies installed and Rust 1.89+ and Cargo. Use `npm.cmd` in Windows PowerShell. Set `CORAL_CARGO` when Cargo is not on `PATH`. Browser checks require Playwright Chromium or a local browser selected by `CORAL_BROWSER_EXECUTABLE`; see the [development instructions](../../../README.md).

| Command | What it runs |
| --- | --- |
| `npm test` | Builds the Rust program. Runs Rust unit and integration tests, then JavaScript tests and the frozen TypeScript reference. |
| `npm run test:properties -- --cases=100` | Builds the program. Runs Rust tests and every `tests/*.property.test.ts` file. The case count controls the Rust document-page generator. This command does not run a coverage-guided fuzz campaign. |
| `npm run test:browser -- --workers=1` | Builds and runs the full browser suite against temporary Rust servers, including the generated drawer and confirmation traces. |

The property command is in [check-properties.mjs](../../scripts/check-properties.mjs). Rust [native tests](../../tests/native.rs) check document bytes, UTF-16 pages, stale versions, writing CI, language families, search, moves, trash, permissions, large attachments, and symbolic links. The generated page test reports its seed on failure.

The Rust [recovery tests](../../rust/recovery_tests.rs) run selected external-editor schedules. They check source replacement, target replacement, changes through a retained inode, and cleanup failure. They also check failed translation creation with changed text or an existing recovery file. These tests cover finite schedules. They do not establish power-loss durability or all filesystem races.

The browser generators in [browser.spec.ts](../../tests/browser.spec.ts) check 384 drawer toggles with eight reloads, and 96 confirmation cycles involving repeated submissions, acceptance, cancellation, and page restoration. Their model checks immediate state and approval ownership. Scheduling, frame performance, clipboard APIs, and other browser behavior still need their existing scenario tests.

Tests use temporary fixtures. Keep new tests independent of the user's running service and real notes.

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

[prove_invariants.py](../../verification/prove_invariants.py) writes the SMT queries and `results.json` to the selected directory. A successful run expects **six UNSAT results and five SAT counterexamples**:

| Queries | Expected result | Meaning and assumptions |
| --- | --- | --- |
| `page_bounds_32`, `page_bounds_64` | Two UNSAT | For every signed 32-bit or 64-bit input with nonnegative total/cursor and positive limit, capped remaining-count arithmetic stays within the page interval and advances when another page exists. |
| `read_bounds_and_progress_32`, `read_bounds_and_progress_64` | Two UNSAT | Given `0 <= begin <= stop`, `0 <= offset <= stop-begin`, and `1 <= count <= 64000`, read bounds and the modeled surrogate-pair end adjustment stay within the section and make progress. A crossing pair is assumed to occur only at a nonempty interior end boundary. |
| `draft_remove_preserves_foreign_model`, `draft_replace_preserves_foreign_model` | Two UNSAT | A modeled removal or replacement preserves a foreign present entry. Integer-indexed arrays represent ownership and payloads; zero means absence. Replacement assumes a fresh absent ID and an old entry owned by the actor. |
| `old_cursor_overflow_32/64`, `old_heading_offset_overflow_32/64` | Four SAT | Maximum signed cursor/offset values provide counterexamples to the former addition-before-bounds-check arithmetic. |
| `draft_id_collision_counterexample` | One SAT | Reusing an existing foreign ID can overwrite its payload. The fresh-ID assumption is necessary; UUID uniqueness is not proved here. |

The arithmetic queries cover all inputs satisfying those preconditions at both machine widths, rather than sampling integers. The ownership queries use unbounded integer arrays, but describe one transition, not every browser/storage interleaving. They do not prove storage atomicity, scalar alignment, encoding fidelity, cryptographic uniqueness, filesystem behavior, or application correctness.

The script checks fingerprints for two frozen Go files and the current TypeScript draft module before solving. These models do not verify the Rust backend. A mismatch requires reviewing source/model correspondence and then updating `SOURCES`; refreshing a digest alone does not validate a changed model. Caller preconditions also need review when callers change. The script does not translate Go or TypeScript mechanically, and the source-to-model refinement remains manually reviewed and property-tested. A solver timeout, `unknown`, or unexpected result fails the run.

## Frozen Go coverage and gaps

The following matrix describes the frozen Go reference. Passing these checks does not validate Rust. Run its seed tests with `npm run test:reference:go`. They require Go 1.26+.

The 2026-12-01 audit of public history through `5aa06f6`, together with this working-tree audit, identified **47 active regression/contract families and seven retired families**. Feature-introduced safeguards count as contracts; their presence does not establish that each failure occurred in production. The matrix below summarizes coverage rather than reproducing every historical test.

| Contract and commit evidence | Generated evidence | Remaining scope |
| --- | --- | --- |
| Resource paths, bytes, versions, and typed metadata: `c651c5c`, `816e59a`, `80d2dae` | [invariants_property_test.go](../../tests/go-reference/internal/coral/invariants_property_test.go): URI/unsafe-path, download, UTF-16 paging, versioned-write, YAML, and body-update fuzz targets | Configuration precedence, arbitrary symlink/reparse-point races, and complete filesystem schedules remain outside these generators. |
| Numeric ordering and index precedence: `5863227`, `d7de640` | [rendering_property_test.go](../../tests/go-reference/internal/coral/rendering_property_test.go): `TestGeneratedNaturalOrderLaws`, `TestGeneratedNaturalNumericValuesAndTies`, `TestGeneratedIndexPrecedenceExcludesDirectories` | Finite filename corpora and temporary filesystem fixtures, not a proof over every filesystem snapshot. |
| Language families and grouped operations: `fe0c841` | `TestGeneratedLanguageFamilyPartitions`; [lifecycle_property_test.go](../../tests/go-reference/internal/coral/lifecycle_property_test.go): `FuzzBilingualNoteLifecycle`; [language_rollback_property_test.go](../../tests/go-reference/internal/coral/language_rollback_property_test.go): `FuzzLanguageRollbackPreservesTranslations` | Malformed families, collisions, trash/restore, and failed-language withdrawal are bounded; crashes and arbitrary multi-process observations remain unproved. |
| Search and link-preserving moves: `80d2dae`, `217e2f3` | `FuzzSearchConjunctionInvariants`, `FuzzRelocationSourceOpacity` | Search ranking/snippets and the complete Markdown/alias grammar still rely on selected examples and compatibility checks. |
| HTML, Mermaid, math, and CJK delimiters: `a09016f`, `a74c72f`, `5863227` | `TestGeneratedRawHTMLAndFenceOpacity`, `TestGeneratedMathDelimitersKeepTeXInertAndCodeLiteral`, `TestGeneratedCJKPunctuationEmphasisBoundaries` | Browser sandbox/CSP and third-party renderer behavior require browser scenarios; their implementations are not formally verified. |
| Independent/copied-tab drafts, migration, and recovery: `80d2dae`, `217e2f3` | [drafts.property.test.ts](../../tests/drafts.property.test.ts): identity, ownership graphs, save resolution, and 12,288 modeled store transitions | Delayed save acknowledgements, selection, and real inter-process localStorage schedules remain separate UI concerns. |
| Drawer preferences and fresh confirmation approval: `217e2f3`, `25e0bf5` | The two generated browser traces described above | Clipboard, focus, reading restoration, motion timing, and no-JavaScript behavior retain their scenario tests. |
| Move/trash/restore ownership: `80d2dae`, `fe0c841`, current counterexample fixes | `FuzzPlainNoteLifecycle`; [transfer_property_test.go](../../tests/go-reference/internal/coral/transfer_property_test.go): `FuzzTransferConcurrentEditors` and wrapper/batch regressions; [recovery_property_test.go](../../tests/go-reference/internal/coral/recovery_property_test.go) | Selected replacement/rollback schedules and private-namespace assumptions, not all interruptions or power failures. |
| Offline package contents and usable interface URLs: `a89a545` | [archives.property.test.ts](../../tests/archives.property.test.ts): tar/ar checks, whitelist, determinism, and structural ELF rejection; [urls_property_test.go](../../tests/go-reference/internal/runtime/urls_property_test.go): `FuzzWildcardURLSets` | Exact archive-name duplicate policy, bounded address catalog, and minimal ELF fixtures. These do not establish executable loading, systemd installation state, or arbitrary network discovery. |
| Cache freshness, Git staging, forms/import outcomes, and service startup: `816e59a`, `217e2f3`, `a89a545` | Existing regression and browser scenarios | Dedicated generated models for those state spaces remain incomplete. Release-language/branding requirements from `5aa06f6` also require editorial review. |

Seven retired families concern the removed Python/LLM wiki, journals/jobs, templates/pins, old editor routes, and Docker build path. Their removal was recorded in the earlier rebuilds, including `c651c5c` and `3bca84a`; it is not code reduction achieved by this iteration. Frozen TypeScript tests exercise the reference implementation and do not by themselves validate the Rust backend.

## Counterexamples and recovery boundaries

| Observation | Current disposition |
| --- | --- |
| Extreme list cursors and heading offsets overflowed before validation. | Page bounds cap the remaining count before addition; read offsets are checked against the section span before addition. Native generated arithmetic and Web/MCP extreme-parameter regressions cover the correction. |
| An `index.md` directory received document-only precedence and moved its descendants ahead of numbered notes. | Index precedence now applies to files. Nine generated case/extension fixtures check scans, browsing, and paginated listings. |
| Inline angle Coral destinations were scanned twice, while link titles could be mistaken for additional targets. | Destination/title regions are masked after recognizing the inline link; nested image-label scanning remains available. Public relocation properties preserve link targets and opaque source bytes. |
| Replacing a source after its final digest check allowed an unchecked unlink to delete the replacement. | Public source and rollback-target paths are captured before deletion. Failed-language cleanup also uses safe withdrawal instead of its former check/unlink sequence. Properties cover replacement, recreation, late inode writes, and retained recovery state. |
| Reading `"😀"` at UTF-16 offset 1 returns U+FFFD. | Residual counterexample to arbitrary scalar-aligned starts. Sequential reads following returned `next_offset` avoid that boundary; the arithmetic proof does not establish scalar alignment. A page limit of one unit can return two units to keep an astral scalar intact. |
| Repeated serialization of a body beginning `"\n\nbody"` produces `"\nbody"`, then `"body"`. | Residual counterexample to exact leading-newline preservation and serialization idempotence. The serializer explicitly removes one leading newline. Rename/download byte-preservation is a separate contract. |

Transfers keep a visible link while capturing the source into an owned `.coral-backups/transfer-<id>` directory. Identity/hash checks precede removal of captured paths; rollback restores public paths with exclusive links so a newer file wins. Unresolved captures and their `state.json` remain for manual inspection. Errors expose root-relative `retained_paths`, `from`, `to`, and `completed` through transfer recovery details, including nested batch recovery.

Failed language creation withdraws its new translation to `.coral-backups/<operation_id>/withdrawn-language.md`. Successful rollback still removes the translation from the public listing. A changed translation or an existing withdrawal backup is preserved and reported as a conflict. The original failure details and any transfer recovery details remain available in the returned error.

`completed: true` describes the individual transfer, including cases where its cleanup failed; it does not certify that the surrounding multi-file operation committed. Inspect retained files and the manifest through local filesystem access before manual recovery. The holding pathnames must remain owned by the transfer. Automatic crash recovery, hostile changes to that private namespace, and power-loss durability are not established.

## Maintain the evidence

When a failure appears, preserve its seed or minimized trace and the existing regression examples. State the independent expected behavior and its input domain before changing production code. A counterexample to a stronger inferred claim, such as arbitrary scalar alignment, is not automatically a regression in a documented contract.

After a correction, run the affected properties and the required build/unit/browser checks for the reviewed candidate. Record its revision, actual commands, fuzz bounds, skips, platforms, and solver results; a targeted passing run is not full verification. Selected rejected mutants demonstrate sensitivity to those mutations, not a project-wide mutation score or proof that every defect is detected.
