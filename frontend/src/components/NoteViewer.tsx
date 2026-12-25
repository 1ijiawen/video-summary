import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertCircle,
  ChevronDown,
  Code2,
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  MessageSquare,
  ScrollText,
  Settings,
  Sparkles,
  Timer,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import type { AppSettings, TaskDetail } from '../types'
import { remarkCjkStrong } from '../utils/remarkCjkStrong'
import { TranscriptView } from './TranscriptView'

interface NoteViewerProps {
  task: TaskDetail | null
  settings: AppSettings | null
  chatOpen: boolean
  onToggleChat: () => void
  onOpenSettings: (tab?: 'llm' | 'asr' | 'cookies' | 'cache') => void
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '未知'
  const total = Math.floor(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0s'
  if (sec < 1) return `${sec.toFixed(2)}s`
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${m}m ${rem}s`
}

const STREAM_SHOT_RE =
  /^[ \t]*(?:[-*]\s+)?(?:\*{1,2}|`)?\s*Screenshot\s*[-–—:]?\s*[\[【]\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\]】]\s*(?:\*{1,2}|`)?[ \t]*$/gim

function formatStreamingMarkdown(raw: string): string {
  if (!raw) return ''
  return raw.replace(
    STREAM_SHOT_RE,
    '\n> 关键帧 `[$1]`（笔记生成完毕后自动截取配图）\n'
  )
}

const STYLE_LABELS: Record<string, string> = {
  auto: '智能自动匹配',
  concise: '核心精简摘要',
  detailed: '结构化详细笔记',
  outline: '分章节时间轴大纲',
  study: '学习 / 教程复盘笔记',
  social: '口语化 / 干货提炼',
  custom: '自定义 Prompt',
}

function transcriptSourceLabel(src: string): string {
  if (!src) return ''
  if (src === 'subtitle') return '平台官方/AI字幕'
  if (src === 'asr_siliconflow') return '硅基流动 ASR'
  if (src === 'asr_groq') return 'Groq Whisper'
  if (src === 'asr_openai') return 'OpenAI Whisper'
  if (src === 'asr_bcut') return '必剪实验性 ASR'
  return src.replace(/^asr_/, '云端 ASR · ')
}

function errorTitleByCode(code: string): string {
  switch (code) {
    case 'INVALID_URL':
      return '链接无效或暂不支持'
    case 'UNSUPPORTED_IMAGE_NOTE':
      return '暂不支持抖音图文笔记'
    case 'COOKIE_REQUIRED':
      return '需要配置或更新平台 Cookie'
    case 'DOWNLOAD_ERROR':
      return '视频解析或下载失败'
    default:
      return '总结任务处理失败'
  }
}

export function NoteViewer({
  task,
  settings,
  chatOpen,
  onToggleChat,
  onOpenSettings,
}: NoteViewerProps) {
  const [activeTab, setActiveTab] = useState<'preview' | 'source' | 'transcript'>('preview')
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [timingOpen, setTimingOpen] = useState(false)
  const [liveElapsedSec, setLiveElapsedSec] = useState<number | null>(null)
  const exportMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setActiveTab('preview')
    setExportMenuOpen(false)
    setTimingOpen(false)
  }, [task?.id])

  const taskIsRunning = Boolean(task && !['completed', 'failed'].includes(task.status))
  const taskStartedAt = task?.timing?.started_at || task?.created_at

  useEffect(() => {
    if (!taskIsRunning || !taskStartedAt) {
      setLiveElapsedSec(null)
      return
    }
    const startMs = Date.parse(taskStartedAt)
    if (Number.isNaN(startMs)) {
      setLiveElapsedSec(null)
      return
    }
    const tick = () => {
      setLiveElapsedSec(Math.max(0, (Date.now() - startMs) / 1000))
    }
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [taskIsRunning, taskStartedAt])

  useEffect(() => {
    if (!exportMenuOpen && !lightboxSrc) return

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (exportMenuOpen && exportMenuRef.current && !exportMenuRef.current.contains(target)) {
        setExportMenuOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExportMenuOpen(false)
        setLightboxSrc(null)
      }
    }

    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [exportMenuOpen, lightboxSrc])

  // Empty state
  if (!task) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center px-6 py-16 text-center">
        <div className="max-w-md space-y-5">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            <Sparkles className="h-5 w-5" />
          </div>
          <div className="space-y-2">
            <h1 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
              把长视频变成清晰可检索的笔记
            </h1>
            <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              在左侧粘贴 B站（含分 P）或抖音视频链接（支持直接粘贴分享口令），自动完成字幕提取或云端语音转写、关键帧截图、结构化总结与 Markdown 导出。
            </p>
          </div>

          {!settings?.has_llm_api_key && (
            <div className="rounded-lg border border-amber-200/80 bg-amber-50/70 p-3.5 text-left dark:border-amber-900/50 dark:bg-amber-950/25">
              <div className="flex items-start gap-2.5">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-1.5 text-xs">
                  <p className="font-medium text-amber-900 dark:text-amber-200">
                    首次使用请先配置模型 API Key
                  </p>
                  <p className="text-amber-700/90 dark:text-amber-300/80">
                    已预置 DeepSeek 与豆包火山方舟接口，配置后即可生成总结并进行 AI 追问。
                  </p>
                  <button
                    type="button"
                    onClick={() => onOpenSettings('llm')}
                    className="mt-1 inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    <Settings className="h-3 w-3" />
                    <span>打开设置</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 pt-2 text-left text-[11px] text-zinc-500 dark:text-zinc-400">
            <div className="rounded-lg border border-zinc-200/70 p-2.5 dark:border-zinc-800">
              <p className="font-medium text-zinc-800 dark:text-zinc-200">1. 粘贴链接</p>
              <p className="mt-1">支持 B站 / 抖音短链与分享口令</p>
            </div>
            <div className="rounded-lg border border-zinc-200/70 p-2.5 dark:border-zinc-800">
              <p className="font-medium text-zinc-800 dark:text-zinc-200">2. 智能总结</p>
              <p className="mt-1">时间轴跳转 + 关键帧截图 + 追问</p>
            </div>
            <div className="rounded-lg border border-zinc-200/70 p-2.5 dark:border-zinc-800">
              <p className="font-medium text-zinc-800 dark:text-zinc-200">3. 一键导出</p>
              <p className="mt-1">标准 MD / 单文件内嵌图 / ZIP 包</p>
            </div>
          </div>
        </div>
      </main>
    )
  }

  const isRunning = !['completed', 'failed'].includes(task.status)

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-white lg:h-[calc(100vh-3.25rem)] dark:bg-[#141416]">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 px-5 py-2.5 dark:border-zinc-800/80">
        {/* View Tabs */}
        <div className="flex items-center gap-1 rounded-lg bg-zinc-100/80 p-0.5 text-xs dark:bg-zinc-900">
          <button
            type="button"
            onClick={() => setActiveTab('preview')}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
              activeTab === 'preview'
                ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>笔记预览</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('source')}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
              activeTab === 'source'
                ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>Markdown</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('transcript')}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
              activeTab === 'transcript'
                ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            <ScrollText className="h-3.5 w-3.5" />
            <span>原文 ({task.transcript?.length || 0})</span>
          </button>
        </div>

        {/* Right Actions */}
        {task.status === 'completed' && (
          <div className="flex items-center gap-1.5">
            {/* Export Dropdown */}
            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((v) => !v)}
                className="flex items-center gap-1 rounded-md border border-zinc-200/80 px-2.5 py-1.5 text-xs text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出</span>
                <ChevronDown className="h-3 w-3 opacity-60" />
              </button>

              {exportMenuOpen && (
                <div
                  className="absolute right-0 z-20 mt-1.5 w-56 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg dark:border-zinc-700 dark:bg-[#1C1C20]"
                  onClick={() => setExportMenuOpen(false)}
                >
                  <a
                    href={api.getExportUrl(task.id, 'md')}
                    className="flex items-center gap-2 rounded-md px-2.5 py-2 text-xs text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <FileText className="h-3.5 w-3.5 text-zinc-400" />
                    <div>
                      <p className="font-medium">标准 Markdown (.md)</p>
                      <p className="text-[11px] text-zinc-400">轻量纯文本格式</p>
                    </div>
                  </a>
                  <a
                    href={api.getExportUrl(task.id, 'md_embed')}
                    className="flex items-center gap-2 rounded-md px-2.5 py-2 text-xs text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-zinc-400" />
                    <div>
                      <p className="font-medium">单文件内嵌图 (.md)</p>
                      <p className="text-[11px] text-zinc-400">截图以 Base64 内嵌，发人即看</p>
                    </div>
                  </a>
                  <a
                    href={api.getExportUrl(task.id, 'zip')}
                    className="flex items-center gap-2 rounded-md px-2.5 py-2 text-xs text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <FileArchive className="h-3.5 w-3.5 text-zinc-400" />
                    <div>
                      <p className="font-medium">笔记与图片包 (.zip)</p>
                      <p className="text-[11px] text-zinc-400">适配 Obsidian / Typora</p>
                    </div>
                  </a>
                </div>
              )}
            </div>

            {/* AI Q&A Toggle */}
            <button
              type="button"
              onClick={onToggleChat}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                chatOpen
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border border-zinc-200/80 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>AI 追问</span>
            </button>
          </div>
        )}
      </div>

      {/* Scrollable Workspace Content */}
      <div className="flex-1 overflow-y-auto px-6 py-6 sm:px-10">
        <div className="mx-auto max-w-4xl">
          {/* Video Metadata Header */}
          <div className="mb-6 space-y-2 border-b border-zinc-200/70 pb-5 dark:border-zinc-800/80">
            <h1 className="text-xl font-semibold leading-snug tracking-tight text-zinc-900 dark:text-zinc-100">
              {task.title || '正在解析视频信息...'}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              {task.platform && (
                <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {task.platform === 'bilibili' ? '哔哩哔哩' : '抖音'}
                  {task.platform === 'bilibili' && task.page_num > 1 ? ` · P${task.page_num}` : ''}
                </span>
              )}
              {task.author && <span>UP/作者：{task.author}</span>}
              {task.duration > 0 && <span>时长：{formatDuration(task.duration)}</span>}
              {task.transcript_source && (
                <span>来源：{transcriptSourceLabel(task.transcript_source)}</span>
              )}
              {task.style && task.style !== 'auto' && (
                <span>风格：{STYLE_LABELS[task.style] || task.style}</span>
              )}
              {task.llm_model && <span>模型：{task.llm_model}</span>}
              {typeof task.timing?.total_sec === 'number' && (
                <button
                  type="button"
                  onClick={() => setTimingOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 transition-colors hover:bg-zinc-200/80 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
                  title="点击查看各阶段耗时明细"
                >
                  <Timer className="h-3 w-3 opacity-75" />
                  <span className="font-mono">耗时 {formatElapsed(task.timing.total_sec)}</span>
                  {Boolean(task.timing.stages?.length) && (
                    <ChevronDown
                      className={`h-3 w-3 opacity-60 transition-transform ${
                        timingOpen ? 'rotate-180' : ''
                      }`}
                    />
                  )}
                </button>
              )}
              {task.url && (
                <a
                  href={task.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-zinc-700 underline decoration-zinc-300 underline-offset-3 hover:text-zinc-900 dark:text-zinc-300 dark:decoration-zinc-600 dark:hover:text-white"
                >
                  <span>打开原视频</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            {/* Collapsible Per-Stage Timing Breakdown */}
            {timingOpen && task.timing?.stages && task.timing.stages.length > 0 && (
              <div className="mt-3 rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  <span>各阶段耗时明细</span>
                  {typeof task.timing.total_sec === 'number' && (
                    <span className="font-mono text-zinc-700 dark:text-zinc-300">
                      总计 {formatElapsed(task.timing.total_sec)}
                    </span>
                  )}
                </div>
                <div className="space-y-1.5">
                  {task.timing.stages.map((stage, idx) => {
                    const total =
                      task.timing?.total_sec && task.timing.total_sec > 0
                        ? task.timing.total_sec
                        : task.timing?.stages?.reduce((acc, s) => acc + s.duration_sec, 0) || 1
                    const pct = Math.min(100, Math.round((stage.duration_sec / total) * 100))
                    return (
                      <div key={`${stage.key}-${idx}`} className="flex items-center gap-3 text-xs">
                        <span className="w-32 shrink-0 truncate text-zinc-600 dark:text-zinc-300">
                          {stage.label}
                        </span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
                          <div
                            className="h-full rounded-full bg-zinc-700 dark:bg-zinc-300"
                            style={{ width: `${Math.max(2, pct)}%` }}
                          />
                        </div>
                        <span className="w-16 shrink-0 text-right font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                          {formatElapsed(stage.duration_sec)}
                        </span>
                        <span className="w-9 shrink-0 text-right font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                          {pct}%
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Running State */}
          {isRunning && (
            <div className="mb-6 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-6 dark:border-zinc-800 dark:bg-zinc-900/40">
              <div className="flex items-center gap-3">
                <Loader2 className="h-5 w-5 animate-spin text-zinc-700 dark:text-zinc-300" />
                <div className="flex-1">
                  <div className="flex items-center justify-between text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    <span>{task.stage_message || '正在处理视频...'}</span>
                    <div className="flex items-center gap-2 font-mono text-xs text-zinc-500">
                      {liveElapsedSec !== null && (
                        <span>已耗时 {formatElapsed(liveElapsedSec)}</span>
                      )}
                      <span>{task.progress}%</span>
                    </div>
                  </div>
                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-zinc-900 transition-all duration-500 dark:bg-zinc-100"
                      style={{ width: `${Math.max(8, task.progress)}%` }}
                    />
                  </div>
                </div>
              </div>
              {task.timing?.stages && task.timing.stages.length > 0 ? (
                <div className="mt-4 flex flex-wrap items-center gap-1.5">
                  {task.timing.stages.map((st, idx) => (
                    <span
                      key={`${st.key}-${idx}`}
                      className="inline-flex items-center gap-1 rounded bg-white px-2 py-0.5 font-mono text-[11px] text-zinc-500 border border-zinc-200/80 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-400"
                    >
                      <span>{st.label}</span>
                      <span className="text-zinc-700 dark:text-zinc-200">
                        {formatElapsed(st.duration_sec)}
                      </span>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-4 text-xs text-zinc-400 dark:text-zinc-500">
                  处理流程：解析链接 → 提取字幕/云端转写 → AI 提炼笔记 → 关键帧截图与自动清理原视频
                </p>
              )}
            </div>
          )}

          {/* Error State */}
          {task.status === 'failed' && (
            <div className="mb-6 rounded-xl border border-red-200/80 bg-red-50/60 p-5 dark:border-red-900/50 dark:bg-red-950/20">
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
                <div className="space-y-2 text-sm">
                  <p className="font-semibold text-red-900 dark:text-red-200">
                    {errorTitleByCode(task.error_code)}
                  </p>
                  <p className="text-xs leading-relaxed text-red-700 dark:text-red-300/90">
                    {task.error_message || '发生未知错误，请稍后重试。'}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {task.error_code === 'COOKIE_REQUIRED' && (
                      <button
                        type="button"
                        onClick={() => onOpenSettings('cookies')}
                        className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
                      >
                        前往配置平台 Cookie
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenSettings('llm')}
                      className="rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:bg-transparent dark:text-red-300"
                    >
                      检查模型 / ASR 设置
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Completed or Live Streaming Views */}
          {(task.status === 'completed' || (isRunning && Boolean(task.markdown?.trim()))) &&
            activeTab === 'preview' && (
              <article className="note-prose prose prose-zinc max-w-none dark:prose-invert">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkCjkStrong]}
                  components={{
                    table: ({ children, ...props }) => (
                      <div className="table-wrap">
                        <table {...props}>{children}</table>
                      </div>
                    ),
                    a: ({ href, children, ...props }) => {
                      const text = String(children || '')
                      const isTs = /^\d{1,2}:\d{2}(:\d{2})?$/.test(text.trim())
                      return (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={
                            isTs
                              ? 'ts-pill mx-0.5 inline-flex shrink-0 items-center whitespace-nowrap rounded bg-zinc-100 px-1.5 py-0.2 font-mono text-[12px] font-medium text-zinc-700 no-underline transition-colors hover:bg-zinc-200 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700'
                              : 'text-zinc-900 underline decoration-zinc-300 underline-offset-3 hover:decoration-zinc-600 dark:text-zinc-100 dark:decoration-zinc-600'
                          }
                          {...props}
                        >
                          {children}
                        </a>
                      )
                    },
                    img: ({ src, alt, ...props }) => (
                      <img
                        src={src}
                        alt={alt || '视频关键帧'}
                        onClick={() => src && setLightboxSrc(src)}
                        className="cursor-zoom-in transition-opacity hover:opacity-95"
                        loading="lazy"
                        {...props}
                      />
                    ),
                  }}
                >
                  {isRunning ? formatStreamingMarkdown(task.markdown) : task.markdown}
                </ReactMarkdown>
                {isRunning && (
                  <div className="mt-4 inline-flex items-center gap-2 text-xs text-zinc-400 dark:text-zinc-500">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-zinc-500 dark:bg-zinc-400" />
                    <span>
                      {task.status === 'screenshotting'
                        ? '正文已生成，正在截取关键帧并排版...'
                        : '正在实时流式输出...'}
                    </span>
                  </div>
                )}
              </article>
            )}

          {(task.status === 'completed' || (isRunning && Boolean(task.markdown?.trim()))) &&
            activeTab === 'source' && (
              <pre className="overflow-x-auto rounded-lg border border-zinc-200/80 bg-zinc-50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-zinc-800 dark:border-zinc-800 dark:bg-[#1A1A1E] dark:text-zinc-200">
                {task.markdown}
              </pre>
            )}

          {activeTab === 'transcript' && (
            <TranscriptView
              segments={task.transcript || []}
              platform={task.platform}
              canonicalUrl={task.url}
              pageNum={task.page_num || 1}
            />
          )}
        </div>
      </div>

      {/* Image Lightbox */}
      {lightboxSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setLightboxSrc(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="关键帧大图"
            className="max-h-[90vh] max-w-[92vw] rounded-lg object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </main>
  )
}
