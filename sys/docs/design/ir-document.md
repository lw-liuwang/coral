# Incremental IR document and shared history

`src/vditor-document.ts` maintains source and display values for a checked
part of Vditor IR. The application passes its display patches to shared
CodeMirror history. Canonical Markdown export still uses the complete
path. This integration makes no latency claim.

## Accepted content

The model accepts paragraphs and ATX headings with the existing checked
inline grammar in `vditor-export.ts`. It rejects other blocks, unknown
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

## Updates and selection

The model consumes both delivered mutation records and pending records.
It replays root insertions and removals in order. It refreshes blocks
changed through descendant mutations. If root replay cannot establish
the order, it reads the full root again.

Each accepted read returns separate source and display ChangeSets. An
unchanged node and field value can anchor a patch. An equal replacement
region produces no change. Changing only expansion classes on retained
nodes produces no source patch. Reordering equal-content nodes can still
produce a nonempty patch. Applying either patch gives the new Text value.
Applying its inverse restores the previous value.

Selection uses normalized clone paths and UTF-16 offsets. It retains
anchor and focus direction. The model clones dirty blocks and blocks
that contain selection endpoints. A read leaves live nodes, HTML, Range
objects, and selection endpoints unchanged.

Rejection returns no partial update and clears retained state. The next
accepted read starts from empty Text values and has no previous state.
`destroy()` disconnects observation and prevents later reads.

## Shared history

The adapter creates the model on its first internal display capture.
Public string capture and Markdown reads do not advance the model.
Restore and Markdown replacement destroy the retained model. The next
internal capture supplies a complete display replacement. Unsupported
content uses the existing complete vendor capture. A return to supported
content also supplies a replacement.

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
list. The model still scans unit metadata and can clone selected blocks.
These counts do not prove constant work or a speed improvement.

The model does not map normalized source to exact imported Markdown,
frontmatter, BOM, or CRLF. The adapter keeps the existing complete source
path for those values and for canonical transactions and drafts.
Complete HTML capture, conversion, and diff remain at replacement and
compatibility boundaries. CodeMirror Text operations can still copy long
strings internally. The finite checks do not prove arbitrary DOM,
native Windows input methods, or the whole editor.

History equations require patches that are valid for their current bases.
A module-level counterexample remains for arbitrary nonhistorical source
changes: historical `A -> AB`, nonhistorical `AB -> ABC` without a live
effect, then undo. Both the parent and this integration throw a wrong-length
ChangeSet error. Clearing the current base does not keep an older saved
inverse applicable. No application trigger was established by that trace.
