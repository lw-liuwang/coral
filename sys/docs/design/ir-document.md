# Legacy IR source projection and CodeMirror history

`src/vditor-document.ts` and `src/editor-history.ts` provide the legacy
source projection and CodeMirror history API. Adapter tests still use this
API. The application uses the [editor session](editor-session.md) instead.
The remaining sections describe the legacy host contract. They do not
describe the current application input path.

## Accepted content

The model accepts paragraphs, ATX headings, and plain rectangular tables
with the existing checked grammar in `vditor-export.ts`. It rejects other blocks, unknown
attributes, and root Text nodes. Empty `style` attributes also cause
rejection. The model checks the live block before it cleans a clone.

A unit retains its live node, raw Markdown contribution, and cleaned,
normalized HTML. Source and display use separate immutable CodeMirror
Text values. Source contributions include document separators. Whole
document export trims the combined source once, removes U+200B characters,
and adds the final LF.

For example, an empty paragraph before `A` contributes `\n\nA\n\n`.
Moving it after `A` gives `A\n\n\n`. Both export as `A\n`. Tests check
these raw values as well as the complete output.

A table uses the same complete-table reader as public export. A changed
cell can change padding in every row, so the unit covers the whole table.
Its source starts with two LFs at the first position, or one LF otherwise.
The formatted rows end with LF. A following root node adds one more LF.
Each changed read updates these position rules for all retained units,
including clean tables that become first or last after a move.

Direct table reads reject namespaced attributes and noncanonical WBR
elements. WBR must be an empty HTML `wbr`.

All accepted text blocks, inline elements, and table cells validate raw
adjacent Text runs before removing WBR or U+200B. Every non-Text node ends
a run. Each run must have paired UTF-16 surrogates. Adjacent Text nodes,
including empty Text nodes, can split a valid pair. WBR or U+200B between
those halves forces complete export instead. Without this boundary,
cleanup can join the pair while serialized complete export treats the
separated halves as damaged input. Complete fallback preserves the pinned
exporter's behavior; it does not repair that malformed input.

## Updates and selection

The model consumes both delivered mutation records and pending records.
It replays root insertions and removals in order. It refreshes blocks
changed through descendant mutations. If root replay cannot establish
the order, it reads the full root again.

The model keeps accepted units, their node-to-index map, and their current
state together. It publishes that group only after a complete accepted
read. Rejection, failed root replay, and destroy clear the group.

When both consumed record queues are empty and that group exists, a read
reuses the source and display Text objects. It returns empty ChangeSets
with their current lengths and a new state object. Selection is read
again through the same normalized clones. Endpoint blocks use the retained
index map. An empty accepted root is eligible; a new model is not.

Each accepted read returns separate source and display ChangeSets. An
unchanged node and field value can anchor a patch. An equal replacement
region produces no change. Changing only expansion classes on retained
nodes produces no source patch. Reordering equal-content nodes can still
produce a nonempty patch. Applying either patch gives the new Text value.
Applying its inverse restores the previous value.
When an accepted state exists, both patch builders reuse its index.
A changed read builds only the next index. It still scans the unit lists
for anchors.

Selection uses normalized clone paths and UTF-16 offsets. It retains
anchor and focus direction. The model clones dirty blocks and blocks
that contain selection endpoints. A read leaves live nodes, HTML, Range
objects, and selection endpoints unchanged.

Rejection returns no partial update and clears retained state. The next
accepted read starts from empty Text values and has no previous state.
`destroy()` disconnects observation and prevents later reads.

## Shared history

The adapter creates the model on its first internal display or input capture.
Public string capture and Markdown reads do not advance the model.
Restore and Markdown replacement destroy the retained model. The next
internal capture supplies a complete display replacement. Unsupported
content uses the existing complete vendor capture. A return to supported
content also supplies a replacement.

`captureInput()` reads the model once. It finalizes the combined raw source
and maps that normalized body to imported Markdown. If the body equals the
import baseline, it returns the complete original string. Otherwise, it
keeps a final newline only when the imported body had one, converts LF to
the first newline sequence in the complete original, and adds the unchanged
BOM or frontmatter prefix. Raw source patch offsets do not refer to this
wrapped string. Canonical transactions still use the existing Markdown diff.

The source, display effect, and selection come from that same read. On
rejection, the complete getter runs before the complete vendor snapshot.
The getter can remove empty style attributes. A later accepted read starts
fresh. Capture does not change the public input notification baseline.

The legacy host receives each input capture through `onTransaction`,
including captures whose Markdown is unchanged. For unchanged Markdown,
it records display and selection changes without adding a history step.
It skips an empty display patch only when the display Text is the same
object and the selection, original, and baseline are unchanged.
Replacement and fallback effects keep their commit path. The legacy host
does not capture again.
Save, mode changes, visibility loss, and unload use the same input capture.
The legacy host accepts input callbacks only in live mode. A delayed vendor
callback after a mode change must not replace newer source-mode edits.
The public `onChange` callback still fires only for changed Markdown.
Callers without `onTransaction` keep complete input export and do not start
a model through input notifications.

With shared history and `onTransaction`, the adapter also installs the
internal vendor `dispatchIRTransaction()` hook. It renders, captures, and
publishes once. The hook returns no value and does not supply Markdown to
the vendor. The host adapter still creates Markdown for its current
`onTransaction` consumer. This contract does not make that host path lazy.
The vendor does not call the ordinary input callback for a handled hook.
Each later DOM or timer callback remains a separate capture.

The vendor clears empty descendant style attributes before the hook runs,
as it did before the ordinary callback. The selected callback stays bound
for that notification if cleanup changes it. A hook failure propagates
without a fallback notification. The adapter ignores notifications while
uninitialized, destroyed, restoring, or composing. Native history, counter,
cache, and DevTools configurations keep the ordinary complete path.
Input-disabled work also keeps that path. Destroy removes the hook.
If a transaction callback enables a text consumer, the delayed task exports
Markdown when that consumer reads it. Counter and cache share that result.

Accepted input captures retain one source result for the same immutable
raw-source Text object. That result contains imported Markdown and an opaque
`sourceVersion`. A hit still reads the model and builds the current display
effect and selection. It skips only source
string assembly and import mapping. A changed Text is a miss, even if its
final Markdown is equal. Refusal, replacement, restore, and destroy clear
the result. Every new result gets a new version object, including for the
shared empty Text. Public getters and string snapshots keep their paths.

The legacy host can skip its canonical string read after an exact source
comparison. It retains the compared document object and source version
only if the display commit leaves that document object unchanged. Both
identities must match on a later capture. The legacy host still checks
the current display and selection. Changed input uses the existing full
comparison and contiguous replacement. A successful changed dispatch does
not establish equality: CodeMirror can normalize CRLF and CR to LF.
The live-mode guard runs before this shortcut.

The CodeMirror document is the legacy host's current Markdown source.
After mounting, the legacy host removes the fallback textarea. It does
not keep a hidden form input with a second current copy. A `formdata`
listener exports the current document as `content`. This listener does
not capture live DOM changes. Submit keeps its explicit live capture
before it builds the request.

Drafts, downloads, previews, and live initialization export strings at
their boundaries. The update listener does not export a complete string
to keep a form field current. Live restoration can still export a string.
Dirty checks compare Text content with the saved document. Equal content
after undo or replacement is clean even when the Text objects differ.
A successful save retains the document captured before the request.
Changes that differ from the saved content or metadata stay dirty.
Preview responses require the captured document
object and language to remain current.

History keeps a historical HTML base H, a current display D, and a patch
F from H to D. A display patch E extends F with `F.compose(E)`.
A historical update commits that result into H. A nonhistorical capture
keeps H and retains the new drift. Inverse effects store the historical
inverse patch, the previous drift, and the previous snapshot context.

A patch is used only when its supplied before Text is the current D
object. A different object uses a complete diff to the supplied after
Text. Equal lengths alone cannot establish a patch base. Internal
producers must supply a patch that yields that after Text.

Effects are reduced in order from the transaction start state. Repeated
inverse requests use the same reduction before or after state access.
Configuration-only transactions retain a runtime public-field
initializer's supplied snapshot. Explicit live effects and source changes
still use the normal reducer rules.

The public snapshot still has HTML, selection, original, and baseline
fields. Internal snapshots build the HTML string only when it is read.
Writing HTML removes that snapshot from the persistent display cache.
Legacy snapshots retain their caller identity and mutable HTML. Their
cache checks the current HTML value before it reuses a Text object.

## Verification and limits

Browser properties compare accepted source with complete native Lute
export and compare display and selection with complete vendor capture.
They check raw boundary examples, patch application and inverse, retained
states, Unicode Text partitions, block schedules, and real input at the
first, middle, and last paragraphs. Native fixture undo and redo are
checked. Separate history properties cover mixed string and persistent
effects, render drift, source edits, initializers, and history branches.

The model work probe runs only during model reads. The checked mutations with
a retained baseline avoid root clone, root HTML reads, and root child-list
reads. Fresh capture and root replay fallback can read the full child
list. Reads with mutation records still scan unit metadata and build an
index map. An accepted read with no records avoids those full lists and
maps. It still clones selected blocks and calculates current paths.
The work in a large selected block can depend on that block's size.
These counts do not prove constant total work or a speed improvement.

Input-capture probes end before complete getter and snapshot oracles.
The checked examples avoid root clone and root HTML reads during capture.
These probes do not count all complete exports in the vendor input path.

The model does not map normalized source patch coordinates to imported
Markdown, frontmatter, BOM, or CRLF. The adapter preserves the original
mapping rule above the model. Complete canonical strings, Markdown diff,
and metadata scans can still cost work proportional
to document size. Handled vendor space and delayed callbacks publish one
host capture. Unsupported documents still use complete fallback there.
Public Markdown reads and other vendor configurations keep complete export.
Complete HTML capture, conversion,
and diff remain at replacement and compatibility boundaries.
CodeMirror Text operations can still copy long strings internally.
The finite checks do not prove arbitrary DOM,
native Windows input methods, or the whole editor.

History equations require patches that are valid for their current bases.
A module-level counterexample remains for arbitrary nonhistorical source
changes: historical `A -> AB`, nonhistorical `AB -> ABC` without a live
effect, then undo. The recorded history integration and its parent throw
a wrong-length ChangeSet error. Clearing the current base does not keep an
older saved inverse applicable. No application trigger was established by
that trace.
