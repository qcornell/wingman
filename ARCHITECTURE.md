# Wingman AI — Architecture

## The Flow (Cloud Mode — Production)

```
┌─────────────────────────────────────────────────────────┐
│  PHONE                                                  │
│                                                         │
│  1. User opens app, signs in (Supabase Auth)            │
│  2. Selects coaching mode, slides to start              │
│  3. App calls → start-session (our backend)             │
│     ← Gets temp Deepgram token + session ID             │
│                                                         │
│  4. Mic → Native Module → PCM chunks (base64)           │
│     ↓                                                   │
│  5. Audio streams DIRECTLY → Deepgram (temp token)      │
│     ← Live transcript (WebSocket)                       │
│                                                         │
│  6. On final utterance (800ms debounce):                │
│     App calls → get-suggestion (our backend)            │
│     Backend → Groq Brain (server-side prompts)          │
│     ← Suggestion text + latency                         │
│                                                         │
│  7. Suggestion displays as card on screen               │
│                                                         │
│  8. User slides left to stop:                           │
│     App calls → end-session (our backend)               │
│     Backend → Revoke Deepgram key                       │
│     Backend → GPT-4o-mini summarizes conversation       │
│     Backend → Store summary + person facts in DB        │
└─────────────────────────────────────────────────────────┘
```

## Key Architecture Decisions

### Why temp tokens for audio?
- Audio = huge bandwidth. Don't want it flowing through our servers.
- Phone → Deepgram directly = minimum latency (~150ms first word)
- Temp key expires in 30 min = secure even if decompiled

### Why server-side Brain?
- We own the prompts = can improve without app updates
- We control billing/limits per user
- We can A/B test different models or prompt strategies
- User never sees API keys

### Two Pipeline Modes
- **Cloud** (default): Backend handles auth, Deepgram tokens, Brain, memory
- **Local/BYO Keys**: Direct API calls, for developers or users who want control

## Supabase Tables
- `wingman_profiles` — user plans + suggestion limits
- `wingman_usage` — every session start, suggestion, session end
- `wingman_conversations` — AI-generated summaries per conversation
- `wingman_people` — remembered person profiles (facts, interests)

## Edge Functions
- `start-session` — Auth → usage check → mint Deepgram temp key
- `get-suggestion` — Auth → transcript in → Groq Brain → suggestion out
- `end-session` — Revoke key → GPT summary → store to DB

## Required Env Vars (Supabase Edge Function Secrets)
- `DEEPGRAM_API_KEY` + `DEEPGRAM_PROJECT_ID`
- `GROQ_API_KEY`
- `OPENAI_API_KEY`
- (SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY are auto-injected)
