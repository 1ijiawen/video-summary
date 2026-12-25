import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Cpu,
  Globe,
  HardDrive,
  Loader2,
  Mic,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import { api } from '../api/client'
import type { AppSettings, CacheStats, VideoQuality } from '../types'

interface SettingsModalProps {
  open: boolean
  initialTab?: 'llm' | 'asr' | 'cookies' | 'cache'
  settings: AppSettings | null
  onClose: () => void
  onSaved: (next: AppSettings) => void
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`
}

export function SettingsModal({
  open,
  initialTab = 'llm',
  settings,
  onClose,
  onSaved,
}: SettingsModalProps) {
  const [tab, setTab] = useState<'llm' | 'asr' | 'cookies' | 'cache'>(initialTab)
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')

  // LLM state
  const [llmProvider, setLlmProvider] = useState('deepseek')
  const [llmApiKey, setLlmApiKey] = useState('')
  const [clearLlmKey, setClearLlmKey] = useState(false)
  const [llmBaseUrl, setLlmBaseUrl] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [testingLlm, setTestingLlm] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [modelFilter, setModelFilter] = useState('')
  const [recommendedModel, setRecommendedModel] = useState('')
  const [fetchModelsMsg, setFetchModelsMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fetchSeqRef = useRef(0)
  const llmModelRef = useRef(llmModel)
  llmModelRef.current = llmModel

  // ASR state
  const [asrProvider, setAsrProvider] = useState('siliconflow')
  const [asrApiKey, setAsrApiKey] = useState('')
  const [clearAsrKey, setClearAsrKey] = useState(false)
  const [asrBaseUrl, setAsrBaseUrl] = useState('')
  const [asrModel, setAsrModel] = useState('')
  const [asrConcurrency, setAsrConcurrency] = useState(4)
  const [fetchingAsrModels, setFetchingAsrModels] = useState(false)
  const [fetchedAsrModels, setFetchedAsrModels] = useState<string[]>([])
  const [recommendedAsrModel, setRecommendedAsrModel] = useState('')
  const [fetchAsrMsg, setFetchAsrMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const asrFetchSeqRef = useRef(0)
  const asrModelRef = useRef(asrModel)
  asrModelRef.current = asrModel

  // Cookies & network
  const [biliCookie, setBiliCookie] = useState('')
  const [clearBiliCookie, setClearBiliCookie] = useState(false)
  const [douyinCookie, setDouyinCookie] = useState('')
  const [clearDouyinCookie, setClearDouyinCookie] = useState(false)
  const [proxyUrl, setProxyUrl] = useState('')
  const [defaultQuality, setDefaultQuality] = useState<VideoQuality>('480p')
  const [maxScreenshots, setMaxScreenshots] = useState(6)

  // Cache stats
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null)
  const [clearingCache, setClearingCache] = useState(false)

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      setSaveMessage('')
      setTestResult(null)
      setFetchedModels([])
      setModelFilter('')
      setRecommendedModel('')
      setFetchModelsMsg(null)
      setFetchedAsrModels([])
      setRecommendedAsrModel('')
      setFetchAsrMsg(null)
    }
  }, [open, initialTab])

  useEffect(() => {
    if (!open || !settings) return
    setLlmProvider(settings.llm_provider)
    setLlmApiKey('')
    setClearLlmKey(false)
    setLlmBaseUrl(settings.llm_base_url)
    setLlmModel(settings.llm_model)

    setAsrProvider(settings.asr_provider)
    setAsrApiKey('')
    setClearAsrKey(false)
    setAsrBaseUrl(settings.asr_base_url)
    setAsrModel(settings.asr_model)
    setAsrConcurrency(settings.asr_concurrency || 4)

    setBiliCookie('')
    setClearBiliCookie(false)
    setDouyinCookie('')
    setClearDouyinCookie(false)
    setProxyUrl(settings.proxy_url || '')
    setDefaultQuality(settings.default_video_quality || '480p')
    setMaxScreenshots(settings.max_screenshots || 6)

    api.getCacheStats().then(setCacheStats).catch(() => {})
  }, [open, settings])

  const runFetchModels = useCallback(
    async (opts: {
      provider: string
      baseUrl: string
      apiKey?: string
      proxy: string
      autoSelectIfEmpty?: boolean
      forceSelectRecommended?: boolean
    }) => {
      const seq = ++fetchSeqRef.current
      setFetchingModels(true)
      setFetchModelsMsg(null)
      try {
        const res = await api.fetchModels({
          provider: opts.provider,
          base_url: opts.baseUrl,
          api_key: opts.apiKey?.trim() || undefined,
          proxy_url: opts.proxy,
        })
        if (seq !== fetchSeqRef.current) return
        if (res.ok && res.models.length > 0) {
          const picked = res.recommended || res.models[0]
          setFetchedModels(res.models)
          setRecommendedModel(picked)
          const shouldAutoPick = Boolean(
            opts.forceSelectRecommended || (opts.autoSelectIfEmpty && !llmModelRef.current.trim())
          )
          if (shouldAutoPick) {
            setLlmModel(picked)
          }
          const autoPickedNote = shouldAutoPick ? `，已自动选用推荐模型 ${picked}` : ''
          const filterNote =
            res.filtered_out_count && res.filtered_out_count > 0
              ? `（已过滤 ${res.filtered_out_count} 个非对话模型）`
              : ''
          setFetchModelsMsg({
            ok: true,
            text: `已拉取 ${res.models.length} 个可用对话模型${autoPickedNote}${filterNote}`,
          })
        } else if (res.ok) {
          setFetchedModels([])
          setRecommendedModel('')
          setFetchModelsMsg({ ok: false, text: '接口返回成功，但未找到可用对话模型，请手动填写' })
        } else {
          setFetchedModels([])
          setRecommendedModel('')
          setFetchModelsMsg({ ok: false, text: res.error || '拉取失败' })
        }
      } catch (err) {
        if (seq !== fetchSeqRef.current) return
        setFetchModelsMsg({ ok: false, text: err instanceof Error ? err.message : '拉取异常' })
      } finally {
        if (seq === fetchSeqRef.current) setFetchingModels(false)
      }
    },
    []
  )

  // Auto-fetch available models shortly after the user enters/pastes an API key
  useEffect(() => {
    if (!open || tab !== 'llm') return
    const trimmedKey = llmApiKey.trim()
    if (trimmedKey.length < 10 || !llmBaseUrl.trim()) return

    const timer = window.setTimeout(() => {
      runFetchModels({
        provider: llmProvider,
        baseUrl: llmBaseUrl,
        apiKey: trimmedKey,
        proxy: proxyUrl,
        autoSelectIfEmpty: true,
      })
    }, 650)
    return () => window.clearTimeout(timer)
  }, [open, tab, llmApiKey, llmProvider, llmBaseUrl, proxyUrl, runFetchModels])

  const runFetchAsrModels = useCallback(
    async (opts: {
      provider: string
      baseUrl: string
      apiKey?: string
      proxy: string
      autoSelectIfEmpty?: boolean
    }) => {
      if (opts.provider === 'bcut') return
      const seq = ++asrFetchSeqRef.current
      setFetchingAsrModels(true)
      setFetchAsrMsg(null)
      try {
        const res = await api.fetchAsrModels({
          provider: opts.provider,
          base_url: opts.baseUrl,
          api_key: opts.apiKey?.trim() || undefined,
          proxy_url: opts.proxy,
        })
        if (seq !== asrFetchSeqRef.current) return
        if (res.ok && res.models.length > 0) {
          const picked = res.recommended || res.models[0]
          setFetchedAsrModels(res.models)
          setRecommendedAsrModel(picked)
          const shouldAutoPick = Boolean(opts.autoSelectIfEmpty && !asrModelRef.current.trim())
          if (shouldAutoPick) {
            setAsrModel(picked)
          }
          const pickNote = shouldAutoPick ? `，已自动选用 ${picked}` : ''
          setFetchAsrMsg({
            ok: true,
            text: `已拉取 ${res.models.length} 个可用转写模型${pickNote}`,
          })
        } else if (res.ok) {
          setFetchedAsrModels([])
          setRecommendedAsrModel('')
          setFetchAsrMsg({ ok: false, text: '接口返回成功，但未找到可用语音转写模型，请手动填写' })
        } else {
          setFetchedAsrModels([])
          setRecommendedAsrModel('')
          setFetchAsrMsg({ ok: false, text: res.error || '拉取失败' })
        }
      } catch (err) {
        if (seq !== asrFetchSeqRef.current) return
        setFetchAsrMsg({ ok: false, text: err instanceof Error ? err.message : '拉取异常' })
      } finally {
        if (seq === asrFetchSeqRef.current) setFetchingAsrModels(false)
      }
    },
    []
  )

  // Auto-fetch ASR models after entering/pasting ASR API Key
  useEffect(() => {
    if (!open || tab !== 'asr' || asrProvider === 'bcut') return
    const trimmedKey = asrApiKey.trim()
    if (trimmedKey.length < 10 || !asrBaseUrl.trim()) return

    const timer = window.setTimeout(() => {
      runFetchAsrModels({
        provider: asrProvider,
        baseUrl: asrBaseUrl,
        apiKey: trimmedKey,
        proxy: proxyUrl,
        autoSelectIfEmpty: true,
      })
    }, 650)
    return () => window.clearTimeout(timer)
  }, [open, tab, asrApiKey, asrProvider, asrBaseUrl, proxyUrl, runFetchAsrModels])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open || !settings) return null

  const llmPresets = settings.presets.llm_providers
  const asrPresets = settings.presets.asr_providers
  const savedProviderState = settings.llm_provider_configs?.[llmProvider]

  const handleSelectLlmProvider = (key: string) => {
    fetchSeqRef.current += 1
    setLlmProvider(key)
    setLlmApiKey('')
    setClearLlmKey(false)
    setTestResult(null)
    setFetchedModels([])
    setModelFilter('')
    setRecommendedModel('')
    setFetchModelsMsg(null)
    const saved = settings.llm_provider_configs?.[key]
    const preset = llmPresets[key]
    const nextBase = saved?.base_url || preset?.base_url || ''
    const nextModel = saved?.model || ''
    setLlmBaseUrl(nextBase)
    setLlmModel(nextModel)

    if (saved?.has_api_key && nextBase) {
      runFetchModels({
        provider: key,
        baseUrl: nextBase,
        proxy: proxyUrl,
        autoSelectIfEmpty: true,
      })
    }
  }

  const handleSelectAsrProvider = (key: string) => {
    asrFetchSeqRef.current += 1
    setAsrProvider(key)
    setFetchedAsrModels([])
    setRecommendedAsrModel('')
    setFetchAsrMsg(null)
    const preset = asrPresets[key]
    if (preset) {
      setAsrBaseUrl(preset.base_url || '')
      setAsrModel(key === 'bcut' ? 'bcut' : '')
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setSaveMessage('')
    try {
      const updated = await api.updateSettings({
        llm_provider: llmProvider,
        llm_api_key: llmApiKey || undefined,
        clear_llm_api_key: clearLlmKey,
        llm_base_url: llmBaseUrl,
        llm_model: llmModel,
        asr_provider: asrProvider,
        asr_api_key: asrApiKey || undefined,
        clear_asr_api_key: clearAsrKey,
        asr_base_url: asrBaseUrl,
        asr_model: asrModel,
        asr_concurrency: asrConcurrency,
        bcut_experimental_enabled: asrProvider === 'bcut',
        bilibili_cookie: biliCookie || undefined,
        clear_bilibili_cookie: clearBiliCookie,
        douyin_cookie: douyinCookie || undefined,
        clear_douyin_cookie: clearDouyinCookie,
        proxy_url: proxyUrl,
        default_video_quality: defaultQuality,
        max_screenshots: maxScreenshots,
      })
      onSaved(updated)
      setSaveMessage('设置已保存')
      setTimeout(() => setSaveMessage(''), 2000)
    } finally {
      setSaving(false)
    }
  }

  const handleTestLLM = async () => {
    setTestingLlm(true)
    setTestResult(null)
    try {
      const res = await api.testLLM({
        provider: llmProvider,
        base_url: llmBaseUrl,
        api_key: llmApiKey || undefined,
        model: llmModel,
        proxy_url: proxyUrl,
      })
      if (res.ok) {
        setTestResult({ ok: true, text: `连接成功，模型回复：${res.reply || 'OK'}` })
      } else {
        setTestResult({ ok: false, text: res.error || '连接失败' })
      }
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : '测试异常' })
    } finally {
      setTestingLlm(false)
    }
  }

  const handleFetchModels = async () => {
    await runFetchModels({
      provider: llmProvider,
      baseUrl: llmBaseUrl,
      apiKey: llmApiKey || undefined,
      proxy: proxyUrl,
      autoSelectIfEmpty: true,
    })
  }

  const handleClearCache = async (scope: 'tmp' | 'all') => {
    setClearingCache(true)
    try {
      const res = await api.clearCache(scope)
      setCacheStats(res.stats)
    } finally {
      setClearingCache(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#E6E4DD] bg-[#FAF9F5] shadow-xl dark:border-[#363634] dark:bg-[#242423]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E6E4DD] px-5 py-3.5 dark:border-[#363634]">
          <h2 className="text-sm font-semibold text-[#1F1E1C] dark:text-[#ECEBE4]">系统设置</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[#8A877F] transition-colors hover:bg-[#ECEAE3] hover:text-[#1F1E1C] dark:hover:bg-[#323230] dark:hover:text-[#ECEBE4]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-[#E6E4DD] bg-[#F4F3EE]/60 px-5 pt-2 text-xs dark:border-[#363634] dark:bg-[#1E1E1D]/60">
          {[
            { id: 'llm', label: '大语言模型', icon: Cpu },
            { id: 'asr', label: '语音转写 (ASR)', icon: Mic },
            { id: 'cookies', label: 'Cookie 与下载', icon: Globe },
            { id: 'cache', label: '缓存与存储', icon: HardDrive },
          ].map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as typeof tab)}
                className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 font-medium transition-colors ${
                  active
                    ? 'border-[#D97757] text-[#1F1E1C] dark:border-[#D97757] dark:text-[#ECEBE4]'
                    : 'border-transparent text-[#6E6C66] hover:text-[#1F1E1C] dark:text-[#9E9C94] dark:hover:text-[#ECEBE4]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            )
          })}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {tab === 'llm' && (
            <>
              <div className="space-y-1.5">
                <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">模型供应商</label>
                <div className="grid grid-cols-2 gap-2">
                  {Object.entries(llmPresets).map(([key, preset]) => {
                    const active = llmProvider === key
                    const hasSavedKey = settings.llm_provider_configs?.[key]?.has_api_key
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleSelectLlmProvider(key)}
                        className={`flex items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors ${
                          active
                            ? 'border-[#D97757] bg-[#D97757]/[0.07] text-[#1F1E1C] dark:border-[#D97757] dark:bg-[#D97757]/[0.12] dark:text-[#ECEBE4]'
                            : 'border-[#E6E4DD] bg-white text-[#6E6C66] hover:bg-[#F4F3EE] dark:border-[#363634] dark:bg-[#2A2A29] dark:text-[#A5A39B] dark:hover:bg-[#323230]'
                        }`}
                      >
                        <span className="font-medium">{preset.name}</span>
                        {hasSavedKey && (
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="已配置 Key" />
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">API Key</label>
                  {savedProviderState?.has_api_key && !clearLlmKey && (
                    <div className="flex items-center gap-2 text-[11px] text-[#8A877F]">
                      <span>已保存：{savedProviderState.api_key_masked}</span>
                      <button
                        type="button"
                        onClick={() => setClearLlmKey(true)}
                        className="text-red-500 hover:underline"
                      >
                        清除
                      </button>
                    </div>
                  )}
                </div>
                <input
                  type="password"
                  value={llmApiKey}
                  onChange={(e) => {
                    setLlmApiKey(e.target.value)
                    setClearLlmKey(false)
                  }}
                  placeholder={
                    savedProviderState?.has_api_key && !clearLlmKey
                      ? '留空保持已保存的 API Key，或输入新 Key 覆盖'
                      : '输入 API Key...'
                  }
                  className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 text-xs text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">Base URL</label>
                <input
                  type="text"
                  value={llmBaseUrl}
                  onChange={(e) => setLlmBaseUrl(e.target.value)}
                  className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-xs text-[#1F1E1C] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4]"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                    模型名称 {llmProvider === 'volcengine' && ' / 火山方舟推理接入点 ID'}
                  </label>
                  <button
                    type="button"
                    disabled={fetchingModels}
                    onClick={handleFetchModels}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E6E4DD] bg-white px-2.5 py-1 text-[11px] font-medium text-[#57554F] transition-colors hover:bg-[#F4F3EE] hover:text-[#1F1E1C] disabled:opacity-50 dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#C4C2BA] dark:hover:bg-[#343432]"
                  >
                    {fetchingModels ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    <span>{fetchingModels ? '拉取中...' : '拉取当前可用模型'}</span>
                  </button>
                </div>
                <input
                  type="text"
                  value={llmModel}
                  onChange={(e) => setLlmModel(e.target.value)}
                  placeholder={
                    llmProvider === 'volcengine'
                      ? '填写 Model ID 或接入点 ID（如 ep-2026xxxx-xxxx）'
                      : '输入模型名称'
                  }
                  className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-xs text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                />
                {fetchModelsMsg && (
                  <p
                    className={`text-[11px] leading-relaxed ${
                      fetchModelsMsg.ok
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {fetchModelsMsg.text}
                  </p>
                )}
                {fetchedModels.length > 0 ? (
                  <div className="space-y-2 rounded-xl border border-[#E6E4DD] bg-[#F4F3EE]/70 p-2.5 dark:border-[#363634] dark:bg-[#1E1E1D]/70">
                    {fetchedModels.length > 8 && (
                      <input
                        type="text"
                        value={modelFilter}
                        onChange={(e) => setModelFilter(e.target.value)}
                        placeholder={`筛选 ${fetchedModels.length} 个模型（如 doubao / flash / turbo）...`}
                        className="w-full rounded-lg border border-[#E6E4DD] bg-white px-2.5 py-1 text-[11px] text-[#1F1E1C] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#242423] dark:text-[#ECEBE4]"
                      />
                    )}
                    <div className="max-h-36 overflow-y-auto">
                      <div className="flex flex-wrap gap-1.5">
                        {fetchedModels
                          .filter(
                            (m) =>
                              !modelFilter.trim() ||
                              m.toLowerCase().includes(modelFilter.trim().toLowerCase())
                          )
                          .map((m) => {
                            const selected = llmModel.trim() === m
                            const isRecommended = recommendedModel === m
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setLlmModel(m)}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                                  selected
                                    ? 'border-[#D97757] bg-[#D97757] text-white'
                                    : 'border-[#E6E4DD] bg-white text-[#57554F] hover:bg-[#ECEAE3] dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#C4C2BA] dark:hover:bg-[#343432]'
                                }`}
                              >
                                <span>{m}</span>
                                {isRecommended && (
                                  <span
                                    className={`rounded px-1 text-[10px] font-sans ${
                                      selected
                                        ? 'bg-white/20 text-white'
                                        : 'bg-[#ECEAE3] text-[#57554F] dark:bg-[#3A3A38] dark:text-[#D4D2C8]'
                                    }`}
                                  >
                                    推荐
                                  </span>
                                )}
                              </button>
                            )
                          })}
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-[#8A877F]">
                    输入 API Key 后将自动拉取可用对话模型并选用推荐型号，也可直接手动填写模型 ID 或接入点 ID。
                  </p>
                )}
                <p className="text-[11px] text-[#8A877F]">
                  支持深度思考模型，会自动隐藏 AI 的思考过程，只输出干净的笔记正文。
                </p>
              </div>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={testingLlm}
                  onClick={handleTestLLM}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E6E4DD] bg-white px-3 py-1.5 text-xs font-medium text-[#3D3B37] transition-colors hover:bg-[#F4F3EE] disabled:opacity-50 dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#D4D2C8] dark:hover:bg-[#343432]"
                >
                  {testingLlm && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>测试连通性</span>
                </button>
                {testResult && (
                  <div
                    className={`rounded-xl border px-3 py-2 text-xs leading-relaxed break-words [overflow-wrap:anywhere] ${
                      testResult.ok
                        ? 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300'
                        : 'border-red-200 bg-red-50/70 text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300'
                    }`}
                  >
                    {testResult.text}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'asr' && (
            <>
              <p className="rounded-xl border border-[#E6E4DD] bg-[#F4F3EE]/80 px-3.5 py-2.5 leading-relaxed text-[#57554F] dark:border-[#363634] dark:bg-[#1E1E1D] dark:text-[#A5A39B]">
                B站视频会优先抓取官方/AI 字幕（无需消耗转写额度）；当 B站视频无字幕或解析抖音视频时，将调用下方云端语音转写引擎。
              </p>

              <div className="space-y-1.5">
                <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">云端转写服务</label>
                <select
                  value={asrProvider}
                  onChange={(e) => handleSelectAsrProvider(e.target.value)}
                  className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 text-xs text-[#1F1E1C] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4]"
                >
                  {Object.entries(asrPresets).map(([key, preset]) => (
                    <option key={key} value={key}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </div>

              {asrProvider === 'bcut' && (
                <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-3.5 dark:border-amber-900/50 dark:bg-amber-950/20">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="space-y-1">
                      <p className="font-medium text-amber-900 dark:text-amber-200">
                        实验性免 Key 接口风险提示
                      </p>
                      <p className="text-[11px] leading-relaxed text-amber-800/85 dark:text-amber-300/80">
                        必剪（Bcut）属于非官方公开端点，无需配置 API Key 且带句级时间戳，但稳定性无法保证，可能随时因平台策略调整出现限流或失效。日常使用仍推荐硅基流动等正规云端转写服务。
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {asrProvider !== 'bcut' && (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                        ASR API Key
                      </label>
                      {settings.has_asr_api_key && !clearAsrKey && (
                        <div className="flex items-center gap-2 text-[11px] text-[#8A877F]">
                          <span>已保存：{settings.asr_api_key_masked}</span>
                          <button
                            type="button"
                            onClick={() => setClearAsrKey(true)}
                            className="text-red-500 hover:underline"
                          >
                            清除
                          </button>
                        </div>
                      )}
                    </div>
                    <input
                      type="password"
                      value={asrApiKey}
                      onChange={(e) => {
                        setAsrApiKey(e.target.value)
                        setClearAsrKey(false)
                      }}
                      placeholder={
                        settings.has_asr_api_key && !clearAsrKey
                          ? '留空保持已保存的 ASR Key'
                          : '输入 ASR API Key（输入后自动拉取可用转写模型）'
                      }
                      className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 text-xs text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">Base URL</label>
                    <input
                      type="text"
                      value={asrBaseUrl}
                      onChange={(e) => setAsrBaseUrl(e.target.value)}
                      className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-xs text-[#1F1E1C] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4]"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">转写模型</label>
                      <button
                        type="button"
                        disabled={fetchingAsrModels}
                        onClick={() =>
                          runFetchAsrModels({
                            provider: asrProvider,
                            baseUrl: asrBaseUrl,
                            apiKey: asrApiKey || undefined,
                            proxy: proxyUrl,
                            autoSelectIfEmpty: true,
                          })
                        }
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[#E6E4DD] bg-white px-2.5 py-1 text-[11px] font-medium text-[#57554F] transition-colors hover:bg-[#F4F3EE] hover:text-[#1F1E1C] disabled:opacity-50 dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#C4C2BA] dark:hover:bg-[#343432]"
                      >
                        {fetchingAsrModels ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        <span>{fetchingAsrModels ? '拉取中...' : '拉取当前可用模型'}</span>
                      </button>
                    </div>
                    <input
                      type="text"
                      value={asrModel}
                      onChange={(e) => setAsrModel(e.target.value)}
                      placeholder="输入 API Key 自动拉取，或手动填写转写模型 ID"
                      className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-xs text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                    />
                    {fetchAsrMsg && (
                      <p
                        className={`text-[11px] leading-relaxed ${
                          fetchAsrMsg.ok
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {fetchAsrMsg.text}
                      </p>
                    )}
                    {fetchedAsrModels.length > 0 ? (
                      <div className="max-h-28 overflow-y-auto rounded-xl border border-[#E6E4DD] bg-[#F4F3EE]/70 p-2.5 dark:border-[#363634] dark:bg-[#1E1E1D]/70">
                        <div className="flex flex-wrap gap-1.5">
                          {fetchedAsrModels.map((m) => {
                            const selected = asrModel.trim() === m
                            const isRec = recommendedAsrModel === m
                            return (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setAsrModel(m)}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                                  selected
                                    ? 'border-[#D97757] bg-[#D97757] text-white'
                                    : 'border-[#E6E4DD] bg-white text-[#57554F] hover:bg-[#ECEAE3] dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#C4C2BA] dark:hover:bg-[#343432]'
                                }`}
                              >
                                <span>{m}</span>
                                {isRec && (
                                  <span
                                    className={`rounded px-1 text-[10px] font-sans ${
                                      selected
                                        ? 'bg-white/20 text-white'
                                        : 'bg-[#ECEAE3] text-[#57554F] dark:bg-[#3A3A38] dark:text-[#D4D2C8]'
                                    }`}
                                  >
                                    推荐
                                  </span>
                                )}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-[#8A877F]">
                        不预设固定模型名，输入 API Key 后将自动拉取当前可用转写模型，也可点击右上角按钮刷新或手动填写。
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                        45 秒音频切片并发数
                      </label>
                      <span className="font-mono text-[#6E6C66] dark:text-[#9E9C94]">{asrConcurrency} 并发</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={5}
                      value={asrConcurrency}
                      onChange={(e) => setAsrConcurrency(Number(e.target.value))}
                      className="w-full accent-[#D97757]"
                    />
                    <p className="text-[11px] text-[#8A877F]">
                      针对纯文本返回型云端 ASR，系统会自动结合静音检测或 1 秒重叠切分约 45 秒片段并限流并发转写（建议 3~5），以保留可用时间轴。
                    </p>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'cookies' && (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                    Bilibili Cookie（可选，推荐配置以获取 AI 字幕）
                  </label>
                  {settings.has_bilibili_cookie && !clearBiliCookie && (
                    <div className="flex items-center gap-2 text-[11px] text-[#8A877F]">
                      <span>已配置</span>
                      <button
                        type="button"
                        onClick={() => setClearBiliCookie(true)}
                        className="text-red-500 hover:underline"
                      >
                        清除
                      </button>
                    </div>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={biliCookie}
                  onChange={(e) => {
                    setBiliCookie(e.target.value)
                    setClearBiliCookie(false)
                  }}
                  placeholder={
                    settings.has_bilibili_cookie && !clearBiliCookie
                      ? '留空保持已保存的 B站 Cookie，或粘贴新 Cookie 覆盖'
                      : '在浏览器登录 bilibili.com -> F12 Network -> 复制请求头中的 Cookie 字符串'
                  }
                  className="w-full resize-none rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-[11px] text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                    抖音 Cookie（遇到风控/需登录提示时配置）
                  </label>
                  {settings.has_douyin_cookie && !clearDouyinCookie && (
                    <div className="flex items-center gap-2 text-[11px] text-[#8A877F]">
                      <span>已配置</span>
                      <button
                        type="button"
                        onClick={() => setClearDouyinCookie(true)}
                        className="text-red-500 hover:underline"
                      >
                        清除
                      </button>
                    </div>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={douyinCookie}
                  onChange={(e) => {
                    setDouyinCookie(e.target.value)
                    setClearDouyinCookie(false)
                  }}
                  placeholder={
                    settings.has_douyin_cookie && !clearDouyinCookie
                      ? '留空保持已保存的抖音 Cookie，或粘贴新 Cookie 覆盖'
                      : '在浏览器登录 douyin.com -> F12 Network -> 复制请求头中的 Cookie 字符串'
                  }
                  className="w-full resize-none rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-[11px] text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                />
                <p className="text-[11px] text-[#8A877F]">
                  所有 Cookie 与 API Key 仅保存在本机 SQLite 数据库中，后端仅监听 127.0.0.1 且日志自动脱敏。
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                    默认下载视频画质（用于关键帧截图）
                  </label>
                  <select
                    value={defaultQuality}
                    onChange={(e) => setDefaultQuality(e.target.value as VideoQuality)}
                    className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 text-xs text-[#1F1E1C] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4]"
                  >
                    <option value="480p">省流 480p（默认，下载最快）</option>
                    <option value="720p">清晰 720p（推荐 PPT/教程视频）</option>
                    <option value="1080p">高清 1080p（最佳画质）</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                    单篇最多关键帧截图数
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={15}
                    value={maxScreenshots}
                    onChange={(e) => setMaxScreenshots(Math.max(1, Math.min(15, Number(e.target.value))))}
                    className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 text-xs text-[#1F1E1C] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="font-medium text-[#3D3B37] dark:text-[#D4D2C8]">
                  全局代理地址（可选，需要代理访问接口时填写）
                </label>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="例如：http://127.0.0.1:7890"
                  className="w-full rounded-xl border border-[#E6E4DD] bg-white px-3 py-2 font-mono text-xs text-[#1F1E1C] placeholder:text-[#9C9990] focus:border-[#D97757] focus:outline-none dark:border-[#3A3A38] dark:bg-[#1E1E1D] dark:text-[#ECEBE4] dark:placeholder:text-[#78766F]"
                />
              </div>
            </>
          )}

          {tab === 'cache' && (
            <div className="space-y-4">
              <p className="leading-relaxed text-[#6E6C66] dark:text-[#9E9C94]">
                每个视频任务在提取完音频与关键帧后会自动删除原始下载视频。你可以在这里查看并手动清理残留临时文件或历史截图缓存。
              </p>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[#E6E4DD] bg-white p-3.5 dark:border-[#363634] dark:bg-[#2A2A29]">
                  <p className="text-[11px] text-[#8A877F]">临时音视频缓存 (tmp/)</p>
                  <p className="mt-1 text-base font-semibold text-[#1F1E1C] dark:text-[#ECEBE4]">
                    {formatBytes(cacheStats?.tmp.bytes || 0)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#8A877F]">
                    共 {cacheStats?.tmp.files || 0} 个文件
                  </p>
                </div>
                <div className="rounded-xl border border-[#E6E4DD] bg-white p-3.5 dark:border-[#363634] dark:bg-[#2A2A29]">
                  <p className="text-[11px] text-[#8A877F]">关键帧截图 (screenshots/)</p>
                  <p className="mt-1 text-base font-semibold text-[#1F1E1C] dark:text-[#ECEBE4]">
                    {formatBytes(cacheStats?.screenshots.bytes || 0)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#8A877F]">
                    共 {cacheStats?.screenshots.files || 0} 张图片
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={clearingCache}
                  onClick={() => handleClearCache('tmp')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E6E4DD] bg-white px-3 py-1.5 text-xs font-medium text-[#3D3B37] transition-colors hover:bg-[#F4F3EE] disabled:opacity-50 dark:border-[#3A3A38] dark:bg-[#2A2A29] dark:text-[#D4D2C8] dark:hover:bg-[#343432]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>一键清理临时缓存</span>
                </button>
                <button
                  type="button"
                  disabled={clearingCache}
                  onClick={() => handleClearCache('all')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:bg-[#2A2A29] dark:text-red-400 dark:hover:bg-red-950/30"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>清空临时缓存及全部截图</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[#E6E4DD] bg-[#F4F3EE]/60 px-5 py-3 dark:border-[#363634] dark:bg-[#1E1E1D]/60">
          <div className="text-xs text-emerald-600 dark:text-emerald-400">
            {saveMessage && (
              <span className="inline-flex items-center gap-1">
                <Check className="h-3.5 w-3.5" />
                {saveMessage}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-1.5 text-xs text-[#6E6C66] transition-colors hover:bg-[#ECEAE3] hover:text-[#1F1E1C] dark:text-[#A5A39B] dark:hover:bg-[#323230] dark:hover:text-[#ECEBE4]"
            >
              关闭
            </button>
            {tab !== 'cache' && (
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#D97757] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#C66545] disabled:opacity-50"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>保存设置</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
