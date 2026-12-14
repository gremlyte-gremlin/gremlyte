export const PRESETS = ['Claude Code', 'Pi', 'Gemini CLI', 'Codex', 'n8n', 'Custom'] as const;
export const SOURCE_LABELS = {
  ingest: 'Ingest', openclaw: 'OpenClaw', paperclip: 'Paperclip', 'redis-alerts': 'Redis alerts',
} as const;
export type SourceKind = keyof typeof SOURCE_LABELS;
