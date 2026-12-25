import { Moon, Settings, Sparkles, Sun } from 'lucide-react'
import type { AppSettings } from '../types'
import type { ThemeMode } from '../hooks/useTheme'

interface HeaderProps {
  theme: ThemeMode
  onToggleTheme: () => void
  onOpenSettings: (tab?: 'llm' | 'asr' | 'cookies' | 'cache') => void
  onGoHome: () => void
  settings: AppSettings | null
}

function shortProviderName(provider: string | undefined, fullName: string | undefined): string {
  if (provider === 'volcengine') return '火山方舟'
  if (provider === 'deepseek') return 'DeepSeek'
  if (!fullName) return provider || '未配置'
  return fullName.replace(/\s*\([^)]*\)\s*/g, '').trim() || fullName
}

export function Header({ theme, onToggleTheme, onOpenSettings, onGoHome, settings }: HeaderProps) {
  const fullProviderName =
    settings?.presets?.llm_providers?.[settings.llm_provider]?.name || settings?.llm_provider || '未配置'
  const shortName = shortProviderName(settings?.llm_provider, fullProviderName)
  const hasKey = Boolean(settings?.has_llm_api_key)
  const modelName = (settings?.llm_model || '').trim()
  const isReady = hasKey && Boolean(modelName)

  const badgeText = !hasKey
    ? '请先配置模型 API Key'
    : modelName
      ? `${shortName} · ${modelName}`
      : `${shortName} · 请选择模型`

  return (
    <header className="sticky top-0 z-30 flex h-13 items-center justify-between border-b border-zinc-200/80 bg-white/90 px-4 backdrop-blur-sm dark:border-zinc-800/80 dark:bg-[#141416]/90">
      <button
        type="button"
        onClick={onGoHome}
        className="flex items-center gap-2.5 rounded-md px-1 py-0.5 text-left transition-opacity hover:opacity-80"
        title="返回首页"
      >
        <div className="flex h-7 w-7 items-center justify-center rounded-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
          <Sparkles className="h-4 w-4" />
        </div>
        <span className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          VideoSummary
        </span>
      </button>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenSettings('llm')}
          className="hidden items-center gap-2 rounded-md border border-zinc-200/80 bg-zinc-50 px-2.5 py-1 text-xs text-zinc-600 transition-colors hover:bg-zinc-100 sm:flex dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          title={`当前模型配置：${badgeText}（点击修改）`}
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isReady ? 'bg-emerald-500' : 'bg-amber-500'
            }`}
          />
          <span className="max-w-[340px] truncate">{badgeText}</span>
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="flex h-8 w-8 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          title={theme === 'light' ? '切换到深色模式' : '切换到浅色模式'}
          aria-label="切换浅深色模式"
        >
          {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>

        <button
          type="button"
          onClick={() => onOpenSettings('llm')}
          className="flex h-8 items-center gap-1.5 rounded-md border border-zinc-200/80 px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <Settings className="h-3.5 w-3.5" />
          <span>设置</span>
        </button>
      </div>
    </header>
  )
}
