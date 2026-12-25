import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Loader2, MessageSquare, Send, Trash2, X } from 'lucide-react'
import { api } from '../api/client'
import type { ChatMessage } from '../types'
import { remarkCjkStrong } from '../utils/remarkCjkStrong'

interface ChatPanelProps {
  taskId: string
  onClose: () => void
}

const STARTER_PROMPTS = [
  '用三句话提炼这个视频最核心的结论',
  '视频中提到了哪些关键步骤或实操方法？',
  '有哪些值得特别注意的避坑点或争议观点？',
]

const CHAT_MD_COMPONENTS = {
  a: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-zinc-900 underline decoration-zinc-400 underline-offset-2 hover:decoration-zinc-700 dark:text-zinc-100 dark:decoration-zinc-500"
      {...props}
    >
      {children}
    </a>
  ),
  pre: ({ children, ...props }: React.HTMLAttributes<HTMLPreElement>) => (
    <pre className="max-w-full overflow-x-auto rounded-md p-2" {...props}>
      {children}
    </pre>
  ),
}

export function ChatPanel({ taskId, onClose }: ChatPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [streamingReply, setStreamingReply] = useState('')
  const [error, setError] = useState('')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let cancelled = false
    setMessages([])
    setStreamingReply('')
    setError('')
    api
      .getChatHistory(taskId)
      .then((list) => {
        if (!cancelled) setMessages(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
      abortRef.current?.abort()
    }
  }, [taskId])

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: 'smooth',
    })
  }, [messages, streamingReply])

  const sendMessage = async (text: string) => {
    const question = text.trim()
    if (!question || streaming) return

    setError('')
    setInput('')
    setMessages((prev) => [...prev, { role: 'user', content: question }])
    setStreaming(true)
    setStreamingReply('')

    const controller = new AbortController()
    abortRef.current = controller

    try {
      await api.streamChat(
        taskId,
        question,
        {
          onDelta: (chunk) => {
            setStreamingReply((prev) => prev + chunk)
          },
          onDone: (savedMsg) => {
            setMessages((prev) => [...prev, savedMsg])
            setStreamingReply('')
            setStreaming(false)
          },
          onError: (errMsg) => {
            setError(errMsg)
            setStreamingReply('')
            setStreaming(false)
          },
        },
        controller.signal
      )
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : '追问失败')
      }
      setStreaming(false)
    }
  }

  const handleClear = async () => {
    await api.clearChatHistory(taskId)
    setMessages([])
    setError('')
  }

  return (
    <section className="flex w-full shrink-0 flex-col border-t border-zinc-200/80 bg-[#FAFAFA] lg:h-[calc(100vh-3.25rem)] lg:w-[360px] lg:border-t-0 lg:border-l dark:border-zinc-800/80 dark:bg-[#18181B]">
      <div className="flex items-center justify-between border-b border-zinc-200/80 px-4 py-2.5 dark:border-zinc-800/80">
        <div className="flex items-center gap-2 text-xs font-medium text-zinc-800 dark:text-zinc-200">
          <MessageSquare className="h-3.5 w-3.5 text-zinc-500" />
          <span>基于视频内容的 AI 追问</span>
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              title="清空对话"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            title="关闭追问面板"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 space-y-3 overflow-x-hidden overflow-y-auto p-4">
        {messages.length === 0 && !streaming && (
          <div className="space-y-3 pt-4">
            <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              AI 已载入该视频的完整转写原文与笔记，你可以针对任何细节继续追问：
            </p>
            <div className="space-y-1.5">
              {STARTER_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendMessage(q)}
                  className="block w-full rounded-lg border border-zinc-200/80 bg-white px-3 py-2 text-left text-xs text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-[#141416] dark:text-zinc-300 dark:hover:border-zinc-700"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div
            key={msg.id ?? idx}
            className={`flex min-w-0 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`min-w-0 max-w-[90%] overflow-hidden rounded-xl px-3.5 py-2.5 text-xs leading-relaxed break-words [overflow-wrap:anywhere] ${
                msg.role === 'user'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border border-zinc-200/80 bg-white text-zinc-800 dark:border-zinc-800 dark:bg-[#141416] dark:text-zinc-200'
              }`}
            >
              {msg.role === 'user' ? (
                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{msg.content}</p>
              ) : (
                <div className="chat-prose prose prose-xs prose-zinc max-w-none dark:prose-invert">
                  <ReactMarkdown remarkPlugins={[remarkGfm, remarkCjkStrong]} components={CHAT_MD_COMPONENTS}>
                    {msg.content}
                  </ReactMarkdown>
                </div>
              )}
            </div>
          </div>
        ))}

        {streaming && (
          <div className="flex min-w-0 justify-start">
            <div className="min-w-0 max-w-[90%] overflow-hidden rounded-xl border border-zinc-200/80 bg-white px-3.5 py-2.5 text-xs leading-relaxed break-words [overflow-wrap:anywhere] text-zinc-800 dark:border-zinc-800 dark:bg-[#141416] dark:text-zinc-200">
              {streamingReply ? (
                <div className="chat-prose prose prose-xs prose-zinc max-w-none dark:prose-invert">
                  <ReactMarkdown remarkPlugins={[remarkGfm, remarkCjkStrong]} components={CHAT_MD_COMPONENTS}>
                    {streamingReply}
                  </ReactMarkdown>
                </div>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-zinc-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>正在思考回答...</span>
                </span>
              )}
            </div>
          </div>
        )}

        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-400">
            {error}
          </p>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          sendMessage(input)
        }}
        className="border-t border-zinc-200/80 p-3 dark:border-zinc-800/80"
      >
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                sendMessage(input)
              }
            }}
            placeholder="针对视频内容继续提问... (Enter 发送)"
            className="flex-1 resize-none rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-700 dark:bg-[#141416] dark:text-zinc-100"
          />
          <button
            type="submit"
            disabled={streaming || !input.trim()}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white transition-colors hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            title="发送"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    </section>
  )
}
