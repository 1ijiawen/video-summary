import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Link2,
  Loader2,
  Plus,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react'
import type { StyleOption, TaskSummary, VideoQuality } from '../types'

interface SubmitPanelProps {
  styles: StyleOption[]
  tasks: TaskSummary[]
  selectedTaskId: string | null
  defaultQuality: VideoQuality
  submitting: boolean
  onSubmit: (payload: {
    raw_input: string
    style: string
    custom_prompt: string
    video_quality: VideoQuality
    enable_screenshots: boolean
    enable_timestamps: boolean
  }) => Promise<void>
  onSelectTask: (taskId: string) => void
  onDeleteTask: (taskId: string) => Promise<void> | void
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

function formatDurationShort(sec: number): string {
  if (!sec || sec <= 0) return ''
  const total = Math.floor(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatElapsedShort(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return ''
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${m}m${rem}s`
}

export function SubmitPanel({
  styles,
  tasks,
  selectedTaskId,
  defaultQuality,
  submitting,
  onSubmit,
  onSelectTask,
  onDeleteTask,
}: SubmitPanelProps) {
  const [rawInput, setRawInput] = useState('')
  const [style, setStyle] = useState('auto')
  const [customPrompt, setCustomPrompt] = useState('')
  const [showCustomPrompt, setShowCustomPrompt] = useState(false)
  const [videoQuality, setVideoQuality] = useState<VideoQuality>(defaultQuality || '480p')
  const [enableScreenshots, setEnableScreenshots] = useState(false)
  const [enableTimestamps, setEnableTimestamps] = useState(false)
  const [localError, setLocalError] = useState('')
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskSummary | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (!pendingDeleteTask) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        setPendingDeleteTask(null)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [pendingDeleteTask, deleting])

  const handleConfirmDelete = async () => {
    if (!pendingDeleteTask || deleting) return
    setDeleting(true)
    try {
      await onDeleteTask(pendingDeleteTask.id)
      setPendingDeleteTask(null)
    } finally {
      setDeleting(false)
    }
  }

  useEffect(() => {
    setVideoQuality(defaultQuality)
  }, [defaultQuality])

  const platformHint = detectPlatformHint(rawInput)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!rawInput.trim()) {
      setLocalError('请先粘贴 B站或抖音视频链接')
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
    <aside className="flex w-full shrink-0 flex-col border-b border-zinc-200/80 bg-[#FAFAFA] lg:h-[calc(100vh-3.25rem)] lg:w-[340px] lg:border-r lg:border-b-0 dark:border-zinc-800/80 dark:bg-[#18181B]">
      {/* Submit Form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-3 border-b border-zinc-200/80 p-4 dark:border-zinc-800/80"
      >
        <div className="flex items-center justify-between">
          <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
            <Link2 className="h-3.5 w-3.5 text-zinc-400" />
            <span>视频链接</span>
          </label>
          {platformHint && (
            <span className="rounded bg-zinc-200/80 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {platformHint === 'bilibili' ? 'B站' : '抖音'}
            </span>
          )}
        </div>

        <textarea
          rows={3}
          value={rawInput}
          onChange={(e) => {
            setRawInput(e.target.value)
            if (localError) setLocalError('')
          }}
          placeholder="粘贴B站或抖音视频链接"
          className="w-full resize-none rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700/80 dark:bg-[#141416] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
        />

        {/* Style select */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-zinc-500 dark:text-zinc-400">总结风格</span>
            <button
              type="button"
              onClick={() => setShowCustomPrompt((v) => !v)}
              className="flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>{showCustomPrompt || style === 'custom' ? '收起附加指令' : '自定义 Prompt'}</span>
            </button>
          </div>
          <select
            value={style}
            onChange={(e) => {
              const next = e.target.value
              setStyle(next)
              if (next === 'custom') setShowCustomPrompt(true)
            }}
            className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 focus:border-zinc-400 focus:outline-none dark:border-zinc-700/80 dark:bg-[#141416] dark:text-zinc-100"
          >
            {styles.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {styles.find((s) => s.id === style)?.description && (
            <p className="text-[11px] leading-relaxed text-zinc-400 dark:text-zinc-500">
              {styles.find((s) => s.id === style)?.description}
            </p>
          )}
        </div>

        {(showCustomPrompt || style === 'custom') && (
          <textarea
            rows={2}
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder={
              style === 'custom'
                ? '输入你的完整总结要求，例如：按「问题-方案-案例」三段式提炼...'
                : '可选：补充额外要求，例如：重点关注代码实现、输出英文术语对照...'
            }
            className="w-full resize-none rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700/80 dark:bg-[#141416] dark:text-zinc-100 dark:placeholder:text-zinc-500"
          />
        )}

        {/* Feature toggles & quality */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
          <div className="flex items-center gap-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-zinc-600 select-none dark:text-zinc-300">
              <input
                type="checkbox"
                checked={enableTimestamps}
                onChange={(e) => setEnableTimestamps(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900 dark:accent-zinc-200"
              />
              <Clock className="h-3 w-3 text-zinc-400" />
              <span>时间跳转</span>
            </label>

            <label className="flex cursor-pointer items-center gap-1.5 text-zinc-600 select-none dark:text-zinc-300">
              <input
                type="checkbox"
                checked={enableScreenshots}
                onChange={(e) => setEnableScreenshots(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900 dark:accent-zinc-200"
              />
              <Camera className="h-3 w-3 text-zinc-400" />
              <span>关键帧截图</span>
            </label>
          </div>

          {enableScreenshots && (
            <select
              value={videoQuality}
              onChange={(e) => setVideoQuality(e.target.value as VideoQuality)}
              title="截图下载视频画质"
              className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[11px] text-zinc-600 focus:outline-none dark:border-zinc-700 dark:bg-[#141416] dark:text-zinc-300"
            >
              <option value="480p">480p 省流</option>
              <option value="720p">720p 清晰</option>
              <option value="1080p">1080p 高清</option>
            </select>
          )}
        </div>

        {localError && (
          <p className="text-xs text-red-600 dark:text-red-400">{localError}</p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {submitting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          <span>{submitting ? '正在提交...' : '生成视频笔记'}</span>
        </button>
      </form>

      {/* Task List */}
      <div className="flex flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 text-[11px] font-medium tracking-wide text-zinc-400 uppercase dark:text-zinc-500">
          <span>最近记录 ({tasks.length})</span>
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-4">
          {tasks.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-zinc-400 dark:text-zinc-500">
              暂无任务记录，在上方粘贴链接开始总结
            </div>
          ) : (
            tasks.map((task) => {
              const active = task.id === selectedTaskId
              const isRunning = !['completed', 'failed'].includes(task.status)
              return (
                <div
                  key={task.id}
                  onClick={() => onSelectTask(task.id)}
                  className={`group relative cursor-pointer rounded-lg px-2.5 py-2 transition-colors ${
                    active
                      ? 'bg-zinc-200/75 text-zinc-900 dark:bg-zinc-800/90 dark:text-zinc-100'
                      : 'text-zinc-700 hover:bg-zinc-200/40 dark:text-zinc-300 dark:hover:bg-zinc-800/45'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <div className="mt-0.5 shrink-0">
                        {task.status === 'completed' ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : task.status === 'failed' ? (
                          <XCircle className="h-3.5 w-3.5 text-red-500" />
                        ) : (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-500 dark:text-zinc-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="line-clamp-2 text-xs font-medium leading-snug">
                          {task.title || task.url || '正在解析链接...'}
                        </p>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-zinc-400 dark:text-zinc-500">
                          {task.platform && (
                            <span className="rounded bg-zinc-200/70 px-1 py-0.2 text-[10px] text-zinc-600 dark:bg-zinc-700/70 dark:text-zinc-300">
                              {task.platform === 'bilibili' ? 'B站' : '抖音'}
                              {task.platform === 'bilibili' && task.page_num > 1
                                ? ` P${task.page_num}`
                                : ''}
                            </span>
                          )}
                          {task.duration > 0 && <span>{formatDurationShort(task.duration)}</span>}
                          {task.status === 'completed' &&
                            typeof task.timing?.total_sec === 'number' && (
                              <span>· 耗时 {formatElapsedShort(task.timing.total_sec)}</span>
                            )}
                          {isRunning && <span className="truncate">{task.progress}%</span>}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setPendingDeleteTask(task)
                      }}
                      className="rounded p-1 text-zinc-400 opacity-0 transition-opacity hover:bg-zinc-300/60 hover:text-red-600 group-hover:opacity-100 dark:hover:bg-zinc-700 dark:hover:text-red-400"
                      title="删除记录"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {isRunning && (
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                      <div
                        className="h-full rounded-full bg-zinc-800 transition-all duration-300 dark:bg-zinc-200"
                        style={{ width: `${Math.max(8, task.progress)}%` }}
                      />
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {pendingDeleteTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!deleting) setPendingDeleteTask(null)
          }}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-800 dark:bg-[#18181B]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="min-w-0 space-y-1.5">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  确认删除这条记录？
                </h3>
                <p className="line-clamp-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {pendingDeleteTask.title || pendingDeleteTask.url || '未命名任务'}
                </p>
                <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  删除后将同时移除该视频的总结笔记、关键帧截图与 AI 追问记录，且无法恢复。
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDeleteTask(null)}
                className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50 dark:bg-red-600 dark:hover:bg-red-500"
              >
                {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认删除</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
