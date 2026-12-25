export type Platform = 'bilibili' | 'douyin' | ''
export type VideoQuality = '480p' | '720p' | '1080p'
export type TaskStatus =
  | 'pending'
  | 'parsing'
  | 'downloading'
  | 'transcribing'
  | 'summarizing'
  | 'screenshotting'
  | 'completed'
  | 'failed'

export interface TranscriptSegment {
  start: number
  end: number
  text: string
}

export interface ScreenshotItem {
  timestamp: number
  label: string
  filename: string
  url: string
}

export interface StageTiming {
  key: string
  label: string
  duration_sec: number
}

export interface TaskTiming {
  started_at?: string
  total_sec?: number
  stages?: StageTiming[]
}

export interface TaskSummary {
  id: string
  url: string
  platform: Platform
  video_id: string
  page_num: number
  title: string
  author: string
  cover_url: string
  duration: number
  style: string
  video_quality: VideoQuality
  enable_screenshots: boolean
  enable_timestamps: boolean
  status: TaskStatus
  progress: number
  stage_message: string
  error_code: string
  error_message: string
  transcript_source: string
  timing?: TaskTiming
  llm_provider: string
  llm_model: string
  created_at: string
  updated_at: string
}

export interface TaskDetail extends TaskSummary {
  raw_input: string
  custom_prompt: string
  transcript: TranscriptSegment[]
  markdown: string
  screenshots: ScreenshotItem[]
}

export interface StyleOption {
  id: string
  name: string
  description: string
}

export interface ChatMessage {
  id?: number
  task_id?: string
  role: 'user' | 'assistant'
  content: string
  created_at?: string
}

export interface LLMProviderPreset {
  name: string
  base_url: string
  default_model: string
  models: string[]
}

export interface ASRProviderPreset {
  name: string
  base_url: string
  default_model: string
  supports_verbose_json: boolean
  experimental?: boolean
}

export interface LLMProviderConfigState {
  base_url: string
  model: string
  has_api_key: boolean
  api_key_masked: string
}

export interface AppSettings {
  llm_provider: string
  llm_base_url: string
  llm_model: string
  has_llm_api_key: boolean
  llm_api_key_masked: string
  llm_provider_configs: Record<string, LLMProviderConfigState>
  asr_provider: string
  asr_base_url: string
  asr_model: string
  has_asr_api_key: boolean
  asr_api_key_masked: string
  asr_concurrency: number
  bcut_experimental_enabled: boolean
  has_bilibili_cookie: boolean
  bilibili_cookie_masked: string
  has_douyin_cookie: boolean
  douyin_cookie_masked: string
  proxy_url: string
  default_video_quality: VideoQuality
  default_summary_style: string
  max_screenshots: number
  presets: {
    llm_providers: Record<string, LLMProviderPreset>
    asr_providers: Record<string, ASRProviderPreset>
  }
}

export interface CacheStats {
  tmp: { bytes: number; files: number }
  screenshots: { bytes: number; files: number }
  total_bytes: number
}
