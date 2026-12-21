# Coral for Linux

Supported systems are systemd-based Ubuntu 22.04 / 24.04 / 26.04 LTS and Debian 12 / 13, using amd64 / x86_64. The package includes the native program and all web resources. The server needs no runtime Rust, Go, Node.js, npm, extra C runtime, Git, or browser. It must already have the standard Debian/Ubuntu server components `systemd-sysv`, `adduser`, and `init-system-helpers`; the installer does not fetch dependencies.

```sh
sudo dpkg -i coral_3.4.2_amd64.deb
systemctl status coral
sudo coral --print-urls
```

Open `http://<server-intranet-IP>:8300` in a browser on your client computer. The HTTP MCP endpoint is `http://<server-intranet-IP>:8300/mcp`. The installed service listens on `0.0.0.0:8300` by default and uses HTTP for a trusted intranet. **There is no login or authentication, and traffic is not encrypted.** Anyone who can reach the port can read and write all vaults. The installer does not change firewall rules. Do not expose the port directly to the public internet.

Configuration is stored in `/etc/coral/config.yaml`. The program runs under the dedicated `coral` account, with `/var/lib/coral` as its default data root. Notes are stored under `obsdian/`. Todo files are stored under `todolists/`. The `.coral/` directory holds recovery state. Read logs with `journalctl -u coral`. Manage the service with `sudo systemctl stop coral`, `sudo systemctl start coral`, or `sudo systemctl restart coral`.

The `coral` command selects the installed configuration by default. `sudo coral --print-urls` lists addresses from the configuration and local network interfaces without starting another service or creating notes. Use the server address for HTTP MCP. For local stdio MCP, run `sudo -u coral coral --stdio`. Keep stdout reserved for the MCP protocol, and do not configure an Agent launcher that requires an interactive sudo password prompt.

Coral does not run Git for note operations. It preserves existing Git data. Search, version-conflict checks, local backups, and trash work without Git. External images, websites, and services referenced by notes retain their own connectivity requirements.

## Upgrading, migration, and removal

Run `sudo dpkg -i coral_3.4.2_amd64.deb` to install this version or upgrade to it. Debian's configuration-file mechanism preserves existing configuration; if an administrator edited it, dpkg may ask which version to retain. Upgrades restart a running service, preserve a deliberately stopped service, and retain disabled or masked state.

To migrate from the portable version, stop the old Coral process and point the installed configuration's `data_dir` to the original data root. Preserve external vault settings and resolve relative paths to their original absolute locations. Grant the service account the required access to those directories. Preserve `obsdian/`, `todolists/`, `.coral/`, and each vault's `.git/`, `.trash/`, and `.coral-backups/`. Do not overwrite existing notes with an empty `obsdian/` or recursively change ownership of unrelated directories. The installer does not search for, move, or rewrite existing vaults.

`sudo dpkg -r coral` stops the service and removes the program and service unit, retaining configuration and data. `sudo dpkg -P coral` also removes package configuration, but retains notes, trash, backups, and the `coral` service account and UID. Reinstallation reuses retained data. Deleting that data requires a separate, explicit administrator action.
