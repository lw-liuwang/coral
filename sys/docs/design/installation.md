# Offline installation and data retention

Coral 3.4.0 provides a Windows x64 installer. It also provides a DEB and a portable archive for Linux x86_64 servers. All packages include the native Rust program, editor, math rendering, Mermaid diagrams, fonts, and web resources. No runtime Rust, Go, Node.js, npm, or extra C runtime is required. Download the package and `SHA256SUMS` from the same release on a connected computer, then copy them to the offline environment.

The GitHub release downloads use `manifest-linux-amd64.json` and `manifest-windows-amd64.json` to keep platform build records separate. One `SHA256SUMS` covers all packages and both manifests. Local packaging commands still write `manifest.json` in each platform output directory.

Coral does not run Git for note operations. It preserves existing Git data. Search, version-conflict checks, local backups, and trash work without Git. Coral itself needs no public-internet access. External images, links, and services referenced by notes retain their own connectivity requirements.

## Ubuntu / Debian server installation

Use `coral_3.4.0_amd64.deb` on systemd-based Ubuntu 22.04 / 24.04 / 26.04 LTS or Debian 12 / 13 servers with amd64 / x86_64 processors. The system must already have the base components `systemd-sysv`, `adduser`, and `init-system-helpers`; the package does not download missing components. Minimal containers and systems without systemd are outside this DEB's support scope. Use the portable program with your own process management on those systems.

```bash
sudo dpkg -i coral_3.4.0_amd64.deb
systemctl status coral
sudo coral --print-urls
```

The first installation creates a dedicated non-login `coral` user and group, then enables and starts `coral.service`. The service runs without root privileges. The server needs no desktop environment or browser.

The default listener is `0.0.0.0:8300`. `sudo coral --print-urls` lists Web and MCP addresses using the configured port and local network interfaces. Open the appropriate intranet address in a client browser. The default Web address is `http://<server-intranet-IP>:8300`; append `/mcp` for HTTP MCP. **This is an HTTP deployment without login or authentication. Anyone who can reach the port can read and write all notes, and traffic is not encrypted.** Use it only on a controlled, trusted intranet. The installer does not change firewall rules. Use your server's network controls to restrict access, and do not expose this port directly to the public internet.

Program files and user data are stored separately:

| Content | Location |
|---|---|
| Configuration | `/etc/coral/config.yaml` |
| Data root | `/var/lib/coral` |
| Program | `/usr/lib/coral/coral` |
| CLI entry point | `/usr/bin/coral` |
| Logs | systemd journal |

Configuration is managed by root and readable by the `coral` group. The initial data root is owned by `coral` and private to other normal users. The service and CLI explicitly select the installed configuration so notes are stored outside the program directory. `--print-urls` only reads configuration and lists addresses; it does not start another service or create notes.

```bash
sudo systemctl stop coral
sudo systemctl start coral
sudo systemctl restart coral
journalctl -u coral -n 100 --no-pager
```

Restart the service after editing configuration. Upgrade with the same `dpkg -i` command. Debian's configuration-file rules preserve existing configuration; if an administrator edited it, dpkg may ask which version to retain. Upgrades restart a running service and preserve deliberately stopped, disabled, or masked state. If new configuration or filesystem permissions prevent startup, inspect the logs and fix the cause, or reinstall the previous DEB. Preserve the data directory.

Run local stdio MCP as the service account, which has access to the data:

```bash
sudo -u coral coral --stdio
```

Keep stdout reserved for the MCP protocol. Do not configure an Agent launcher that requires an interactive sudo password prompt.

### Existing data and external vaults

Stop the old Coral process, then set `data_dir` in `/etc/coral/config.yaml` to the original data root. Preserve `obsdian/`, `.coral/`, and each vault's `.git/`, `.trash/`, and `.coral-backups/`. Preserve external vault registrations in the old configuration. Resolve relative vault paths to their original absolute locations so copying configuration does not change their meaning.

Grant the `coral` account the required directory access and file permissions before starting the service. Installation and upgrades do not recursively change ownership of existing notes or external vaults, and do not search for, move, rewrite, or overwrite old installations' data. Installation stops if a conflicting interactive or unrelated `coral` account already exists; an administrator must resolve that account conflict.

### Removal and reinstallation

```bash
sudo dpkg -r coral
```

Removal stops the service and removes the program and service unit. It retains configuration, notes, trash, and backups. Reinstallation reuses retained content without replacing it with default data.

```bash
sudo dpkg -P coral
```

Purging removes package configuration under Debian's rules, but retains the data directory and the `coral` service account and UID. Deleting retained data requires a separate, explicit administrator action. Back it up and verify the target path first.

## Windows desktop installation

Run `coral-3.4.0-windows-amd64-setup.exe` from [GitHub Releases](https://github.com/lw-liuwang/coral/releases/tag/coral-v3.4.0). The installer runs without administrator access. It needs an existing browser. The program includes its web resources and does not need runtime Rust, Go, Node.js, npm, or WebView2.

Setup adds desktop and Start menu shortcuts. Coral runs in the notification area. Its menu opens the browser, the data folder, or the log file. Select **Quit Coral** to stop the service and HTTP MCP. Opening the shortcut again uses the existing instance. A busy port produces an error; Coral does not select another port.

| Item | Default location |
| --- | --- |
| Program | `%LOCALAPPDATA%\Programs\Coral` |
| Notes, tasks, history, and recovery files | `Coral` in the Windows Documents folder |
| Configuration, desktop profile, and logs | `%LOCALAPPDATA%\Coral` |

Coral uses the Documents location selected by Windows. This can be on another drive or in OneDrive. Setup can instead select an existing data folder or `config.yaml`. It keeps a selected configuration file at its original path. Relative external vault paths still use that file's directory. Setup uses existing data in place; it does not copy or move notes.

Upgrades keep the desktop profile and request a normal exit before replacing program files. Uninstall removes the program and shortcuts. It retains configuration and data. Startup at sign-in is optional and off by default. Enable it in setup if required. A startup launch leaves the browser closed.

To move data, stop Coral first. Copy `obsdian/`, `todolists/`, and `.coral/` to the new data root. Keep vault histories, trash, and backups. Keep the original files until the copy has been checked. Set `data_dir` in the active configuration to the new absolute path, then start Coral. Keep the same browser hostname and port to retain drafts and reading state.

### Build and verify the installer

The build requires Rust 1.89+, Node.js 22.13+, npm, and an existing Inno Setup compiler. The default Rust target is `x86_64-pc-windows-msvc`. This target also needs Visual Studio Build Tools with C++ tools and the Windows SDK. Set `CARGO_BUILD_TARGET` to `x86_64-pc-windows-gnu` to use a configured GNU toolchain instead. In `sys/`, run:

```powershell
npm.cmd ci
$env:CORAL_INNO_COMPILER = 'C:\path\to\ISCC.exe'
npm.cmd run package:windows
```

The Windows icon comes from `static/coral.svg`. After you change this file, run the following command in `sys/` before building the package. It updates `packaging/windows/coral.ico`. This step needs Playwright Chromium or an existing Chrome executable selected by `CORAL_BROWSER_EXECUTABLE`. See the [development instructions](../../../README.md).

```powershell
node scripts/build-windows-icon.mjs
```

The output directory contains `coral-3.4.0-windows-amd64-setup.exe`, `manifest.json`, and `SHA256SUMS`. The manifest records the source, build tools, installer compiler, target, and package hash. Dirty source produces a preview package. Rebuild from the final source commit before publishing it.

For an installation test, build a separate package with a test AppId. The test uses a separate profile, data folder, and random port. It checks startup, repeated launch, normal exit, reinstallation, and data retention after uninstall. The work directory must use a local NTFS drive. Shared folders are not supported for this test. Reports can use the workspace file system.

```powershell
$env:CORAL_INSTALLER_APP_ID = '22D78A10-24BA-48B7-9004-152FA4984BE5'
npm.cmd run package:windows -- --output '..\output\windows-install-test'
$testId = [Guid]::NewGuid().ToString('N')
$workDirectory = Join-Path $env:LOCALAPPDATA ('Coral-install-verification\' + $testId)
$reportDirectory = Join-Path '..\..\tmp' ('coral-windows-install-check-' + $testId)
.\scripts\test-install-windows.ps1 -Installer '..\output\windows-install-test\coral-3.4.0-windows-amd64-setup.exe' -WorkDirectory $workDirectory -ReportDirectory $reportDirectory -AppId $env:CORAL_INSTALLER_APP_ID
Remove-Item Env:CORAL_INSTALLER_APP_ID
```

Use a new test directory for each run. Clear the test AppId before building the normal package.

`coral.exe` retains the console and stdio MCP interfaces. Use `coral-desktop.exe` for the tray application. The active configuration path is recorded in `%LOCALAPPDATA%\Coral\desktop.json`. Pass that path with `--config` when running stdio MCP.

## Portable version and browser compatibility

`coral-3.4.0-linux-amd64.tar.gz` is the Linux x86_64 portable archive. It preserves existing CLI arguments and the stdio MCP interface. Extract it into a writable directory and run `./coral`. Open `http://127.0.0.1:8300` in an existing browser, and press `Ctrl+C` to stop the program. HTTP MCP is available at `http://127.0.0.1:8300/mcp`; use `./coral --stdio` for stdio MCP.

The portable version stores data beside the executable by default and creates the initial vault at `obsdian/default/`. No configuration is needed by default. The optional `config.example.yaml` uses `data_dir: "."`. When upgrading, retain `obsdian/`, `.coral/`, configuration, and each vault's history, trash, and backups; replace only the program and instructions.

The portable version listens on `127.0.0.1:8300` by default; the DEB uses the intranet listener described above. When using existing configuration or `--data-dir`, also check registered external vaults. Changing the data root does not remove existing external registrations.

Browsers treat ordinary `http://server-IP` addresses as insecure contexts and may omit the Clipboard API. When you click a copy action, Coral tries a compatible method. If copying is still blocked, it shows selected text that you can copy with the keyboard or context menu. Closing the panel returns focus to the original action and preserves the previous text selection.

Browser drafts and reading state are stored per origin. Keep your usual hostname and port stable. Changing the IP address, hostname, or port does not migrate drafts stored under the previous origin.

## Installation verification

The repository provides a reproducible Linux installation harness. In `sys/`, prepare a Docker test image:

```bash
docker build -f tests/install/Dockerfile.linux --build-arg BASE=debian:12 -t coral-install-test:debian12 .
```

Image preparation and the harness's Node.js dependencies belong to the maintainer's test environment and can be obtained online beforehand. Actual installation checks run in isolated containers with `--network=none` and systemd as PID 1. They do not download dependencies:

```bash
npm run test:install:linux -- --package /path/coral_3.4.0_amd64.deb --baseline-archive /path/coral-3.2.1-linux-amd64.tar.gz --platform debian12 --output /path/results
```

Prepare the image for each platform before running the harness:

| `--platform` | Base image | Test image tag |
|---|---|---|
| `debian12` | `debian:12` | `coral-install-test:debian12` |
| `debian13` | `debian:13` | `coral-install-test:debian13` |
| `ubuntu22` | `ubuntu:22.04` | `coral-install-test:ubuntu22` |
| `ubuntu24` | `ubuntu:24.04` | `coral-install-test:ubuntu24` |
| `ubuntu26` | `ubuntu:26.04` | `coral-install-test:ubuntu26` |

Use the corresponding base image and test tag in the `docker build` command. Replace the path placeholders with the actual DEB, 3.2.1 Linux x86_64 portable archive, and results directory.

The harness checks offline installation, the non-root service account, Web and both MCP transports, version conflicts, recovery, configuration and service-state preservation during upgrades, container restart, removal, purging, and reinstallation. For this 3.4.0 example, it repackages the released 3.2.1 portable binary with the current maintainer scripts as an upgrade fixture. This tests binary replacement and data retention; it does not install the exact published 3.2.1 DEB. Earlier installation checks used the 3.1.0 portable binary in the same way; **a 3.1.0 DEB was never published.**

The systemd containers for these five distribution userlands share the host kernel. A container restart checks service startup inside the container; it is not a full physical-machine or VM kernel reboot. Each run writes its reports to the selected output directory.
