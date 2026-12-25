import { useEffect, useState } from 'react'
import {
  ArrowUp,
  BookOpen,
  Camera,
  Clock,
  FileText,
  KeyRound,
  ListTree,
  Loader2,
  Menu,
  MessageCircle,
  SlidersHorizontal,
  Sparkles,
  Wand2,
  Zap,
} from 'lucide-react'
import type { AppSettings, StyleOption, VideoQuality } from '../types'

interface HomeComposerProps {
  styles: StyleOption[]
  settings: AppSettings | null
  defaultQuality: VideoQuality
  submitting: boolean
  onOpenMobileSidebar: () => void
  onOpenSettings: (tab?: 'llm' | 'asr' | 'cookies' | 'cache') => void
  onSubmit: (payload: {
    raw_input: string
    style: string
    custom_prompt: string
    video_quality: VideoQuality
    enable_screenshots: boolean
    enable_timestamps: boolean
  }) => Promise<void>
}

function detectPlatformHint(input: string): 'bilibili' | 'douyin' | null {
  const s = input.toLowerCase()
  if (s.includes('bilibili.com') || s.includes('b23.tv') || /\bbv[0-9a-z]{10}\b/i.test(input)) {
    return 'bilibili'
  }
  if (s.includes('douyin.com') || s.includes('iesdouyin.com')) {
    return 'douyin'
  }
  return null
}

function styleIcon(styleId: string) {
  switch (styleId) {
    case 'auto':
      return Wand2
    case 'concise':
      return Zap
    case 'detailed':
      return FileText
    case 'outline':
      return ListTree
    case 'study':
      return BookOpen
    case 'social':
      return MessageCircle
    default:
      return SlidersHorizontal
  }
}

function shortStyleLabel(style: StyleOption): string {
  if (style.id === 'auto') return '智能匹配'
  if (style.id === 'concise') return '核心精简'
  if (style.id === 'detailed') return '结构化详记'
  if (style.id === 'outline') return '时间轴大纲'
  if (style.id === 'study') return '学习复盘'
  if (style.id === 'social') return '口语干货'
  if (style.id === 'custom') return '自定义'
  return style.name
}

function shortProviderLabel(settings: AppSettings | null): string {
  if (!settings?.has_llm_api_key) return '未配置模型'
  const model = (settings.llm_model || '').trim()
  if (model) return model
  return settings.llm_provider === 'volcengine' ? '火山方舟 · 未选模型' : 'DeepSeek · 未选模型'
}

export function HomeComposer({
  styles,
  settings,
  defaultQuality,
  submitting,
  onOpenMobileSidebar,
  onOpenSettings,
  onSubmit,
}: HomeComposerProps) {
  const [rawInput, setRawInput] = useState('')
  const [style, setStyle] = useState('auto')
  const [customPrompt, setCustomPrompt] = useState('')
  const [showCustomPrompt, setShowCustomPrompt] = useState(false)
  const [videoQuality, setVideoQuality] = useState<VideoQuality>(defaultQuality || '480p')
  const [enableScreenshots, setEnableScreenshots] = useState(false)
  const [enableTimestamps, setEnableTimestamps] = useState(false)
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    setVideoQuality(defaultQuality)
  }, [defaultQuality])

  const platformHint = detectPlatformHint(rawInput)
  const activeStyle = styles.find((s) => s.id === style)

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (!rawInput.trim() || submitting) {
      if (!rawInput.trim()) setLocalError('请先粘贴 B站或抖音视频链接')
      return
    }
    setLocalError('')
    try {
      await onSubmit({
        raw_input: rawInput.trim(),
        style,
        custom_prompt: customPrompt.trim(),
        video_quality: videoQuality,
        enable_screenshots: enableScreenshots,
        enable_timestamps: enableTimestamps,
      })
      setRawInput('')
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '提交失败')
    }
  }

  return (
    <main className="relative flex h-screen min-w-0 flex-1 flex-col bg-[#FAF9F5] dark:bg-[#212121]">
      {/* Mobile Top Bar */}
      <div className="flex h-12 items-center justify-between px-4 lg:hidden">
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6F6D66] hover:bg-[#ECEAE3] dark:text-[#9F9D95] dark:hover:bg-[#2C2C2A]"
          aria-label="打开侧栏"
        >
          <Menu className="h-4 w-4" />
        </button>
        <span className="text-sm font-semibold">Video Summary</span>
        <div className="w-8" />
      </div>

      {/* Subtle Top Banner when API Key is missing */}
      {settings && !settings.has_llm_api_key && (
        <div className="flex justify-center px-4 pt-4">
          <button
            type="button"
            onClick={() => onOpenSettings('llm')}
            className="inline-flex items-center gap-2 rounded-full border border-[#E6E4DD] bg-[#F4F3EE] px-3.5 py-1 text-xs text-[#595750] transition-colors hover:border-[#D97757]/50 hover:text-[#1F1E1C] dark:border-[#363634] dark:bg-[#2A2A29] dark:text-[#C5C3BB] dark:hover:text-[#ECEBE4]"
          >
            <KeyRound className="h-3.5 w-3.5 text-[#D97757]" />
            <span>首次使用请先配置模型 API Key</span>
            <span className="font-medium text-[#D97757]">去设置 →</span>
          </button>
        </div>
      )}

      {/* Centered Claude-style Hero & Composer */}
      <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16">
        <div className="w-full max-w-2xl space-y-6">
          {/* Greeting Headline */}
          <div className="flex flex-col items-center gap-2 text-center">
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-7 w-7 text-[#D97757]" />
              <h1 className="font-display text-2xl font-medium tracking-tight text-[#1F1E1C] sm:text-3xl dark:text-[#ECEBE4]">
                把长视频变成清晰笔记
              </h1>
            </div>
          </div>

          {/* Main Composer Card */}
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-[#E3E1DA] bg-white shadow-[0_2px_12px_rgba(31,30,28,0.05)] transition-colors focus-within:border-[#CFCBC1] dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:shadow-[0_4px_20px_rgba(0,0,0,0.28)] dark:focus-within:border-[#4F4F4C]"
          >
            <div className="relative px-4 pt-3.5 pb-2">
              <textarea
                rows={3}
                value={rawInput}
                onChange={(e) => {
                  setRawInput(e.target.value)
                  if (localError) setLocalError('')
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    handleSubmit()
                  }
                }}
                placeholder="粘贴B站或抖音视频链接"
                className="w-full resize-none bg-transparent text-sm leading-relaxed text-[#1F1E1C] placeholder:text-[#9A978F] focus:outline-none dark:text-[#ECEBE4] dark:placeholder:text-[#7F7D75]"
              />
              {platformHint && (
                <span className="absolute top-3.5 right-4 rounded-md bg-[#F2EFE8] px-2 py-0.5 text-[11px] font-medium text-[#6B675E] dark:bg-[#383836] dark:text-[#D5D3CB]">
                  {platformHint === 'bilibili' ? 'B站' : '抖音'}
                </span>
              )}
            </div>

            {/* Expandable Custom Prompt Area */}
            {(showCustomPrompt || style === 'custom') && (
              <div className="border-t border-[#EFECE5] px-4 py-2.5 dark:border-[#363634]">
                <textarea
                  rows={2}
                  value={customPrompt}
                  onChange={(e) => setCustomPrompt(e.target.value)}
                  placeholder={
                    style === 'custom'
                      ? '输入你的完整总结要求，例如：按「问题-方案-案例」三段式提炼...'
                      : '可选附加指令，例如：重点保留命令行与工具名称...'
                  }
                  className="w-full resize-none bg-transparent text-xs leading-relaxed text-[#383632] placeholder:text-[#9A978F] focus:outline-none dark:text-[#DBD9D2] dark:placeholder:text-[#78766E]"
                />
              </div>
            )}

            {/* Composer Bottom Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1">
              {/* Left Toggle Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEnableTimestamps((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                    enableTimestamps
                      ? 'border-[#D97757]/40 bg-[#D97757]/10 text-[#B8593B] dark:border-[#D97757]/45 dark:bg-[#D97757]/15 dark:text-[#EE9A7D]'
                      : 'border-transparent bg-[#F4F3EE] text-[#6F6D66] hover:bg-[#ECEAE3] dark:bg-[#333331] dark:text-[#A8A69E] dark:hover:bg-[#3C3C39]'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" />
                  <span>时间跳转</span>
                </button>

                <button
                  type="button"
                  onClick={() => setEnableScreenshots((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                    enableScreenshots
                      ? 'border-[#D97757]/40 bg-[#D97757]/10 text-[#B8593B] dark:border-[#D97757]/45 dark:bg-[#D97757]/15 dark:text-[#EE9A7D]'
                      : 'border-transparent bg-[#F4F3EE] text-[#6F6D66] hover:bg-[#ECEAE3] dark:bg-[#333331] dark:text-[#A8A69E] dark:hover:bg-[#3C3C39]'
                  }`}
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>关键帧截图</span>
                </button>

                {enableScreenshots && (
                  <select
                    value={videoQuality}
                    onChange={(e) => setVideoQuality(e.target.value as VideoQuality)}
                    title="截图下载视频画质"
                    className="rounded-lg border border-[#E3E1DA] bg-[#FAF9F5] px-2 py-1 text-xs text-[#595750] focus:outline-none dark:border-[#424240] dark:bg-[#232322] dark:text-[#C5C3BB]"
                  >
                    <option value="480p">480p 省流</option>
                    <option value="720p">720p 清晰</option>
                    <option value="1080p">1080p 高清</option>
                  </select>
                )}

                <button
                  type="button"
                  onClick={() => setShowCustomPrompt((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                    showCustomPrompt || style === 'custom'
                      ? 'border-[#D97757]/40 bg-[#D97757]/10 text-[#B8593B] dark:border-[#D97757]/45 dark:bg-[#D97757]/15 dark:text-[#EE9A7D]'
                      : 'border-transparent bg-[#F4F3EE] text-[#6F6D66] hover:bg-[#ECEAE3] dark:bg-[#333331] dark:text-[#A8A69E] dark:hover:bg-[#3C3C39]'
                  }`}
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>附加指令</span>
                </button>
              </div>

              {/* Right Model Label & Submit */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenSettings('llm')}
                  className="hidden max-w-[200px] truncate rounded-md px-2 py-1 text-xs text-[#7D7A72] transition-colors hover:bg-[#F4F3EE] hover:text-[#1F1E1C] sm:inline dark:text-[#9F9D95] dark:hover:bg-[#353533] dark:hover:text-[#ECEBE4]"
                  title="点击切换模型配置"
                >
                  {shortProviderLabel(settings)}
                </button>

                <button
                  type="submit"
                  disabled={submitting || !rawInput.trim()}
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#D97757] text-white transition-colors hover:bg-[#C86646] disabled:cursor-not-allowed disabled:opacity-40"
                  title="生成视频笔记 (Ctrl+Enter)"
                >
                  {submitting ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowUp className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>
          </form>

          {localError && (
            <p className="text-center text-xs text-red-600 dark:text-red-400">{localError}</p>
          )}

          {/* Claude-style Quick Style Chips Below Composer */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-center gap-2">
              {styles.map((item) => {
                const Icon = styleIcon(item.id)
                const active = style === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setStyle(item.id)
                      if (item.id === 'custom') setShowCustomPrompt(true)
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'border-[#D97757]/55 bg-[#D97757]/12 text-[#B8593B] dark:border-[#D97757]/55 dark:bg-[#D97757]/18 dark:text-[#F1A388]'
                        : 'border-[#E6E4DD] bg-white/80 text-[#595750] hover:border-[#D5D2C8] hover:bg-white dark:border-[#363634] dark:bg-[#2A2A29]/80 dark:text-[#C5C3BB] dark:hover:border-[#494946] dark:hover:bg-[#30302E]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 opacity-80" />
                    <span>{shortStyleLabel(item)}</span>
                  </button>
                )
              })}
            </div>

            {activeStyle?.description && (
              <p className="text-center text-xs text-[#85827A] dark:text-[#8E8C84]">
                {activeStyle.description}
              </p>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}
