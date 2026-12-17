# IR structure capture and Markdown export

`src/vditor-capture.ts` captures live IR for the
[editor session](editor-session.md). The writing page uses
`captureStructure()`, `restoreStructure()`, and `exportStructure()`.
It does not keep an incremental Markdown document during live input.

The old source projection, source normalization state, and CodeMirror
snapshot-history modules are removed. Their patch and effect APIs are
not part of the current adapter.

## Snapshot values

A snapshot contains immutable CodeMirror Text values for display and
content identity. It also contains optional selection endpoints and the
import context. The context retains the exact original Markdown and its
Lute import baseline. The session copies and freezes the context and
selection when it accepts a snapshot.

Display is the complete normalized IR HTML. Capture cleans empty style
attributes and runtime preview styles on clones. It normalizes adjacent
Text nodes on those clones. It does not normalize the live DOM.

Selection uses child-node paths and UTF-16 offsets in the normalized
display. It retains anchor and focus direction. Capture leaves live nodes,
the active Range, and its endpoints unchanged. A selection outside the
editor has no snapshot selection.

Content identity removes known display changes from a separate clone.
These include preview content and attributes, expansion classes,
paragraph indentation, generated table-of-contents entries, image
captions, and resolved image URLs with a retained source marker.
Other attributes and source markers remain part of content identity.
The full display remains available for restoration.

This equality rule requires engine-owned preview nodes. An injected
preview class inside link text can hide a source edit from content
identity while Lute exports that edit. The existing boundary
counterexample remains valid. This rule does not establish equality
for arbitrary DOM injection or extensions.

## Capture updates

The observer consumes delivered mutation records and pending records.
It replays root insertions and removals in order. Descendant mutations
refresh the containing top-level element. If replay cannot establish
the root order, capture reads the root again.

The retained units contain live element identities and separate display
and content strings. Patches update the immutable Text values. A capture
returns complete snapshot values, so a discarded capture does not require
the caller to apply its patches before the next capture.

With a retained capture and no mutation records, capture reuses the Text
values and reads the selection again. Endpoint blocks still require
clones and current normalized paths. With mutation records, capture scans
unit metadata and builds the next node index. These operations do not
establish constant work per edit.

All IR block types use the same structure capture. Root Text or other
non-element nodes use a complete clone and clear the retained unit state.
A later root containing only elements can start a new retained capture.
An empty element root is also valid.

Markdown replacement and snapshot restoration discard the old observer
and retained capture. Destroy disconnects observation and clears pending
records. The adapter does not publish input after destruction.

## Export boundaries

`exportStructure()` converts only the supplied snapshot display through
Lute. It uses that snapshot's import context. It does not substitute the
current DOM or a later import context. Retained snapshots can therefore
be exported after later edits, captures, replacements, or restores.

If the converted body equals its import baseline, export returns the
complete original string. Otherwise, it keeps the original BOM and
frontmatter prefix, uses the first original newline sequence, and keeps
the existing final-newline rule. A reset from an empty string to a BOM
has a different import context even when the editable body is unchanged.

The compatibility wrapper in `src/vditor-export.ts` still uses direct
projection for checked paragraphs, ATX headings, and plain rectangular
tables. Other grammar and unknown attributes use complete Lute export.
This is an export optimization. It is not a second live document model.

Direct export trims the combined raw contribution once, removes U+200B,
and adds LF. Filtering before trimming is not equivalent. For example,
U+200B around ` protected ` retains its edge spaces. CR and NBSP are not
members of the trim set.

Table export checks the complete table because a changed cell can change
padding in every row. It retains first and last block separator rules.
It rejects namespaced attributes and noncanonical WBR elements.
Each adjacent raw Text run must have paired UTF-16 surrogates before WBR
or U+200B cleanup. Splitting a pair across WBR or U+200B requires complete
export. Fallback keeps the pinned exporter's behavior for damaged input.

## Image reference rendering

Direct relative images do not read reference definitions. Between image
resolver calls, reference images share one definitions string within the
render call. An empty definitions string is a valid shared value.

The image resolver can call a language function before it reads the
request cache. That function can change the definition blocks. The
renderer therefore clears its local definitions value after every
resolver call, including direct images and cached requests. The next
reference image reads the current definitions. Each render starts with
no shared value, so later definition edits remain visible.

## History and verification limits

The session owns application history. Known display and selection changes
do not add content history or clear redo. Source fallback and live input
use that same history, with a boundary at editor handoff. The adapter
requires host history and disables Vditor's native history. Separate raw
vendor fixtures check the vendor's native history path.

The session properties check content history, selections, branches,
saved frames, and retained exports. Browser cases check the real adapter,
Lute conversion, DOM mutations, selection paths, import bytes, rich
grammar, and input lifecycle. Complete native snapshots and fixed source
strings provide separate expectations where applicable.

The retired CodeMirror effect implementation had an arbitrary
nonhistorical-source counterexample: historical `A -> AB`, source-only
`AB -> ABC` outside history, then undo. Its change-set length error remains
in the historical records. It does not describe the current session API.
No ordinary application trigger was established for that old trace.

These finite checks do not prove arbitrary DOM, every Markdown conversion,
native Windows input methods, all implicit invariants, or a latency ratio.
