/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — End Session Edge Function          ║
 * ║                                                  ║
 * ║  1. Log session end + duration                   ║
 * ║  2. Summarize conversation (GPT-4o-mini)         ║
 * ║  3. Update person memory if applicable           ║
 * ║  4. Optionally revoke Deepgram temp key          ║
 * ╚══════════════════════════════════════════════════╝
 */

import { corsHeaders, corsResponse } from '../_shared/cors.ts';
import { getUser } from '../_shared/auth.ts';
import { logUsage } from '../_shared/usage.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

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
      durationSec = 0,
      transcript = '',
      deepgramKeyId = '',
      personName = '',
    } = body;

    // ── Log session end ──
    await logUsage({
      user_id: user.id,
      action: 'session_end',
      mode,
      duration_sec: durationSec,
      metadata: { session_id: sessionId },
    });

    // ── Revoke Deepgram temp key (optional cleanup) ──
    if (deepgramKeyId) {
      const deepgramApiKey = Deno.env.get('DEEPGRAM_API_KEY');
      const deepgramProjectId = Deno.env.get('DEEPGRAM_PROJECT_ID');
      if (deepgramApiKey && deepgramProjectId) {
        try {
          await fetch(
            `https://api.deepgram.com/v1/projects/${deepgramProjectId}/keys/${deepgramKeyId}`,
            {
              method: 'DELETE',
              headers: { Authorization: `Token ${deepgramApiKey}` },
            },
          );
        } catch (e: any) {
          console.warn('[end-session] Key revoke failed:', e?.message);
        }
      }
    }

    // ── Summarize conversation (if we have transcript) ──
    let summary = null;
    if (transcript.trim() && durationSec > 15) {
      const openaiApiKey = Deno.env.get('OPENAI_API_KEY');
      if (openaiApiKey) {
        try {
          const summaryResponse = await fetch(
            'https://api.openai.com/v1/chat/completions',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${openaiApiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                model: 'gpt-4o-mini',
                messages: [
                  {
                    role: 'system',
                    content: `Summarize this conversation. Return JSON with:
{
  "summary": "1-2 sentence summary",
  "keyTopics": ["topic1", "topic2"],
  "followUps": ["things to remember for next conversation"],
  "personFacts": ["new facts learned about the other person"],
  "personInterests": ["interests/hobbies mentioned"],
  "mood": "positive|neutral|tense|negative"
}`,
                  },
                  {
                    role: 'user',
                    content: `Mode: ${mode}\nDuration: ${Math.round(durationSec / 60)} minutes${personName ? `\nPerson: ${personName}` : ''}\n\nTranscript:\n${transcript.slice(-3000)}`,
                  },
                ],
                max_tokens: 300,
                temperature: 0.3,
                response_format: { type: 'json_object' },
              }),
            },
          );

          if (summaryResponse.ok) {
            const summaryData = await summaryResponse.json();
            const parsed = JSON.parse(
              summaryData.choices?.[0]?.message?.content || '{}',
            );
            summary = parsed;

            // Store summary in DB
            const admin = createClient(
              Deno.env.get('SUPABASE_URL') ?? '',
              Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
            );

            await admin.from('wingman_conversations').insert({
              user_id: user.id,
              session_id: sessionId,
              mode,
              duration_sec: durationSec,
              person_name: personName || null,
              summary: parsed.summary || '',
              key_topics: parsed.keyTopics || [],
              follow_ups: parsed.followUps || [],
              person_facts: parsed.personFacts || [],
              mood: parsed.mood || 'neutral',
              created_at: new Date().toISOString(),
            });

            // Update person profile if we have a name
            if (personName && (parsed.personFacts?.length || parsed.personInterests?.length)) {
              const { data: existing } = await admin
                .from('wingman_people')
                .select('*')
                .eq('user_id', user.id)
                .ilike('name', personName)
                .single();

              if (existing) {
                // Merge facts and interests
                const mergedFacts = [...new Set([...(existing.facts || []), ...(parsed.personFacts || [])])];
                const mergedInterests = [...new Set([...(existing.interests || []), ...(parsed.personInterests || [])])];
                await admin
                  .from('wingman_people')
                  .update({
                    facts: mergedFacts,
                    interests: mergedInterests,
                    last_seen: new Date().toISOString(),
                    conversation_count: (existing.conversation_count || 0) + 1,
                  })
                  .eq('id', existing.id);
              } else {
                await admin.from('wingman_people').insert({
                  user_id: user.id,
                  name: personName,
                  facts: parsed.personFacts || [],
                  interests: parsed.personInterests || [],
                  first_met: new Date().toISOString(),
                  last_seen: new Date().toISOString(),
                  conversation_count: 1,
                });
              }
            }
          }
        } catch (e: any) {
          console.error('[end-session] Summary failed:', e?.message);
        }
      }
    }

    return new Response(
      JSON.stringify({
        ok: true,
        sessionId,
        summary: summary?.summary || null,
        followUps: summary?.followUps || [],
      }),
      {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  } catch (e: any) {
    console.error('[end-session] Error:', e?.message);
    return new Response(
      JSON.stringify({ error: 'Internal server error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
