# Editor session

`src/editor-session.ts` owns content and history in the writing page.
The page has one live writing surface and no view selector.
The native textarea accepts input while the live engine loads.
CodeMirror provides a fallback when that engine cannot load or a source
command needs it during loading. All paths use the same history.
The Rust service and disk format are unchanged.
The page does not expose buttons for writing, source, split, or preview
modes. The toolbar keeps only the eight formatting actions used by Coral:
headings, bold, italic, link, list, check, quote, and code.
The former hidden-source change helper and its direct algorithm tests are
removed. The session no longer updates that source document during live
input.
The legacy adapter source projection and CodeMirror snapshot effects are
also removed. The adapter captures structure directly for this session.
The source fallback uses the session history, not the retired effects.

## Content and display

A live frame keeps immutable Text values for the full IR display and its
content identity. It also keeps a copied selection and the import context.
The context contains the exact imported source and the Lute import baseline.
A source frame keeps the raw string and its source selection.

`src/vditor-capture.ts` observes changed top-level nodes. It captures every
IR block type. Unsupported root node shapes use a full capture. Lists,
tables, code, math, and references remain editable.

The content identity excludes known display changes: expansion classes,
preview contents and attributes, paragraph indentation classes, generated table-of-contents entries,
image captions, and resolved image URLs that retain a source marker.
It retains other attributes and source markers. This is a conservative
equality rule. It is not a proof for arbitrary DOM changes or extensions.
The full display and selection remain available for restoration.

The preview rule assumes engine-owned preview nodes. An injected preview
class inside link text can hide a source change from content identity
while Lute still exports that change. Fixed Markdown-import and HTML-paste
probes do not produce that shape. Extensions must preserve this boundary.

Input commits do not project Markdown or update the hidden source view.
Markdown is created from a captured version at a boundary: document
properties, local draft, download, or save. FormData reads the committed
session. It does not capture arbitrary later DOM changes.
An export never reads the current live DOM in place of its supplied frame.

An unchanged imported body returns the original source. Other exports
retain the existing frontmatter, BOM, first newline, and ending rules.
Source checkpoints retain the exact supplied string. The HTML textarea
and CodeMirror input boundaries can normalize newlines before that string
reaches the session. The session does not recover bytes already lost there.

## History and saving

Consecutive typing or deletion can join within 500 ms. Joining requires
the same mode, collapsed selections, and compatible cursor movement.
Ordinary typing, Backspace, and forward Delete can share a group.
Typing over a selection starts a group. The next consecutive keystrokes
can join that group, so one undo restores the replaced text.
Selection changes, editor handoff, formatting, clipboard input, and
paragraph changes separate groups. The live adapter also separates pointer
input and blur.
Live grouping relies on the adapter's input classification. The checks
do not prove that arbitrary extensions change only one block.

Source composition starts a new group at the DOM compositionstart event.
This boundary occurs before CodeMirror deletes a selection across lines.
That deletion and all composition updates use one undo step. Slow updates
do not use the 500 ms typing limit. A first update can arrive after
compositionend and still join that group. A new composition or ordinary
input starts a separate step. Selection updates during composition do not
split the step.
CodeMirror's first-update annotation also starts a group when no DOM start
event is available. A pending DOM boundary consumes only the first such
annotation. This keeps a delayed first update in the selection-deletion
step and keeps later compositions separate.

A no-op capture can update display and selection without a history entry.
It does not extend the group clock or clear redo. Source imports attach
live display to the current frame without a content history entry.
Undo and redo restore content, import context, and selection together.
New content after undo clears redo.

Dirty checks do not export Markdown. Known source strings and equal live
content can establish a clean state. An unknown comparison stays dirty
until a boundary creates the source string. The local draft boundary runs
after 400 ms of idle input and also updates the source character count.

Saving retains the submitted frame. A later response marks that frame as
saved. Later input remains dirty and recoverable. A materialized frame
keeps its source through later display or selection changes.

Document properties opens a modal form for the YAML frontmatter only.
Cancel and Escape keep the document unchanged. Apply records changed
properties as one history step and retains the body. The form rejects a
closing delimiter in its input. The live renderer still uses server
previews for rich blocks.
There is no separate split or preview panel.

The renderer adds an empty editable paragraph after a final block preview.
This keeps native whole-document selection available in Chromium. It does
this before the first snapshot, including while rendering is inactive.
The paragraph is part of the editable snapshot. It does not need a special
content filter.

The host attaches live display only after importing the current source.
Selection capture must retain the same content. Save acknowledgements use
session-owned frames, apart from the initial source baseline. The host
allows one save request at a time. Arbitrary external frames, changed
content passed as selection, and reordered save acknowledgements do not
meet these API preconditions.

## Verification limits

Generated session tests check mixed live and source histories, branches,
selections, no-op captures, saved frames, Unicode, CRLF and CR source
checkpoints, and deferred exports. Browser tests exercise the real writing
page, adapter, document properties, drafts, rich blocks, and Rust save path.
These are finite checks. They do not prove every invariant, establish a
latency improvement, or verify a native Windows input method.

A separate transition model checks selected history, retained-export,
and saved-frame rules. It requires immutable frames, compatible display
updates, and an exporter that reads only its supplied snapshot. It does
not prove the TypeScript implementation, Lute, DOM equality, or input
grouping.
