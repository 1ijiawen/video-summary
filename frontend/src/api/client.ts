import type {
  AppSettings,
  CacheStats,
  ChatMessage,
  StyleOption,
  TaskDetail,
  TaskSummary,
  VideoQuality,
} from '../types'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  })
  if (!resp.ok) {
    let detail = `请求失败 (${resp.status})`
    try {
      const data = await resp.json()
      if (data?.detail) detail = String(data.detail)
    } catch {
      // ignore parse error
    }
    throw new Error(detail)
  }
  return resp.json() as Promise<T>
}

export const api = {
  async listStyles(): Promise<StyleOption[]> {
    const data = await request<{ styles: StyleOption[] }>('/api/styles')
    return data.styles
  },

  async listTasks(): Promise<TaskSummary[]> {
    const data = await request<{ tasks: TaskSummary[] }>('/api/tasks')
    return data.tasks
  },

  async getTask(taskId: string): Promise<TaskDetail> {
    const data = await request<{ task: TaskDetail }>(`/api/tasks/${taskId}`)
    return data.task
  },

  async createTask(payload: {
    raw_input: string
    style: string
    custom_prompt: string
    video_quality: VideoQuality
    enable_screenshots: boolean
    enable_timestamps: boolean
  }): Promise<TaskDetail> {
    const data = await request<{ task: TaskDetail }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
    return data.task
  },

  async deleteTask(taskId: string): Promise<void> {
    await request(`/api/tasks/${taskId}`, { method: 'DELETE' })
  },

  getExportUrl(taskId: string, format: 'md' | 'md_embed' | 'zip'): string {
    return `/api/tasks/${taskId}/export?format=${format}`
  },

  async streamTask(
    taskId: string,
    callbacks: {
      onSnapshot?: (task: TaskDetail) => void
      onStatus?: (task: TaskDetail) => void
      onMarkdownDelta?: (content: string) => void
      onDone?: (task: TaskDetail) => void
    },
    signal?: AbortSignal
  ): Promise<void> {
    const resp = await fetch(`/api/tasks/${taskId}/stream`, {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal,
    })
    if (!resp.ok || !resp.body) return

    const reader = resp.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split('\n\n')
      buffer = events.pop() || ''

      for (const rawEvent of events) {
        const lines = rawEvent.split('\n')
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          const dataStr = line.slice(5).trim()
          if (!dataStr) continue
          try {
            const parsed = JSON.parse(dataStr)
            if (parsed.type === 'snapshot' && parsed.task) {
              callbacks.onSnapshot?.(parsed.task as TaskDetail)
            } else if (parsed.type === 'status' && parsed.task) {
              callbacks.onStatus?.(parsed.task as TaskDetail)
            } else if (parsed.type === 'markdown_delta' && parsed.content) {
              callbacks.onMarkdownDelta?.(String(parsed.content))
            } else if (parsed.type === 'done' && parsed.task) {
              callbacks.onDone?.(parsed.task as TaskDetail)
            }
          } catch {
            // ignore malformed frame
          }
        }
      }
    }
  },

  async getChatHistory(taskId: string): Promise<ChatMessage[]> {
    const data = await request<{ messages: ChatMessage[] }>(`/api/tasks/${taskId}/chat`)
    return data.messages
  },

  async clearChatHistory(taskId: string): Promise<void> {
    await request(`/api/tasks/${taskId}/chat`, { method: 'DELETE' })
  },

  async streamChat(
    taskId: string,
    message: string,
    callbacks: {
      onDelta: (text: string) => void
      onDone: (msg: ChatMessage) => void
      onError: (err: string) => void
    },
    signal?: AbortSignal
  ): Promise<void> {
    const resp = await fetch(`/api/tasks/${taskId}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      signal,
    })

    if (!resp.ok || !resp.body) {
      let msg = `请求失败 (${resp.status})`
      try {
        const err = await resp.json()
        if (err?.detail) msg = String(err.detail)
      } catch {
        // ignore
      }
      callbacks.onError(msg)
      return
    }

    const reader = resp.body.getReader()
    const decoder = new TextDecoder('utf-8')
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split('\n\n')
      buffer = events.pop() || ''

      for (const rawEvent of events) {
        const lines = rawEvent.split('\n')
        for (const line of lines) {
          if (!line.startsWith('data:')) continue
          const dataStr = line.slice(5).trim()
          if (!dataStr) continue
          try {
            const parsed = JSON.parse(dataStr)
            if (parsed.type === 'delta' && parsed.content) {
              callbacks.onDelta(String(parsed.content))
            } else if (parsed.type === 'done' && parsed.message) {
              callbacks.onDone(parsed.message as ChatMessage)
            } else if (parsed.type === 'error') {
              callbacks.onError(String(parsed.message || 'AI 追问出现异常'))
            }
          } catch {
            // ignore malformed frame
          }
        }
      }
    }
  },

  async getSettings(): Promise<AppSettings> {
    const data = await request<{ settings: AppSettings }>('/api/settings')
    return data.settings
  },

  async updateSettings(payload: Record<string, unknown>): Promise<AppSettings> {
    const data = await request<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    })
    return data.settings
  },

  async testLLM(payload: {
    provider?: string
    base_url?: string
    api_key?: string
    model?: string
    proxy_url?: string
  }): Promise<{ ok: boolean; reply?: string; error?: string }> {
    return request('/api/settings/test-llm', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  async fetchModels(payload: {
    provider?: string
    base_url?: string
    api_key?: string
    proxy_url?: string
  }): Promise<{
    ok: boolean
    models: string[]
    recommended?: string
    filtered_out_count?: number
    error?: string
  }> {
    return request('/api/settings/fetch-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  async fetchAsrModels(payload: {
    provider?: string
    base_url?: string
    api_key?: string
    proxy_url?: string
  }): Promise<{
    ok: boolean
    models: string[]
    recommended?: string
    error?: string
  }> {
    return request('/api/settings/fetch-asr-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  async getCacheStats(): Promise<CacheStats> {
    return request<CacheStats>('/api/settings/cache')
  },

  async clearCache(scope: 'tmp' | 'all'): Promise<{ ok: boolean; stats: CacheStats }> {
    return request('/api/settings/cache/clear', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    })
  },
}
