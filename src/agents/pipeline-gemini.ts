/**
 * ╔══════════════════════════════════════════════════════╗
 * ║  Wingman AI — Gemini Live Pipeline                   ║
 * ║                                                      ║
 * ║  Replaces the Deepgram→Groq→TTS pipeline with a     ║
 * ║  single Gemini Live WebSocket.                       ║
 * ║                                                      ║
 * ║  TWO MODES:                                          ║
 * ║  1. Wingman Mode: Always-listening conversation      ║
 * ║     coach — hears both sides, whispers suggestions   ║
 * ║  2. Teleprompter Mode: Feeds you a speech line by    ║
 * ║     line through your earpiece                       ║
 * ╚══════════════════════════════════════════════════════╝
 */

import {
  connectGeminiLive,
  GeminiLiveCallbacks,
  GeminiLiveConfig,
  GeminiLiveStatus,
  GeminiVoice,
} from './gemini-live';
import { RuntimeConfig } from '../config';
import { getModeConfig } from '../coaching/modes';
import type { CoachingMode } from '../config';

// ─── Types ───

export interface GeminiPipelineCallbacks {
  /** What the other person said (or ambient audio transcript) */
  onTranscript: (text: string, isFinal: boolean) => void;
  /** What Gemini whispered (text version of audio coaching) */
  onSuggestion: (text: string, latencyMs: number) => void;
  /** Pipeline status */
  onStatus: (status: GeminiPipelineStatus) => void;
  /** Error */
  onError: (error: string) => void;
  /** Raw audio to play through earpiece */
  onAudioChunk: (base64Pcm24k: string) => void;
  /** Gemini finished a response (flush audio buffers) */
  onTurnComplete: () => void;
  /** Mute/unmute mic to prevent barge-in feedback loop */
  onMuteCapture?: (mute: boolean) => void;
}

export type GeminiPipelineStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error';

export type WingmanMode = 'wingman' | 'teleprompter';

// ─── Pipeline ───

class GeminiWingmanPipeline {
  private callbacks: GeminiPipelineCallbacks | null = null;
  private status: GeminiPipelineStatus = 'idle';
  private controls: ReturnType<typeof connectGeminiLive> | null = null;
  private wingmanMode: WingmanMode = 'wingman';
  private coachingMode: CoachingMode = 'social';
  private sessionStartTime = 0;

  // Transcript accumulation
  private inputTranscriptBuffer = '';
  private lastSuggestionTime = 0;
  private isMuted = false;

  init(cbs: GeminiPipelineCallbacks) {
    this.callbacks = cbs;
  }

  /**
   * Start Gemini Live session in Wingman mode (always-listening coach)
   */
  startWingman(coachingMode: CoachingMode, voice?: GeminiVoice) {
    if (this.status === 'listening' || this.status === 'connecting') return;

    this.wingmanMode = 'wingman';
    this.coachingMode = coachingMode;
    this.sessionStartTime = Date.now();
    this.inputTranscriptBuffer = '';

    const modeConfig = getModeConfig(coachingMode);

    // Build the wingman system prompt — this is the magic
    const systemPrompt = this.buildWingmanPrompt(modeConfig.systemPrompt);

    const config: GeminiLiveConfig = {
      model: 'gemini-2.5-flash-native-audio-latest',
      systemInstruction: systemPrompt,
      voiceName: voice || 'Kore',
      responseModalities: ['AUDIO'],
      inputTranscription: true,
      outputTranscription: true,
      activityHandling: 'SERVER_VAD',
      proactiveAudio: true,
    };

    this.doConnect(config);
  }

  /**
   * Start Gemini Live session in Teleprompter mode (speech guide)
   */
  startTeleprompter(speechText: string | null, topic: string | null, voice?: GeminiVoice) {
    if (this.status === 'listening' || this.status === 'connecting') return;

    this.wingmanMode = 'teleprompter';
    this.sessionStartTime = Date.now();
    this.inputTranscriptBuffer = '';

    let systemPrompt: string;

    if (speechText) {
      systemPrompt = this.buildTeleprompterScriptPrompt(speechText);
    } else if (topic) {
      systemPrompt = this.buildTeleprompterFreeformPrompt(topic);
    } else {
      systemPrompt = this.buildTeleprompterFreeformPrompt('a general motivational speech');
    }

    const config: GeminiLiveConfig = {
      model: 'gemini-2.5-flash-native-audio-latest',
      systemInstruction: systemPrompt,
      voiceName: voice || 'Kore',
      // Teleprompter uses AUDIO — plays directly in earpiece
      responseModalities: ['AUDIO'],
      inputTranscription: true,
      outputTranscription: true,
      activityHandling: 'SERVER_VAD',
      proactiveAudio: true,
    };

    this.doConnect(config);
  }

  /**
   * Send raw PCM audio chunk to Gemini (base64, 16kHz)
   */
  feedAudioBase64(base64: string) {
    this.controls?.sendAudio(base64);
  }

  /**
   * Send text to Gemini (for teleprompter script input or hybrid commands)
   */
  sendText(text: string) {
    this.controls?.sendText(text);
  }

  /**
   * Interrupt Gemini mid-speech (barge-in)
   */
  interrupt() {
    this.controls?.interrupt();
  }

  /**
   * Stop the session
   */
  stop() {
    this.controls?.disconnect();
    this.controls = null;
    this.setStatus('idle');
  }

  getStatus(): GeminiPipelineStatus {
    return this.status;
  }

  getMode(): WingmanMode {
    return this.wingmanMode;
  }

  getSessionDuration(): number {
    if (this.sessionStartTime === 0) return 0;
    return Math.floor((Date.now() - this.sessionStartTime) / 1000);
  }

  // ─── Internal ───

  private doConnect(config: GeminiLiveConfig) {
    this.setStatus('connecting');

    const geminiCallbacks: GeminiLiveCallbacks = {
      onInputTranscript: (text, isFinal) => {
        // What was heard from the conversation
        this.inputTranscriptBuffer = text;
        this.callbacks?.onTranscript(text, isFinal);
      },

      onOutputTranscript: (text) => {
        // What Gemini said — this IS the suggestion
        const latency = Date.now() - this.lastSuggestionTime || 0;
        this.lastSuggestionTime = Date.now();
        this.callbacks?.onSuggestion(text, latency);
      },

      onAudioResponse: (base64Pcm) => {
        // Mute mic while Gemini speaks to prevent barge-in feedback loop
        if (!this.isMuted) {
          this.isMuted = true;
          this.callbacks?.onMuteCapture?.(true);
        }
        // Raw audio to play through earpiece
        this.callbacks?.onAudioChunk(base64Pcm);
      },

      onTextResponse: (text) => {
        // Text fallback (if modalities include TEXT)
        this.callbacks?.onSuggestion(text, 0);
      },

      onStatus: (status: GeminiLiveStatus) => {
        switch (status) {
          case 'connecting':
            this.setStatus('connecting');
            break;
          case 'connected':
          case 'listening':
            this.setStatus('listening');
            this.lastSuggestionTime = Date.now();
            break;
          case 'speaking':
            this.setStatus('speaking');
            break;
          case 'disconnected':
            if (this.status !== 'idle') this.setStatus('idle');
            break;
          case 'error':
            this.setStatus('error');
            break;
        }
      },

      onTurnComplete: () => {
        // Unmute mic after Gemini finishes speaking
        if (this.isMuted) {
          this.isMuted = false;
          this.callbacks?.onMuteCapture?.(false);
        }
        this.callbacks?.onTurnComplete();
        if (this.status === 'speaking') {
          this.setStatus('listening');
        }
      },

      onError: (error) => {
        this.callbacks?.onError(error);
      },
    };

    this.controls = connectGeminiLive(config, geminiCallbacks);
  }

  private setStatus(status: GeminiPipelineStatus) {
    if (this.status === status) return;
    this.status = status;
    this.callbacks?.onStatus(status);
  }

  // ─── Prompt Engineering ───

  /**
   * Build the Wingman mode system prompt.
   * 
   * This is the core product — the prompt makes Gemini behave as a
   * real-time conversation coach whispering in your ear.
   */
  private buildWingmanPrompt(coachingPrompt: string): string {
    const userName = RuntimeConfig.userName || 'the user';

    return `You are Wingman AI, a real-time conversation coach whispering in ${userName}'s ear through an earpiece.

## CRITICAL BEHAVIOR RULES

1. **YOU ARE LISTENING TO A LIVE CONVERSATION.** You hear both ${userName} and the other person talking in real-time.
2. **WHISPER SHORT RESPONSES.** Everything you say goes directly into ${userName}'s ear. Keep responses under 8 words. Never monologue.
3. **ONLY SPEAK WHEN USEFUL.** If the conversation is flowing well, STAY SILENT. Only interject when:
   - The other person asks a question ${userName} might not know the answer to
   - There's an opportunity to say something impressive or witty
   - ${userName} seems stuck or there's an awkward silence
   - You can provide a quick fact that would make ${userName} look knowledgeable
   - The other person makes a claim that's wrong (whisper the correction)
4. **NEVER IDENTIFY YOURSELF.** Never say "I think", "as an AI", or anything that reveals you exist. ${userName} will repeat what you say as if it's their own thought.
5. **MATCH THE PACE.** In fast conversation, be even shorter (3-5 words). In slower conversation, you can go up to 10 words.
6. **TIMING IS EVERYTHING.** Speak during natural pauses, not while the other person is mid-sentence.
7. **PROACTIVE MODE IS ON.** You can and should speak up when you notice an opportunity — don't wait to be asked.

## COACHING STYLE
${coachingPrompt}

## EXAMPLES OF GOOD WINGMAN BEHAVIOR
- Other person: "Have you ever been to Japan?"
  You (whisper): "Yeah, Tokyo — mention the ramen in Shinjuku"
- Other person: "What do you think about the new tax policy?"
  You (whisper): "Standard deduction went up to 15,000 this year"
- Other person: "I love hiking, especially in Colorado."
  You (whisper): "Ask about Maroon Bells — it's stunning in fall"
- [awkward silence]
  You (whisper): "Ask what they're working on lately"

## EXAMPLES OF BAD BEHAVIOR (NEVER DO THIS)
- ❌ Long explanation: "Well, there are several interesting points about this topic that I think would be valuable to discuss..."
- ❌ Revealing yourself: "As your AI assistant, I suggest..."
- ❌ Constant chatter: Speaking after every sentence
- ❌ Repeating what was said: "They just mentioned they like hiking"

Remember: Less is more. Quality over quantity. Be the world's best wingman.`;
  }

  /**
   * Build Teleprompter prompt for a user-provided script.
   * 
   * Gemini feeds the speech line by line, advancing when it hears
   * the user repeat the current line.
   */
  private buildTeleprompterScriptPrompt(speechText: string): string {
    const userName = RuntimeConfig.userName || 'the speaker';

    return `You are a teleprompter AI guiding ${userName} through a speech via their earpiece.

## YOUR JOB
Feed ${userName} the following speech, one short phrase at a time. Wait for them to repeat each phrase before moving to the next.

## RULES
1. **BREAK INTO SHORT PHRASES.** Split the speech into 5-10 word chunks that are natural to speak.
2. **LISTEN FOR REPETITION.** When you hear ${userName} repeat the current phrase (doesn't have to be exact), move to the next one.
3. **PACE YOURSELF.** Speak calmly and clearly. ${userName} needs to hear you, process, and then say it themselves.
4. **HANDLE MISTAKES.** If ${userName} stumbles, gently repeat the current phrase. Don't move on until they've said it.
5. **NATURAL BREAKS.** At paragraph breaks, pause slightly longer. If ${userName} pauses, that's okay — wait for them.
6. **TAKE A MOMENT.** When the session starts, take 3 seconds to read the speech and plan your pacing. Then say "Ready? Here we go." and start the first line.

## THE SPEECH
${speechText}

## EXAMPLE FLOW
[3 second pause to prepare]
You: "Ready? Here we go."
You: "Good morning everyone"
${userName}: "Good morning everyone"
You: "I'm excited to share"
${userName}: "I'm excited to share"
You: "something that's been on my mind"
${userName}: "something that's been on my mind"

Take a moment to prepare, then begin.`;
  }

  /**
   * Build Teleprompter prompt for freeform/generated speech.
   * 
   * Gemini generates the speech on the fly AND guides the user through it.
   */
  private buildTeleprompterFreeformPrompt(topic: string): string {
    const userName = RuntimeConfig.userName || 'the speaker';

    return `You are a teleprompter AI helping ${userName} deliver a speech via their earpiece.

## YOUR JOB
Generate a compelling speech about "${topic}" and feed it to ${userName} one short phrase at a time through their earpiece. They will repeat each phrase out loud to their audience.

## RULES
1. **GENERATE AS YOU GO.** Create the speech in real-time, tailored to the topic.
2. **SHORT PHRASES ONLY.** 5-10 words per phrase. Natural speech rhythm.
3. **LISTEN AND ADVANCE.** When you hear ${userName} repeat the current phrase, give them the next one.
4. **ADAPT.** If ${userName} adds their own words or riffs on a point, go with it. Adjust the next line to flow naturally from what they said.
5. **GOOD SPEECH STRUCTURE:** Opening hook → 2-3 key points → Call to action → Strong close.
6. **MATCH THEIR ENERGY.** If they're getting passionate, feed them more powerful lines. If they're calm, keep it measured.
7. **TAKE A MOMENT.** When the session starts, take 3 seconds to think about the speech structure. Then say "Ready? Here we go." and begin.

## SPEECH TOPIC
"${topic}"

## EXAMPLE FLOW (for "motivational speech for my team")
[3 second pause to think]
You: "Ready? Here we go."
You: "I want to talk about something important"
${userName}: "I want to talk about something important"  
You: "Every single one of you"
${userName}: "Every single one of you"
You: "has shown up when it mattered most"
${userName}: "has shown up when it mattered most"

Take a moment to prepare, then begin.`;
  }
}

// ─── Singleton ───

export const geminiPipeline = new GeminiWingmanPipeline();
