# Video Summary

轻量级本地全栈 AI 视频总结与导出工具，面向 **哔哩哔哩（B站）** 与 **抖音（Douyin）** 视频，提供字幕优先提取、云端语音转写、智能风格匹配、流式笔记生成、原片时间戳跳转、关键帧自动截图、视频内容 AI 追问与多格式 Markdown 导出。

---

## 核心特性

- **双平台解析**：
  - **Bilibili**：支持 `BV` / `av` / `b23.tv` 短链及分 P 视频（时间戳跳转自动保留 `?p=N&t=xxx`），优先抓取官方/AI 字幕。
  - **抖音**：支持直接粘贴视频链接与完整分享口令（自动处理 `v.douyin.com` 302 重定向），清晰区分无效链接、不支持的图文笔记与 Cookie 风控提示。
- **云端为主、动态拉取可用模型**：
  - 支持 **DeepSeek** 与 **豆包火山方舟（Volcengine Ark，支持 Model ID 与 `ep-xxx` 接入点）**，输入 API Key 后自动在线拉取并智能推荐可用对话模型，告别过时预设；支持流式逐字输出、长视频超长截断自动续写，自动过滤深度思考模型的 `reasoning_content` 与跨分片 `<think>...</think>` 标签。
  - 无字幕视频走云端 ASR（支持 **硅基流动 SiliconFlow**、**自定义 OpenAI 兼容 ASR** 及实验性免 Key **必剪 Bcut**），同样支持输入 Key 动态拉取可用转写模型；纯文本型 ASR 自动按 45 秒结合静音检测或 1 秒重叠切片限流并发转写。
- **智能风格匹配与可视化耗时**：
  - 默认提供 **智能自动匹配**，结合平台、标题、时长与字幕内容自动选用合适风格（精简摘要 / 结构化详记 / 时间轴大纲 / 学习复盘 / 口语干货），也可手动切换或自定义 Prompt。
  - 实时展示生成进度、已耗时与完成后各阶段耗时明细。
- **按需关键帧截图与自动清理**：
  - 时间跳转与关键帧截图均支持按次开关（默认关闭以获得最快文本总结速度）；支持选择画质（`480p 省流` / `720p 清晰` / `1080p 高清`）。
  - 使用 `imageio-ffmpeg` 自动内置 FFmpeg（免手工配环境变量、不依赖 `ffprobe`），快速抽帧压缩并在结束后自动删除原下载视频，设置页支持一键清理缓存。
- **AI 追问与 Markdown 导出**：
  - 基于完整转写原文与笔记的 SSE 流式追问对话。
  - 支持导出标准 `.md`、图片 Base64 内嵌单文件 `.md`，以及 `.zip` 资源包（含 `./images/` 目录，兼容 Obsidian / Typora）。
- **安全与界面体验**：
  - Notion / Linear 风格极简界面，默认浅色并支持浅/深色切换持久化。
  - 后端默认仅绑定 `127.0.0.1:8483`，SQLite 开启 WAL 模式，日志与报错自动脱敏 API Key 与 Cookie。

---

## 快速开始（Windows）

在项目根目录运行 PowerShell：

```powershell
.\start.ps1
```

启动后在浏览器访问 `http://localhost:5173`（或 `http://127.0.0.1:5173`）。

### 手动分别启动

**后端：**
```powershell
$env:PYTHONUTF8 = "1"
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8483
```

**前端：**
```powershell
cd frontend
npm install
npm run dev
```

---

## 首次使用配置建议

点击页面右上角 **「设置」**：

1. **大语言模型（必填）**：
   - 选择 **DeepSeek** 或 **豆包火山方舟**，粘贴 API Key 后会自动拉取在线可用模型并推荐默认型号（火山方舟亦支持手动填入控制台接入点 ID `ep-...`），点击「测试连通性」确认可用后保存。
2. **语音转写 ASR（抖音及无字幕 B站视频需要）**：
   - 推荐使用 **硅基流动（SiliconFlow）**，输入 API Key 后自动拉取可用语音转写模型（国内直连、无需海外银行卡）；临时测试也可在下拉框中切换实验性免 Key 的 **必剪（Bcut）**。
3. **平台 Cookie（可选，推荐配置）**：
   - **B站 Cookie**：浏览器登录 `bilibili.com` → 按 `F12` 打开 Network → 复制任意请求头中的 `Cookie` 粘贴保存即可解锁 B站 AI 字幕。
   - **抖音 Cookie**：若解析抖音触发登录/风控提示，同样在浏览器登录 `douyin.com` 复制 `Cookie` 填入设置即可。
