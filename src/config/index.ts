/**
 * Wingman AI — Configuration
 * 
 * API keys and endpoints for the multi-agent pipeline.
 * In production, these would come from secure storage / env vars.
 */

export const Config = {
  // ─── Deepgram (Agent 2: The Ear — streaming STT) ───
  // ~150ms first-word latency, ~674ms total
  deepgram: {
    apiKey: '', // Set via settings screen or env
    wsUrl: 'wss://api.deepgram.com/v1/listen',
    model: 'nova-3', // Latest, fastest model
    language: 'en',
    encoding: 'linear16',
    sampleRate: 16000,
    channels: 1,
    // Smart formatting for better readability
    smartFormat: true,
    // Interim results for live transcript
    interimResults: true,
    // Utterance end detection
    utteranceEndMs: 1200,
    // Voice activity detection
    vadEvents: true,
  },

  // ─── Groq (Agent 3: The Brain — ultra-fast LLM) ───
  // sub-100ms TTFT, ~200-300ms for short responses
  groq: {
    apiKey: '', // Set via settings screen or env
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile', // Fast + smart
    maxTokens: 40, // Keep responses SHORT
    temperature: 0.7,
  },

  // ─── OpenAI (Agent 4: The Memory — background processing) ───
  // GPT-4o-mini for post-conversation summaries
  openai: {
    apiKey: '', // Set via settings screen or env
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    maxTokens: 200,
  },

  // ─── Pipeline Settings ───
  pipeline: {
    // Minimum confidence to trigger the Brain
    triggerThreshold: 0.6,
    // Don't fire Brain more than once per N ms
    brainCooldownMs: 2000,
    // Max conversation context to send to Brain (characters)
    maxContextChars: 500,
    // Whether to auto-suggest or wait for user trigger
    autoSuggest: true,
  },

  // ─── Audio Settings ───
  audio: {
    sampleRate: 16000,
    channels: 1,
    bitsPerSample: 16,
  },
} as const;

// Mutable runtime config (set from settings screen)
export const RuntimeConfig = {
  deepgramApiKey: '',
  groqApiKey: '',
  openaiApiKey: '',
  geminiApiKey: '',
  activeMode: 'social' as CoachingMode,
  outputMode: 'text' as 'text' | 'whisper',
  userName: '',
  /** 'cloud' = use backend (production), 'local' = direct API keys (dev/BYO) */
  pipelineMode: 'cloud' as 'cloud' | 'local' | 'gemini',
};

// ─── Supabase (public, safe to embed) ───
export const SupabaseConfig = {
  url: 'https://bozoiqestwopczjaxnlu.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJvem9pcWVzdHdvcGN6amF4bmx1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjQwOTY3NjIsImV4cCI6MjA3OTY3Mjc2Mn0.0yTK8YglmsXPc4IqfVvojJ9DVLwMoGnburhfDA9C_Xg',
};

export type CoachingMode = 
  | 'social'
  | 'sales'
  | 'dating'
  | 'parenting'
  | 'networking'
  | 'debate'
  | 'interview';

export function setApiKeys(keys: {
  deepgram?: string;
  groq?: string;
  openai?: string;
  gemini?: string;
  deepgramKey?: string;
  groqKey?: string;
  openaiKey?: string;
  geminiKey?: string;
}) {
  const dg = keys.deepgram || keys.deepgramKey;
  const gq = keys.groq || keys.groqKey;
  const oa = keys.openai || keys.openaiKey;
  const gm = keys.gemini || keys.geminiKey;
  if (dg) RuntimeConfig.deepgramApiKey = dg;
  if (gq) RuntimeConfig.groqApiKey = gq;
  if (oa) RuntimeConfig.openaiApiKey = oa;
  if (gm) RuntimeConfig.geminiApiKey = gm;
}
