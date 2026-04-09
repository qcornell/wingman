/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — Start Session Edge Function        ║
 * ║                                                  ║
 * ║  1. Verify user auth                             ║
 * ║  2. Check usage limits                           ║
 * ║  3. Mint a short-lived Deepgram temp key         ║
 * ║  4. Return session config to the app             ║
 * ╚══════════════════════════════════════════════════╝
 */

import { corsHeaders, corsResponse } from '../_shared/cors.ts';
import { getUser } from '../_shared/auth.ts';
import { logUsage, checkUsageLimits } from '../_shared/usage.ts';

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
    const body = await req.json().catch(() => ({}));
    const mode = body.mode || 'social';

    // ── Check usage limits ──
    const limits = await checkUsageLimits(user.id);
    if (!limits.allowed) {
      return new Response(
        JSON.stringify({
          error: 'Usage limit reached',
          suggestionsUsed: limits.suggestionsUsed,
          suggestionsLimit: limits.suggestionsLimit,
        }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // ── Mint temporary Deepgram key ──
    const deepgramApiKey = Deno.env.get('DEEPGRAM_API_KEY');
    const deepgramProjectId = Deno.env.get('DEEPGRAM_PROJECT_ID');

    if (!deepgramApiKey || !deepgramProjectId) {
      console.error('[start-session] Missing Deepgram env vars');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    // Create a scoped temporary key with 30-minute expiration
    const dgResponse = await fetch(
      `https://api.deepgram.com/v1/projects/${deepgramProjectId}/keys`,
      {
        method: 'POST',
        headers: {
          Authorization: `Token ${deepgramApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          comment: `wingman-${user.id.slice(0, 8)}-${Date.now()}`,
          scopes: ['usage:write'], // Only what's needed for streaming STT
          time_to_live_in_seconds: 1800, // 30 minutes
          tags: ['wingman', 'temp'],
        }),
      },
    );

    if (!dgResponse.ok) {
      const errText = await dgResponse.text();
      console.error('[start-session] Deepgram key creation failed:', dgResponse.status, errText);
      return new Response(
        JSON.stringify({ error: 'Failed to create session credentials' }),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const dgKey = await dgResponse.json();

    // ── Generate session ID ──
    const sessionId = crypto.randomUUID();

    // ── Log usage ──
    await logUsage({
      user_id: user.id,
      action: 'session_start',
      mode,
      metadata: { session_id: sessionId },
    });

    // ── Return session config ──
    return new Response(
      JSON.stringify({
        sessionId,
        deepgramToken: dgKey.key,
        deepgramKeyId: dgKey.api_key_id, // For cleanup if needed
        mode,
        limits: {
          suggestionsUsed: limits.suggestionsUsed,
          suggestionsLimit: limits.suggestionsLimit,
          suggestionsRemaining: limits.suggestionsLimit - limits.suggestionsUsed,
        },
        expiresAt: new Date(Date.now() + 1800 * 1000).toISOString(),
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  } catch (e: any) {
    console.error('[start-session] Error:', e?.message);
    return new Response(
      JSON.stringify({ error: 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
