-- ╔══════════════════════════════════════════════════╗
-- ║  Wingman AI — Database Schema                    ║
-- ╚══════════════════════════════════════════════════╝

-- Usage tracking for billing/limits
CREATE TABLE IF NOT EXISTS wingman_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('session_start', 'suggestion', 'session_end')),
  mode TEXT,
  duration_sec INTEGER,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT now()
);

-- User profiles/plans
CREATE TABLE IF NOT EXISTS wingman_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan TEXT DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'unlimited')),
  suggestion_limit INTEGER DEFAULT 50,
  display_name TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Conversation summaries
CREATE TABLE IF NOT EXISTS wingman_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  duration_sec INTEGER DEFAULT 0,
  person_name TEXT,
  summary TEXT,
  key_topics TEXT[] DEFAULT '{}',
  follow_ups TEXT[] DEFAULT '{}',
  person_facts TEXT[] DEFAULT '{}',
  mood TEXT DEFAULT 'neutral',
  created_at TIMESTAMPTZ DEFAULT now()
);

-- People memory (per user)
CREATE TABLE IF NOT EXISTS wingman_people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  facts TEXT[] DEFAULT '{}',
  interests TEXT[] DEFAULT '{}',
  first_met TIMESTAMPTZ DEFAULT now(),
  last_seen TIMESTAMPTZ DEFAULT now(),
  conversation_count INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ─── Indexes ───
CREATE INDEX IF NOT EXISTS idx_wingman_usage_user_action 
  ON wingman_usage(user_id, action, created_at);

CREATE INDEX IF NOT EXISTS idx_wingman_conversations_user 
  ON wingman_conversations(user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_wingman_people_user 
  ON wingman_people(user_id, name);

-- ─── RLS ───
ALTER TABLE wingman_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE wingman_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE wingman_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE wingman_people ENABLE ROW LEVEL SECURITY;

-- Users can read their own data
CREATE POLICY "Users can read own usage"
  ON wingman_usage FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can read own profile"
  ON wingman_profiles FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can read own conversations"
  ON wingman_conversations FOR SELECT USING (auth.uid() = user_id);

CREATE POLICY "Users can read own people"
  ON wingman_people FOR SELECT USING (auth.uid() = user_id);

-- Service role handles all writes (from Edge Functions)
-- No INSERT/UPDATE policies needed for regular users

-- ─── Auto-create profile on signup ───
CREATE OR REPLACE FUNCTION handle_new_wingman_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO wingman_profiles (user_id, plan, suggestion_limit)
  VALUES (NEW.id, 'free', 50)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Only create trigger if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'on_auth_user_created_wingman'
  ) THEN
    CREATE TRIGGER on_auth_user_created_wingman
      AFTER INSERT ON auth.users
      FOR EACH ROW EXECUTE FUNCTION handle_new_wingman_user();
  END IF;
END
$$;
