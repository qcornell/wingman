/**
 * Agent 3: The Brain — Groq Ultra-Fast LLM
 * 
 * Takes conversation context + coaching mode and generates
 * a short, actionable suggestion in ~200-300ms.
 * 
 * Performance: sub-100ms TTFT on Groq LPU
 * Cost: ~$0.0003/call (short prompts + short responses)
 */

import { Config, RuntimeConfig } from '../config';
import { getModeConfig } from '../coaching/modes';

export interface BrainInput {
  /** Last few lines of transcript (keep short!) */
  recentTranscript: string;
  /** What the other person just said */
  latestUtterance: string;
  /** Optional: what the user said recently */
  userContext?: string;
  /** Optional: person memory context */
  memoryContext?: string;
}

export interface BrainOutput {
  suggestion: string;
  shouldDisplay: boolean;
  latencyMs: number;
}

let lastCallTime = 0;

/**
 * Ask the Brain for a suggestion.
 * Returns PASS if the AI thinks no help is needed.
 */
export async function askBrain(input: BrainInput): Promise<BrainOutput> {
  const start = Date.now();
  
  // Cooldown check
  const timeSinceLastCall = start - lastCallTime;
  if (timeSinceLastCall < Config.pipeline.brainCooldownMs) {
    return { suggestion: '', shouldDisplay: false, latencyMs: 0 };
  }
  lastCallTime = start;

  const apiKey = RuntimeConfig.groqApiKey;
  if (!apiKey) {
    console.error('[brain] No Groq API key configured');
    return { suggestion: '', shouldDisplay: false, latencyMs: 0 };
  }

  const mode = getModeConfig(RuntimeConfig.activeMode);

  // Build the user message — keep it minimal for speed
  let userMessage = '';
  
  if (input.memoryContext) {
    userMessage += `[MEMORY: ${input.memoryContext}]\n`;
  }
  
  if (input.recentTranscript) {
    // Truncate to max context size
    const truncated = input.recentTranscript.slice(-Config.pipeline.maxContextChars);
    userMessage += `[CONVERSATION SO FAR]\n${truncated}\n\n`;
  }

  userMessage += `[LATEST] Other person said: "${input.latestUtterance}"`;

  if (input.userContext) {
    userMessage += `\n[YOU RECENTLY SAID] "${input.userContext}"`;
  }

  userMessage += '\n\nWhat should the user say?';

  try {
    const response = await fetch(`${Config.groq.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: Config.groq.model,
        messages: [
          { role: 'system', content: mode.systemPrompt },
          { role: 'user', content: userMessage },
        ],
        max_tokens: Config.groq.maxTokens,
        temperature: Config.groq.temperature,
        // No streaming — we want the full response fast
        stream: false,
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      console.error('[brain] Groq error:', response.status, err);
      return { suggestion: '', shouldDisplay: false, latencyMs: Date.now() - start };
    }

    const data = await response.json();
    const suggestion = data.choices?.[0]?.message?.content?.trim() || '';
    const latencyMs = Date.now() - start;

    console.log(`[brain] "${suggestion}" (${latencyMs}ms, mode: ${mode.id})`);

    // Check if AI said PASS (no help needed)
    const shouldDisplay = suggestion.length > 0 && suggestion.toUpperCase() !== 'PASS';

    return {
      suggestion: shouldDisplay ? suggestion : '',
      shouldDisplay,
      latencyMs,
    };
  } catch (e: any) {
    console.error('[brain] Request failed:', e?.message);
    return { suggestion: '', shouldDisplay: false, latencyMs: Date.now() - start };
  }
}

/**
 * Quick fact lookup — lighter weight call for simple factual queries
 */
export async function quickFact(query: string): Promise<string> {
  const apiKey = RuntimeConfig.groqApiKey;
  if (!apiKey) return '';

  try {
    const response = await fetch(`${Config.groq.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: Config.groq.model,
        messages: [
          {
            role: 'system',
            content: 'Give a brief factual answer in max 10 words. No explanation.',
          },
          { role: 'user', content: query },
        ],
        max_tokens: 20,
        temperature: 0.3,
      }),
    });

    if (!response.ok) return '';
    const data = await response.json();
    return data.choices?.[0]?.message?.content?.trim() || '';
  } catch {
    return '';
  }
}
