/**
 * Shared auth helper — verifies Supabase JWT and returns user
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export async function getUser(req: Request) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.replace('Bearer ', '');

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    {
      global: { headers: { Authorization: `Bearer ${token}` } },
    },
  );

  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return null;

  return { user, supabase, token };
}
