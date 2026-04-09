/**
 * Usage tracking — records API calls per user for billing/limits
 */
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

function getAdminClient(): SupabaseClient {
  return createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  );
}

export interface UsageRecord {
  user_id: string;
  action: 'session_start' | 'suggestion' | 'session_end';
  mode?: string;
  duration_sec?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Log a usage event
 */
export async function logUsage(record: UsageRecord): Promise<void> {
  const admin = getAdminClient();
  const { error } = await admin.from('wingman_usage').insert({
    ...record,
    created_at: new Date().toISOString(),
  });
  if (error) {
    console.error('[usage] Log failed:', error.message);
  }
}

/**
 * Check if user is within their usage limits
 * Returns remaining suggestion credits for this billing period
 */
export async function checkUsageLimits(userId: string): Promise<{
  allowed: boolean;
  suggestionsUsed: number;
  suggestionsLimit: number;
}> {
  const admin = getAdminClient();

  // Count suggestions this month
  const startOfMonth = new Date();
  startOfMonth.setDate(1);
  startOfMonth.setHours(0, 0, 0, 0);

  const { count, error } = await admin
    .from('wingman_usage')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('action', 'suggestion')
    .gte('created_at', startOfMonth.toISOString());

  const suggestionsUsed = count ?? 0;

  // Look up user's plan (default: free = 50 suggestions/month)
  const { data: profile } = await admin
    .from('wingman_profiles')
    .select('plan, suggestion_limit')
    .eq('user_id', userId)
    .single();

  const suggestionsLimit = profile?.suggestion_limit ?? 50; // Free tier default

  return {
    allowed: suggestionsUsed < suggestionsLimit,
    suggestionsUsed,
    suggestionsLimit,
  };
}
