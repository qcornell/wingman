/**
 * Agent 4: The Memory — Conversation Memory Store
 * 
 * Stores conversation summaries and person profiles.
 * Uses AsyncStorage for local persistence.
 * Background processing with GPT-4o-mini for summarization.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Config, RuntimeConfig } from '../config';

// ─── Types ───

export interface PersonProfile {
  id: string;
  name: string;
  /** When we first met */
  firstMet: string;
  /** Last conversation date */
  lastSeen: string;
  /** Key facts about this person */
  facts: string[];
  /** Topics they're interested in */
  interests: string[];
  /** Conversation summaries */
  conversations: ConversationSummary[];
}

export interface ConversationSummary {
  date: string;
  duration: number; // seconds
  mode: string;
  summary: string;
  keyTopics: string[];
  /** Things to remember for next time */
  followUps: string[];
}

// ─── Storage Keys ───
const PEOPLE_KEY = '@wingman_people';
const CONVERSATIONS_KEY = '@wingman_conversations';

// ─── Public API ───

/**
 * Get all known people
 */
export async function getAllPeople(): Promise<PersonProfile[]> {
  try {
    const data = await AsyncStorage.getItem(PEOPLE_KEY);
    return data ? JSON.parse(data) : [];
  } catch {
    return [];
  }
}

/**
 * Get a specific person by name (fuzzy match)
 */
export async function findPerson(name: string): Promise<PersonProfile | null> {
  const people = await getAllPeople();
  const lower = name.toLowerCase();
  return people.find(p => p.name.toLowerCase().includes(lower)) || null;
}

/**
 * Save or update a person profile
 */
export async function savePerson(person: PersonProfile): Promise<void> {
  const people = await getAllPeople();
  const idx = people.findIndex(p => p.id === person.id);
  if (idx >= 0) {
    people[idx] = person;
  } else {
    people.push(person);
  }
  await AsyncStorage.setItem(PEOPLE_KEY, JSON.stringify(people));
}

/**
 * After a conversation ends, generate a summary and store it.
 * Uses GPT-4o-mini for intelligent summarization.
 */
export async function summarizeConversation(
  transcript: string,
  mode: string,
  durationSec: number,
  personName?: string,
): Promise<ConversationSummary | null> {
  const apiKey = RuntimeConfig.openaiApiKey;
  if (!apiKey || !transcript.trim()) return null;

  try {
    const response = await fetch(`${Config.openai.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: Config.openai.model,
        messages: [
          {
            role: 'system',
            content: `Summarize this conversation. Return JSON with:
{
  "summary": "1-2 sentence summary",
  "keyTopics": ["topic1", "topic2"],
  "followUps": ["things to remember for next conversation"],
  "personFacts": ["new facts learned about the other person"],
  "personInterests": ["interests/hobbies mentioned"]
}`,
          },
          {
            role: 'user',
            content: `Mode: ${mode}\nDuration: ${Math.round(durationSec / 60)} minutes\n${personName ? `Person: ${personName}\n` : ''}\n\nTranscript:\n${transcript}`,
          },
        ],
        max_tokens: Config.openai.maxTokens,
        temperature: 0.3,
        response_format: { type: 'json_object' },
      }),
    });

    if (!response.ok) return null;

    const data = await response.json();
    const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');

    const summary: ConversationSummary = {
      date: new Date().toISOString(),
      duration: durationSec,
      mode,
      summary: parsed.summary || 'Conversation recorded.',
      keyTopics: parsed.keyTopics || [],
      followUps: parsed.followUps || [],
    };

    // If we have a person name, update their profile
    if (personName && (parsed.personFacts?.length || parsed.personInterests?.length)) {
      let person = await findPerson(personName);
      if (!person) {
        person = {
          id: `person_${Date.now()}`,
          name: personName,
          firstMet: new Date().toISOString(),
          lastSeen: new Date().toISOString(),
          facts: [],
          interests: [],
          conversations: [],
        };
      }
      person.lastSeen = new Date().toISOString();
      person.facts = [...new Set([...person.facts, ...(parsed.personFacts || [])])];
      person.interests = [...new Set([...person.interests, ...(parsed.personInterests || [])])];
      person.conversations.push(summary);
      // Keep last 10 conversations per person
      if (person.conversations.length > 10) {
        person.conversations = person.conversations.slice(-10);
      }
      await savePerson(person);
      console.log(`[memory] Updated profile for ${personName}: ${person.facts.length} facts, ${person.conversations.length} convos`);
    }

    // Also store in general conversation log
    try {
      const convos = JSON.parse(await AsyncStorage.getItem(CONVERSATIONS_KEY) || '[]');
      convos.push({ ...summary, personName });
      // Keep last 100 conversations
      if (convos.length > 100) convos.splice(0, convos.length - 100);
      await AsyncStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(convos));
    } catch {}

    console.log(`[memory] Conversation summarized: "${summary.summary}"`);
    return summary;
  } catch (e: any) {
    console.error('[memory] Summary failed:', e?.message);
    return null;
  }
}

/**
 * Get memory context for a person (to feed to the Brain before a conversation)
 */
export async function getMemoryContext(personName: string): Promise<string> {
  const person = await findPerson(personName);
  if (!person) return '';

  const parts: string[] = [];
  parts.push(`You've met ${person.name} before.`);
  
  if (person.facts.length > 0) {
    parts.push(`Known facts: ${person.facts.slice(-5).join(', ')}.`);
  }
  if (person.interests.length > 0) {
    parts.push(`Interests: ${person.interests.slice(-5).join(', ')}.`);
  }

  const lastConvo = person.conversations[person.conversations.length - 1];
  if (lastConvo) {
    parts.push(`Last talked: ${lastConvo.summary}`);
    if (lastConvo.followUps.length > 0) {
      parts.push(`Follow up on: ${lastConvo.followUps.join(', ')}.`);
    }
  }

  return parts.join(' ');
}

/**
 * Clear all memory (for testing/reset)
 */
export async function clearAllMemory(): Promise<void> {
  await AsyncStorage.multiRemove([PEOPLE_KEY, CONVERSATIONS_KEY]);
  console.log('[memory] All memory cleared');
}
