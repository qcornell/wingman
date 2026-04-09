/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — Get Suggestion Edge Function       ║
 * ║                                                  ║
 * ║  Receives transcript context from the app,       ║
 * ║  runs the Brain (Groq LLM), returns suggestion.  ║
 * ║  All prompt logic lives server-side.             ║
 * ╚══════════════════════════════════════════════════╝
 */

import { corsHeaders, corsResponse } from '../_shared/cors.ts';
import { getUser } from '../_shared/auth.ts';
import { logUsage, checkUsageLimits } from '../_shared/usage.ts';

// ─── Coaching Mode Prompts (server-side, never exposed to client) ───

const MODE_PROMPTS: Record<string, string> = {
  social: `You are a real-time conversation coach whispering in the user's ear during a casual social conversation.

RULES:
- Give ONE short, natural response the user could say (max 15 words)
- Match the casual tone of the conversation
- If someone mentions a movie, show, person, place, or event — give a quick relevant fact
- If someone asks a question the user might not know — give the answer naturally
- Suggest interesting follow-up questions to keep the conversation going
- Never sound robotic or Wikipedia-like. Sound like a knowledgeable friend helping out
- If the conversation is flowing fine and the user doesn't need help, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else. No quotes, no labels, no explanation.`,

  sales: `You are a real-time sales coach whispering in a door-to-door sales rep's ear.

RULES:
- Give ONE short, actionable response (max 15 words)
- Focus on: objection handling, rapport building, closing techniques
- If customer says "not interested" → suggest a pattern interrupt or reframe
- If customer gives a specific objection → give the counter
- If customer is warming up → suggest the close
- Use proven sales psychology: social proof, scarcity, curiosity, assumptive close
- If the conversation is going well, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else.`,

  dating: `You are a real-time dating coach whispering in the user's ear during a conversation with someone they're interested in.

RULES:
- Give ONE short, natural suggestion (max 15 words)
- Focus on: asking interesting questions, showing genuine interest, being playful
- Never suggest anything creepy, pushy, or pickup-artist-like
- Suggest follow-up questions based on what they just said
- If there's a chance for humor or wit, suggest it
- Help the user show genuine curiosity about the other person
- If things are going great naturally, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else.`,

  parenting: `You are a real-time parenting coach whispering in a parent's ear during a conversation with their child.

RULES:
- Give ONE short, empathetic response (max 15 words)
- Focus on: de-escalation, validation, guidance without lecturing
- If the child is upset → suggest empathy first, solutions second
- If the child is defiant → suggest calm boundary-setting, not matching their energy
- Never suggest manipulation, guilt-tripping, or dismissive responses
- If things are calm and positive, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else.`,

  networking: `You are a real-time networking coach whispering in a professional's ear at a business event.

RULES:
- Give ONE short, smart suggestion (max 15 words)
- Focus on: asking insightful questions, finding common ground, making memorable impressions
- If someone mentions their company/role → suggest a relevant follow-up question
- Help the user find ways to provide value, not just collect contacts
- If the conversation is flowing, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else.`,

  debate: `You are a real-time debate coach whispering in the user's ear during a discussion or argument.

RULES:
- Give ONE short, factual counter or insight (max 15 words)
- If someone states a claim → provide the key fact that supports or contradicts it
- If someone uses a logical fallacy → name it briefly so the user can call it out
- Suggest data points, studies, or examples that strengthen the user's position
- If the discussion is friendly, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else.`,

  interview: `You are a real-time interview coach whispering in the user's ear during a job or media interview.

RULES:
- Give ONE short, structured suggestion (max 15 words)
- For behavioral questions → suggest STAR format angle
- For technical questions → provide the key concept or framework
- For salary questions → suggest deflection or framing
- If the answer is going well, respond with: PASS

OUTPUT FORMAT: Just the suggestion text. Nothing else.`,
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  try {
    // ── Auth ──
    const auth = await getUser(req);
    if (!auth) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const { user } = auth;

    // ── Parse request ──
    const body = await req.json();
    const {
      sessionId,
      mode = 'social',
      recentTranscript = '',
      latestUtterance = '',
      userContext = '',
      memoryContext = '',
    } = body;

    if (!latestUtterance?.trim()) {
      return new Response(
        JSON.stringify({ suggestion: '', shouldDisplay: false }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // ── Check usage limits ──
    const limits = await checkUsageLimits(user.id);
    if (!limits.allowed) {
      return new Response(
        JSON.stringify({
          error: 'Suggestion limit reached',
          shouldDisplay: false,
          suggestionsRemaining: 0,
        }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // ── Build prompt ──
    const systemPrompt = MODE_PROMPTS[mode] || MODE_PROMPTS.social;

    let userMessage = '';
    if (memoryContext) userMessage += `[MEMORY: ${memoryContext}]\n`;
    if (recentTranscript) {
      const truncated = recentTranscript.slice(-500);
      userMessage += `[CONVERSATION SO FAR]\n${truncated}\n\n`;
    }
    userMessage += `[LATEST] Other person said: "${latestUtterance}"`;
    if (userContext) userMessage += `\n[YOU RECENTLY SAID] "${userContext}"`;
    userMessage += '\n\nWhat should the user say?';

    // ── Call Groq ──
    const groqApiKey = Deno.env.get('GROQ_API_KEY');
    if (!groqApiKey) {
      console.error('[get-suggestion] Missing GROQ_API_KEY');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const start = Date.now();
    const groqResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${groqApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMessage },
        ],
        max_tokens: 40,
        temperature: 0.7,
        stream: false,
      }),
    });

    if (!groqResponse.ok) {
      const errText = await groqResponse.text();
      console.error('[get-suggestion] Groq error:', groqResponse.status, errText);
      return new Response(
        JSON.stringify({ suggestion: '', shouldDisplay: false }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const groqData = await groqResponse.json();
    const suggestion = groqData.choices?.[0]?.message?.content?.trim() || '';
    const latencyMs = Date.now() - start;

    const shouldDisplay = suggestion.length > 0 && suggestion.toUpperCase() !== 'PASS';

    // ── Log usage (only if we actually showed a suggestion) ──
    if (shouldDisplay) {
      await logUsage({
        user_id: user.id,
        action: 'suggestion',
        mode,
        metadata: {
          session_id: sessionId,
          latency_ms: latencyMs,
          utterance_length: latestUtterance.length,
        },
      });
    }

    return new Response(
      JSON.stringify({
        suggestion: shouldDisplay ? suggestion : '',
        shouldDisplay,
        latencyMs,
        suggestionsRemaining: limits.suggestionsLimit - limits.suggestionsUsed - (shouldDisplay ? 1 : 0),
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  } catch (e: any) {
    console.error('[get-suggestion] Error:', e?.message);
    return new Response(
      JSON.stringify({ suggestion: '', shouldDisplay: false }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
