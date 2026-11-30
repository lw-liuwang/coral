# coral

Coral 是一个自托管知识库，直接读写磁盘上的 Markdown 文件。你可以在 Obsidian 里写笔记，在网页里阅读和编辑，也可以让 Agent 通过 MCP 搜索、创建和修改文档。这几种方式使用同一份文件。

网页可以创建、上传、编辑和下载 Markdown 文档，支持按文件夹浏览、中文全文搜索、连续阅读、文件和文件夹重命名，以及回收站。编辑器使用 CodeMirror，支持语法高亮、实时预览、撤销重做和浏览器本地草稿。文档中的公式、Mermaid 图和 HTML 交互图都可以在网页里查看。

## 启动

Coral 后端使用 Go，编辑器、公式、图表和字体都打包在可执行文件中。安装和运行发行包不需要联网，也不需要 Node.js、npm、Go、WebView2 或额外的 C 运行库。Git 用于保存提交历史，是可选依赖；没有 Git 时，笔记保存、搜索、本地备份和回收站仍可使用。

### 下载安装包

从 [GitHub Releases](https://github.com/lw-liuwang/coral/releases/tag/coral-v3.2.0) 下载对应平台的安装包。可在联网电脑下载后复制到离线电脑或服务器；[Gitee](https://gitee.com/lw-liuwang/coral) 同步源码与 `coral-v3.2.0` 标签。

| 使用方式 | 安装包 |
|---|---|
| Windows x64 桌面 | `coral-3.2.0-windows-amd64-setup.exe` |
| Ubuntu / Debian x86_64 服务器 | `coral_3.2.0_amd64.deb` |

Windows 安装包面向 Windows 10 22H2 / Windows 11，仅为当前用户安装，无需管理员权限。安装后点击 Coral 图标，程序就绪后会打开已有的默认浏览器；关闭网页不会停止程序。托盘菜单提供「打开 Coral」「打开数据目录」「查看日志」和「退出 Coral」，默认不随登录自动启动。程序与用户数据分开存放；也可以在首次安装时选择已有的数据目录或配置文件。

Linux 安装包面向使用 systemd 的 Ubuntu 22.04 / 24.04 / 26.04 LTS 与 Debian 12 / 13 的 amd64 服务器。在服务器上执行：

```bash
sudo dpkg -i coral_3.2.0_amd64.deb
systemctl status coral
```

首次安装会启用并启动 `coral.service`。在另一台电脑的浏览器打开 `http://<服务器内网IP>:8300`，HTTP MCP 地址是 `http://<服务器内网IP>:8300/mcp`。服务器不需要浏览器，也不会自动修改防火墙。DEB 默认监听所有网卡，采用可信内网 HTTP 免登录方式；能访问该端口的人都能读写全部笔记。不要直接暴露到公网。

发行包只依赖对应系统的基础组件：Windows 需要已有浏览器；Linux 需要 systemd、`adduser` 和 `init-system-helpers`。安装程序不会下载这些组件，也不会调用 `apt`、npm 或在线安装脚本。笔记引用的外部图片、链接及外部服务仍需要相应网络。

安装、数据迁移、服务管理和卸载说明见[离线安装与数据保留](sys/docs/design/installation.md)。发布页的 `SHA256SUMS` 用于校验下载文件；包内 `BUILD.json` 记录版本、源码提交与构建参数。

### 使用便携版

原有便携包继续提供：

| 平台 | 安装包 |
|---|---|
| Windows x64 | `coral-3.2.0-windows-amd64.zip` |
| Linux x64 | `coral-3.2.0-linux-amd64.tar.gz` |
| Linux ARM64 | `coral-3.2.0-linux-arm64.tar.gz` |
| macOS Intel | `coral-3.2.0-darwin-amd64.tar.gz` |
| macOS Apple 芯片 | `coral-3.2.0-darwin-arm64.tar.gz` |

解压后，Windows 双击包内的 `start.cmd`；Linux / macOS 在解压目录运行 `./coral`。打开 [http://127.0.0.1:8300](http://127.0.0.1:8300)，按 `Ctrl+C` 停止。

首次运行会在程序旁创建 `obsdian/default/`。更新时保留 `obsdian/`、`.coral/` 和已有的 `config.yaml`，只替换程序与说明文件。无需转换原有 Markdown 或语言版本。需要指定已有数据位置时，使用 `--data-dir`。包内的 `config.example.yaml` 使用当前目录保存数据，复制为 `config.yaml` 后即可按需修改。

### 从源码运行

从源码首次构建需要 **Go 1.26+、Node.js 22.13+ 和 npm**。Node.js 只用于构建浏览器中的编辑器、公式和图表组件。

#### Windows

双击项目根目录的 `run.cmd`，或在 PowerShell 中执行：

```powershell
.\run.cmd
```

已有 `sys/dist/coral.exe` 时，脚本直接启动它。首次从源码运行时，脚本会检查构建工具、安装缺少的 npm 依赖，并构建 Go 程序。无需安装 Bash 或 WSL。

运行时保留终端窗口，按 `Ctrl+C` 停止。出错时窗口会保留错误信息。更新源码后，在 `sys/` 中执行 `npm.cmd ci` 和 `npm.cmd run build`，再手动启动服务。

#### Linux / macOS

在项目根目录执行：

```bash
bash sys/run.sh
```

已有 `sys/dist/coral` 时直接运行；否则安装缺少的浏览器构建依赖、构建 Go 程序并启动。

启动后，打开 [http://127.0.0.1:8300](http://127.0.0.1:8300)。MCP 地址是 [http://127.0.0.1:8300/mcp](http://127.0.0.1:8300/mcp)。

源码版、便携版和 Windows 安装版默认只监听本机，目前没有账号或鉴权。跨越可信内网访问时，应通过带鉴权的反向代理接入；Linux DEB 的监听方式见上面的服务器安装说明。

界面跟随系统的浅色、深色和减少动态效果设置。侧栏、菜单与编辑视图的状态直接生效，连续操作可以立即反向切换；减少动态效果时直接显示最终状态。

## 管理知识库

知识库放在 `obsdian/<英文名>/` 下，注意目录拼写是 `obsdian`。在 Obsidian 中选择「打开文件夹作为仓库」，打开对应目录，例如 `obsdian/kernel/`，就能使用同一份笔记。Web 和 MCP 会读取磁盘上的最新内容，可以与 Obsidian 同时使用。

你可以在网页上创建知识库，也可以直接把已有仓库放进 `obsdian/`，Coral 会自动识别其中使用英文名的仓库，无需先注册。

网页创建知识库时，只需填写名称，名称可以使用中文；简介选填。系统自动生成安全的目录名和稳定 ID，并在 `.coral-vault.json` 中保存显示名称与简介。同名目录和回收站内容不会被覆盖。直接放入 `obsdian/` 的仓库目录仍使用英文名。

MCP 的 `create_vault.name` 仍指定英文目录名和 ID，以英文字母开头，可包含字母、数字、连字符和下划线，最长 64 字符；可用 `display_name` 单独设置中文显示名称。已有调用无需修改。

首次启动时，如果还没有 `obsdian/`，Coral 会创建 `obsdian/default/`。如果 `obsdian/` 已经存在，则不会重新创建你手动删除的默认仓库。

在磁盘上新增、删除或重命名知识库后，点击知识库列表右上角的刷新图标即可重新扫描。手动删除的托管仓库会从列表中移除，不会进入 Coral 回收站。

通过配置注册的外部仓库，如果路径无法访问，列表仍会显示「暂不可用」。你可以恢复路径，也可以在网页上删除它的注册记录。

## 阅读、搜索和整理文档

每个目录中的 `index.md` 或 `index.markdown` 优先显示，不区分大小写，方便从索引开始阅读；之后先列文件夹，再列其他文档。其他文件和文件夹按名称自然排序，例如 `09`、`10`、`11`、`99`、`100`，无需为了三位编号修改原有文件名。MCP 列表使用相同的排序规则。

文末提供「上一篇 / 下一篇」，显示相邻文档的标题和当前篇目位置，按同一目录中的顺序切换。点击顶部「更多」菜单中的「所在目录」会定位到当前文档。目录页会标出上次打开的文档，并提供「继续阅读」和「下一篇」。

左栏用于切换知识库和文件夹，右侧显示目录、笔记或编辑器。当前文件夹自动展开并高亮。

阅读页从左到右依次为文件夹导航、当前文件夹的笔记、文章章节、正文。笔记按目录中的自然顺序排列，`index.md` 优先，当前笔记高亮并自动进入可见区域；中英文版本合并显示，点击默认打开中文版。同名标题会附上文件名。章节按当前笔记的标题层级排列，点击直接跳转，滚动正文时高亮当前章节。阅读页默认展开三个栏目，包括没有章节标题的笔记。页头的「目录 / 笔记 / 章节」按钮分别一键开合对应栏目，隐藏后让出空间给正文；三栏独立滚动，浏览器会记住新的开合选择。

当前浏览器会记住每个目录上次打开的笔记，以及每篇笔记读到的章节和滚动位置。刷新或重新打开时恢复位置，显式标题链接优先；点击「上一篇 / 下一篇」则从相邻笔记开头阅读。回到阅读页或重新激活窗口时，页面会检查磁盘版本，发现变化后显示「笔记已更新」。点击「加载更新」才会载入新内容，阅读位置与展开状态会保留；编辑页保留当前草稿。阅读记录不代表已经读完，也不会跨浏览器同步。

在侧栏输入关键词并回车即可搜索全部知识库；结果页可进一步选择单个知识库。空白分隔的关键词需要同时命中，例如 `KV 带宽` 可以找到「KV Cache 的容量与带宽」。精确标题或文件名优先，其次是标题、路径命中，再按正文相关度排序。结果显示所属知识库和相对路径，点击路径可打开所在目录并定位到文件。从结果打开笔记后，可以「返回搜索」回到原关键词、范围和页码；编辑、重命名和移动会保留这个返回入口。搜索支持分页和无 JavaScript 的表单提交，使用本地关键词索引，不运行模型。

新建笔记默认放在当前目录，需要调整时展开「更改位置」选择文件夹。添加另一种语言时，普通笔记只需确认原文语言，系统会选择另一种语言；已关联的笔记会自动识别缺少的版本。

编辑器为各个编辑页面分别保存浏览器本地草稿。只有一份草稿且与当前文档版本一致时会自动恢复，否则提供可选择的草稿；目录页也能打开「未保存草稿」。放弃草稿后仍可撤销，刷新页面也不会丢失撤销入口。保存过程中继续输入的内容会保留为未提交草稿。若磁盘文件已被其他程序修改，保存会停止，页面提供「查看最新版本」和「下载我的草稿」，方便对照处理。升级前的旧草稿也会提供恢复入口。

从另一编辑页面恢复的原始草稿会继续保留，避免当前页面的保存或丢弃影响其他标签页。已保存相同内容的来源草稿会收进目录页的「较早草稿」，仍可展开并恢复。

复制后会直接显示「已复制」。普通内网 HTTP 会使用兼容的复制方式；浏览器阻止自动复制时，会提供已选中的链接供手动复制。删除笔记或文件夹仍需确认，移入回收站后可从操作结果中的「恢复」撤销这次删除。批量上传会显示逐个文件的结果，失败原因和实际保存路径可展开查看。

目录页、文档页和编辑页都显示完整的逐级路径，可以点击目录返回。页面不直接展示 Coral URI，只提供复制按钮；复制结果是编码后的标准 URI，方便传给 Agent 或其他程序。文件夹和文档都可以复制 `coral://vault/<id>/<相对路径>` URI。

网页和 MCP 都能重命名文件或文件夹，重命名后的文件仍在原父目录中，文档需保留 `.md` 或 `.markdown` 扩展名。重命名会改变路径和 URI，YAML 中的标题保持原样。目录页和阅读页的「更多」菜单提供复制链接、重命名、移动和删除；移动可以选择当前知识库内已有文件夹，也可以回到根目录。

网页移动或重命名时，会维护同一知识库内可解析的 Markdown 普通链接、引用式链接、Wiki 链接、本地图片路径，以及链接目标中的 Coral URI，包括其他笔记对被整理文件的引用。操作会预检查版本和路径、备份将改写的文档，并拒绝同名覆盖或并发修改；代码、HTML 和 YAML 原文不改写。整理后，页面可展开查看已更新的笔记和未处理引用。

MCP 的 `move_document`、`rename_document` 和 `rename_directory` 增加可选参数 `update_links`，默认 `false` 保留原始字节；需要同时维护引用时显式传 `true`。例如移动 `work/2026-11-6.md` 时，把 `directory` 设为 `work/2026-11`、`update_links` 设为 `true`。启用引用维护后，调用返回新 URI、版本、`updated_documents`、`unresolved_links` 和 `operation_id`。如果返回带 `recovery` 的错误，先查看受影响的 URI 和冲突，使用保留的备份处理，避免重复执行。

## 中英文版本

一篇笔记可以保存中文和英文两个 Markdown 文件，目录和搜索只显示一篇笔记，并默认打开中文。搜索只查中文版本；英文译文用于进入阅读页后主动点击「English」切换，点击「中文」切回。普通笔记在「更多」菜单中点击「添加语言版本」，确认原文语言后填写译文并保存；已有语言关联时，菜单会明确显示可添加的中文版或英文版。当前语言的标题、正文和文章目录一起切换，编辑和下载针对当前语言。只有英文的已有单语言笔记仍按原样打开和搜索，补充中文版后再以中文作为默认入口和搜索内容。

Agent 可以先完整读取源文，再调用 `create_language_version`，传入源文的 `uri`、最新 `version`、目标 `language`（`zh` 或 `en`）和译文 `content`。普通源文件默认按中文处理；原文是英文时加上 `source_language: "en"`。可用 `title` 指定译文标题。已有译文用 `read_document` 返回的语言 URI 和版本调用 `update_document`，不重复创建。整理整篇笔记时，建议同时传入读取结果中的 `note_version`，防止漏掉另一种语言的并发修改。完整流程见 `get_writing_guide({topic:"languages"})`。

Coral 负责保存、关联和切换，不运行翻译模型，也不自动同步译文。两个文件通过稳定的 YAML 分组属性关联，普通 `.en.md` 文件不会被自动隐藏。移动、重命名或删除已关联的笔记时，两种语言一起处理；回收后也一起恢复。原有单语言笔记无需迁移，只有添加另一种语言时才建立关联。

## 文档格式

支持 YAML 属性、`[[文件]]`、`[[目录/文件|别名]]`、标题链接、标准 Markdown 相对链接和本地图片。跨目录引用同名文件时，应写明目录。

### 段落首行缩进

英文版本默认首行缩进两个字宽，包括没有缩进属性的已有英文版本。其他文档需要首行缩进时，在文件开头的 YAML 属性中设置 `paragraph_indent: 2em`：

```markdown
---
paragraph_indent: 2em
---

# 阅读笔记

普通叙述段落的首行缩进两个字宽，标题后的第一段也适用。
```

设置只影响这篇文档的顶层叙述段落；图片、图表及其图注、独立公式、列表、引用、代码和表格不叠加缩进。原始 Markdown 不需要补空格、全角空格或 Tab。编辑预览使用正在编辑的 YAML，保存后阅读页使用已保存的设置；未设置该属性的文档保持原有排版。

改成 `paragraph_indent: none` 可关闭。更新时省略整个 YAML 属性块会保留原有属性，因此不能靠删除整个属性块来关闭。Agent 通过现有 `create_document.content` 或 `update_document.content` 写入属性即可，完整规则见 `get_writing_guide({topic:"writing"})`。

### 公式

文档页和编辑预览使用本地 KaTeX 渲染公式：

- 行内公式用 `$x_i$`。
- 独立公式用各占一行的 `$$` 包围 LaTeX。
- 也支持 `\(...\)`、`\[...\]` 和 `math` 代码块。

分数、根号、求和、矩阵和多行对齐都可以使用。反引号和 `text` / `latex` 代码块只展示源码，写公式时不要用它们包围。样式和字体由本地服务提供，无需模型或 CDN。

Agent 可以调用 `get_writing_guide({topic:"math"})` 获取公式规则和完整示例。

### 图表

推荐用 HTML 绘制图表，适合需要调整布局、样式或增加交互的内容。把 HTML 片段或完整 HTML 文档放进 `html` 代码块，网页就会渲染它，例如：

````markdown
```html
<style>button { padding: 12px 20px; border-radius: 8px; }</style>
<button onclick="this.textContent = '已切换状态'">点击交互</button>
```
````

HTML、CSS、JavaScript、SVG 和 Canvas 在独立沙箱中运行。文档页和编辑预览都支持交互，图块高度会随内容调整，下方可以展开查看源码。完整示例见 [HTML 交互架构图](sys/examples/interactive-html.md)，把示例 Markdown 上传到知识库即可体验。

HTML 图块需要自包含：不加载外部脚本、样式、字体或网络数据。图片可以用 data URI，图标可以用内联 SVG。脚本不能访问 Coral 页面、登录状态或本地存储，也不能调用 Coral API、提交表单或打开嵌套页面。

内容过高时会在图块内滚动。使用 `100vh` 或固定高度的图表，需要自行设置合适的容器高度。HTML 图块不需要模型或新增依赖，Obsidian 也不会执行其中的交互脚本。

如果只想展示 HTML 源码，把代码块标记写成 `html source`。直接写在普通 Markdown 中的 HTML 仍按文本显示。

Mermaid 也受支持：使用 `mermaid` 代码块即可在文档页和编辑预览中显示。渲染器在本地打包、按需加载；遇到语法错误时，页面会提示并保留源码。

### 文件限制

Markdown 文件上限为 16 MiB，文本读取要求 UTF-8，下载时保留原始字节。隐藏文件、隐藏目录和符号链接不对外暴露。Obsidian 插件、Canvas、Dataview 和笔记嵌入不会在网页中执行。

## 保存、备份和删除

安装了 Git 时，网页和 MCP 的写操作会在每个知识库自己的 `.git/` 中保存提交历史，只提交本次涉及的路径。没有 Git 时不生成提交历史，保存、版本检查、本地备份和回收站不受影响。编辑时会校验文档版本，保存前的原文件会备份到 `.coral-backups/`。备份不参与查询，也不会自动清理。外部程序仍可能再次修改文件，备份用于保留可恢复的内容。

通过 Coral 删除文件或文件夹时，内容会移入所属知识库的 `.trash/`；删除整个托管知识库时，会移入 `.coral/vault-trash/`。网页回收站支持恢复、彻底删除和清空。恢复时如果遇到同名内容，会拒绝覆盖。

外部仓库只回收注册记录，不移动或删除原目录。彻底删除外部仓库注册后，配置中的 ID 仍会保留；重新使用该 ID 前，需要更新配置。

文件回收站只管理带有效 `.coral-trash.json` 的 Coral 记录。无法识别的内容会跳过并保留。

`.coral/` 保存知识库回收状态，不应随意删除。项目根目录的 `.gitignore` 默认排除知识仓库、运行状态和本机配置，各知识库独立管理版本历史。

## 连接 MCP

MCP 支持 Streamable HTTP 和 stdio，两种方式都能读写知识库。

### HTTP

先启动 Coral，再在客户端中配置：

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

stdio 不需要先启动 Web。构建项目后，使用绝对路径启动，下面的路径按实际安装位置填写：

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

Windows 将 `command` 改为实际的 `coral.exe` 绝对路径，JSON 中的反斜杠写成 `\\`。原有 HTTP MCP 地址保持不变；旧的 `node .../stdio.js` 配置需要改用可执行文件和 `--stdio`。

### Agent 如何获取使用说明

连接时，Coral 会通过 `instructions` 说明工作流程和关键限制。`create_document`、`update_document` 及其 `content` 参数的描述中也会提示写作规则。

Agent 可以调用 `get_writing_guide({})` 获取完整指南，或用 `topic` 选择需要的部分：

| `topic` | 内容 |
|---|---|
| `workflow` | 读写流程、分页和版本冲突 |
| `writing` | 书写规则、段落首行缩进和图表选择 |
| `ci` | 写入前“说人话”审查、编辑边界与检查流程 |
| `links` | 链接和附件 |
| `math` | 公式语法和 JSON 转义 |
| `mermaid` | Mermaid 语法和限制 |
| `html` | HTML 交互和沙箱限制 |
| `examples` | 可复制的示例 |

完整指南也通过 MCP 资源 `coral://guide/authoring` 提供，维护源文件是 [Agent 写作与调用指南](sys/docs/agent-writing-guide.md)。客户端即使不展示 MCP resources，也能调用 `get_writing_guide`，无需访问服务器文件系统。

指南建议 Agent 写作前先查阅规则，推荐用 HTML 创建和修改图表；编辑涉及已有图表时，也尽量转成 HTML，保留原有含义与关系，并注意美观、清晰和适当的交互。Mermaid 仍可使用。指南要求尊重用户指示，不会授权额外的写操作。

创建或更新正文前，Agent 应按 `get_writing_guide({topic:"ci"})` 读取 `coral://vault/agent/skills/shuorenhua/SKILL.md`，完成初稿后独立审查，修正并复核后再写入，保存后读回核对。检查保留事实、术语、数字、条件、承诺和受保护的代码及引文，不采用禁词表或“AI 含量”评分，检查报告不混入正文。这是 Agent 执行的工作流；服务端不做语义判定，也不以文风硬性拦截写入。该 skill 由此知识库维护，缺失或不可读时 Agent 应报告检查未完成，并遵从用户明确要求。

更新 HTTP 服务后，需要手动重启；使用 stdio 时，需要重启客户端的 MCP 子进程。之后在 Agent 客户端重新连接或刷新工具列表，才能收到新的连接说明和工具定义。客户端是否展示、是否遵循这些说明，取决于客户端实现；Coral 不会强制执行文风或图表偏好。

### 可用工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `get_writing_guide` | 可选 `topic`，默认 `all` | 写作规范、写入前 CI、中英文版本、调用流程、公式、链接规则、Mermaid/HTML 限制与完整示例 |
| `list_vaults` | 无 | 仓库名称、简介、URI、状态、文档数量 |
| `list_documents` | `vault_id`，可选 `directory/cursor/limit` | 每篇笔记一个入口，含语言版本、相对路径、标题、版本和分页信息 |
| `search_documents` | `query`，可选 `vault_id/cursor/limit` | 中文版本的相关片段、行号、URI 和版本；普通单语言笔记沿用现有内容 |
| `read_document` | `uri`，可选 `offset/max_chars/heading/version` | 当前语言的 Markdown 分片、可用语言 URI、笔记版本、目录和分页信息 |
| `download_document` | `uri` | 原始文件字节，以 Base64 blob 返回 |
| `browse_directory` | `vault_id`，可选 `directory/cursor/limit` | 当前目录的文件夹和文档元信息，含目录版本、URI 和分页信息 |
| `create_vault` | `name`，可选 `display_name/description` | 新知识库 ID、显示名称、简介和 URI |
| `delete_vault` | `vault_id/version` | 将知识库移入回收站；外部库仅回收注册 |
| `create_directory` | `vault_id/name`，可选 `directory` | 新文件夹的相对路径和 URI |
| `delete_directory` | `uri/version` | 将文件夹及其文档、附件移入回收站 |
| `rename_directory` | `uri/name/version`，可选 `update_links` | 新路径、URI 和版本；启用引用维护时另含更新清单、未解决链接和操作编号 |
| `create_document` | `vault_id/title`，可选 `content/directory/filename` | 新文档 URI、版本和元信息；`filename` 是不含 `.md` 的文件名 |
| `create_language_version` | `uri/language/content/version`，可选 `source_language/title` | 新语言文件 URI、版本和笔记关联；目标语言存在时拒绝覆盖 |
| `update_document` | `uri/content/version` | 更新后的文档 URI、版本和元信息 |
| `delete_document` | `uri/version`，可选 `note_version` | 将笔记及已关联的语言文件一起移入回收站 |
| `rename_document` | `uri/name/version`，可选 `update_links/note_version` | 重命名笔记及已关联的语言文件，`name` 是主文件的新名称，包含 Markdown 扩展名；可同时维护库内引用 |
| `move_document` | `uri/directory/version`，可选 `update_links/note_version` | 将笔记及已关联的语言文件移动到同库已有文件夹，`directory` 留空表示根目录；保留文件名，可同时维护引用 |
| `list_trash` | 可选 `vault_id` | 文件、文件夹和知识库的回收记录及版本 |
| `restore_trash` | `vault_id/entry_id/version` | 恢复回收的文件或文件夹，拒绝同名覆盖 |
| `restore_vault` | `vault_id/version` | 恢复回收的知识库或外部注册 |

### 读写时要注意什么

`create_document.content` 和 `update_document.content` 都是完整 Markdown，可以包含 YAML 属性。创建时以 `title` 为标题，自动维护创建和更新日期；同名文件会使用数字后缀。修改时保留文件位置，如果省略 YAML 属性块，则保留现有属性。

修改大文档前，必须读完所有分片，避免用局部正文覆盖全文。继续读取时使用 `next_offset`，并传回 `version`，避免混合不同版本的内容。

修改和删除都需要最新的 `version`，获取位置如下：

| 操作对象 | 从哪里获取版本 |
|---|---|
| 文档 | `read_document` 或 `list_documents` |
| 目录 | `browse_directory` |
| 知识库 | `list_vaults` |
| 回收记录 | `list_trash` |

版本冲突时，操作会被拒绝，需要重新读取后再修改。MCP 删除操作都会进入回收站；彻底删除和清空回收站仍需通过网页执行。

文档标识使用 `coral://vault/<id>/<文件相对路径>`，例如 `coral://vault/kernel/docs/design.md`，不会暴露服务器本机路径。HTTP 下载端点为 `/download?uri=<编码后的URI>`。

## 配置

安装版会准备独立的配置和数据位置，见[安装说明](sys/docs/design/installation.md)。从源码运行时默认无需配置；需要修改时，把 `sys/config.example.yaml` 复制为 `sys/config.yaml`：

```yaml
server:
  host: "127.0.0.1"
  port: 8300
data_dir: ".."
search:
  results_per_page: 20
vaults: {}
```

源码版的 `data_dir` 默认指向项目根目录；便携版默认使用程序所在目录。知识库放在数据根目录的 `obsdian/` 下，运行状态放在 `.coral/` 下。配置中的相对路径以配置文件所在目录为基准，因此 Web 和从其他目录启动的 MCP 会使用相同的数据位置。

已有的外部仓库可以通过 `vaults` 注册，配置项为 `name`、`description` 和 `path`。

环境变量优先于配置文件：

| 环境变量 | 用途 |
|---|---|
| `CORAL_CONFIG` | 指定配置文件 |
| `CORAL_DATA_DIR` | 指定数据根目录 |
| `CORAL_HOST` | 指定监听地址 |
| `CORAL_PORT` | 指定端口 |

## 开发和测试

手动运行或开发时，npm 命令都在 `sys/` 内执行：

```bash
cd sys
npm ci
npm run build
npm start
```

`npm run build` 检查浏览器代码、打包本地资源，再编译 `dist/coral.exe`（Windows）或 `dist/coral`（Linux/macOS）。`npm run dev` 会重新构建并启动；目前不提供自动重载。可以通过 `CORAL_GO` 指定 Go 编译器路径。

HTTP、MCP、Markdown 解析、搜索、文件保护、语言版本和回收站都使用原生 Go 实现，没有 Node.js 服务端、JavaScript 解释器或模型进程。浏览器脚本负责编辑器、公式排版、剪贴板和交互图。搜索使用本地关键词匹配；磁盘文件仍是内容真源。

构建后也可以直接运行程序：

```powershell
.\dist\coral.exe
.\dist\coral.exe --stdio
.\dist\coral.exe --config .\config.yaml
```

`--config` 要求指定文件存在。`--data-dir` 可以指定数据目录，`--listen 127.0.0.1:8300` 可以指定 HTTP 地址。源码仓库内默认读取 `sys/config.yaml`；单独分发的程序默认读取旁边的 `config.yaml`，没有配置时使用程序所在目录保存数据。原有 YAML 配置、Markdown 文件、语言关联和回收记录继续使用，不需要转换知识库。

检查类型、运行测试和构建：

```bash
cd sys
npm run typecheck
npm test
npm run build
```

`npm test` 会先构建当前代码，再运行 Go 测试、浏览器状态测试、Web/MCP 对照测试，以及 `tests/reference/` 中冻结的迁移前回归用例。对照实现仅用于测试，不进入可执行文件。原有浏览器流程直接测试 Go 程序，使用临时知识库，不访问正在运行的用户服务。先运行 `npx playwright install chromium`，再运行 `npm run test:browser`；也可通过 `CORAL_BROWSER_EXECUTABLE` 指定本机 Chrome。

### 测量界面切换

```bash
npm run benchmark:motion -- --output ../output/coral-3.1.0/motion.json
npm run benchmark:motion -- --cpu-rate 4 --output ../output/coral-3.1.0/motion-stress.json
```

脚本启动临时知识库，使用 160 个章节、40 个公式和 60 篇相邻笔记测量侧栏、菜单、编辑模式和专注模式切换，覆盖宽窄布局、浅深主题与减少动态效果。输出逐帧时间、长任务及 Chromium 布局次数；可用 `--binary` 指定基线程序。默认不节流，4 倍节流结果用于压力检查，两种结果分别比较。浏览器仍可通过 `CORAL_BROWSER_EXECUTABLE` 指定；不会连接已有服务或真实知识库。

### 构建发行包

在 `sys/` 中执行：

```bash
npm run release:build -- --dry-run
npm run release:build -- --commit HEAD
```

脚本检查版本一致性，重新检查类型、打包网页资源，并以 `CGO_ENABLED=0` 构建上述五个平台的便携程序，同时准备 Windows 和 Debian 安装包。产物写入 `output/coral-3.2.0/release/`，包含安装包、`manifest.json` 和 `SHA256SUMS`。Windows 安装包的编译工具仅在发布机器上需要，不是用户安装时的依赖。

`--commit` 必须指向当前 `HEAD`；便携归档时间使用该提交的时间，相同源码、工具链、依赖和构建环境下可重复生成相同便携归档。工作区有未提交的代码时仍可试构建，但元信息会标为 `dirty`；正式发布应从最终干净提交重新构建。脚本只构建本地产物，不创建标签或上传文件。3.2.0 的变更与升级说明见[发行说明](sys/docs/releases/3.2.0.md)。

## License

[MIT](LICENSE)
