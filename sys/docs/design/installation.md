# Offline installation and data retention

Coral 3.3.0 provides a DEB and a portable archive for Linux x86_64 servers. Both packages include the native Rust program, editor, math rendering, Mermaid diagrams, fonts, and web resources. No runtime Rust, Go, Node.js, npm, or extra C runtime is required. Download the package and `SHA256SUMS` from the same release on a connected computer, then copy them to the offline environment.

Git is optional and provides commit history within vaults. Without Git, saves, search, version-conflict checks, local backups, and trash still work. Coral itself needs no public-internet access. External images, links, and services referenced by notes retain their own connectivity requirements.

## Ubuntu / Debian server installation

Use `coral_3.3.0_amd64.deb` on systemd-based Ubuntu 22.04 / 24.04 / 26.04 LTS or Debian 12 / 13 servers with amd64 / x86_64 processors. The system must already have the base components `systemd-sysv`, `adduser`, and `init-system-helpers`; the package does not download missing components. Minimal containers and systems without systemd are outside this DEB's support scope. Use the portable program with your own process management on those systems.

```bash
sudo dpkg -i coral_3.3.0_amd64.deb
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

## Portable version and browser compatibility

`coral-3.3.0-linux-amd64.tar.gz` is the Linux x86_64 portable archive. It preserves existing CLI arguments and the stdio MCP interface. Extract it into a writable directory and run `./coral`. Open `http://127.0.0.1:8300` in an existing browser, and press `Ctrl+C` to stop the program. HTTP MCP is available at `http://127.0.0.1:8300/mcp`; use `./coral --stdio` for stdio MCP.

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
npm run test:install:linux -- --package /path/coral_3.3.0_amd64.deb --baseline-archive /path/coral-3.2.1-linux-amd64.tar.gz --platform debian12 --output /path/results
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

The harness checks offline installation, the non-root service account, Web and both MCP transports, version conflicts, recovery, configuration and service-state preservation during upgrades, container restart, removal, purging, and reinstallation. For this 3.3.0 example, it repackages the released 3.2.1 portable binary with the current maintainer scripts as an upgrade fixture. This tests binary replacement and data retention; it does not install the exact published 3.2.1 DEB. Earlier installation checks used the 3.1.0 portable binary in the same way; **a 3.1.0 DEB was never published.**

The systemd containers for these five distribution userlands share the host kernel. A container restart checks service startup inside the container; it is not a full physical-machine or VM kernel reboot. Each run writes its reports to the selected output directory.
