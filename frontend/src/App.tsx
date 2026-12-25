import { useCallback, useEffect, useState } from 'react'
import { api } from './api/client'
import { HomeComposer } from './components/HomeComposer'
import { NoteViewer } from './components/NoteViewer'
import { SettingsModal } from './components/SettingsModal'
import { Sidebar } from './components/Sidebar'
import { useTheme } from './hooks/useTheme'
import type { AppSettings, StyleOption, TaskDetail, TaskSummary, VideoQuality } from './types'

const SIDEBAR_STORAGE_KEY = 'vs-sidebar-collapsed'

export default function App() {
  const { theme, toggleTheme } = useTheme()
  const [styles, setStyles] = useState<StyleOption[]>([])
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [tasks, setTasks] = useState<TaskSummary[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [selectedTask, setSelectedTask] = useState<TaskDetail | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'llm' | 'asr' | 'cookies' | 'cache'>('llm')
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })

  const handleToggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0')
      } catch {
        // ignore
      }
      return next
    })
  }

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
    }
  }

  const handleGoHome = () => {
    setSelectedTaskId(null)
  }

  const handleOpenSettings = (tab: 'llm' | 'asr' | 'cookies' | 'cache' = 'llm') => {
    setSettingsTab(tab)
    setSettingsOpen(true)
  }

  return (
    <div className="flex h-screen overflow-hidden bg-[#FAF9F5] text-[#1F1E1C] dark:bg-[#212121] dark:text-[#ECEBE4]">
      <Sidebar
        tasks={tasks}
        selectedTaskId={selectedTaskId}
        settings={settings}
        theme={theme}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        onToggleCollapse={handleToggleSidebarCollapse}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onToggleTheme={toggleTheme}
        onNewSummary={handleGoHome}
        onSelectTask={(id) => setSelectedTaskId(id)}
        onDeleteTask={handleDeleteTask}
        onOpenSettings={handleOpenSettings}
      />

      {selectedTask ? (
        <NoteViewer
          task={selectedTask}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onOpenSettings={handleOpenSettings}
        />
      ) : (
        <HomeComposer
          styles={styles}
          settings={settings}
          defaultQuality={settings?.default_video_quality || '480p'}
          submitting={submitting}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onOpenSettings={handleOpenSettings}
          onSubmit={handleCreateTask}
        />
      )}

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
