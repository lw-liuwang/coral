# Coral Linux 安装版

支持使用 systemd 的 Ubuntu 22.04、24.04、26.04 LTS 和 Debian 12、13，架构为 amd64（x86_64）。安装包包含原生程序与完整网页资源，不需要 Go、Node.js、npm、Git 或浏览器安装在服务器上。系统需已具备 Debian/Ubuntu 标准服务器中的 `systemd-sysv`、`adduser` 和 `init-system-helpers`；安装脚本不会联网补装依赖。

```sh
sudo dpkg -i coral_3.2.0_amd64.deb
systemctl status coral
```

从另一台电脑的浏览器打开 `http://服务器内网IP:8300`，MCP 地址为 `http://服务器内网IP:8300/mcp`。安装版默认监听 `0.0.0.0:8300`，使用可信内网 HTTP，**没有登录认证**；能连接端口的人可以读写全部知识库。安装器不会自动改变防火墙。

配置位于 `/etc/coral/config.yaml`，程序以独立的 `coral` 用户运行，默认数据根目录为 `/var/lib/coral`。笔记在其 `obsdian/` 下，`.coral/` 保存回收状态。运行日志可用 `journalctl -u coral` 查看。使用 `sudo systemctl stop coral`、`start coral` 或 `restart coral` 管理服务。

`coral` 命令默认使用安装版配置。HTTP MCP 使用服务器地址；本机 stdio MCP 可运行 `sudo -u coral coral --stdio`。保持 stdout 作为 MCP 协议流，不要在 Agent 配置中加入交互式 sudo 密码提示。

Git 是可选项。没有 Git 时，保存、搜索、本地备份、版本冲突保护与回收站仍可用，但不会生成 Git 提交历史。文档引用的外部图片、网站或外部服务仍需要它们自己的网络连接。

## 升级、迁移和卸载

再次运行 `sudo dpkg -i 新版安装包.deb` 即可升级。已有配置由 Debian 的配置文件机制保留；如管理员改过配置，dpkg 可能询问保留哪个版本。升级会重启正在运行的服务，不会启动原本停止的服务，也不会改变禁用或屏蔽状态。

从便携版迁移时，先停止旧 Coral，再把安装版配置中的 `data_dir` 指向旧数据根目录。保留旧配置中的外部仓库设置，并把相对路径换算成原位置的绝对路径；服务用户需要具有对应目录的读写权限。不要用空 `obsdian/` 覆盖旧笔记，不要递归修改无关目录的属主。安装器不自动搜索、搬迁或改写现有知识库。

`sudo dpkg -r coral` 停止服务并移除程序，保留配置和数据。`sudo dpkg -P coral` 还会删除安装版配置，但仍保留笔记、回收站、备份和 `coral` 服务账户。重新安装时会复用保留下来的数据。删除这些内容需管理员另行明确操作。
