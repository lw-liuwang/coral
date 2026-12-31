# Coral

Coral is a self-hosted knowledge base that reads and writes Markdown files directly on disk. Write in Obsidian, read and edit in the web interface, or let an AI agent search and update documents through MCP. All three use the same files.

The web interface supports vault and folder browsing, Chinese and English keyword search, continuous reading, uploads, editing, downloads, renaming, and trash. Its editor shows Markdown formatting in the same pane as you write. Select the pencil icon in a document header to edit it. Undo/redo and local browser drafts use the same document. Notes can include formulas, Mermaid diagrams, and interactive HTML diagrams.

The web UI currently uses Chinese labels. This guide describes its actions in English. See the [3.4.2 release notes](sys/docs/releases/3.4.2.md) for writing changes, package names, and verification limits.

## Install and start

Coral has a native Rust backend. The executable includes the editor, formula and diagram renderers, fonts, and other web assets. The Linux x86_64 release packages run offline without runtime Rust, Go, Node.js, npm, or an additional C runtime. Coral does not run Git for note operations. It preserves existing Git data.

### Downloads

Download 3.4.2 packages from [GitHub Releases](https://github.com/lw-liuwang/coral/releases/tag/coral-v3.4.2). You can download on a connected computer and copy the files to an offline computer. Source and tags are also mirrored on [Gitee](https://gitee.com/lw-liuwang/coral).

| Deployment | Package |
| --- | --- |
| Windows x64 desktop | `coral-3.4.2-windows-amd64-setup.exe` |
| Ubuntu / Debian x86_64 server | `coral_3.4.2_amd64.deb` |
| Linux x86_64 portable program | `coral-3.4.2-linux-amd64.tar.gz` |

The DEB targets systemd-based Ubuntu 22.04 / 24.04 / 26.04 LTS and Debian 12 / 13 on amd64. On the server, run:

```bash
sudo dpkg -i coral_3.4.2_amd64.deb
systemctl status coral
sudo coral --print-urls
```

The first installation enables and starts `coral.service`. `--print-urls` lists Web and MCP addresses from the current configuration without starting another service. Open a listed intranet address in a browser on another computer; the default is `http://<server-intranet-IP>:8300`. The server needs no browser, and installation does not change firewall rules.

**The DEB listens on all interfaces by default and provides HTTP without login, authentication, or encryption. Anyone who can reach the port can read and write every vault. Use it only on a controlled, trusted intranet; do not expose the port directly to the public internet.**

The DEB uses existing OS components: `systemd-sysv`, `adduser`, and `init-system-helpers`. Installation does not fetch dependencies or invoke `apt`, npm, or an online installation script. The client computer needs an existing browser. External images, links, and services referenced by notes retain their own connectivity requirements.

See [offline installation and data retention](sys/docs/design/installation.md) for migration, service management, upgrades, and removal. Verify downloads against the release's `SHA256SUMS`. The release has separate `manifest-linux-amd64.json` and `manifest-windows-amd64.json` files. Each package includes `BUILD.json` with its version, source commit, and build settings.

### Portable Linux package

Extract the Linux x86_64 archive into a writable directory and run `./coral`. Open [http://127.0.0.1:8300](http://127.0.0.1:8300); press `Ctrl+C` to stop. The portable version listens on loopback by default. Use the DEB for a system service with the intranet defaults described above.

The first run creates `obsdian/default/` beside the program. When upgrading, retain `obsdian/`, `todolists/`, `.coral/`, and your existing `config.yaml`; replace only the program and instructions. Existing Markdown and language associations need no conversion. Use `--data-dir` to select an existing data location. The bundled `config.example.yaml` uses the current directory as its data root; copy it to `config.yaml` to customize it.

### Windows desktop installer

The Windows installer adds desktop and Start menu shortcuts. Open Coral to start the service in the notification area and open your browser. Closing the browser keeps Coral running. Use the tray menu to open Coral, open the data folder, view logs, or quit.

Program files use `%LOCALAPPDATA%\Programs\Coral`. Notes use `Coral` in your Windows Documents folder. Configuration and logs use `%LOCALAPPDATA%\Coral`. Setup can use an existing data folder or configuration file. Updates and uninstall keep your notes and configuration. Startup at sign-in is optional and off by default.

Download the Windows installer from the GitHub Releases link above. See [Windows packaging](sys/docs/design/installation.md#windows-desktop-installation) for build and test commands.

### Run from source

A first source build requires **Rust 1.89+, Node.js 22.13+, and npm**, with build dependencies available. Node.js builds browser components; the compiled server runs independently of it. Use prebuilt packages when deploying to an offline machine.

On Windows, double-click the repository's `run.cmd`, or run it from PowerShell:

```powershell
.\run.cmd
```

If `sys/dist/coral.exe` exists, the script starts it directly. Otherwise it checks the build tools, installs missing npm dependencies, and builds the Rust program. Bash and WSL are not required. Keep the terminal open while running; press `Ctrl+C` to stop. A failed launch leaves its error visible. After updating source, run `npm.cmd ci` and `npm.cmd run build` in `sys/`, then start the program manually.

On Linux or macOS, run this from the repository root:

```bash
bash sys/run.sh
```

The script runs `sys/dist/coral` when it exists; otherwise it installs missing browser build dependencies, builds, and starts the program. These are source-development entry points; the download table lists the packaged platforms for this release.

Open [http://127.0.0.1:8300](http://127.0.0.1:8300). The HTTP MCP endpoint is [http://127.0.0.1:8300/mcp](http://127.0.0.1:8300/mcp). Source and portable defaults listen only on loopback and have no account system. Use an authenticated reverse proxy when providing access beyond a trusted intranet.

The interface follows system light/dark and reduced-motion preferences. Drawer, menu, and editor states take effect immediately; repeated actions can reverse a transition. Reduced-motion mode displays the final state directly.

## Manage vaults

Managed vaults live in `obsdian/<name>/`; the directory is intentionally spelled **`obsdian`**. In Obsidian, choose its action for opening a folder as a vault and select an individual directory, such as `obsdian/kernel/`. Web and MCP read the same disk content, so you can use them alongside Obsidian.

Create a vault in the web interface, or place an existing vault under `obsdian/`. Auto-discovered directory names must start with a lowercase ASCII letter and contain only lowercase letters, digits, hyphens, or underscores, up to 64 characters.

Web creation asks for a display name, which can contain Chinese or other Unicode text, and an optional description. Coral generates a safe directory name and stable ID, storing the display metadata in `.coral-vault.json`. It refuses to overwrite an existing directory or recycled vault.

MCP's `create_vault.name` selects the ASCII directory name and ID. It starts with a letter and permits letters, digits, hyphens, and underscores, up to 64 characters; the service converts it to lowercase. Use `display_name` for a separate human-readable name. Existing calls remain compatible.

If `obsdian/` does not exist at startup, Coral creates `obsdian/default/`. If it already exists, Coral does not recreate a default vault you manually removed. After adding, deleting, or renaming vault directories on disk, reload the browser page to see the changes immediately. Manually removed managed vaults disappear from the list without entering Coral's trash.

Read requests share cached results until browser reload, MCP `refresh_vaults`, or a Coral write clears the cache. The cache does not expire with time. To read external changes immediately, reload the browser page or call MCP `refresh_vaults`. There is no extra refresh button or automatic page reload. After a write operation returns, Coral clears the read cache on both success and error.

An external vault registered in configuration remains listed as unavailable when its path cannot be accessed. Restore the path or remove its registration through the web interface.

## Read, search, and organize notes

### Browse and resume reading

Within each directory, `index.md` and `index.markdown` appear first, regardless of case or title, followed by folders and then other notes. Other names use natural ordering, such as `09`, `10`, `11`, `99`, `100`; three-digit numbering does not require renaming earlier files. MCP listings use the same natural traversal and index-file precedence.

Previous/next links at the end of a note show neighboring titles and the current position within its directory. The document's More menu includes an action for opening its containing directory. Directory pages mark the last-opened note and offer resume/next actions.

A reading page has folder navigation, notes in the current folder, article headings, and the document, from left to right. The current folder expands automatically. Notes follow the directory order, with index files first; the active note is highlighted and scrolled into view. Associated Chinese/English versions share one entry, opening the Chinese version by default. Repeated titles include filenames to distinguish them.

Headings follow the current document's hierarchy. Clicking one jumps to that section; scrolling highlights the current section. The three navigation columns start open, even for notes with no headings. Header buttons toggle folders, notes, and headings independently, giving their space back to the article. Each column scrolls independently, and the browser remembers its open/closed state.

The browser remembers the last note opened in each directory and the heading/scroll position of each note. Reloading or reopening restores that position; an explicit heading link takes precedence. Previous/next navigation starts at the beginning of the neighboring note. When a reading page or window becomes active, Coral checks for an updated version and offers to load it. Choosing the load action preserves the reading position and drawer preferences. An editor keeps its current draft. Version checks share the read cache. External edits become available after a browser reload or MCP refresh. Reading history is local to the browser and does not mean a note was finished.

### Search

Enter keywords in the sidebar and press Enter to search all vaults. The results page can restrict the search to one vault. Whitespace-separated terms must all match. Exact titles or filenames rank first, followed by title/path matches and then body relevance. Results include the vault and relative path; opening the path locates the file in its directory.

Notes opened from results retain a return-to-search action with the original query, scope, and page. Editing, renaming, and moving retain that return context. Search supports pagination and native forms without JavaScript. It uses a local keyword index, without a model process. For bilingual notes, it searches the Chinese primary; ordinary single-language notes retain their own searchable content.

### Edit and keep drafts

New notes default to the current directory. Expand the location control to choose another folder. When adding a language to an ordinary note, confirm the source language and Coral selects the other language; an existing association identifies the missing version automatically.

The editor has one writing pane with no view selector. Headings, emphasis, links, lists, and tasks show their format as you write. Click formatted text or a table cell to edit it. Click a code, formula, or diagram preview to edit its Markdown.

The document page opens in reading mode. Select the pencil icon in the page header to edit the note in the same pane. Select **返回阅读** to leave editing. The writing pane uses a local [Vditor fork](sys/vendor/vditor/README.md). Live edits can change Markdown spacing. The editor keeps the original Markdown until you edit it. If the engine cannot load, the page keeps a text editor so you can continue writing and saving.

If JavaScript is off, a text field appears after the note. Change the text and select **保存** to save it.

Select **文档属性** to edit the YAML frontmatter in a dialog. Select **应用** to keep the change, or **取消** to leave it unchanged. Property changes and format actions have their own undo steps.

Each editing page keeps its own local browser drafts. A single draft matching the current disk version is restored automatically; otherwise the editor offers recovery choices. Directory pages also list unsaved drafts. Discarding a draft can be undone, and the undo option survives a reload. Typing during a save leaves the newer text as an unsubmitted draft. If another program changes the disk version, saving stops and offers the latest version and a complete draft download for comparison. Older-format drafts retain a recovery path.

Recovering a draft from another editing page preserves its original snapshot, so saving or discarding in the current tab does not erase another tab's work. A source snapshot whose identical content was saved appears under the directory's older-drafts disclosure and remains recoverable.

Code blocks have a copy button in reading pages and live previews. The button copies the code with its spaces and line breaks. Copy actions display their result. Ordinary intranet HTTP uses a compatible clipboard method; if the browser blocks automatic copying, Coral provides selected text for manual copying. Deleting a note or folder requires confirmation. After recycling, the result offers restoration of that exact deletion. Batch uploads report each file, with expandable failure reasons and actual saved paths.

### Rename, move, and maintain links

Directory, document, and editor pages show clickable breadcrumbs. Copy actions return encoded `coral://vault/<id>/<relative-path>` URIs for files or folders, without showing server-local paths.

Web and MCP can rename files and folders within their current parent. Document names retain `.md` or `.markdown`. Renaming changes the path and URI while preserving the YAML title. More menus provide copy, rename, move, and delete actions; a move selects an existing folder in the same vault or its root.

Web moves and renames maintain resolvable Markdown links, reference links, Wiki links, local image paths, and Coral URIs in the same vault, including incoming references from other notes. The operation preflights versions and paths, backs up documents it will rewrite, and rejects destination conflicts or detected concurrent changes. Code, HTML, YAML, and link-title text remain opaque. Afterward, the result can show updated notes and unresolved references.

MCP's `move_document`, `rename_document`, and `rename_directory` accept `update_links`. Its default, `false`, preserves original file bytes; set it to `true` to maintain references. For example, to move `work/2026-11-6.md` into `work/2026-11`, pass that `directory` and `update_links: true`. The result includes the new URI/version, `updated_documents`, `unresolved_links`, and `operation_id`. If an error includes recovery details, inspect affected URIs, conflicts, and retained paths before retrying.

## Personal todo lists

Select **待办** in the sidebar to create a todo file. Add a task, set an optional due date, and select high, medium, or low priority. Use the check control to mark a task complete or incomplete. The task menu lets you edit or delete an item. The editor keeps spaces and line breaks in the task text. Deletion requires confirmation. These forms also work without JavaScript.

Todo files use JSON and the `.todolist` extension. Coral stores them in `todolists/` under the data root. Each file has a title and an ordered array of items. Each item has `text`, `completed`, `due_date` (`YYYY-MM-DD` or `null`), and `priority` (`high`, `medium`, or `low`). The default priority is `medium`. Todo files stay outside the knowledge bases and their search results.

Agents can use `list_todolists`, `read_todolist`, `create_todolist`, and `update_todolist`. Use the returned `coral://todolists/<id>.todolist` URI. Before an update, read the complete file. Submit its title, complete item array, and latest version. Preserve tasks, dates, and priorities outside the requested change. If another client changes the file, read it again and combine the changes before retrying. Todo writes do not require document writing CI.

## Chinese and English versions

A note can have separate Chinese and English Markdown files while appearing as one logical note in browsing and search. Chinese is the default reading/search entry when present. Switch to English on the reading page; editing and downloading apply to the current language, and its title, body, and outline switch together. An existing English-only note still opens and searches normally until a Chinese version is added.

To add a version in the web interface, open the document's More menu and choose the add-language action. Confirm the original language, enter the translation, and save. For an established association, the menu identifies the missing language.

An agent should read the entire source, then call `create_language_version` with its `uri`, latest `version`, target `language` (`zh` or `en`), and complete translated `content`. Ordinary sources default to Chinese; pass `source_language: "en"` for an English source. `title` can name the translation. Update an existing translation with `update_document` at its own URI/version rather than creating another version. For grouped rename, move, or delete, also pass the latest `note_version` to detect changes to either language. See `get_writing_guide({topic:"languages"})`.

Coral stores, associates, and switches versions; it does not run translation models or synchronize translations automatically. Stable YAML grouping fields associate the files. An ordinary `.en.md` filename is not enough to hide or group a file. Moving, renaming, deleting, or restoring an associated note handles both language files together. Existing single-language notes need no migration.

## Markdown formats

Coral supports YAML properties, `[[file]]` and `[[directory/file|alias]]` Wiki links, heading links, standard relative Markdown links, and local images. Include the directory when referencing files with the same name in different folders.

### Paragraph indentation

English versions default to a first-line indent of `2em`, including existing English versions without an explicit setting. To enable it for another document, set `paragraph_indent: 2em` in its YAML frontmatter:

```markdown
---
paragraph_indent: 2em
---

# Reading notes

The first line of a narrative paragraph is indented, including the first paragraph after a heading.
```

This applies to top-level narrative paragraphs. Images, diagrams, captions, display formulas, lists, quotations, code, and tables receive no additional indent. Do not pad raw Markdown with spaces or tabs. The editor preview uses the current YAML; the reading page uses the saved setting. Other documents without this property retain their existing layout.

Set `paragraph_indent: none` to disable indentation. Omitting the entire frontmatter block during an update preserves existing properties, so removing that block does not disable the setting. Agents can include the property in `create_document.content` or `update_document.content`; see `get_writing_guide({topic:"writing"})`.

### Formulas

The reading page and editor preview use local KaTeX assets. Write inline formulas as `$x_i$`; put each opening and closing `$$` delimiter on its own line for display formulas. Coral also supports `\(...\)`, `\[...\]`, and `math` fences, including fractions, roots, sums, matrices, and aligned equations.

Backticks and `text` or `latex` fences display literal source. Do not use them to wrap formulas you want rendered. Styles and fonts are served locally. Agents can call `get_writing_guide({topic:"math"})` for examples and JSON escaping rules.

### Diagrams

Use an `html` fence for diagrams that need layout, styling, or interaction. It accepts an HTML fragment or a complete document:

````markdown
```html
<style>button { padding: 12px 20px; border-radius: 8px; }</style>
<button onclick="this.textContent = 'State changed'">Click to interact</button>
```
````

HTML, CSS, JavaScript, SVG, and Canvas run in an isolated sandbox. Both the reading page and editor preview support interaction, adjust the frame height to the content, and provide expandable source. Upload the [interactive HTML example](sys/examples/interactive-html.md) to a vault to try it.

HTML diagrams must be self-contained: external scripts, styles, fonts, and network data are blocked. Use data URIs for images and inline SVG for icons. Scripts cannot access the Coral page, session state, or local storage, call Coral APIs, submit forms, or open nested pages.

Tall content scrolls inside the frame. Set an appropriate container height for diagrams using `100vh` or fixed heights. These diagrams need no model or additional dependency; Obsidian does not execute their interaction scripts.

Use an `html source` fence to show HTML code. Raw HTML outside fences is escaped and displayed as text. Mermaid is also supported through `mermaid` fences in reading and preview. Its local renderer loads on demand; syntax errors leave the source available with an error message.

### File limits

Markdown files have a 16 MiB limit. Text reads require UTF-8; downloads preserve original bytes. Hidden files, hidden directories, and symbolic links are excluded from exposed content. The web interface does not execute Obsidian plugins, Canvas, Dataview, or note embeds.

## Saves, backups, and trash

Coral does not run Git when you create, save, move, rename, delete, or restore notes. It does not create a Git repository or change existing Git history or staged files. Before an update, Coral checks the document version and retains the previous file in `.coral-backups/`. Backups are excluded from search and are not automatically pruned.

Deleting a file or folder through Coral moves it into the vault's `.trash/`; deleting a managed vault moves it into `.coral/vault-trash/`. The web trash supports restoration, permanent deletion, and emptying. Restoration refuses to overwrite existing content.

For external vaults, deletion recycles only the registration and leaves the source directory in place. Permanently deleting an external registration retains its configured ID; update configuration before reusing that ID. File trash manages only valid Coral entries with `.coral-trash.json`; unrecognized contents are preserved.

Keep `.coral/`, which stores vault trash state. The repository's `.gitignore` excludes vault data, runtime state, and local configuration. Existing vault Git history is retained.

Detected failures during moves, renames, and recovery report affected URIs, conflicts, and retained recovery paths. A failed language-version creation can withdraw the incomplete translation into a backup. Inspect those results before retrying. External programs can still replace files concurrently, and filesystems differ in their crash and durability behavior. See [invariants and verification](sys/docs/design/invariants.md) for the tested guarantees, recovery rules, and remaining limits.

## Connect MCP

MCP supports Streamable HTTP and stdio. Both provide read and write access to vaults.

### HTTP

Start Coral, then configure your client:

```json
{
  "mcpServers": {
    "coral": {
      "url": "http://127.0.0.1:8300/mcp"
    }
  }
}
```

### stdio

stdio does not require a running Web service. After building, configure the executable's absolute path:

```json
{
  "mcpServers": {
    "coral": {
      "command": "/path/to/coral/sys/dist/coral",
      "args": ["--stdio"]
    }
  }
}
```

For a portable installation, point `command` at the extracted executable. For Windows source development, use the absolute path to `coral.exe`, escaping backslashes as `\\` in JSON. For a DEB installation, use the service-account command in the [installation guide](sys/docs/design/installation.md) so the subprocess uses the correct data and permissions. Replace an old `node .../stdio.js` configuration with the executable and `--stdio`.

### Agent guidance

At connection time, Coral sends workflow instructions and key limits. Tool and content-parameter descriptions also direct agents to the writing guide. Call `get_writing_guide({})` for the full guide, or select a topic:

| `topic` | Contents |
| --- | --- |
| `workflow` | Reading, writing, pagination, and version conflicts |
| `writing` | Writing rules, paragraph indentation, and diagram choices |
| `ci` | Server checks, contextual review, resubmission, and editing boundaries |
| `languages` | Chinese/English associations and translation workflow |
| `links` | Links and attachments |
| `math` | Formula syntax and JSON escaping |
| `mermaid` | Mermaid syntax and limits |
| `html` | Interactive HTML and sandbox limits |
| `examples` | Copyable examples |

The default topic is `all`. The complete guide is also available as the MCP resource `coral://guide/authoring`; its maintained source is the [agent writing guide](sys/docs/agent-writing-guide.md). Clients without a resource browser can still call the tool without accessing the server filesystem.

The guide recommends self-contained HTML for creating and revising diagrams, including conversion of existing diagrams within the requested editing scope when practical. Preserve their meaning, relationships, and readability; use interaction when it helps. Mermaid remains supported. The guide does not authorize additional writes or override the user's instructions.

MCP document writes use built-in CI. Submit the complete draft without `ci_review` first. Coral returns fixed-check findings with `saved: false` and does not save the draft. Follow `get_writing_guide({topic:"ci"})` to examine context, clarity, and source fidelity in Chinese or English. English also needs STE vocabulary, grammar, and instruction checks. Repair the draft, then submit it with a `ci_review` record for all five check groups.

Bind that record to the exact final content SHA-256. Coral runs the fixed checks again before saving. Missing, stale, failed, or blocked reviews prevent saving.

Existing clients must add this review step to document writes.

CI rules ship with the executable and need no vault-maintained skill, Python runtime, model service, or network access. Web saves retain their existing workflow.

The server validates the recorded review and fixed rules. It cannot prove the agent's semantic judgment. The restricted STE dictionary is not bundled. A passing result is not formal STE certification. Keep reports out of the document and read back the returned URI after saving.

After upgrading, restart the HTTP service or the client's stdio subprocess, then reconnect or refresh its tool list to receive updated instructions and definitions. Whether a client displays and follows guidance depends on that client.

### Available tools

Parameters before the semicolon are required; those after it are optional.

| Tool | Parameters | Result or behavior |
| --- | --- | --- |
| `get_writing_guide` | Optional `topic`, default `all` | Authoring, review, language, calling, rendering, and sandbox guidance |
| `list_vaults` | None | Vault names, descriptions, URIs, status, versions, and document counts |
| `refresh_vaults` | None | Clear cached read results and return the current vault list |
| `list_documents` | `vault_id`; `directory/cursor/limit` | One entry per note, language versions, paths, titles, versions, and pagination |
| `search_documents` | `query`; `vault_id/cursor/limit` | Relevant snippets, line numbers, URIs, and versions; grouped notes use Chinese content |
| `read_document` | `uri`; `offset/max_chars/heading/version` | Current-language Markdown chunks, language URIs, note version, outline, and pagination |
| `download_document` | `uri` | Original file bytes as a Base64 blob |
| `browse_directory` | `vault_id`; `directory/cursor/limit` | Child folder/document metadata, directory version, URIs, and pagination |
| `create_vault` | `name`; `display_name/description` | New vault ID, display name, description, and URI |
| `delete_vault` | `vault_id/version` | Recycle a vault; external vaults recycle only their registration |
| `create_directory` | `vault_id/name`; `directory` | New folder's relative path and URI |
| `delete_directory` | `uri/version` | Recycle the folder, documents, and attachments |
| `rename_directory` | `uri/name/version`; `update_links/note_version` | New path, URI, and version; optional link-maintenance results |
| `create_document` | `vault_id/title`; `content/directory/filename` | New document URI, version, and metadata; `filename` excludes `.md` |
| `create_language_version` | `uri/language/content/version`; `source_language/title` | New language URI, version, and association; refuses an existing target language |
| `update_document` | `uri/content/version` | Updated current-language document URI, version, and metadata |
| `delete_document` | `uri/version`; `note_version` | Recycle the note and its associated language files |
| `rename_document` | `uri/name/version`; `update_links/note_version` | Rename the note and associated files; `name` includes its Markdown extension |
| `move_document` | `uri/directory/version`; `update_links/note_version` | Move the note and associated files to an existing folder in the same vault; empty `directory` means root |
| `list_trash` | Optional `vault_id` | Recycled file, folder, and vault entries with restoration versions |
| `restore_trash` | `vault_id/entry_id/version` | Restore a file or folder without overwriting existing content |
| `restore_vault` | `vault_id/version` | Restore a managed vault or external registration |

With `update_links: true`, relocation results include updated documents, unresolved links, and an operation ID, as described above. Ordinary single-language notes remain searchable in their own language.

### Read and write safely

`create_document.content` and `update_document.content` contain complete Markdown and may include YAML properties. Creation uses `title`, maintains creation/update dates, and chooses a numeric suffix on filename conflicts. Updates retain the file location; omitting frontmatter preserves existing properties.

Before replacing a document, read every chunk without a heading filter. Follow `next_offset` and pass the returned `version` on subsequent reads to avoid mixing revisions. Offsets count UTF-16 code units. A heading-filtered excerpt or a partial read is not enough for a whole-document replacement.

Use the latest version for changes and deletion:

| Object | Version source |
| --- | --- |
| Document | `read_document` or `list_documents` |
| Directory | `browse_directory` |
| Vault | `list_vaults` |
| Trash entry | `list_trash` |

On a version conflict, reread and reconcile before retrying. MCP deletion recycles content; permanent deletion and emptying trash remain web actions.

Document identifiers use `coral://vault/<id>/<relative-path>`, such as `coral://vault/kernel/docs/design.md`, without exposing server-local paths. The HTTP download endpoint is `/download?uri=<encoded-URI>`.

## Configuration

The DEB uses dedicated configuration and data locations described in the [installation guide](sys/docs/design/installation.md). Source runs need no configuration by default. To customize them, copy `sys/config.example.yaml` to `sys/config.yaml`:

```yaml
server:
  host: "127.0.0.1"
  port: 8300
data_dir: ".."
search:
  results_per_page: 20
vaults: {}
```

The default source data root is the repository root; portable installations use the program directory. Vaults live under `obsdian/` and runtime state under `.coral/`. Relative paths resolve against the configuration file's directory, so Web and an MCP subprocess launched elsewhere use the same data. Register external vaults under `vaults` with `name`, `description`, and `path`.

Environment variables override configuration:

| Variable | Purpose |
| --- | --- |
| `CORAL_CONFIG` | Configuration file |
| `CORAL_DATA_DIR` | Data root |
| `CORAL_HOST` | Listener address |
| `CORAL_PORT` | Listener port |

## Development and verification

Run npm commands inside `sys/`. On Windows, use `npm.cmd`:

```bash
cd sys
npm ci
npm run build
npm start
```

Building requires Rust 1.89+, Node.js 22.13+, and npm. `npm run build` checks browser code, bundles assets, and compiles `dist/coral.exe` on Windows or `dist/coral` on Linux/macOS. Set `CORAL_CARGO` to select Cargo. The lockfile fixes Rust dependency versions. `npm run dev` rebuilds and starts the program; it does not reload automatically.

HTTP, MCP, Markdown parsing, search, file protection, language associations, and trash use native Rust code. JavaScript runs in the browser for editing, formula rendering, clipboard operations, and interactive diagrams. The server uses no Go or Node.js process, JavaScript interpreter, or model process. Disk files remain the content source.

HTTP request headers have a 64 KiB limit and a 10-second read timeout. The timeout also applies while a connection waits for its next request. Shutdown allows active HTTP requests up to five seconds to finish.

See [Rust backend](sys/docs/design/rust-backend.md) for the source layout, recovery rules, migration checks, and measured performance limits.

After building, you can run the executable directly. For example, on Windows:

```powershell
.\dist\coral.exe
.\dist\coral.exe --stdio
.\dist\coral.exe --config .\config.yaml
```

An explicit `--config` must name an existing file. `--data-dir` selects the data root; `--listen 127.0.0.1:8300` selects the HTTP address. Source checkouts default to `sys/config.yaml`; standalone programs use an adjacent `config.yaml`, or the program directory for data when no configuration exists. Existing YAML, Markdown, language associations, and trash records need no conversion.

Run the relevant checks:

```bash
npm run typecheck
npm test
npm run test:browser -- --workers=1
npm run test:properties -- --cases=100
```

`npm test` builds the current source. It runs Rust tests, browser-state tests, Web/MCP comparisons, and the remaining TypeScript tests in `tests/reference/`. Browser tests use the Rust program with temporary vaults. They do not use a running user service or real notes. The Go reference and its optional check command have been removed. No Go toolchain is required. The TypeScript reference is test-only and is not included in the program.

Install Chromium with `npx playwright install chromium`, or set `CORAL_BROWSER_EXECUTABLE` to an existing Chrome executable. The property runner runs Rust tests and generated TypeScript checks; the [invariants guide](sys/docs/design/invariants.md) explains commands, optional SMT checks, model assumptions, and remaining coverage gaps. Passing tests and bounded proofs do not establish correctness for every input, filesystem, or crash schedule.

### Measure interface transitions

```bash
npm run benchmark:motion -- --output ../output/coral-3.3.0/motion.json
npm run benchmark:motion -- --cpu-rate 4 --output ../output/coral-3.3.0/motion-stress.json
```

The script uses a temporary vault with 160 sections, 40 formulas, and 60 neighboring notes. It measures drawer, menu, editor, and focus transitions across wide/narrow layouts, light/dark themes, and reduced-motion settings. Output includes frame times, long tasks, and Chromium layout counts. Use `--binary` to select a baseline executable. Compare the default unthrottled workload separately from the 4x CPU-throttled stress workload. `CORAL_BROWSER_EXECUTABLE` is also supported here.

### Build a release

Run inside `sys/`:

```bash
npm run release:build -- --dry-run
npm run release:build -- --commit HEAD
```

The script checks versions and types, rebuilds web assets, and compiles for `x86_64-unknown-linux-musl`. The build machine needs Rust, that Rust target, Node.js, npm, and prepared dependencies. The release workflow uses Rust 1.100.1. The script creates archives and DEBs without system packaging tools. Outputs go to `output/coral-3.4.2/release/`: the Linux x86_64 portable archive, DEB, `manifest.json`, and `SHA256SUMS`.

`--commit` must resolve to the current `HEAD`. Archive timestamps use that commit's timestamp; identical source, toolchain, dependencies, and build environment can reproduce the portable archive. A preview build from uncommitted changes is marked `dirty`. Build official packages again from the final clean commit. The script builds local artifacts; it does not create tags or upload files. See the [3.4.2 release notes](sys/docs/releases/3.4.2.md) for changes and upgrade details.

The [installation verification guide](sys/docs/design/installation.md#installation-verification) provides reproducible installation, upgrade, removal, and retention checks. Images fetch dependencies during preparation; installation checks run in systemd containers with networking disabled. A container restart does not exercise a physical or virtual machine's kernel reboot.

## License

[MIT](LICENSE)
