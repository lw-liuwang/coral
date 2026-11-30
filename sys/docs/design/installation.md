# 离线安装与数据保留

Coral 的安装包包含原生 Go 程序、编辑器、公式、Mermaid 图表、字体和网页资源。用户不需要安装 Go、Node.js、npm、WebView2 或额外的 C 运行库。可在联网电脑下载后，将安装包和同一发行页的 `SHA256SUMS` 复制到离线环境。

Git 是可选依赖，用于在知识库中生成提交历史。没有 Git 时，笔记保存、搜索、版本冲突检查、本地备份和回收站仍可使用。程序本身不需要公网；笔记中的外部图片、链接和外部服务仍需要相应网络。

## Windows 桌面安装

`coral-3.2.0-windows-amd64-setup.exe` 面向 Windows 10 22H2 和 Windows 11 的 x64 系统。默认仅为当前用户安装，无需管理员权限，也不添加登录自启动。电脑需要已有可用的浏览器。

首次安装可以选择默认数据位置、已有数据根目录，或已有 `config.yaml`。已有数据根目录应是包含 `obsdian/` 和 `.coral/` 的目录。选择已有配置时，配置中的相对路径继续以原配置所在目录为基准；安装程序不会搬迁或覆盖笔记。

默认程序位置为 `%LOCALAPPDATA%\Programs\Coral`。持久资料位于 `%LOCALAPPDATA%\Coral`：`desktop.json` 保存所选配置的位置，`config.yaml` 是默认配置，`data\` 是默认数据根目录，`coral.log` 保存诊断日志。这些资料不会随普通卸载删除。

点击开始菜单的 Coral 图标后，程序在后台启动，监听就绪后打开默认浏览器。关闭网页不会停止 Coral。托盘菜单提供：

- **打开 Coral**：重新打开当前实例的网页。
- **打开数据目录**：打开当前配置的数据根目录。
- **查看日志**：打开诊断日志。
- **退出 Coral**：停止当前实例及其 HTTP MCP 服务。

重复点击图标会打开原实例，不会再启动一份服务。端口被其他程序占用时会显示错误，不会自动换端口或打开不明服务。保持地址稳定可以保留同一浏览器地址下的草稿和阅读记录。

升级时重新运行安装包。安装程序沿用已保存的数据选择，并请求本安装实例正常退出；无法释放文件占用时应先关闭相应程序，再重新安装。卸载只移除程序和入口，重装会继续使用保留的配置与数据。

`coral.exe` 继续提供原有控制台和 MCP stdio 接口；`coral-desktop.exe` 用于托盘运行。为 stdio 配置原有 CLI 时，需要显式指定正在使用的配置，例如：

```json
{
  "mcpServers": {
    "coral": {
      "command": "C:\\Users\\<用户名>\\AppData\\Local\\Programs\\Coral\\coral.exe",
      "args": ["--config", "C:\\Users\\<用户名>\\AppData\\Local\\Coral\\config.yaml", "--stdio"]
    }
  }
}
```

如果首次安装选择了其他配置，应将示例中的配置路径换成那个文件的绝对路径。HTTP MCP 则直接使用当前 Coral 网页地址加 `/mcp`。

## Ubuntu / Debian 服务器安装

`coral_3.2.0_amd64.deb` 面向使用 systemd 的 Ubuntu 22.04 / 24.04 / 26.04 LTS 与 Debian 12 / 13 的 x86_64 服务器。系统需要已有 `systemd-sysv`、`adduser` 和 `init-system-helpers` 基础组件；安装包不会联网安装缺失组件。极简容器和没有 systemd 的系统不属于这个 DEB 的安装目标，可使用便携程序自行管理进程。

```bash
sudo dpkg -i coral_3.2.0_amd64.deb
systemctl status coral
sudo coral --print-urls
```

首次安装会创建专用的无登录 `coral` 用户和组，启用并启动 `coral.service`。服务不会以 root 运行。服务器不需要桌面环境或浏览器。

默认监听 `0.0.0.0:8300`。在客户端浏览器打开 `http://<服务器内网IP>:8300`，HTTP MCP 使用 `http://<服务器内网IP>:8300/mcp`。这是可信内网的 HTTP 免登录部署：能访问端口的人都能读写全部笔记，传输不加密。安装程序不自动开放防火墙；需要限制来源时，使用服务器已有的网络管理方式。不要将这个端口直接暴露到公网。

程序文件与用户数据分开：

| 内容 | 位置 |
|---|---|
| 配置 | `/etc/coral/config.yaml` |
| 数据根目录 | `/var/lib/coral` |
| 程序 | `/usr/lib/coral/coral` |
| 命令行入口 | `/usr/bin/coral` |
| 运行日志 | systemd journal |

配置由 root 管理、`coral` 组可读。数据根目录初次创建时归 `coral` 所有，不对其他普通用户开放。服务和命令行入口显式使用安装配置，避免把笔记写进程序目录。`--print-urls` 只读取配置并列出当前地址，不启动服务或创建笔记。

```bash
sudo systemctl stop coral
sudo systemctl start coral
sudo systemctl restart coral
journalctl -u coral -n 100 --no-pager
```

修改配置后重启服务。升级使用同一条 `dpkg -i` 命令；已有配置按 Debian 配置文件规则保留，停止、禁用或屏蔽的服务不会因为升级被重新启用。升级前正在运行的服务会切换到新程序。若新配置或文件权限导致启动失败，先查看日志并修复，或重新安装之前的 DEB；不要覆盖数据目录。

本机 stdio MCP 需要以能访问数据的服务用户运行：

```bash
sudo -u coral coral --stdio
```

### 接入旧数据与外部知识库

停止旧 Coral 进程后，在 `/etc/coral/config.yaml` 中将 `data_dir` 指向旧数据根目录。该目录中的 `obsdian/`、`.coral/`、知识库内的 `.git/`、`.trash/` 和 `.coral-backups/` 都应保留。外部知识库的路径建议写成绝对路径，避免复制配置后改变相对路径含义。

确认 `coral` 用户有需要的目录访问和文件读写权限，再启动服务。安装或升级不会递归修改已有笔记和外部知识库的所有权，也不会自动扫描或移动旧安装的数据。已有同名但并非 Coral 创建的系统账户会导致安装中止，应先由管理员处理账户冲突。

### 卸载与重装

```bash
sudo dpkg -r coral
```

普通卸载会停止服务、删除程序和服务单元，保留配置、笔记、回收站和备份。重新安装会使用保留内容，不会用默认数据覆盖它们。

```bash
sudo dpkg -P coral
```

彻底卸载会按 Debian 规则删除包配置，但仍保留数据目录和 `coral` 服务账户及 UID。数据不随卸载删除；确需清除时，应先自行备份并核对目标路径。

## 便携版与浏览器兼容

原有 Windows、Linux、macOS 便携包和 CLI 参数继续提供。便携版默认在程序旁保存数据，升级时保留 `obsdian/`、`.coral/`、配置文件和知识库内部的历史与备份，只替换程序和说明。

Windows 安装版与便携版默认只监听本机；Linux DEB 使用上述内网监听配置。使用已有配置或 `--data-dir` 时，要同时核对配置中注册的外部知识库；仅改变数据根目录不会移除已有外部注册。

浏览器将普通 `http://服务器IP` 视为非安全上下文，可能不提供 Clipboard API。Coral 会在用户点击时使用兼容复制方式；仍被阻止时显示已选中的链接，可通过键盘或右键菜单手动复制。关闭面板后焦点回到原操作，现有文字选择保留。

同一浏览器的草稿和阅读记录按访问地址保存。请保持端口与常用主机地址稳定；改用另一个 IP 或主机名不会自动迁移旧地址中的浏览器草稿。
