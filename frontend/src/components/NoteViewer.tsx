import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  AlertCircle,
  ArrowUp,
  ChevronDown,
  Code2,
  Download,
  ExternalLink,
  FileArchive,
  FileText,
  Image as ImageIcon,
  Loader2,
  Menu,
  MessageSquare,
  ScrollText,
  Sparkles,
  Timer,
  Trash2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import type { ChatMessage, TaskDetail } from '../types'
import { remarkCjkStrong } from '../utils/remarkCjkStrong'
import { TranscriptView } from './TranscriptView'

interface NoteViewerProps {
  task: TaskDetail
  onOpenMobileSidebar: () => void
  onOpenSettings: (tab?: 'llm' | 'asr' | 'cookies' | 'cache') => void
}

const STARTER_PROMPTS = [
  '用三句话提炼这个视频最核心的结论',
  '视频中提到了哪些关键步骤或实操方法？',
  '有哪些值得特别注意的避坑点或争议观点？',
]

const STYLE_LABELS: Record<string, string> = {
  auto: '智能自动匹配',
  concise: '核心精简摘要',
  detailed: '结构化详细笔记',
  outline: '分章节时间轴大纲',
  study: '学习 / 教程复盘笔记',
  social: '口语化 / 干货提炼',
  custom: '自定义 Prompt',
}

const STREAM_SHOT_RE =
  /^[ \t]*(?:[-*]\s+)?(?:\*{1,2}|`)?\s*Screenshot\s*[-–—:]?\s*[\[【]\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*[\]】]\s*(?:\*{1,2}|`)?[ \t]*$/gim

const CHAT_MD_COMPONENTS = {
  a: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-[#B8593B] underline decoration-[#D97757]/50 underline-offset-2 hover:decoration-[#D97757] dark:text-[#EE9A7D]"
      {...props}
    >
      {children}
    </a>
  ),
  pre: ({ children, ...props }: React.HTMLAttributes<HTMLPreElement>) => (
    <pre className="max-w-full overflow-x-auto rounded-lg p-3" {...props}>
      {children}
    </pre>
  ),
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

function formatStreamingMarkdown(raw: string): string {
  if (!raw) return ''
  return raw.replace(
    STREAM_SHOT_RE,
    '\n> 关键帧 `[$1]`（笔记生成完毕后自动截取配图）\n'
  )
}

function transcriptSourceLabel(src: string): string {
  if (!src) return ''
  if (src === 'subtitle') return '平台官方/AI字幕'
  if (src === 'asr_siliconflow') return '硅基流动 ASR'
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
  onOpenMobileSidebar,
  onOpenSettings,
}: NoteViewerProps) {
  const [activeTab, setActiveTab] = useState<'preview' | 'source' | 'transcript'>('preview')
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
  const [timingOpen, setTimingOpen] = useState(false)
  const [liveElapsedSec, setLiveElapsedSec] = useState<number | null>(null)

  // Inline Claude-style bottom follow-up Q&A state
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [chatInput, setChatInput] = useState('')
  const [streamingChat, setStreamingChat] = useState(false)
  const [streamingReply, setStreamingReply] = useState('')
  const [chatError, setChatError] = useState('')

  const exportMenuRef = useRef<HTMLDivElement | null>(null)
  const chatAbortRef = useRef<AbortController | null>(null)
  const chatBottomRef = useRef<HTMLDivElement | null>(null)

  // Reset per-task view state when switching tasks
  useEffect(() => {
    setActiveTab('preview')
    setExportMenuOpen(false)
    setTimingOpen(false)
    setChatInput('')
    setChatError('')
    setStreamingReply('')
    setStreamingChat(false)
    chatAbortRef.current?.abort()
  }, [task.id])

  // Load persisted Q&A messages for completed task
  useEffect(() => {
    if (task.status !== 'completed') {
      setMessages([])
      return
    }
    let cancelled = false
    api
      .getChatHistory(task.id)
      .then((list) => {
        if (!cancelled) setMessages(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [task.id, task.status])

  const isRunning = !['completed', 'failed'].includes(task.status)
  const taskStartedAt = task.timing?.started_at || task.created_at

  useEffect(() => {
    if (!isRunning || !taskStartedAt) {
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
  }, [isRunning, taskStartedAt])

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

  const sendChatMessage = async (text: string) => {
    const question = text.trim()
    if (!question || streamingChat || task.status !== 'completed') return

    if (activeTab !== 'preview') {
      setActiveTab('preview')
    }

    setChatError('')
    setChatInput('')
    setMessages((prev) => [...prev, { role: 'user', content: question }])
    setStreamingChat(true)
    setStreamingReply('')

    window.setTimeout(() => {
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
    }, 40)

    const controller = new AbortController()
    chatAbortRef.current = controller

    try {
      await api.streamChat(
        task.id,
        question,
        {
          onDelta: (chunk) => {
            setStreamingReply((prev) => prev + chunk)
          },
          onDone: (savedMsg) => {
            setMessages((prev) => [...prev, savedMsg])
            setStreamingReply('')
            setStreamingChat(false)
          },
          onError: (errMsg) => {
            setChatError(errMsg)
            setStreamingReply('')
            setStreamingChat(false)
          },
        },
        controller.signal
      )
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setChatError(err instanceof Error ? err.message : '追问失败')
      }
      setStreamingChat(false)
    }
  }

  const handleClearChat = async () => {
    await api.clearChatHistory(task.id)
    setMessages([])
    setChatError('')
  }

  return (
    <main className="relative flex h-screen min-w-0 flex-1 flex-col bg-[#FAF9F5] dark:bg-[#212121]">
      {/* Minimal Top Action Bar */}
      <div className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[#EAE7DF] bg-[#FAF9F5]/90 px-4 backdrop-blur-sm sm:px-6 dark:border-[#2E2E2C] dark:bg-[#212121]/90">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6F6D66] hover:bg-[#ECEAE3] lg:hidden dark:text-[#9F9D95] dark:hover:bg-[#2C2C2A]"
            aria-label="打开侧栏"
          >
            <Menu className="h-4 w-4" />
          </button>

          {/* View Tabs */}
          <div className="flex items-center gap-0.5 rounded-lg bg-[#EFECE5] p-0.5 text-xs dark:bg-[#2A2A29]">
            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                activeTab === 'preview'
                  ? 'bg-white text-[#1F1E1C] shadow-2xs dark:bg-[#383836] dark:text-[#ECEBE4]'
                  : 'text-[#6F6D66] hover:text-[#1F1E1C] dark:text-[#9F9D95] dark:hover:text-[#ECEBE4]'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>笔记</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('source')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors ${
                activeTab === 'source'
                  ? 'bg-white text-[#1F1E1C] shadow-2xs dark:bg-[#383836] dark:text-[#ECEBE4]'
                  : 'text-[#6F6D66] hover:text-[#1F1E1C] dark:text-[#9F9D95] dark:hover:text-[#ECEBE4]'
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
                  ? 'bg-white text-[#1F1E1C] shadow-2xs dark:bg-[#383836] dark:text-[#ECEBE4]'
                  : 'text-[#6F6D66] hover:text-[#1F1E1C] dark:text-[#9F9D95] dark:hover:text-[#ECEBE4]'
              }`}
            >
              <ScrollText className="h-3.5 w-3.5" />
              <span>原文 ({task.transcript?.length || 0})</span>
            </button>
          </div>
        </div>

        {/* Right Actions: Export */}
        {task.status === 'completed' && (
          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border border-[#E3E1DA] bg-white px-3 py-1.5 text-xs font-medium text-[#474540] transition-colors hover:bg-[#F4F3EE] hover:text-[#1F1E1C] dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#D5D3CB] dark:hover:bg-[#333331]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>导出</span>
              <ChevronDown className="h-3 w-3 opacity-60" />
            </button>

            {exportMenuOpen && (
              <div
                className="absolute right-0 z-20 mt-1.5 w-56 rounded-xl border border-[#E3E1DA] bg-white p-1 shadow-lg dark:border-[#3B3B39] dark:bg-[#2A2A29]"
                onClick={() => setExportMenuOpen(false)}
              >
                <a
                  href={api.getExportUrl(task.id, 'md')}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[#383632] hover:bg-[#F4F3EE] dark:text-[#ECEBE4] dark:hover:bg-[#353533]"
                >
                  <FileText className="h-3.5 w-3.5 text-[#8A877F]" />
                  <div>
                    <p className="font-medium">标准 Markdown (.md)</p>
                    <p className="text-[11px] text-[#8A877F]">轻量纯文本格式</p>
                  </div>
                </a>
                <a
                  href={api.getExportUrl(task.id, 'md_embed')}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[#383632] hover:bg-[#F4F3EE] dark:text-[#ECEBE4] dark:hover:bg-[#353533]"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-[#8A877F]" />
                  <div>
                    <p className="font-medium">单文件内嵌图 (.md)</p>
                    <p className="text-[11px] text-[#8A877F]">截图以 Base64 内嵌，发人即看</p>
                  </div>
                </a>
                <a
                  href={api.getExportUrl(task.id, 'zip')}
                  className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[#383632] hover:bg-[#F4F3EE] dark:text-[#ECEBE4] dark:hover:bg-[#353533]"
                >
                  <FileArchive className="h-3.5 w-3.5 text-[#8A877F]" />
                  <div>
                    <p className="font-medium">笔记与图片包 (.zip)</p>
                    <p className="text-[11px] text-[#8A877F]">适配 Obsidian / Typora</p>
                  </div>
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Reading & Inline Follow-Up Canvas */}
      <div className="flex-1 overflow-y-auto px-5 py-7 sm:px-10">
        <div
          className={`mx-auto max-w-3xl ${
            task.status === 'completed' ? 'pb-12' : 'pb-10'
          }`}
        >
          {/* Video Metadata Header */}
          <div className="mb-6 space-y-2.5 border-b border-[#E6E4DD] pb-5 dark:border-[#323230]">
            <h1 className="font-display text-2xl font-medium leading-snug tracking-tight text-[#1F1E1C] dark:text-[#ECEBE4]">
              {task.title || '正在解析视频信息...'}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[#727068] dark:text-[#9F9D95]">
              {task.platform && (
                <span className="rounded-md bg-[#EFECE5] px-1.5 py-0.5 font-medium text-[#4A4843] dark:bg-[#2F2F2D] dark:text-[#D5D3CB]">
                  {task.platform === 'bilibili' ? '哔哩哔哩' : '抖音'}
                  {task.platform === 'bilibili' && task.page_num > 1 ? ` · P${task.page_num}` : ''}
                </span>
              )}
              {task.author && <span>作者：{task.author}</span>}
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
                  className="inline-flex items-center gap-1 rounded-md bg-[#EFECE5] px-1.5 py-0.5 text-[#595750] transition-colors hover:bg-[#E4E0D7] hover:text-[#1F1E1C] dark:bg-[#2F2F2D] dark:text-[#D5D3CB] dark:hover:bg-[#3A3A38]"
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
                  className="inline-flex items-center gap-1 text-[#B8593B] underline decoration-[#D97757]/40 underline-offset-3 hover:decoration-[#D97757] dark:text-[#EE9A7D]"
                >
                  <span>打开原视频</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            {/* Collapsible Per-Stage Timing Breakdown */}
            {timingOpen && task.timing?.stages && task.timing.stages.length > 0 && (
              <div className="mt-3 rounded-xl border border-[#E6E4DD] bg-white/80 p-3.5 dark:border-[#343432] dark:bg-[#282827]">
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-[#7D7A72] dark:text-[#9A9890]">
                  <span>各阶段耗时明细</span>
                  {typeof task.timing.total_sec === 'number' && (
                    <span className="font-mono text-[#383632] dark:text-[#ECEBE4]">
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
                        <span className="w-32 shrink-0 truncate text-[#4A4843] dark:text-[#C5C3BB]">
                          {stage.label}
                        </span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#ECEAE3] dark:bg-[#383836]">
                          <div
                            className="h-full rounded-full bg-[#D97757]"
                            style={{ width: `${Math.max(2, pct)}%` }}
                          />
                        </div>
                        <span className="w-16 shrink-0 text-right font-mono text-[11px] text-[#4A4843] dark:text-[#C5C3BB]">
                          {formatElapsed(stage.duration_sec)}
                        </span>
                        <span className="w-9 shrink-0 text-right font-mono text-[11px] text-[#8A877F]">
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
            <div className="mb-6 rounded-2xl border border-[#E6E4DD] bg-white/85 p-5 shadow-2xs dark:border-[#343432] dark:bg-[#2A2A29]">
              <div className="flex items-center gap-3">
                <Loader2 className="h-5 w-5 animate-spin text-[#D97757]" />
                <div className="flex-1">
                  <div className="flex items-center justify-between gap-2 text-sm font-medium text-[#1F1E1C] dark:text-[#ECEBE4]">
                    <span>{task.stage_message || '正在处理视频...'}</span>
                    <div className="flex shrink-0 items-center gap-2 font-mono text-xs text-[#7D7A72] dark:text-[#9F9D95]">
                      {liveElapsedSec !== null && (
                        <span>已耗时 {formatElapsed(liveElapsedSec)}</span>
                      )}
                      <span>{task.progress}%</span>
                    </div>
                  </div>
                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#ECEAE3] dark:bg-[#3A3A38]">
                    <div
                      className="h-full rounded-full bg-[#D97757] transition-all duration-500"
                      style={{ width: `${Math.max(8, task.progress)}%` }}
                    />
                  </div>
                </div>
              </div>
              {task.timing?.stages && task.timing.stages.length > 0 ? (
                <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                  {task.timing.stages.map((st, idx) => (
                    <span
                      key={`${st.key}-${idx}`}
                      className="inline-flex items-center gap-1 rounded-md border border-[#E6E4DD] bg-[#FAF9F5] px-2 py-0.5 font-mono text-[11px] text-[#727068] dark:border-[#3A3A38] dark:bg-[#222221] dark:text-[#A5A39B]"
                    >
                      <span>{st.label}</span>
                      <span className="text-[#1F1E1C] dark:text-[#ECEBE4]">
                        {formatElapsed(st.duration_sec)}
                      </span>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="mt-3.5 text-xs text-[#8A877F] dark:text-[#8E8C84]">
                  处理流程：解析链接 → 提取字幕/云端转写 → AI 流式提炼笔记 → 排版与自动清理缓存
                </p>
              )}
            </div>
          )}

          {/* Error State */}
          {task.status === 'failed' && (
            <div className="mb-6 rounded-2xl border border-red-200/80 bg-red-50/70 p-5 dark:border-red-900/50 dark:bg-red-950/20">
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
                        className="rounded-lg bg-[#D97757] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#C86646]"
                      >
                        前往配置平台 Cookie
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenSettings('llm')}
                      className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:bg-transparent dark:text-red-300"
                    >
                      检查模型 / ASR 设置
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Completed or Live Streaming Note Preview */}
          {(task.status === 'completed' || (isRunning && Boolean(task.markdown?.trim()))) &&
            activeTab === 'preview' && (
              <article className="note-prose prose prose-stone max-w-none dark:prose-invert">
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
                              ? 'ts-pill mx-0.5 inline-flex shrink-0 items-center whitespace-nowrap rounded-md bg-[#EFECE5] px-1.5 py-0.2 font-mono text-[12px] font-medium text-[#595750] no-underline transition-colors hover:bg-[#D97757]/15 hover:text-[#B8593B] dark:bg-[#31312F] dark:text-[#D5D3CB] dark:hover:bg-[#D97757]/20 dark:hover:text-[#F1A388]'
                              : 'text-[#B8593B] underline decoration-[#D97757]/40 underline-offset-3 hover:decoration-[#D97757] dark:text-[#EE9A7D]'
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
                  <div className="mt-4 inline-flex items-center gap-2 text-xs text-[#8A877F]">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-[#D97757]" />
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
              <pre className="overflow-x-auto rounded-xl border border-[#E6E4DD] bg-white/80 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-[#2C2A27] dark:border-[#343432] dark:bg-[#282827] dark:text-[#DBD9D2]">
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

          {/* Inline Claude-style Follow-up Conversation Section */}
          {task.status === 'completed' && activeTab === 'preview' && (
            <section className="mt-10 border-t border-[#E6E4DD] pt-7 dark:border-[#323230]">
              <div className="mb-4 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-[#6F6D66] dark:text-[#9F9D95]">
                  <MessageSquare className="h-3.5 w-3.5 text-[#D97757]" />
                  <span>围绕此视频继续追问</span>
                </div>
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearChat}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#8A877F] transition-colors hover:bg-[#ECEAE3] hover:text-[#474540] dark:hover:bg-[#2F2F2D] dark:hover:text-[#ECEBE4]"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>清空对话</span>
                  </button>
                )}
              </div>

              {messages.length === 0 && !streamingChat ? (
                <div className="flex flex-wrap gap-2">
                  {STARTER_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendChatMessage(q)}
                      className="rounded-xl border border-[#E3E1DA] bg-white/85 px-3 py-1.5 text-left text-xs text-[#4A4843] transition-colors hover:border-[#D97757]/50 hover:bg-white dark:border-[#383836] dark:bg-[#2A2A29] dark:text-[#C9C7BF] dark:hover:border-[#D97757]/50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-5">
                  {messages.map((msg, idx) =>
                    msg.role === 'user' ? (
                      <div key={msg.id ?? idx} className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl bg-[#EFECE5] px-4 py-2.5 text-sm leading-relaxed text-[#1F1E1C] break-words [overflow-wrap:anywhere] dark:bg-[#323230] dark:text-[#ECEBE4]">
                          <p className="whitespace-pre-wrap">{msg.content}</p>
                        </div>
                      </div>
                    ) : (
                      <div key={msg.id ?? idx} className="flex items-start gap-3">
                        <div className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#D97757]/15 text-[#D97757]">
                          <Sparkles className="h-3.5 w-3.5" />
                        </div>
                        <div className="chat-prose prose prose-sm prose-stone min-w-0 flex-1 max-w-none dark:prose-invert">
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm, remarkCjkStrong]}
                            components={CHAT_MD_COMPONENTS}
                          >
                            {msg.content}
                          </ReactMarkdown>
                        </div>
                      </div>
                    )
                  )}

                  {streamingChat && (
                    <div className="flex items-start gap-3">
                      <div className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#D97757]/15 text-[#D97757]">
                        <Sparkles className="h-3.5 w-3.5 animate-pulse" />
                      </div>
                      <div className="chat-prose prose prose-sm prose-stone min-w-0 flex-1 max-w-none dark:prose-invert">
                        {streamingReply ? (
                          <ReactMarkdown
                            remarkPlugins={[remarkGfm, remarkCjkStrong]}
                            components={CHAT_MD_COMPONENTS}
                          >
                            {streamingReply}
                          </ReactMarkdown>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs text-[#8A877F]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D97757]" />
                            <span>正在思考回答...</span>
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {chatError && (
                <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-600 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-400">
                  {chatError}
                </p>
              )}

              <div ref={chatBottomRef} />
            </section>
          )}
        </div>
      </div>

      {/* Claude-style Bottom-Docked Follow-Up Ask Bar */}
      {task.status === 'completed' && (
        <div className="shrink-0 bg-gradient-to-t from-[#FAF9F5] via-[#FAF9F5] to-transparent px-4 pt-2 pb-4 sm:px-8 dark:from-[#212121] dark:via-[#212121]">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              sendChatMessage(chatInput)
            }}
            className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border border-[#E3E1DA] bg-white px-3.5 py-2 shadow-[0_2px_12px_rgba(31,30,28,0.06)] focus-within:border-[#CFCBC1] dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:shadow-[0_4px_20px_rgba(0,0,0,0.3)] dark:focus-within:border-[#4F4F4C]"
          >
            <textarea
              rows={1}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  sendChatMessage(chatInput)
                }
              }}
              placeholder="针对这个视频继续提问...（Enter 发送，Shift+Enter 换行）"
              className="max-h-32 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-sm text-[#1F1E1C] placeholder:text-[#9A978F] focus:outline-none dark:text-[#ECEBE4] dark:placeholder:text-[#7F7D75]"
            />
            <button
              type="submit"
              disabled={streamingChat || !chatInput.trim()}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#D97757] text-white transition-colors hover:bg-[#C86646] disabled:cursor-not-allowed disabled:opacity-40"
              title="发送追问"
            >
              {streamingChat ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ArrowUp className="h-4 w-4" />
              )}
            </button>
          </form>
        </div>
      )}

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
