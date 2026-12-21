# Coral editor source

This directory contains a local fork of Vditor 4.0.1.
The npm release source is the base for the fork.
`UPSTREAM.json` records the original package checksum and source file hashes.
The application uses this fork for live editing.
The fork has one editable mode: IR (instant rendering).
It does not build the upstream SV or WYSIWYG editing engines.
Coral uses one live writing surface.
It keeps a source editor for loading failures.
This fork does not keep the complete upstream editor API.
The mode option accepts only `ir`.
It has no edit-mode menu, mode shortcuts, or preview panel for the complete document.
The instance `renderPreview()` API and the `preview` toolbar item are removed.
The editor rejects a `preview` toolbar item before it changes the host.
The WYSIWYG comment API and toolbar hooks are removed.
The toolbar implementation keeps only Coral's eight formatting actions.
The generated JavaScript bundle is 154,393 bytes after minification.
Static `Vditor.preview()` and outline APIs remain available.
The Lute conversion methods remain available for those APIs and IR tables.
`sys/src/vditor-editor.ts` is the host adapter.
The browser fixture tests the adapter and the source build.

The build uses esbuild and Less.
It does not use the upstream webpack build.
Run `node scripts/build-vditor.mjs <web-output-directory>` from `sys`.
The script also exports `buildVditor(outputDirectory)`.
It writes `vditor/index.js`, `vditor/index.css`, local library files, and notices.
The JavaScript module exports the editor class as its default export.
The host must load the CSS before it shows the editor.

Use `await editor.ready` to wait for the language file and Lute.
The promise rejects if a required library does not load.
`destroy()` stops the stored editor timers and removes the input callbacks.

`setValue(markdown, clearStack)` returns the raw IR HTML from Lute.
This is the string before code previews and outline work change the DOM.
The host can reuse it for the same Markdown and converter settings.

`captureIRSnapshot()` returns IR HTML and optional selection endpoints.
Each endpoint uses a child-node path and a node offset.
The capture does not change the live DOM or insert a marker.
It omits empty style attributes and host preview style elements.
`restoreIRSnapshot(snapshot, {focus: true})` also restores selection direction.
The default is `focus: false`. It does not set browser selection or move focus.
The restore rebinds code copy buttons and rebuilds pending previews.
It does not add a native undo entry or call the input callback.
The host must keep the snapshot with the matching Markdown state.
Set `nativeHistory: false` when the host owns undo and redo.
The default is `true`.
Native history ignores selection changes that leave Markdown unchanged.

Control/Command+A selects the complete body outside a code source.
An existing selection stays local only when both ends are in the same code source.
Replacing the complete body removes its old block wrappers.
Replacing a code-local selection keeps its code fence and language.

Clicks below the last block can add a paragraph for the cursor.
The fork marks this paragraph with `data-coral-trailing-filler`.
The host keeps the marked paragraph in display snapshots.
It excludes this paragraph from content snapshots and Markdown export only
when it is an exact direct `<p data-block="0" data-coral-trailing-filler="">`
child with one U+200B text node. A `class` attribute may contain only
`paragraph-indent` or white space. An empty `style` attribute is also allowed.
No other attributes are accepted.
The host checks this shape before it clears display attributes.
`SpinVditorIRDOM` returns this paragraph unchanged when it is the only root child.
For this Spin check, the paragraph can also contain one empty `wbr` caret
node without attributes.
Committed text and changes to the paragraph remove the marker.
Unmarked U+200B text stays in content snapshots.

The internal `dispatchIRTransaction()` option publishes IR input without
returning Markdown. The host owns the notification when the hook is present
and native history, counter, cache, and DevTools are disabled.
The editor clears empty descendant style attributes before it calls the hook.
The selected callback stays bound for that notification if cleanup changes it.
A hook failure propagates. It does not cause another input notification.
Other configurations use complete export and the ordinary input callback.
Input-disabled delayed work exports only when a counter, cache, or DevTools
needs Markdown.
Public Markdown getters keep the complete export.
Coral installs the hook only with a transaction callback and shared history.
The adapter captures IR structure for its host consumer.
It exports Markdown when the host requests source.
The input and delayed transaction notifications capture their current IR state.
If the hook enables the counter or cache, the delayed task exports Markdown
for that consumer. Counter and cache share the result.

The fork uses local library URLs under `/static/vditor`.
It has no default toolbar, icon request, browser cache, or media embed.
Scripts use external script elements.
The loader does not use synchronous XHR or inline script text.
It rejects script URLs from other origins.

Raw HTML does not run in the editable document.
Code highlighting uses the local release library.
Without a host renderer, math and diagram blocks show source text.
The custom renderer runs before the built-in code renderer.
The `previewRender(element)` option lets the host replace a block preview.
Return `true` when the host handles the preview.
Coral uses `sys/src/vditor-render.ts` for math, Mermaid, HTML, and Wiki previews.
HTML and Mermaid use the existing sandbox frames.
The preview API resolves Wiki links and relative images in the current note.
Relative image URLs load only after that resolution.
Clicks on Wiki previews stay in the editor.
Preview output does not replace editable source markers.
Runtime preview style sheets stay outside the editable document.
Pause or destroy the host renderer to stop jobs and remove its preview DOM.

The Markdown export does not replace non-breaking spaces.
The source recovery editor returns its exact text value.
The host keeps unchanged Markdown as source.
Its codec keeps code info strings and reference titles in editable source fields.
The codec preserves hard breaks and Wiki pipes in table cells.
It retains emphasis next to Chinese text and punctuation.
Browser tests cover these conversions and continuous input.
The full application checks are separate from the source-fork fixture.

Ordinary input in a plain paragraph can use a local Spin operation.
The paragraph must be a direct child of the IR root.
It must have only Text children.
Its only attribute must be `data-block="0"` without an XML namespace.
Its text must not contain `[` because references need definition context.
The range must be collapsed and the input type must be text insertion
or forward or backward character deletion.
The editor inserts a caret marker in a detached copy and runs Lute Spin.
It accepts the result only when there is one plain paragraph with the
same text content and the same caret offset in UTF-16 code units.
With host-owned history, it can keep the current paragraph and Text node.
This requires one nonempty Text child and a collapsed native selection
that matches the input range inside that Text. The IR root must have focus.
Lute must still confirm the same text and UTF-16 caret offset.
This path keeps the browser selection and skips marker-based restoration.
Other accepted local input replaces the paragraph and restores its caret.
With native history enabled, an accepted local result still replaces the paragraph.
It keeps the other live definition nodes in their current positions.
A refused result uses the complete input path.
Composition, other input types, and nested blocks keep that path.
The shared preview, ToC, caption, hint, and delayed input work still runs.
The local rule applies after the browser has made its native input change.
It does not prove that the browser changed only one node.

Heading IDs still update when the outline is hidden.
When neither the outline nor a ToC block needs the heading list,
the editor skips its HTML conversion and hidden outline DOM update.
Showing the outline rebuilds it from the current headings.
The standalone `Vditor.outlineRender` API still builds the full outline.

`LICENSE` contains the Vditor MIT license.
`LUTE_THIRD_PARTY_NOTICES.txt` contains the Lute and runtime notices.
Lute is JavaScript compiled from Go.
This directory has no native Go source or Go toolchain.

The build copies the original Lute runtime, then patches the output copy.
The original resource and its `UPSTREAM.json` hash stay unchanged.
`patchVditorLute` in `build-vditor.mjs` checks the complete source SHA-256
and requires exactly one match for the compiled traversal before it patches it.
An unknown runtime fails the build.

The patch changes one call site in
[`adjustVditorDOM`](https://github.com/88250/lute/blob/b24d536d2061516457e3aeb57982e3c96082bdb2/vditor_wysiwyg.go#L175).
The original loop calls `removeWbr` for each root child.
[`removeWbr`](https://github.com/88250/lute/blob/b24d536d2061516457e3aeb57982e3c96082bdb2/vditor_wysiwyg.go#L686)
already visits that child and all later siblings.
Its first call removes all matching `wbr` nodes in those subtrees.
Later calls repeat the scan without removing more nodes.
The output copy calls it once with the first child.
An empty root still does no work.
This removes the repeated suffix scans from that step.
It does not replace the parser or alter the other adjustment steps.
