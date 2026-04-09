# Wingman AI 🎙️

**The AI that whispers what to say.**

Real-time conversation coaching through earbuds or smart glasses. Listens to conversations, understands context, and privately suggests what to say next.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Mic (Meta Glasses / Phone / AirPods)                          │
│  ↓ PCM audio stream                                            │
├─────────────────────────────────────────────────────────────────┤
│  Agent 1: Separator (TODO v2)                                   │
│  On-device voiceprint matching — who's talking? (you vs them)   │
│  Latency: ~50ms | Runs locally, no API calls                   │
├─────────────────────────────────────────────────────────────────┤
│  Agent 2: The Ear (Deepgram Nova-3)                             │
│  Streaming STT via WebSocket — live word-by-word transcript     │
│  Latency: ~150ms first word, ~674ms total                       │
│  Cost: ~$0.0043/min                                             │
├─────────────────────────────────────────────────────────────────┤
│  Agent 3: The Brain (Groq / Llama 3.3 70B)                     │
│  Mode-aware coaching — generates 1 short suggestion             │
│  Latency: ~200-300ms (sub-100ms TTFT)                           │
│  Triggered on: final utterances, debounced 800ms                │
├─────────────────────────────────────────────────────────────────┤
│  Agent 4: The Memory (GPT-4o-mini + AsyncStorage)               │
│  Background — conversation summaries, person profiles           │
│  Runs post-conversation, not on critical path                   │
├─────────────────────────────────────────────────────────────────┤
│  Output → Text overlay / TTS whisper to earbuds                 │
│  Total pipeline: ~500ms - 1.3s                                  │
└─────────────────────────────────────────────────────────────────┘
```

## Coaching Modes

| Mode | Emoji | Use Case |
|------|-------|----------|
| Social | 💬 | Casual conversations — sound informed and engaging |
| Sales | 💰 | D2D sales, cold calls — handle objections, close deals |
| Dating | ❤️ | Meeting people — be charming, ask great questions |
| Parenting | 🏠 | Tough talks with kids — empathy, de-escalation |
| Networking | 🤝 | Business events — smart questions, build connections |
| Debate | ⚡ | Arguments — counter with facts and logic |
| Interview | 💼 | Job interviews — nail every question with STAR format |

## Tech Stack

- **App:** Expo / React Native (iOS + Android)
- **STT:** Deepgram Nova-3 (streaming WebSocket)
- **LLM:** Groq (Llama 3.3 70B, sub-100ms TTFT)
- **Memory:** GPT-4o-mini (post-conversation summaries)
- **Storage:** AsyncStorage (person profiles, conversation logs)
- **Audio:** Reuses Hola D2D audio pipeline (Meta glasses routing)

## API Keys Required

1. **Deepgram** — deepgram.com (free $200 credit to start)
2. **Groq** — console.groq.com (free tier available)
3. **OpenAI** — optional, for conversation memory features

## Project Structure

```
apps/wingman/
├── App.tsx                    # Main UI
├── src/
│   ├── agents/
│   │   ├── deepgram-ear.ts    # Agent 2: Streaming STT
│   │   ├── groq-brain.ts      # Agent 3: LLM suggestions
│   │   └── pipeline.ts        # Orchestrator (connects all agents)
│   ├── coaching/
│   │   └── modes.ts           # 7 coaching mode prompts
│   ├── config/
│   │   └── index.ts           # API keys, settings
│   ├── memory/
│   │   └── store.ts           # Agent 4: Conversation memory
│   ├── speech/                # (imported from Hola D2D)
│   └── ui/                    # Shared components (TODO)
├── assets/
├── plugins/
├── app.json
└── package.json
```

## TODO — v0.1 (Working Demo)

- [x] Project scaffolding + architecture
- [x] Deepgram streaming STT integration
- [x] Groq Brain with coaching mode prompts
- [x] Pipeline orchestrator connecting agents
- [x] 7 coaching modes with detailed prompts
- [x] Conversation memory system
- [x] UI with mode selector, live transcript, suggestion cards
- [ ] Audio capture bridge (connect phone mic → Deepgram WebSocket)
- [ ] Port audio routing from Hola (Meta glasses support)
- [ ] Persist API keys to AsyncStorage
- [ ] Offline fallback (local Whisper STT)
- [ ] Test with real conversation

## TODO — v0.2 (Polish)

- [ ] Agent 1: Voice separator (on-device voiceprint)
- [ ] Silent Ask mode (double-tap or sub-whisper trigger)
- [ ] Post-conversation scoreboard
- [ ] Person recognition (tie into Meta glasses camera)
- [ ] Community mode marketplace
- [ ] EAS build setup + TestFlight
