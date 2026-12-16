# Incremental IR document experiment

`src/vditor-document.ts` maintains source and display values for a checked
part of Vditor IR. Only the browser test fixture imports this model. The
application still uses complete export, complete capture, and shared
CodeMirror history. This experiment makes no latency claim.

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

## Verification and limits

Browser properties compare accepted source with complete native Lute
export and compare display and selection with complete vendor capture.
They check raw boundary examples, patch application and inverse, retained
states, Unicode Text partitions, block schedules, and real input at the
first, middle, and last paragraphs. Native fixture undo and redo are
checked. Application shared history is not part of this experiment.

The work probe runs only during model reads. The checked mutations with
a retained baseline avoid root clone, root HTML reads, and root child-list
reads. Fresh capture and root replay fallback can read the full child
list. The model still scans unit metadata and can clone selected blocks.
These counts do not prove constant work or a speed improvement.

The model does not map normalized source to exact imported Markdown,
frontmatter, BOM, or CRLF. It does not integrate canonical transactions,
drafts, or shared history. The finite checks do not prove arbitrary DOM,
native Windows input methods, or the whole editor.
