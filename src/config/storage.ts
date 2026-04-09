/**
 * Wingman AI — Persistent Config Storage
 * 
 * Saves/loads API keys and settings from AsyncStorage.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { RuntimeConfig, CoachingMode } from './index';

const KEYS = {
  deepgram: '@wingman_key_deepgram',
  groq: '@wingman_key_groq',
  openai: '@wingman_key_openai',
  mode: '@wingman_mode',
  userName: '@wingman_username',
};

/**
 * Load all saved settings into RuntimeConfig
 */
export async function loadSavedConfig(): Promise<{
  deepgramKey: string;
  groqKey: string;
  openaiKey: string;
  mode: CoachingMode;
  userName: string;
} | null> {
  try {
    const [deepgram, groq, openai, mode, userName] = await AsyncStorage.multiGet([
      KEYS.deepgram,
      KEYS.groq,
      KEYS.openai,
      KEYS.mode,
      KEYS.userName,
    ]);

    const config = {
      deepgramKey: deepgram[1] || '',
      groqKey: groq[1] || '',
      openaiKey: openai[1] || '',
      mode: (mode[1] as CoachingMode) || 'social',
      userName: userName[1] || '',
    };

    // Apply to runtime
    RuntimeConfig.deepgramApiKey = config.deepgramKey;
    RuntimeConfig.groqApiKey = config.groqKey;
    RuntimeConfig.openaiApiKey = config.openaiKey;
    RuntimeConfig.activeMode = config.mode;
    RuntimeConfig.userName = config.userName;

    console.log('[config] Loaded saved config — keys:', {
      deepgram: config.deepgramKey ? '✅' : '❌',
      groq: config.groqKey ? '✅' : '❌',
      openai: config.openaiKey ? '✅' : '❌',
      mode: config.mode,
    });

    return config;
  } catch (e) {
    console.warn('[config] Load failed:', e);
    return null;
  }
}

/**
 * Save all settings
 */
export async function saveConfig(config: {
  deepgramKey?: string;
  groqKey?: string;
  openaiKey?: string;
  mode?: CoachingMode;
  userName?: string;
}): Promise<void> {
  try {
    const pairs: [string, string][] = [];
    if (config.deepgramKey !== undefined) pairs.push([KEYS.deepgram, config.deepgramKey]);
    if (config.groqKey !== undefined) pairs.push([KEYS.groq, config.groqKey]);
    if (config.openaiKey !== undefined) pairs.push([KEYS.openai, config.openaiKey]);
    if (config.mode !== undefined) pairs.push([KEYS.mode, config.mode]);
    if (config.userName !== undefined) pairs.push([KEYS.userName, config.userName]);

    await AsyncStorage.multiSet(pairs);
    console.log('[config] Saved');
  } catch (e) {
    console.error('[config] Save failed:', e);
  }
}
