import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  X,
  XCircle,
} from 'lucide-react'
import type { ThemeMode } from '../hooks/useTheme'
import type { AppSettings, TaskSummary } from '../types'

interface SidebarProps {
  tasks: TaskSummary[]
  selectedTaskId: string | null
  settings: AppSettings | null
  theme: ThemeMode
  collapsed: boolean
  mobileOpen: boolean
  onToggleCollapse: () => void
  onCloseMobile: () => void
  onToggleTheme: () => void
  onNewSummary: () => void
  onSelectTask: (taskId: string) => void
  onDeleteTask: (taskId: string) => Promise<void> | void
  onOpenSettings: (tab?: 'llm' | 'asr' | 'cookies' | 'cache') => void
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

function shortProviderName(provider: string | undefined, fullName: string | undefined): string {
  if (provider === 'volcengine') return '火山方舟'
  if (provider === 'deepseek') return 'DeepSeek'
  if (!fullName) return provider || '未配置'
  return fullName.replace(/\s*\([^)]*\)\s*/g, '').trim() || fullName
}

export function Sidebar({
  tasks,
  selectedTaskId,
  settings,
  theme,
  collapsed,
  mobileOpen,
  onToggleCollapse,
  onCloseMobile,
  onToggleTheme,
  onNewSummary,
  onSelectTask,
  onDeleteTask,
  onOpenSettings,
}: SidebarProps) {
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

  const fullProviderName =
    settings?.presets?.llm_providers?.[settings.llm_provider]?.name || settings?.llm_provider || '未配置'
  const shortName = shortProviderName(settings?.llm_provider, fullProviderName)
  const hasKey = Boolean(settings?.has_llm_api_key)
  const modelName = (settings?.llm_model || '').trim()
  const isReady = hasKey && Boolean(modelName)

  const modelStatusText = !hasKey
    ? '配置 API Key'
    : modelName
      ? `${shortName} · ${modelName}`
      : `${shortName} · 未选模型`

  const sidebarContent = (isCompact: boolean) => (
    <div className="flex h-full flex-col bg-[#F4F3EE] text-[#1F1E1C] dark:bg-[#171717] dark:text-[#ECEBE4]">
      {/* Top Brand & Collapse Control */}
      <div
        className={`flex h-13 shrink-0 items-center ${
          isCompact ? 'justify-center px-2' : 'justify-between px-3.5'
        }`}
      >
        {!isCompact && (
          <button
            type="button"
            onClick={() => {
              onNewSummary()
              onCloseMobile()
            }}
            className="flex items-center gap-2 rounded-lg px-1.5 py-1 transition-opacity hover:opacity-80"
            title="回到首页"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#D97757] text-white">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <span className="text-sm font-semibold tracking-tight">Video Summary</span>
          </button>
        )}

        <button
          type="button"
          onClick={mobileOpen ? onCloseMobile : onToggleCollapse}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6F6D66] transition-colors hover:bg-[#E8E6DF] hover:text-[#1F1E1C] dark:text-[#9F9D95] dark:hover:bg-[#262625] dark:hover:text-[#ECEBE4]"
          title={mobileOpen ? '关闭侧栏' : isCompact ? '展开侧栏' : '收起侧栏'}
          aria-label={isCompact ? '展开侧栏' : '收起侧栏'}
        >
          {mobileOpen ? (
            <X className="h-4 w-4" />
          ) : isCompact ? (
            <PanelLeftOpen className="h-4 w-4" />
          ) : (
            <PanelLeftClose className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* New Summary Action */}
      <div className={isCompact ? 'px-2 pt-1' : 'px-3 pt-1'}>
        <button
          type="button"
          onClick={() => {
            onNewSummary()
            onCloseMobile()
          }}
          title="新建总结"
          className={`flex w-full items-center rounded-lg text-xs font-medium transition-colors ${
            isCompact ? 'h-9 justify-center' : 'gap-2 px-3 py-2'
          } ${
            selectedTaskId === null
              ? 'bg-[#E8E6DF] text-[#1F1E1C] dark:bg-[#2A2A29] dark:text-[#ECEBE4]'
              : 'text-[#4A4843] hover:bg-[#EAE8E1] hover:text-[#1F1E1C] dark:text-[#C9C7BF] dark:hover:bg-[#242423] dark:hover:text-[#ECEBE4]'
          }`}
        >
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#D97757] text-white">
            <Plus className="h-3.5 w-3.5" />
          </span>
          {!isCompact && <span>新建总结</span>}
        </button>
      </div>

      {/* History List */}
      {!isCompact ? (
        <div className="mt-4 flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="px-4 pb-1.5 text-[11px] font-medium text-[#8A877F] dark:text-[#84827B]">
            最近记录 {tasks.length > 0 ? `(${tasks.length})` : ''}
          </div>
          <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
            {tasks.length === 0 ? (
              <p className="px-2.5 py-6 text-xs text-[#949188] dark:text-[#6F6D66]">
                暂无总结记录
              </p>
            ) : (
              tasks.map((task) => {
                const active = task.id === selectedTaskId
                const isRunning = !['completed', 'failed'].includes(task.status)
                return (
                  <div
                    key={task.id}
                    onClick={() => {
                      onSelectTask(task.id)
                      onCloseMobile()
                    }}
                    className={`group relative cursor-pointer rounded-lg px-2.5 py-2 transition-colors ${
                      active
                        ? 'bg-[#E8E6DF] text-[#1F1E1C] dark:bg-[#2A2A29] dark:text-[#ECEBE4]'
                        : 'text-[#474540] hover:bg-[#ECEAE3] dark:text-[#C5C3BB] dark:hover:bg-[#232322]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="flex min-w-0 items-start gap-2">
                        <div className="mt-0.5 shrink-0">
                          {task.status === 'completed' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600/90 dark:text-emerald-400/90" />
                          ) : task.status === 'failed' ? (
                            <XCircle className="h-3.5 w-3.5 text-red-500" />
                          ) : (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D97757]" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="line-clamp-2 text-xs leading-snug font-medium">
                            {task.title || task.url || '正在解析链接...'}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#8A877F] dark:text-[#7E7C75]">
                            {task.platform && (
                              <span>
                                {task.platform === 'bilibili' ? 'B站' : '抖音'}
                                {task.platform === 'bilibili' && task.page_num > 1
                                  ? ` P${task.page_num}`
                                  : ''}
                              </span>
                            )}
                            {task.duration > 0 && <span>{formatDurationShort(task.duration)}</span>}
                            {task.status === 'completed' &&
                              typeof task.timing?.total_sec === 'number' && (
                                <span>· {formatElapsedShort(task.timing.total_sec)}</span>
                              )}
                            {isRunning && <span className="font-mono">{task.progress}%</span>}
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setPendingDeleteTask(task)
                        }}
                        className="shrink-0 rounded p-1 text-[#8A877F] opacity-0 transition-opacity hover:bg-[#DCD9D0] hover:text-red-600 group-hover:opacity-100 dark:hover:bg-[#353533] dark:hover:text-red-400"
                        title="删除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {isRunning && (
                      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[#DFDDD6] dark:bg-[#353533]">
                        <div
                          className="h-full rounded-full bg-[#D97757] transition-all duration-300"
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
      ) : (
        <div className="flex-1" />
      )}

      {/* Bottom Controls: Model Status, Theme Toggle, Settings */}
      <div
        className={`shrink-0 border-t border-[#E6E4DD] p-2.5 dark:border-[#2A2A29] ${
          isCompact ? 'flex flex-col items-center gap-1.5' : 'space-y-1.5'
        }`}
      >
        {!isCompact && (
          <button
            type="button"
            onClick={() => {
              onOpenSettings('llm')
              onCloseMobile()
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[#595750] transition-colors hover:bg-[#E8E6DF] hover:text-[#1F1E1C] dark:text-[#B4B2AA] dark:hover:bg-[#252524] dark:hover:text-[#ECEBE4]"
            title={`当前模型：${modelStatusText}（点击修改）`}
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isReady ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            <span className="truncate">{modelStatusText}</span>
          </button>
        )}

        <div className={isCompact ? 'flex flex-col items-center gap-1.5' : 'flex items-center gap-1'}>
          <button
            type="button"
            onClick={() => {
              onOpenSettings('llm')
              onCloseMobile()
            }}
            className={`flex items-center rounded-lg text-xs text-[#595750] transition-colors hover:bg-[#E8E6DF] hover:text-[#1F1E1C] dark:text-[#B4B2AA] dark:hover:bg-[#252524] dark:hover:text-[#ECEBE4] ${
              isCompact ? 'h-8 w-8 justify-center' : 'flex-1 gap-2 px-2.5 py-1.5'
            }`}
            title="系统设置"
          >
            <Settings className="h-4 w-4 shrink-0" />
            {!isCompact && <span>设置</span>}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#595750] transition-colors hover:bg-[#E8E6DF] hover:text-[#1F1E1C] dark:text-[#B4B2AA] dark:hover:bg-[#252524] dark:hover:text-[#ECEBE4]"
            title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
            aria-label="切换浅深色模式"
          >
            {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  )

  return (
    <>
      {/* Desktop Sidebar */}
      <aside
        className={`hidden h-screen shrink-0 border-r border-[#E6E4DD] transition-[width] duration-200 lg:block dark:border-[#2A2A29] ${
          collapsed ? 'w-[56px]' : 'w-[260px]'
        }`}
      >
        {sidebarContent(collapsed)}
      </aside>

      {/* Mobile Drawer Sidebar */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/40 backdrop-blur-[1px] lg:hidden"
          onClick={onCloseMobile}
        >
          <aside
            className="h-full w-[272px] border-r border-[#E6E4DD] shadow-xl dark:border-[#2A2A29]"
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarContent(false)}
          </aside>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {pendingDeleteTask && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!deleting) setPendingDeleteTask(null)
          }}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#E6E4DD] bg-[#FAF9F5] p-5 shadow-xl dark:border-[#363634] dark:bg-[#262625]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-600 dark:bg-red-950/50 dark:text-red-400">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="min-w-0 space-y-1.5">
                <h3 className="text-sm font-semibold text-[#1F1E1C] dark:text-[#ECEBE4]">
                  确认删除这条记录？
                </h3>
                <p className="line-clamp-2 text-xs font-medium text-[#474540] dark:text-[#C5C3BB]">
                  {pendingDeleteTask.title || pendingDeleteTask.url || '未命名任务'}
                </p>
                <p className="text-xs leading-relaxed text-[#6F6D66] dark:text-[#9F9D95]">
                  删除后将同时移除该视频的总结笔记、关键帧截图与 AI 追问记录，且无法恢复。
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setPendingDeleteTask(null)}
                className="rounded-lg border border-[#E0DDD5] px-3 py-1.5 text-xs font-medium text-[#4A4843] transition-colors hover:bg-[#ECEAE3] disabled:opacity-50 dark:border-[#3C3C3A] dark:text-[#C9C7BF] dark:hover:bg-[#323230]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
              >
                {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>确认删除</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
