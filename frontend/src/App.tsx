import { useCallback, useEffect, useState } from 'react'
import { api } from './api/client'
import { ChatPanel } from './components/ChatPanel'
import { Header } from './components/Header'
import { NoteViewer } from './components/NoteViewer'
import { SettingsModal } from './components/SettingsModal'
import { SubmitPanel } from './components/SubmitPanel'
import { useTheme } from './hooks/useTheme'
import type { AppSettings, StyleOption, TaskDetail, TaskSummary, VideoQuality } from './types'

export default function App() {
  const { theme, toggleTheme } = useTheme()
  const [styles, setStyles] = useState<StyleOption[]>([])
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedTask, setSelectedTask] = useState<TaskDetail | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'llm' | 'asr' | 'cookies' | 'cache'>('llm')

  const loadBootstrap = useCallback(async () => {
    const [styleList, settingData, taskList] = await Promise.all([
      api.listStyles(),
      api.getSettings(),
      api.listTasks(),
    ])
    setStyles(styleList)
    setSettings(settingData)
    setTasks(taskList)
  }, [])

  useEffect(() => {
    loadBootstrap().catch(() => {})
  }, [loadBootstrap])

  // Load selected task detail
  useEffect(() => {
    if (!selectedTaskId) {
      setSelectedTask(null)
      return
    }
    let cancelled = false
    api
      .getTask(selectedTaskId)
      .then((detail) => {
        if (!cancelled) setSelectedTask(detail)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [selectedTaskId])

  const selectedIsActive = Boolean(
    selectedTaskId &&
      selectedTask &&
      selectedTask.id === selectedTaskId &&
      !['completed', 'failed'].includes(selectedTask.status)
  )

  // Real-time SSE stream for the currently viewed active task
  useEffect(() => {
    if (!selectedTaskId || !selectedIsActive) return
    const controller = new AbortController()
    let closed = false

    api
      .streamTask(
        selectedTaskId,
        {
          onSnapshot: (snap) => {
            if (closed) return
            setSelectedTask((prev) => {
              if (
                prev &&
                prev.id === snap.id &&
                !['completed', 'failed'].includes(snap.status) &&
                (prev.markdown?.length || 0) > (snap.markdown?.length || 0)
              ) {
                return { ...snap, markdown: prev.markdown }
              }
              return snap
            })
          },
          onStatus: (next) => {
            if (closed) return
            setSelectedTask((prev) => {
              if (
                prev &&
                prev.id === next.id &&
                next.status !== 'completed' &&
                next.status !== 'failed' &&
                (prev.markdown?.length || 0) > (next.markdown?.length || 0)
              ) {
                return { ...next, markdown: prev.markdown }
              }
              return next
            })
            setTasks((prevList) =>
              prevList.map((item) =>
                item.id === next.id
                  ? {
                      ...item,
                      title: next.title || item.title,
                      platform: next.platform || item.platform,
                      duration: next.duration || item.duration,
                      status: next.status,
                      progress: next.progress,
                      stage_message: next.stage_message,
                      timing: next.timing,
                    }
                  : item
              )
            )
          },
          onMarkdownDelta: (chunk) => {
            if (closed) return
            setSelectedTask((prev) => {
              if (!prev || prev.id !== selectedTaskId) return prev
              return { ...prev, markdown: (prev.markdown || '') + chunk }
            })
          },
          onDone: (finalTask) => {
            if (closed) return
            setSelectedTask(finalTask)
            api
              .listTasks()
              .then((list) => {
                if (!closed) setTasks(list)
              })
              .catch(() => {})
          },
        },
        controller.signal
      )
      .catch(() => {})

    return () => {
      closed = true
      controller.abort()
    }
  }, [selectedTaskId, selectedIsActive])

  // Poll sidebar task list while any task is running (fallback for other background tasks)
  const hasAnyActiveTask =
    selectedIsActive || tasks.some((t) => !['completed', 'failed'].includes(t.status))

  useEffect(() => {
    if (!hasAnyActiveTask) return

    const timer = window.setInterval(async () => {
      try {
        const latestList = await api.listTasks()
        setTasks(latestList)
        // If selected task finished while SSE wasn't connected, sync its detail
        if (selectedTaskId) {
          const match = latestList.find((t) => t.id === selectedTaskId)
          if (match && ['completed', 'failed'].includes(match.status)) {
            const detail = await api.getTask(selectedTaskId)
            setSelectedTask(detail)
          }
        }
      } catch {
        // ignore transient poll failures
      }
    }, 3000)

    return () => window.clearInterval(timer)
  }, [hasAnyActiveTask, selectedTaskId])

  const handleCreateTask = async (payload: {
    raw_input: string
    style: string
    custom_prompt: string
    video_quality: VideoQuality
    enable_screenshots: boolean
    enable_timestamps: boolean
  }) => {
    setSubmitting(true)
    try {
      const created = await api.createTask(payload)
      setSelectedTaskId(created.id)
      setSelectedTask(created)
      const list = await api.listTasks()
      setTasks(list)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDeleteTask = async (taskId: string) => {
    await api.deleteTask(taskId)
    const remaining = tasks.filter((t) => t.id !== taskId)
    setTasks(remaining)
    if (selectedTaskId === taskId) {
      setSelectedTaskId(null)
      setChatOpen(false)
    }
  }

  const handleGoHome = () => {
    setSelectedTaskId(null)
    setChatOpen(false)
  }

  const handleOpenSettings = (tab: 'llm' | 'asr' | 'cookies' | 'cache' = 'llm') => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }

  return (
    <div className="min-h-screen bg-white text-zinc-900 dark:bg-[#141416] dark:text-zinc-100">
      <Header
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenSettings={handleOpenSettings}
        onGoHome={handleGoHome}
        settings={settings}
      />

      <div className="flex flex-col lg:flex-row">
        <SubmitPanel
          styles={styles}
          tasks={tasks}
          selectedTaskId={selectedTaskId}
          defaultQuality={settings?.default_video_quality || '480p'}
          submitting={submitting}
          onSubmit={handleCreateTask}
          onSelectTask={(id) => setSelectedTaskId(id)}
          onDeleteTask={handleDeleteTask}
        />

        <NoteViewer
          task={selectedTask}
          settings={settings}
          chatOpen={chatOpen}
          onToggleChat={() => setChatOpen((v) => !v)}
          onOpenSettings={handleOpenSettings}
        />

        {chatOpen && selectedTask && selectedTask.status === 'completed' && (
          <ChatPanel taskId={selectedTask.id} onClose={() => setChatOpen(false)} />
        )}
      </div>

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSaved={(next) => setSettings(next)}
      />
    </div>
  )
}
