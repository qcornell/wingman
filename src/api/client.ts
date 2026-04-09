/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — Backend API Client                 ║
 * ║                                                  ║
 * ║  Handles auth + all communication with our       ║
 * ║  Supabase Edge Functions backend.                ║
 * ╚══════════════════════════════════════════════════╝
 */

import 'react-native-url-polyfill/auto';
import { createClient, SupabaseClient, Session } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SupabaseConfig } from '../config';

// ─── Config ───
const SUPABASE_URL = SupabaseConfig.url;
const SUPABASE_ANON_KEY = SupabaseConfig.anonKey;

let supabase: SupabaseClient | null = null;
let currentSession: Session | null = null;

// ─── Session state from start-session ───
interface WingmanSession {
  sessionId: string;
  deepgramToken: string;
  deepgramKeyId: string;
  mode: string;
  expiresAt: string;
  suggestionsRemaining: number;
}

let activeWingmanSession: WingmanSession | null = null;

// ─── Init ───

export function getSupabase(): SupabaseClient {
  if (!supabase) {
    supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storage: {
          getItem: (key: string) => AsyncStorage.getItem(key),
          setItem: (key: string, value: string) => AsyncStorage.setItem(key, value),
          removeItem: (key: string) => AsyncStorage.removeItem(key),
        },
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    });
  }
  return supabase;
}

/**
 * Get current auth session (JWT)
 */
export async function getAuthSession(): Promise<Session | null> {
  const sb = getSupabase();
  const { data: { session } } = await sb.auth.getSession();
  currentSession = session;
  return session;
}

/**
 * Sign up with email/password
 */
export async function signUp(email: string, password: string) {
  const sb = getSupabase();
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) throw error;
  currentSession = data.session;
  return data;
}

/**
 * Sign in with email/password
 */
export async function signIn(email: string, password: string) {
  const sb = getSupabase();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw error;
  currentSession = data.session;
  return data;
}

/**
 * Sign out
 */
export async function signOut() {
  const sb = getSupabase();
  await sb.auth.signOut();
  currentSession = null;
  activeWingmanSession = null;
}

/**
 * Check if user is logged in
 */
export async function isAuthenticated(): Promise<boolean> {
  const session = await getAuthSession();
  return !!session;
}

// ─── Edge Function Calls ───

async function callFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const session = await getAuthSession();
  if (!session?.access_token) {
    throw new Error('Not authenticated');
  }

  const response = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
    },
    body: JSON.stringify(body),
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error || `Function ${name} failed (${response.status})`);
  }

  return data as T;
}

/**
 * Start a Wingman session — gets temp Deepgram token + session config
 */
export async function startSession(mode: string): Promise<WingmanSession> {
  const data = await callFunction<{
    sessionId: string;
    deepgramToken: string;
    deepgramKeyId: string;
    mode: string;
    limits: { suggestionsRemaining: number };
    expiresAt: string;
  }>('start-session', { mode });

  activeWingmanSession = {
    sessionId: data.sessionId,
    deepgramToken: data.deepgramToken,
    deepgramKeyId: data.deepgramKeyId,
    mode: data.mode,
    expiresAt: data.expiresAt,
    suggestionsRemaining: data.limits.suggestionsRemaining,
  };

  return activeWingmanSession;
}

/**
 * Get a suggestion from the Brain — sends transcript, gets suggestion back
 */
export async function getSuggestion(params: {
  recentTranscript: string;
  latestUtterance: string;
  userContext?: string;
  memoryContext?: string;
}): Promise<{
  suggestion: string;
  shouldDisplay: boolean;
  latencyMs: number;
  suggestionsRemaining: number;
}> {
  if (!activeWingmanSession) {
    throw new Error('No active session');
  }

  const data = await callFunction<{
    suggestion: string;
    shouldDisplay: boolean;
    latencyMs: number;
    suggestionsRemaining: number;
  }>('get-suggestion', {
    sessionId: activeWingmanSession.sessionId,
    mode: activeWingmanSession.mode,
    ...params,
  });

  activeWingmanSession.suggestionsRemaining = data.suggestionsRemaining;
  return data;
}

/**
 * End session — triggers summary, cleanup, usage logging
 */
export async function endSession(params: {
  transcript: string;
  durationSec: number;
  personName?: string;
}): Promise<{
  ok: boolean;
  summary: string | null;
  followUps: string[];
}> {
  if (!activeWingmanSession) {
    return { ok: true, summary: null, followUps: [] };
  }

  try {
    const data = await callFunction<{
      ok: boolean;
      summary: string | null;
      followUps: string[];
    }>('end-session', {
      sessionId: activeWingmanSession.sessionId,
      mode: activeWingmanSession.mode,
      deepgramKeyId: activeWingmanSession.deepgramKeyId,
      ...params,
    });

    activeWingmanSession = null;
    return data;
  } catch (e) {
    activeWingmanSession = null;
    throw e;
  }
}

/**
 * Get the current active session's Deepgram token for direct streaming
 */
export function getDeepgramToken(): string | null {
  return activeWingmanSession?.deepgramToken ?? null;
}

/**
 * Get current session info
 */
export function getActiveSession(): WingmanSession | null {
  return activeWingmanSession;
}

/**
 * Get conversation history from DB
 */
export async function getConversationHistory(limit = 20) {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('wingman_conversations')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data;
}

/**
 * Get known people from DB
 */
export async function getPeople() {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('wingman_people')
    .select('*')
    .order('last_seen', { ascending: false });

  if (error) throw error;
  return data;
}
