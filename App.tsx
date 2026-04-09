/**
 * ╔══════════════════════════════════════════════════╗
 * ║  Wingman AI — Real-time Conversation Coach      ║
 * ║  App.tsx (Redesigned: HUD Mode Selection)       ║
 * ╚══════════════════════════════════════════════════╝
 */

import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
} from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  ScrollView,
  Animated,
  Easing,
  Dimensions,
  StatusBar,
  SafeAreaView,
  StyleSheet,
  Platform,
  PanResponder,
  Alert,
  KeyboardAvoidingView,
} from 'react-native';

import { pipeline, PipelineStatus } from './src/agents/pipeline';
import { cloudPipeline } from './src/agents/pipeline-cloud';
import { geminiPipeline, WingmanMode } from './src/agents/pipeline-gemini';
import { getAllModes, getModeConfig, ModeConfig } from './src/coaching/modes';
import { RuntimeConfig, setApiKeys, CoachingMode } from './src/config';
import {
  startAudioCapture,
  stopAudioCapture,
} from './src/speech/audio-capture';
import {
  initAudioPlayback,
  enqueueAudioChunk,
  flushAudioBuffer,
  stopAudioPlayback,
} from './src/speech/audio-playback';
import * as Speech from 'expo-speech';
import { loadSavedConfig, saveConfig } from './src/config/storage';
import { summarizeConversation } from './src/memory/store';
import {
  isAuthenticated,
  signIn,
  signUp,
  signOut,
  getAuthSession,
} from './src/api/client';

// ──────────────────────────────────────────────
//  Constants
// ──────────────────────────────────────────────
const { width: SW, height: SH } = Dimensions.get('window');
const ORB = SW * 0.52;
const SLIDE_THRESHOLD = 80;

const P = {
  bg: '#050508',
  surface: '#0A0A12',
  card: '#0E0E1B',
  cardBorder: 'rgba(255,255,255,0.055)',
  text: '#F0F0F4',
  textDim: '#7F829A',
  textMuted: '#3E4058',
  cyan: '#00D4FF',
  cyanSoft: '#009EC4',
  blue: '#4D8EFF',
  indigo: '#6C6CF1',
  violet: '#9B6CF1',
  purple: '#7C3AED',
  deepViolet: '#1C0E50',
  orbCore: '#0B0420',
  orbInner: '#140B38',
  orbMid: '#1E1060',
  orbBright: '#321FA0',
  orbHighlight: '#5040D8',
  danger: '#FF4466',
  success: '#00FF88',
  hudBg: 'rgba(6, 8, 18, 0.94)',
  hudBorder: 'rgba(0, 212, 255, 0.10)',
  hudAccent: 'rgba(0, 212, 255, 0.7)',
  hudAccentDim: 'rgba(0, 212, 255, 0.15)',
  hudItemHover: 'rgba(0, 212, 255, 0.05)',
  hudSelectedBg: 'rgba(0, 212, 255, 0.07)',
  hudSelectedBorder: 'rgba(0, 212, 255, 0.55)',
};

const MODES: {
  key: CoachingMode | 'teleprompter';
  label: string;
  color: string;
  geminiOnly?: boolean;
}[] = [
  { key: 'social', label: 'Social', color: P.cyan },
  { key: 'sales', label: 'Sales', color: P.blue },
  { key: 'dating', label: 'Dating', color: '#FF6B9D' },
  { key: 'networking', label: 'Network', color: P.indigo },
  { key: 'debate', label: 'Debate', color: '#FFD93D' },
  { key: 'interview', label: 'Interview', color: P.violet },
  { key: 'teleprompter', label: 'Prompter', color: P.success, geminiOnly: true },
];

const centeredCircle = (scale: number, color: string) => ({
  position: 'absolute' as const,
  width: ORB * scale,
  height: ORB * scale,
  borderRadius: (ORB * scale) / 2,
  left: (ORB * (1 - scale)) / 2,
  top: (ORB * (1 - scale)) / 2,
  backgroundColor: color,
});

const STEPS = 40;
const T = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);

// ──────────────────────────────────────────────
//  Sub-components
// ──────────────────────────────────────────────

/* ─── Orbiting particle ─── */
interface OPProps {
  idx: number;
  total: number;
  radius: number;
  size: number;
  dur: number;
  color: string;
  intensity: Animated.Value;
}

const OrbParticle = React.memo<OPProps>(
  ({ idx, total, radius, size, dur, color, intensity }) => {
    const a = useRef(new Animated.Value(0)).current;
    const ph = useMemo(() => (idx / total) * Math.PI * 2, [idx, total]);

    useEffect(() => {
      Animated.loop(
        Animated.timing(a, {
          toValue: 1,
          duration: dur,
          easing: Easing.linear,
          useNativeDriver: true,
        }),
      ).start();
    }, []);

    const xO = useMemo(
      () => T.map(t => Math.sin(t * Math.PI * 2 + ph) * radius),
      [ph, radius],
    );
    const yO = useMemo(
      () => T.map(t => Math.cos(t * Math.PI * 2 + ph) * radius * 0.88),
      [ph, radius],
    );
    const opO = useMemo(
      () => T.map(t => 0.22 + Math.sin(t * Math.PI * 2.7 + ph) * 0.18),
      [ph],
    );

    return (
      <Animated.View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: size,
          backgroundColor: color,
          opacity: Animated.multiply(
            a.interpolate({ inputRange: T, outputRange: opO }),
            intensity,
          ),
          transform: [
            { translateX: a.interpolate({ inputRange: T, outputRange: xO }) },
            { translateY: a.interpolate({ inputRange: T, outputRange: yO }) },
          ],
        }}
      />
    );
  },
);

/* ─── Rising drift particle ─── */
interface DPProps {
  startX: number;
  size: number;
  dur: number;
  delay: number;
  color: string;
  intensity: Animated.Value;
}

const DriftParticle = React.memo<DPProps>(
  ({ startX, size, dur, delay: dl, color, intensity }) => {
    const a = useRef(new Animated.Value(0)).current;
    const drift = useRef((Math.random() - 0.5) * 28).current;

    useEffect(() => {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.delay(dl),
          Animated.timing(a, {
            toValue: 1,
            duration: dur,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
          Animated.timing(a, {
            toValue: 0,
            duration: 0,
            useNativeDriver: true,
          }),
        ]),
      );
      loop.start();
      return () => loop.stop();
    }, []);

    return (
      <Animated.View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: size,
          backgroundColor: color,
          opacity: Animated.multiply(
            a.interpolate({
              inputRange: [0, 0.12, 0.5, 1],
              outputRange: [0, 0.55, 0.3, 0],
            }),
            intensity,
          ),
          transform: [
            {
              translateX: a.interpolate({
                inputRange: [0, 0.5, 1],
                outputRange: [startX, startX + drift * 0.5, startX + drift],
              }),
            },
            {
              translateY: a.interpolate({
                inputRange: [0, 1],
                outputRange: [ORB * 0.12, -ORB * 0.6],
              }),
            },
          ],
        }}
      />
    );
  },
);

/* ─── Expanding pulse ring ─── */
interface PRProps {
  delay: number;
  dur: number;
  maxScale: number;
  color: string;
  size: number;
  active: boolean;
}

const PulseRing = React.memo<PRProps>(
  ({ delay: dl, dur, maxScale, color, size, active }) => {
    const a = useRef(new Animated.Value(0)).current;
    const loop = useRef<Animated.CompositeAnimation>();

    useEffect(() => {
      loop.current?.stop();
      if (active) {
        a.setValue(0);
        loop.current = Animated.loop(
          Animated.sequence([
            Animated.delay(dl),
            Animated.timing(a, {
              toValue: 1,
              duration: dur,
              easing: Easing.out(Easing.quad),
              useNativeDriver: true,
            }),
            Animated.timing(a, {
              toValue: 0,
              duration: 0,
              useNativeDriver: true,
            }),
          ]),
        );
        loop.current.start();
      } else {
        Animated.timing(a, {
          toValue: 0,
          duration: 350,
          useNativeDriver: true,
        }).start();
      }
      return () => loop.current?.stop();
    }, [active]);

    return (
      <Animated.View
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 1.2,
          borderColor: color,
          opacity: a.interpolate({
            inputRange: [0, 0.2, 1],
            outputRange: [0.22, 0.12, 0],
          }),
          transform: [
            {
              scale: a.interpolate({
                inputRange: [0, 1],
                outputRange: [1, maxScale],
              }),
            },
          ],
        }}
      />
    );
  },
);

/* ─── Surface twinkle star ─── */
interface StarP {
  x: number;
  y: number;
  r: number;
  dl: number;
  dur: number;
}

const Star = React.memo<StarP>(({ x, y, r, dl, dur }) => {
  const a = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.delay(dl),
        Animated.timing(a, {
          toValue: 1,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(a, {
          toValue: 0,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    ).start();
  }, []);

  return (
    <Animated.View
      style={{
        position: 'absolute',
        left: x - r,
        top: y - r,
        width: r * 2,
        height: r * 2,
        borderRadius: r,
        backgroundColor: '#C8C8FF',
        opacity: a.interpolate({
          inputRange: [0, 1],
          outputRange: [0.04, 0.45],
        }),
      }}
    />
  );
});

/* ─── Aurora background blob ─── */
interface AuroraP {
  color: string;
  w: number;
  h: number;
  offX: number;
  offY: number;
  dur: number;
}

const AuroraBlob = React.memo<AuroraP>(({ color, w, h, offX, offY, dur }) => {
  const a = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(a, {
          toValue: 1,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(a, {
          toValue: 0,
          duration: dur,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    ).start();
  }, []);

  return (
    <Animated.View
      style={{
        position: 'absolute',
        width: w,
        height: h,
        borderRadius: h / 2,
        backgroundColor: color,
        opacity: a.interpolate({
          inputRange: [0, 1],
          outputRange: [0.012, 0.04],
        }),
        transform: [
          {
            translateX: a.interpolate({
              inputRange: [0, 1],
              outputRange: [offX - 18, offX + 18],
            }),
          },
          {
            translateY: a.interpolate({
              inputRange: [0, 1],
              outputRange: [offY - 12, offY + 12],
            }),
          },
        ],
      }}
    />
  );
});

/* ─── Suggestion card ─── */
interface Suggestion {
  id: string;
  text: string;
  type: 'tip' | 'phrase' | 'warning';
}

const SuggestionCard = React.memo<{ item: Suggestion; index: number }>(
  ({ item, index }) => {
    const fade = useRef(new Animated.Value(0)).current;
    const slide = useRef(new Animated.Value(22)).current;

    useEffect(() => {
      const d = index * 110;
      Animated.parallel([
        Animated.timing(fade, {
          toValue: 1,
          duration: 420,
          delay: d,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(slide, {
          toValue: 0,
          duration: 420,
          delay: d,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    }, []);

    const accent =
      item.type === 'tip'
        ? P.cyan
        : item.type === 'phrase'
          ? P.violet
          : P.danger;
    const icon =
      item.type === 'tip' ? '💡' : item.type === 'phrase' ? '💬' : '⚠️';

    return (
      <Animated.View
        style={[
          s.sugCard,
          {
            opacity: fade,
            transform: [{ translateY: slide }],
            borderLeftColor: accent,
          },
        ]}
      >
        <Text style={s.sugIcon}>{icon}</Text>
        <Text style={s.sugText} numberOfLines={3}>
          {item.text}
        </Text>
      </Animated.View>
    );
  },
);

/* ─── Slide Hint Chevrons ─── */
const SlideHintChevrons = React.memo<{ visible: boolean }>(({ visible }) => {
  const a0 = useRef(new Animated.Value(0)).current;
  const a1 = useRef(new Animated.Value(0)).current;
  const a2 = useRef(new Animated.Value(0)).current;
  const loops = useRef<Animated.CompositeAnimation[]>([]);

  useEffect(() => {
    loops.current.forEach(l => l.stop());
    loops.current = [];
    if (visible) {
      [a0, a1, a2].forEach((a, i) => {
        a.setValue(0);
        const loop = Animated.loop(
          Animated.sequence([
            Animated.delay(i * 220),
            Animated.timing(a, {
              toValue: 1,
              duration: 700,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.timing(a, {
              toValue: 0,
              duration: 700,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.delay(Math.max(0, (2 - i) * 220 + 300)),
          ]),
        );
        loop.start();
        loops.current.push(loop);
      });
    } else {
      [a0, a1, a2].forEach(a => a.setValue(0));
    }
    return () => loops.current.forEach(l => l.stop());
  }, [visible]);

  if (!visible) return null;

  const anims = [a0, a1, a2];

  return (
    <View style={s.chevronRow}>
      {anims.map((a, i) => (
        <Animated.Text
          key={i}
          style={[
            s.chevronChar,
            {
              opacity: a.interpolate({
                inputRange: [0, 1],
                outputRange: [0.12, 0.55],
              }),
              transform: [
                {
                  translateX: a.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, 3],
                  }),
                },
              ],
            },
          ]}
        >
          ›
        </Animated.Text>
      ))}
    </View>
  );
});

/* ─── HUD Corner Accent ─── */
interface HudCornerProps {
  position: 'tl' | 'tr' | 'bl' | 'br';
  size?: number;
  thickness?: number;
}

const HudCorner = React.memo<HudCornerProps>(
  ({ position, size = 22, thickness = 2 }) => {
    const isTop = position[0] === 't';
    const isLeft = position[1] === 'l';

    return (
      <View
        style={{
          position: 'absolute',
          ...(isTop ? { top: -1 } : { bottom: -1 }),
          ...(isLeft ? { left: -1 } : { right: -1 }),
          width: size,
          height: size,
        }}
        pointerEvents="none"
      >
        <View
          style={{
            position: 'absolute',
            height: thickness,
            width: size,
            backgroundColor: P.cyan,
            opacity: 0.75,
            ...(isTop ? { top: 0 } : { bottom: 0 }),
            ...(isLeft ? { left: 0 } : { right: 0 }),
          }}
        />
        <View
          style={{
            position: 'absolute',
            width: thickness,
            height: size,
            backgroundColor: P.cyan,
            opacity: 0.75,
            ...(isTop ? { top: 0 } : { bottom: 0 }),
            ...(isLeft ? { left: 0 } : { right: 0 }),
          }}
        />
      </View>
    );
  },
);

/* ─── HUD Mode Panel ─── */
interface HudModePanelProps {
  visible: boolean;
  onSelect: (mode: CoachingMode) => void;
  onClose: () => void;
}

const HudModePanel = React.memo<HudModePanelProps>(
  ({ visible, onSelect, onClose }) => {
    const fadeAnim = useRef(new Animated.Value(0)).current;
    const scaleAnim = useRef(new Animated.Value(0.92)).current;
    const itemAnims = useRef(MODES.map(() => new Animated.Value(0))).current;
    const [shouldRender, setShouldRender] = useState(false);
    const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

    const scanAnim = useRef(new Animated.Value(0)).current;
    const scanLoop = useRef<Animated.CompositeAnimation>();

    useEffect(() => {
      if (visible) {
        setShouldRender(true);
        setSelectedIdx(null);

        Animated.parallel([
          Animated.timing(fadeAnim, {
            toValue: 1,
            duration: 450,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(scaleAnim, {
            toValue: 1,
            duration: 450,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
        ]).start();

        itemAnims.forEach((a, i) => {
          a.setValue(0);
          Animated.timing(a, {
            toValue: 1,
            duration: 350,
            delay: 180 + i * 55,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start();
        });

        scanLoop.current?.stop();
        scanAnim.setValue(0);
        scanLoop.current = Animated.loop(
          Animated.timing(scanAnim, {
            toValue: 1,
            duration: 4000,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
        );
        scanLoop.current.start();
      } else if (shouldRender) {
        scanLoop.current?.stop();
        Animated.parallel([
          Animated.timing(fadeAnim, {
            toValue: 0,
            duration: 280,
            useNativeDriver: true,
          }),
          Animated.timing(scaleAnim, {
            toValue: 0.92,
            duration: 280,
            useNativeDriver: true,
          }),
        ]).start(() => {
          setShouldRender(false);
          itemAnims.forEach(a => a.setValue(0));
        });
      }
      return () => scanLoop.current?.stop();
    }, [visible]);

    const handlePress = useCallback(
      (mode: CoachingMode, idx: number) => {
        setSelectedIdx(idx);
        setTimeout(() => onSelect(mode), 220);
      },
      [onSelect],
    );

    if (!shouldRender) return null;

    const PANEL_W = SW * 0.82;
    const CORNER_SZ = 24;

    return (
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { opacity: fadeAnim, zIndex: 100 },
        ]}
      >
        <Pressable
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: 'rgba(3, 3, 8, 0.55)' },
          ]}
          onPress={onClose}
        />

        <View style={s.hudPanelCenter}>
          <Animated.View
            style={[
              s.hudFrame,
              {
                width: PANEL_W,
                transform: [{ scale: scaleAnim }],
              },
            ]}
          >
            <HudCorner position="tl" size={CORNER_SZ} />
            <HudCorner position="tr" size={CORNER_SZ} />
            <HudCorner position="bl" size={CORNER_SZ} />
            <HudCorner position="br" size={CORNER_SZ} />

            <View
              style={[
                s.hudEdgeH,
                { top: 0, left: CORNER_SZ + 4, right: CORNER_SZ + 4 },
              ]}
            />
            <View
              style={[
                s.hudEdgeH,
                { bottom: 0, left: CORNER_SZ + 4, right: CORNER_SZ + 4 },
              ]}
            />
            <View
              style={[
                s.hudEdgeV,
                { left: 0, top: CORNER_SZ + 4, bottom: CORNER_SZ + 4 },
              ]}
            />
            <View
              style={[
                s.hudEdgeV,
                { right: 0, top: CORNER_SZ + 4, bottom: CORNER_SZ + 4 },
              ]}
            />

            <View style={s.hudTopBarLeft} />
            <View style={s.hudTopBarLeftVert} />

            <View style={s.hudBottomAccentRow}>
              <View style={s.hudBottomAccentLine} />
              <View style={s.hudBottomAccentAngle} />
              <View style={s.hudBottomAccentDot} />
            </View>

            <Animated.View
              style={[
                s.hudScanLine,
                {
                  opacity: 0.04,
                  transform: [
                    {
                      translateY: scanAnim.interpolate({
                        inputRange: [0, 1],
                        outputRange: [-10, MODES.length * 52 + 60],
                      }),
                    },
                  ],
                },
              ]}
            />

            <View style={s.hudListWrap}>
              {MODES.filter(m => !m.geminiOnly || RuntimeConfig.pipelineMode === 'gemini').map((m, idx) => {
                const isSelected = selectedIdx === idx;
                return (
                  <Animated.View
                    key={m.key}
                    style={{
                      opacity: itemAnims[Math.min(idx, itemAnims.length - 1)],
                      transform: [
                        {
                          translateX: itemAnims[Math.min(idx, itemAnims.length - 1)].interpolate({
                            inputRange: [0, 1],
                            outputRange: [-16, 0],
                          }),
                        },
                      ],
                    }}
                  >
                    <Pressable
                      onPress={() => handlePress(m.key as CoachingMode, idx)}
                      style={({ pressed }) => [
                        s.hudModeItem,
                        isSelected && s.hudModeItemSelected,
                        pressed && !isSelected && s.hudModeItemPressed,
                      ]}
                    >
                      <Text
                        style={[
                          s.hudModeArrow,
                          isSelected && s.hudModeArrowSelected,
                        ]}
                      >
                        ▸
                      </Text>
                      <Text
                        style={[
                          s.hudModeLabel,
                          isSelected && s.hudModeLabelSelected,
                        ]}
                      >
                        {m.label}
                      </Text>
                      {m.geminiOnly && (
                        <Text style={{ fontSize: 9, color: P.success, marginLeft: 8, letterSpacing: 1, fontWeight: '700', opacity: 0.7 }}>GEMINI</Text>
                      )}
                    </Pressable>
                  </Animated.View>
                );
              })}
            </View>
          </Animated.View>
        </View>
      </Animated.View>
    );
  },
);

// ══════════════════════════════════════════════════════════
//  APP
// ══════════════════════════════════════════════════════════

type AppState = 'idle' | 'selecting' | 'active' | 'settings' | 'teleprompter-input';

export default function App() {
  // ── State ──
  const [appState, setAppState] = useState<AppState>('idle');
  const [status, setStatus] = useState<PipelineStatus>('idle');
  const [mode, setMode] = useState<CoachingMode>('social');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [transcript, setTranscript] = useState('');
  const [liveTranscript, setLiveTranscript] = useState('');
  const timerRef = useRef<ReturnType<typeof setInterval>>();
  const sugIdRef = useRef(0);

  // Settings state
  const [settingsDeepgram, setSettingsDeepgram] = useState('');
  const [settingsGroq, setSettingsGroq] = useState('');
  const [settingsOpenai, setSettingsOpenai] = useState('');
  const [settingsGemini, setSettingsGemini] = useState('');
  const [settingsName, setSettingsName] = useState('');
  const [keysLoaded, setKeysLoaded] = useState(false);
  const [pipelineTab, setPipelineTab] = useState<'gemini' | 'cloud' | 'local'>('gemini');
  const [suggestionsRemaining, setSuggestionsRemaining] = useState<number | null>(null);

  // Teleprompter state
  const [teleprompterScript, setTeleprompterScript] = useState('');
  const [teleprompterTopic, setTeleprompterTopic] = useState('');
  const [teleprompterInputMode, setTeleprompterInputMode] = useState<'script' | 'topic'>('topic');

  // Gemini output transcript (what Gemini whispered)
  const [geminiWhisper, setGeminiWhisper] = useState('');

  // Auth state
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');

  // ── Mutable ref so PanResponder always sees current appState ──
  const appStateRef = useRef<AppState>(appState);
  useEffect(() => {
    appStateRef.current = appState;
  }, [appState]);

  const isActive = appState === 'active';
  const isSelecting = appState === 'selecting';
  const isListening = status === 'listening';
  const isThinking = status === 'thinking';

  // ── Animated values ──
  const breathV = useRef(new Animated.Value(0)).current;
  const glowV = useRef(new Animated.Value(0)).current;
  const secV = useRef(new Animated.Value(0)).current;
  const stateV = useRef(new Animated.Value(0)).current;
  const thinkV = useRef(new Animated.Value(0)).current;
  const slideX = useRef(new Animated.Value(0)).current;
  const partI = useRef(new Animated.Value(0.42)).current;
  const orbDimV = useRef(new Animated.Value(1)).current;

  const bLoop = useRef<Animated.CompositeAnimation>();
  const gLoop = useRef<Animated.CompositeAnimation>();
  const sLoop = useRef<Animated.CompositeAnimation>();

  // ── Stop session (defined early so PanResponder ref can use it) ──
  const stopSessionRef = useRef(() => {});
  const stopSession = useCallback(() => {
    stopAudioCapture();
    Speech.stop(); // Stop any ongoing TTS
    stopAudioPlayback(); // Stop Gemini audio playback

    const pMode = RuntimeConfig.pipelineMode;

    if (pMode === 'gemini') {
      geminiPipeline.stop();
    } else if (pMode === 'cloud') {
      cloudPipeline.endSession(elapsed).catch(() => {});
    } else {
      pipeline.stop();
      const fullTranscript = pipeline.getTranscriptHistory();
      if (fullTranscript.trim() && elapsed > 10) {
        summarizeConversation(fullTranscript, mode, elapsed).catch(() => {});
      }
    }

    setStatus('idle');
    setAppState('idle');
    setSuggestions([]);
    setTranscript('');
    setLiveTranscript('');
    setGeminiWhisper('');
    setElapsed(0);
    setSuggestionsRemaining(null);
  }, [mode, elapsed]);
  useEffect(() => {
    stopSessionRef.current = stopSession;
  }, [stopSession]);

  // ── Init: load saved keys + init pipeline ──
  useEffect(() => {
    loadSavedConfig().then(async cfg => {
      if (cfg) {
        // loadSavedConfig already applies keys to RuntimeConfig internally
        setSettingsDeepgram(RuntimeConfig.deepgramApiKey || '');
        setSettingsGroq(RuntimeConfig.groqApiKey || '');
        setSettingsOpenai(RuntimeConfig.openaiApiKey || '');
        setSettingsGemini(RuntimeConfig.geminiApiKey || '');
        setSettingsName(RuntimeConfig.userName || '');
        if (cfg.mode) setMode(cfg.mode);
        // Restore pipeline tab from saved pipelineMode
        if (cfg.pipelineMode === 'gemini' || cfg.pipelineMode === 'cloud' || cfg.pipelineMode === 'local') {
          setPipelineTab(cfg.pipelineMode);
        }
      }
      // Check if user is already logged in (persisted session)
      try {
        const authed = await isAuthenticated();
        setIsLoggedIn(authed);
      } catch {}
      setKeysLoaded(true);
    });

    // Shared callbacks for legacy pipelines (Deepgram+Groq, Cloud)
    const pipelineCallbacks = {
      onTranscript: (text: string, isFinal: boolean) => {
        setLiveTranscript(text);
        if (isFinal) {
          setTranscript((prev: string) => prev + (prev ? '\n' : '') + text);
        }
      },
      onSuggestion: (text: string, latencyMs: number) => {
        const id = `sug_${++sugIdRef.current}`;
        const type: Suggestion['type'] = text.toUpperCase().startsWith('⚠')
          ? 'warning'
          : text.includes('"') || text.includes('\u201c') || text.includes("'")
            ? 'phrase'
            : 'tip';
        const newSug: Suggestion = { id, text, type };
        setSuggestions(prev => [newSug, ...prev].slice(0, 5));

        // Whisper the suggestion through earpiece (legacy mode uses expo-speech TTS)
        Speech.stop();
        Speech.speak(text, {
          language: 'en-US',
          pitch: 1.0,
          rate: 1.1,
          volume: 0.8,
        });
      },
      onStatus: (pipelineStatus: PipelineStatus) => {
        setStatus(pipelineStatus);
      },
      onError: (err: string) => {
        console.error('[app] Pipeline error:', err);
        Alert.alert('Error', err);
      },
      onLimitsUpdate: (remaining: number) => {
        setSuggestionsRemaining(remaining);
      },
    };

    // Wire legacy pipelines
    pipeline.init(pipelineCallbacks);
    cloudPipeline.init(pipelineCallbacks);

    // Wire Gemini Live pipeline — audio goes directly to earpiece, no TTS step
    geminiPipeline.init({
      onTranscript: (text: string, isFinal: boolean) => {
        setLiveTranscript(text);
        if (isFinal) {
          setTranscript((prev: string) => prev + (prev ? '\n' : '') + text);
        }
      },
      onSuggestion: (text: string, latencyMs: number) => {
        // Gemini's whispered coaching — show as suggestion card + update whisper display
        setGeminiWhisper(text);
        const id = `sug_${++sugIdRef.current}`;
        const newSug: Suggestion = { id, text, type: 'phrase' };
        setSuggestions(prev => [newSug, ...prev].slice(0, 5));
        // NOTE: No expo-speech here — Gemini sends native audio directly to earpiece
      },
      onStatus: (pipelineStatus) => {
        setStatus(pipelineStatus as PipelineStatus);
      },
      onError: (err: string) => {
        console.error('[app] Gemini pipeline error:', err);
        Alert.alert('Gemini Error', err);
      },
      onAudioChunk: (base64Pcm24k: string) => {
        // Gemini audio response → play through earpiece
        enqueueAudioChunk(base64Pcm24k);
      },
      onTurnComplete: () => {
        // Gemini finished speaking — flush any remaining audio
        flushAudioBuffer();
      },
    });

    startBreathing(false);
    return () => {
      bLoop.current?.stop();
      gLoop.current?.stop();
      sLoop.current?.stop();
    };
  }, []);

  // ── Timer ──
  useEffect(() => {
    if (isListening) {
      setElapsed(0);
      timerRef.current = setInterval(() => setElapsed(e => e + 1), 1000);
    } else {
      clearInterval(timerRef.current);
    }
    return () => clearInterval(timerRef.current);
  }, [isListening]);

  // ── Breathing engine ──
  const startBreathing = useCallback((active: boolean) => {
    bLoop.current?.stop();
    gLoop.current?.stop();
    sLoop.current?.stop();

    const mk = (v: Animated.Value, d: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(v, {
            toValue: 1,
            duration: d,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(v, {
            toValue: 0,
            duration: d,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      );

    bLoop.current = mk(breathV, active ? 1400 : 3200);
    gLoop.current = mk(glowV, active ? 1700 : 4200);
    sLoop.current = mk(secV, active ? 1200 : 2800);
    bLoop.current.start();
    gLoop.current.start();
    sLoop.current.start();
  }, []);

  // ── React to state ──
  useEffect(() => {
    startBreathing(isActive);
    Animated.parallel([
      Animated.timing(stateV, {
        toValue: isActive ? 1 : 0,
        duration: 700,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(partI, {
        toValue: isActive ? 1 : 0.42,
        duration: 700,
        useNativeDriver: true,
      }),
      Animated.timing(thinkV, {
        toValue: isThinking ? 1 : 0,
        duration: 500,
        useNativeDriver: true,
      }),
      Animated.timing(orbDimV, {
        toValue: isSelecting ? 0.45 : 1,
        duration: 400,
        useNativeDriver: true,
      }),
    ]).start();
  }, [isActive, isThinking, isSelecting]);

  // ── Slide gesture handler (reads from refs to avoid stale closure) ──
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) =>
        Math.abs(g.dx) > 8 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => {
        slideX.setValue(0);
      },
      onPanResponderMove: (_, gesture) => {
        const current = appStateRef.current;
        if (current === 'idle' && gesture.dx > 0) {
          slideX.setValue(Math.min(gesture.dx, SLIDE_THRESHOLD * 1.5));
        } else if (current === 'active' && gesture.dx < 0) {
          slideX.setValue(Math.max(gesture.dx, -SLIDE_THRESHOLD * 1.5));
        }
      },
      onPanResponderRelease: (_, gesture) => {
        const current = appStateRef.current;
        if (current === 'idle' && gesture.dx > SLIDE_THRESHOLD) {
          Animated.spring(slideX, {
            toValue: 0,
            useNativeDriver: true,
            tension: 80,
            friction: 10,
          }).start();
          setAppState('selecting');
        } else if (current === 'active' && gesture.dx < -SLIDE_THRESHOLD) {
          Animated.spring(slideX, {
            toValue: 0,
            useNativeDriver: true,
            tension: 80,
            friction: 10,
          }).start();
          stopSessionRef.current();
        } else {
          Animated.spring(slideX, {
            toValue: 0,
            useNativeDriver: true,
            tension: 120,
            friction: 10,
          }).start();
        }
      },
    }),
  ).current;

  // ── Mode selection ──
  const handleModeSelect = useCallback(async (selectedMode: CoachingMode | 'teleprompter') => {
    const pMode = RuntimeConfig.pipelineMode;

    // ── Teleprompter: show input screen first ──
    if (selectedMode === 'teleprompter') {
      if (pMode !== 'gemini') {
        Alert.alert('Gemini Required', 'Teleprompter mode requires Gemini Live. Switch to ⚡ Gemini Live in Settings.');
        return;
      }
      if (!RuntimeConfig.geminiApiKey) {
        Alert.alert('API Key Required', 'Please add your Gemini API key in Settings.', [{ text: 'Open Settings', onPress: () => setAppState('settings') }]);
        return;
      }
      setAppState('teleprompter-input');
      return;
    }

    // ── Gemini Live mode ──
    if (pMode === 'gemini') {
      if (!RuntimeConfig.geminiApiKey) {
        Alert.alert('API Key Required', 'Please add your Gemini API key in Settings.', [{ text: 'Open Settings', onPress: () => setAppState('settings') }]);
        return;
      }

      setMode(selectedMode);
      RuntimeConfig.activeMode = selectedMode;
      setAppState('active');
      setSuggestions([]);
      setTranscript('');
      setLiveTranscript('');
      setGeminiWhisper('');
      setStatus('connecting');

      try {
        // Initialize earpiece audio playback
        initAudioPlayback({ sampleRate: 24000, earpiece: true });

        // Start Gemini Live in Wingman mode
        geminiPipeline.startWingman(selectedMode);

        // Start native audio capture → feeds PCM chunks to Gemini
        const started = await startAudioCapture();
        if (!started) throw new Error('Audio capture failed to start');
      } catch (e: any) {
        console.error('[app] Gemini start failed:', e?.message);
        Alert.alert('Start Failed', e?.message || 'Could not start Gemini Live');
        geminiPipeline.stop();
        setStatus('idle');
        setAppState('idle');
      }
      return;
    }

    // ── Cloud mode ──
    if (pMode === 'cloud') {
      if (!RuntimeConfig.deepgramApiKey && !RuntimeConfig.groqApiKey) {
        let authed = await isAuthenticated();
        if (!authed) {
          await new Promise(r => setTimeout(r, 500));
          authed = await isAuthenticated();
        }
        if (!authed) {
          setIsLoggedIn(false);
          Alert.alert('Sign In Required', 'Please sign in to use Wingman AI.', [{ text: 'Open Settings', onPress: () => setAppState('settings') }]);
          return;
        }
      }
    }

    // ── Local mode ──
    if (pMode === 'local' && (!RuntimeConfig.deepgramApiKey || !RuntimeConfig.groqApiKey)) {
      Alert.alert('API Keys Required', 'Please configure your Deepgram and Groq API keys in Settings.', [{ text: 'Open Settings', onPress: () => setAppState('settings') }]);
      return;
    }

    setMode(selectedMode);
    RuntimeConfig.activeMode = selectedMode;
    setAppState('active');
    setSuggestions([]);
    setTranscript('');
    setLiveTranscript('');
    setStatus('connecting');

    try {
      if (pMode === 'cloud') {
        await cloudPipeline.start(selectedMode);
      } else {
        pipeline.start();
      }

      const started = await startAudioCapture();
      if (!started) throw new Error('Audio capture failed to start');
    } catch (e: any) {
      console.error('[app] Start failed:', e?.message);
      Alert.alert('Start Failed', e?.message || 'Could not start audio capture');
      if (pMode === 'cloud') cloudPipeline.stop();
      else pipeline.stop();
      setStatus('idle');
      setAppState('idle');
    }
  }, []);

  // ── Close panel → idle ──
  const handleClosePanel = useCallback(() => {
    setAppState('idle');
  }, []);

  // ── Start Teleprompter session ──
  const handleStartTeleprompter = useCallback(async () => {
    const hasScript = teleprompterInputMode === 'script' && teleprompterScript.trim();
    const hasTopic = teleprompterInputMode === 'topic' && teleprompterTopic.trim();

    if (!hasScript && !hasTopic) {
      Alert.alert('Input Required', teleprompterInputMode === 'script' ? 'Paste or type the speech you want to deliver.' : 'Enter a topic for your speech.');
      return;
    }

    setAppState('active');
    setMode('social'); // placeholder — teleprompter doesn't use coaching modes
    setSuggestions([]);
    setTranscript('');
    setLiveTranscript('');
    setGeminiWhisper('');
    setStatus('connecting');

    try {
      initAudioPlayback({ sampleRate: 24000, earpiece: true });

      geminiPipeline.startTeleprompter(
        hasScript ? teleprompterScript.trim() : null,
        hasTopic ? teleprompterTopic.trim() : null,
      );

      const started = await startAudioCapture();
      if (!started) throw new Error('Audio capture failed to start');
    } catch (e: any) {
      console.error('[app] Teleprompter start failed:', e?.message);
      Alert.alert('Start Failed', e?.message || 'Could not start teleprompter');
      geminiPipeline.stop();
      setStatus('idle');
      setAppState('idle');
    }
  }, [teleprompterInputMode, teleprompterScript, teleprompterTopic]);

  // ── Auth handlers ──
  const handleSignIn = useCallback(async () => {
    if (!authEmail.trim() || !authPassword.trim()) {
      setAuthError('Please enter email and password');
      return;
    }
    setAuthLoading(true);
    setAuthError('');
    try {
      const result = await signIn(authEmail.trim(), authPassword.trim());
      if (!result?.session) {
        setAuthError('Sign in failed — no session returned');
        return;
      }
      setIsLoggedIn(true);
      setAuthError('');
      // Auto-close settings after successful sign in
      setTimeout(() => setAppState('idle'), 300);
    } catch (e: any) {
      const msg = e?.message || 'Sign in failed';
      if (msg.includes('Invalid login')) {
        setAuthError('Wrong email or password. Need an account? Tap Sign Up.');
      } else {
        setAuthError(msg);
      }
    } finally {
      setAuthLoading(false);
    }
  }, [authEmail, authPassword]);

  const handleSignUp = useCallback(async () => {
    if (!authEmail.trim() || !authPassword.trim()) {
      setAuthError('Please enter email and password');
      return;
    }
    if (authPassword.trim().length < 6) {
      setAuthError('Password must be at least 6 characters');
      return;
    }
    setAuthLoading(true);
    setAuthError('');
    try {
      const result = await signUp(authEmail.trim(), authPassword.trim());
      if (result?.session) {
        // Signed in immediately (email confirmation disabled)
        setIsLoggedIn(true);
        setAuthError('');
        setTimeout(() => setAppState('idle'), 300);
      } else {
        // Email confirmation required
        setAuthError('Check your email to confirm your account, then sign in.');
      }
    } catch (e: any) {
      const msg = e?.message || 'Sign up failed';
      if (msg.includes('already registered')) {
        setAuthError('Account already exists. Tap Sign In instead.');
      } else {
        setAuthError(msg);
      }
    } finally {
      setAuthLoading(false);
    }
  }, [authEmail, authPassword]);

  const handleSignOut = useCallback(async () => {
    await signOut();
    setIsLoggedIn(false);
    setAuthEmail('');
    setAuthPassword('');
  }, []);

  // ── Settings save ──
  const handleSaveSettings = useCallback(async () => {
    // Update pipeline mode
    RuntimeConfig.pipelineMode = pipelineTab;

    setApiKeys({
      deepgram: settingsDeepgram.trim(),
      groq: settingsGroq.trim(),
      openai: settingsOpenai.trim(),
      gemini: settingsGemini.trim(),
    });
    RuntimeConfig.userName = settingsName.trim();
    await saveConfig({
      deepgramKey: settingsDeepgram.trim(),
      groqKey: settingsGroq.trim(),
      openaiKey: settingsOpenai.trim(),
      geminiKey: settingsGemini.trim(),
      userName: settingsName.trim(),
      pipelineMode: pipelineTab,
    });

    // If cloud mode and not signed in, stay on settings so they can sign in
    if (pipelineTab === 'cloud' && !isLoggedIn) {
      return;
    }
    setAppState('idle');
  }, [settingsDeepgram, settingsGroq, settingsOpenai, settingsGemini, settingsName, pipelineTab, isLoggedIn]);

  // ── Derived animation math ──
  const inv = stateV.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });

  const idleSc = breathV.interpolate({
    inputRange: [0, 1],
    outputRange: [0.97, 1.03],
  });
  const actSc = breathV.interpolate({
    inputRange: [0, 1],
    outputRange: [0.92, 1.1],
  });
  const blendSc = Animated.add(
    Animated.multiply(idleSc, inv),
    Animated.multiply(actSc, stateV),
  );

  const glow = (
    v: Animated.Value,
    idle: [number, number],
    act: [number, number],
  ) => {
    const iG = v.interpolate({ inputRange: [0, 1], outputRange: idle });
    const aG = v.interpolate({ inputRange: [0, 1], outputRange: act });
    return Animated.add(
      Animated.multiply(iG, inv),
      Animated.multiply(aG, stateV),
    );
  };

  const g_ambient = glow(glowV, [0.018, 0.045], [0.05, 0.12]);
  const g_outer = glow(glowV, [0.03, 0.07], [0.08, 0.18]);
  const g_mid = glow(secV, [0.05, 0.12], [0.14, 0.28]);
  const g_inner = glow(secV, [0.08, 0.17], [0.18, 0.36]);

  // ── Static data ──
  const orbParticles = useMemo(
    () =>
      Array.from({ length: 14 }, (_, i) => ({
        idx: i,
        radius: ORB * 0.34 + (i % 4) * ORB * 0.08,
        size: 1.4 + (i % 5) * 0.6,
        dur: 6500 + (i % 6) * 1800,
        color: [P.cyan, P.violet, P.blue, P.indigo, P.cyanSoft][i % 5],
      })),
    [],
  );

  const driftParts = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => ({
        startX: ((i - 3) / 6) * ORB * 0.45,
        size: 1.4 + (i % 3) * 0.9,
        dur: 3800 + i * 700,
        delay: i * 550,
        color: [P.cyan, P.blue, P.violet][i % 3],
      })),
    [],
  );

  const stars = useMemo(() => {
    const rr = ORB / 2;
    return Array.from({ length: 10 }, (_, i) => {
      const ang = (i / 10) * Math.PI * 2 + 0.4;
      const dist = rr * (0.2 + Math.random() * 0.6);
      return {
        x: rr + Math.cos(ang) * dist,
        y: rr + Math.sin(ang) * dist,
        r: 0.7 + Math.random() * 1.2,
        dl: i * 280,
        dur: 1400 + Math.random() * 2200,
      };
    });
  }, []);

  // ── Helpers ──
  const fmt = (sec: number) =>
    `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, '0')}`;

  const label = (() => {
    if (appState === 'settings' || appState === 'teleprompter-input') return '';
    if (appState === 'idle') {
      if (!keysLoaded) return 'Loading…';
      if (RuntimeConfig.pipelineMode === 'gemini') {
        return RuntimeConfig.geminiApiKey ? 'Slide to begin' : 'Tap ⚙ to add Gemini key';
      }
      if (RuntimeConfig.pipelineMode === 'cloud') {
        return isLoggedIn ? 'Slide to begin' : 'Tap ⚙ to sign in';
      }
      if (!RuntimeConfig.deepgramApiKey || !RuntimeConfig.groqApiKey) return 'Tap ⚙ to configure';
      return 'Slide to begin';
    }
    if (appState === 'selecting') return 'Select a mode';
    if (status === 'connecting') return 'Connecting to Gemini…';
    if (status === 'listening') return fmt(elapsed);
    if (status === 'thinking' || status === 'speaking' as any) return fmt(elapsed);
    return '';
  })();

  const hint = (() => {
    if (appState === 'active') return '‹ Slide left to stop';
    return '';
  })();

  const selectedModeData = MODES.find(m => m.key === mode);

  // ══════════════ RENDER ══════════════
  return (
    <SafeAreaView style={s.root}>
      <StatusBar
        barStyle="light-content"
        translucent
        backgroundColor="transparent"
      />

      {/* ─── Header ─── */}
      <View style={s.header}>
        <View style={{ width: 38 }} />
        <Text style={s.title}>W I N G M A N</Text>
        <Pressable
          style={s.gearBtn}
          hitSlop={14}
          onPress={() => setAppState(appState === 'settings' ? 'idle' : 'settings')}
        >
          <View style={s.gearOuter}>
            <View style={s.gearInner} />
          </View>
        </Pressable>
      </View>

      {/* ─── Main content area ─── */}
      <View style={{ flex: 1 }}>
        {/* ─── Orb Zone ─── */}
        <View style={s.orbZone}>
          <Animated.View
            style={[s.orbTouch, { opacity: orbDimV }]}
            {...panResponder.panHandlers}
          >
            {/* Aurora blobs */}
            <AuroraBlob
              color={P.cyan}
              w={ORB * 2.4}
              h={ORB * 0.9}
              offX={-ORB * 0.3}
              offY={-ORB * 0.15}
              dur={7000}
            />
            <AuroraBlob
              color={P.violet}
              w={ORB * 2}
              h={ORB * 0.8}
              offX={ORB * 0.25}
              offY={ORB * 0.2}
              dur={8500}
            />
            <AuroraBlob
              color={P.blue}
              w={ORB * 1.6}
              h={ORB * 0.7}
              offX={0}
              offY={-ORB * 0.35}
              dur={6200}
            />

            {/* Glow layers */}
            <Animated.View
              style={[
                s.glowAbs,
                {
                  width: ORB * 3,
                  height: ORB * 3,
                  borderRadius: ORB * 1.5,
                  backgroundColor: P.cyan,
                  opacity: g_ambient,
                },
              ]}
            />
            <Animated.View
              style={[
                s.glowAbs,
                {
                  width: ORB * 2.1,
                  height: ORB * 2.1,
                  borderRadius: ORB * 1.05,
                  backgroundColor: P.indigo,
                  opacity: g_outer,
                },
              ]}
            />
            <Animated.View
              style={[
                s.glowAbs,
                {
                  width: ORB * 1.5,
                  height: ORB * 1.5,
                  borderRadius: ORB * 0.75,
                  backgroundColor: P.violet,
                  opacity: g_mid,
                },
              ]}
            />
            <Animated.View
              style={[
                s.glowAbs,
                {
                  width: ORB * 1.22,
                  height: ORB * 1.22,
                  borderRadius: ORB * 0.61,
                  backgroundColor: P.deepViolet,
                  opacity: g_inner,
                },
              ]}
            />

            {/* Pulse rings */}
            <PulseRing
              delay={0}
              dur={2400}
              maxScale={2.3}
              color={P.cyan}
              size={ORB}
              active={isListening}
            />
            <PulseRing
              delay={800}
              dur={2400}
              maxScale={2.0}
              color={P.violet}
              size={ORB}
              active={isListening}
            />
            <PulseRing
              delay={1600}
              dur={2400}
              maxScale={1.7}
              color={P.blue}
              size={ORB}
              active={isListening}
            />

            {/* Orbiting particles */}
            {orbParticles.map(p => (
              <OrbParticle
                key={`o${p.idx}`}
                idx={p.idx}
                total={14}
                radius={p.radius}
                size={p.size}
                dur={p.dur}
                color={p.color}
                intensity={partI}
              />
            ))}

            {/* Drift particles */}
            {driftParts.map((p, i) => (
              <DriftParticle
                key={`d${i}`}
                startX={p.startX}
                size={p.size}
                dur={p.dur}
                delay={p.delay}
                color={p.color}
                intensity={partI}
              />
            ))}

            {/* ═══ THE ORB ═══ */}
            <Animated.View
              style={[
                s.orbShell,
                {
                  width: ORB,
                  height: ORB,
                  borderRadius: ORB / 2,
                  transform: [{ scale: blendSc }, { translateX: slideX }],
                },
              ]}
            >
              <View
                style={{
                  ...StyleSheet.absoluteFillObject,
                  borderRadius: ORB / 2,
                  backgroundColor: P.orbCore,
                }}
              />
              <View style={centeredCircle(0.88, P.orbInner)} />
              <View style={centeredCircle(0.72, P.orbMid)} />
              <Animated.View
                style={[
                  centeredCircle(0.52, P.orbBright),
                  {
                    opacity: secV.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.45, 0.85],
                    }),
                  },
                ]}
              />
              <Animated.View
                style={[
                  centeredCircle(0.32, P.orbHighlight),
                  {
                    opacity: breathV.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.2, 0.5],
                    }),
                  },
                ]}
              />
              {/* Thinking overlay */}
              <Animated.View
                style={{
                  ...StyleSheet.absoluteFillObject,
                  borderRadius: ORB / 2,
                  backgroundColor: 'rgba(0,140,255,0.18)',
                  opacity: thinkV,
                }}
              />
              {/* Specular highlight */}
              <Animated.View
                style={{
                  position: 'absolute',
                  width: ORB * 0.32,
                  height: ORB * 0.18,
                  borderRadius: ORB * 0.09,
                  backgroundColor: 'rgba(200,200,255,0.12)',
                  top: ORB * 0.11,
                  left: ORB * 0.16,
                  opacity: glowV.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.35, 0.75],
                  }),
                }}
              />
              {/* Secondary specular */}
              <Animated.View
                style={{
                  position: 'absolute',
                  width: ORB * 0.12,
                  height: ORB * 0.06,
                  borderRadius: ORB * 0.03,
                  backgroundColor: 'rgba(180,200,255,0.08)',
                  bottom: ORB * 0.22,
                  right: ORB * 0.2,
                  opacity: secV.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.3, 0.7],
                  }),
                }}
              />
              {/* Surface stars */}
              {stars.map((st, i) => (
                <Star
                  key={`st${i}`}
                  x={st.x}
                  y={st.y}
                  r={st.r}
                  dl={st.dl}
                  dur={st.dur}
                />
              ))}
              {/* Edge rim */}
              <View
                style={{
                  ...StyleSheet.absoluteFillObject,
                  borderRadius: ORB / 2,
                  borderWidth: 1,
                  borderColor: 'rgba(120,100,255,0.09)',
                }}
              />
            </Animated.View>
          </Animated.View>

          {/* Status row */}
          <View style={s.statusRow}>
            {isActive && (
              <Animated.View
                style={[
                  s.statusDot,
                  {
                    backgroundColor: isThinking ? P.violet : P.cyan,
                    opacity: breathV.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.6, 1],
                    }),
                  },
                ]}
              />
            )}
            <Text
              style={[
                s.statusLabel,
                (isActive || isSelecting) && s.statusLabelActive,
              ]}
            >
              {label}
            </Text>
            <SlideHintChevrons visible={appState === 'idle'} />
          </View>

          {/* Active mode chip — text only, no emoji */}
          {isActive && selectedModeData && (
            <View
              style={[
                s.activeChip,
                {
                  borderColor: selectedModeData.color + '50',
                  backgroundColor: selectedModeData.color + '15',
                },
              ]}
            >
              <Text
                style={[s.activeChipText, { color: selectedModeData.color }]}
              >
                {selectedModeData.label}
              </Text>
            </View>
          )}

          {/* Suggestions remaining counter */}
          {isActive && suggestionsRemaining !== null && (
            <Text style={s.hintText}>
              {suggestionsRemaining} suggestions remaining
            </Text>
          )}

          {/* Hint text */}
          {hint !== '' && <Text style={s.hintText}>{hint}</Text>}
        </View>

        {/* ─── HUD Mode Panel Overlay ─── */}
        <HudModePanel
          visible={isSelecting}
          onSelect={handleModeSelect}
          onClose={handleClosePanel}
        />

        {/* ─── Settings Overlay ─── */}
        {appState === 'settings' && (
          <KeyboardAvoidingView
            style={StyleSheet.absoluteFill}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <Pressable
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: 'rgba(3, 3, 8, 0.85)' },
              ]}
              onPress={() => setAppState('idle')}
            />
            <View style={s.settingsPanel}>
              <HudCorner position="tl" size={20} />
              <HudCorner position="tr" size={20} />
              <HudCorner position="bl" size={20} />
              <HudCorner position="br" size={20} />

              <Text style={s.settingsTitle}>⚙ CONFIGURATION</Text>

              <Text style={s.settingsLabel}>Your Name</Text>
              <TextInput
                style={s.settingsInput}
                value={settingsName}
                onChangeText={setSettingsName}
                placeholder="How should the AI refer to you?"
                placeholderTextColor={P.textMuted}
                autoCapitalize="words"
              />

              {/* ─── Pipeline Mode Toggle: Gemini / Cloud / BYO ─── */}
              <View style={s.toggleRow}>
                <Pressable
                  style={[s.toggleBtn, pipelineTab === 'gemini' && s.toggleBtnActive]}
                  onPress={() => setPipelineTab('gemini')}
                >
                  <Text style={[s.toggleBtnText, pipelineTab === 'gemini' && s.toggleBtnTextActive]}>
                    ⚡ Gemini
                  </Text>
                </Pressable>
                <Pressable
                  style={[s.toggleBtn, pipelineTab === 'cloud' && s.toggleBtnActive]}
                  onPress={() => setPipelineTab('cloud')}
                >
                  <Text style={[s.toggleBtnText, pipelineTab === 'cloud' && s.toggleBtnTextActive]}>
                    ☁️ Cloud
                  </Text>
                </Pressable>
                <Pressable
                  style={[s.toggleBtn, pipelineTab === 'local' && s.toggleBtnActive]}
                  onPress={() => setPipelineTab('local')}
                >
                  <Text style={[s.toggleBtnText, pipelineTab === 'local' && s.toggleBtnTextActive]}>
                    🔑 BYO
                  </Text>
                </Pressable>
              </View>

              {pipelineTab === 'gemini' ? (
                <View>
                  <Text style={[s.settingsHint, { color: P.cyan, marginTop: 8, marginBottom: 4 }]}>
                    ⚡ Gemini Live — native audio, lowest latency, always-listening + teleprompter mode
                  </Text>
                  <Text style={s.settingsLabel}>Google AI API Key</Text>
                  <TextInput
                    style={s.settingsInput}
                    value={settingsGemini}
                    onChangeText={setSettingsGemini}
                    placeholder="AIzaSy..."
                    placeholderTextColor={P.textMuted}
                    secureTextEntry
                    autoCapitalize="none"
                  />
                  <Text style={[s.settingsHint, { marginTop: 6 }]}>
                    Get your key at aistudio.google.com → Get API key
                  </Text>
                </View>
              ) : pipelineTab === 'cloud' ? (
                isLoggedIn ? (
                  <View>
                    <Text style={[s.settingsHint, { color: P.success }]}>
                      ✅ Signed in! You're ready to go.
                    </Text>
                    <Pressable
                      style={[s.settingsSaveBtn, { backgroundColor: 'rgba(255,68,102,0.15)', borderColor: P.danger + '40', marginTop: 10 }]}
                      onPress={handleSignOut}
                    >
                      <Text style={[s.settingsSaveText, { color: P.danger }]}>SIGN OUT</Text>
                    </Pressable>
                  </View>
                ) : (
                  <View>
                    {authError !== '' && (
                      <Text style={{ color: P.danger, fontSize: 12, marginBottom: 8 }}>
                        {authError}
                      </Text>
                    )}
                    <Text style={s.settingsLabel}>Email</Text>
                    <TextInput
                      style={s.settingsInput}
                      value={authEmail}
                      onChangeText={setAuthEmail}
                      placeholder="you@email.com"
                      placeholderTextColor={P.textMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                    />
                    <Text style={s.settingsLabel}>Password</Text>
                    <TextInput
                      style={s.settingsInput}
                      value={authPassword}
                      onChangeText={setAuthPassword}
                      placeholder="••••••••"
                      placeholderTextColor={P.textMuted}
                      secureTextEntry
                      autoCapitalize="none"
                    />
                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
                      <Pressable
                        style={[s.settingsSaveBtn, { flex: 1, opacity: authLoading ? 0.5 : 1 }]}
                        onPress={handleSignIn}
                        disabled={authLoading}
                      >
                        <Text style={s.settingsSaveText}>
                          {authLoading ? 'LOADING...' : 'SIGN IN'}
                        </Text>
                      </Pressable>
                      <Pressable
                        style={[s.settingsSaveBtn, { flex: 1, backgroundColor: 'rgba(0,212,255,0.08)', borderColor: P.cyan + '30', opacity: authLoading ? 0.5 : 1 }]}
                        onPress={handleSignUp}
                        disabled={authLoading}
                      >
                        <Text style={[s.settingsSaveText, { color: P.cyan }]}>
                          {authLoading ? '...' : 'SIGN UP'}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                )
              ) : (
                <>
                  <Text style={s.settingsLabel}>Deepgram API Key</Text>
                  <TextInput
                    style={s.settingsInput}
                    value={settingsDeepgram}
                    onChangeText={setSettingsDeepgram}
                    placeholder="dg_..."
                    placeholderTextColor={P.textMuted}
                    secureTextEntry
                    autoCapitalize="none"
                  />

                  <Text style={s.settingsLabel}>Groq API Key</Text>
                  <TextInput
                    style={s.settingsInput}
                    value={settingsGroq}
                    onChangeText={setSettingsGroq}
                    placeholder="gsk_..."
                    placeholderTextColor={P.textMuted}
                    secureTextEntry
                    autoCapitalize="none"
                  />

                  <Text style={s.settingsLabel}>OpenAI API Key (optional — for memory)</Text>
                  <TextInput
                    style={s.settingsInput}
                    value={settingsOpenai}
                    onChangeText={setSettingsOpenai}
                    placeholder="sk-..."
                    placeholderTextColor={P.textMuted}
                    secureTextEntry
                    autoCapitalize="none"
                  />
                </>
              )}

              <Pressable style={s.settingsSaveBtn} onPress={handleSaveSettings}>
                <Text style={s.settingsSaveText}>SAVE</Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        )}
      </View>

      {/* ─── Teleprompter Input Overlay ─── */}
      {appState === 'teleprompter-input' && (
        <KeyboardAvoidingView
          style={StyleSheet.absoluteFill}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable
            style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(3, 3, 8, 0.85)' }]}
            onPress={() => setAppState('idle')}
          />
          <View style={[s.settingsPanel, { top: SH * 0.08 }]}>
            <HudCorner position="tl" size={20} />
            <HudCorner position="tr" size={20} />
            <HudCorner position="bl" size={20} />
            <HudCorner position="br" size={20} />

            <Text style={s.settingsTitle}>🎤 TELEPROMPTER</Text>
            <Text style={[s.settingsHint, { textAlign: 'center', marginBottom: 12 }]}>
              AI speaks in your ear — you repeat it. Nobody knows.
            </Text>

            {/* Toggle: Topic vs Script */}
            <View style={s.toggleRow}>
              <Pressable
                style={[s.toggleBtn, teleprompterInputMode === 'topic' && s.toggleBtnActive]}
                onPress={() => setTeleprompterInputMode('topic')}
              >
                <Text style={[s.toggleBtnText, teleprompterInputMode === 'topic' && s.toggleBtnTextActive]}>
                  💡 Topic
                </Text>
              </Pressable>
              <Pressable
                style={[s.toggleBtn, teleprompterInputMode === 'script' && s.toggleBtnActive]}
                onPress={() => setTeleprompterInputMode('script')}
              >
                <Text style={[s.toggleBtnText, teleprompterInputMode === 'script' && s.toggleBtnTextActive]}>
                  📝 Script
                </Text>
              </Pressable>
            </View>

            {teleprompterInputMode === 'topic' ? (
              <>
                <Text style={s.settingsLabel}>Tell the AI what to talk about</Text>
                <TextInput
                  style={s.settingsInput}
                  value={teleprompterTopic}
                  onChangeText={setTeleprompterTopic}
                  placeholder="e.g. motivational speech for my team"
                  placeholderTextColor={P.textMuted}
                  autoCapitalize="sentences"
                />
                <Text style={[s.settingsHint, { marginTop: 6 }]}>
                  AI creates the speech and feeds it to you line by line
                </Text>
              </>
            ) : (
              <>
                <Text style={s.settingsLabel}>Paste your speech</Text>
                <TextInput
                  style={[s.settingsInput, { height: 140, textAlignVertical: 'top' }]}
                  value={teleprompterScript}
                  onChangeText={setTeleprompterScript}
                  placeholder="Good morning everyone. Today I want to talk about..."
                  placeholderTextColor={P.textMuted}
                  multiline
                  autoCapitalize="sentences"
                />
                <Text style={[s.settingsHint, { marginTop: 6 }]}>
                  AI reads it to you line by line — you repeat
                </Text>
              </>
            )}

            <Pressable style={[s.settingsSaveBtn, { backgroundColor: P.success }]} onPress={handleStartTeleprompter}>
              <Text style={[s.settingsSaveText, { color: P.bg }]}>BEGIN</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      )}

      {/* ─── Live Transcript (when active) ─── */}
      {isActive && liveTranscript !== '' && (
        <View style={s.transcriptBar}>
          <Text style={s.transcriptDot}>●</Text>
          <Text style={s.transcriptText} numberOfLines={2}>
            {liveTranscript}
          </Text>
        </View>
      )}

      {/* ─── Gemini Whisper Bar (what AI is saying in your ear) ─── */}
      {isActive && geminiWhisper !== '' && RuntimeConfig.pipelineMode === 'gemini' && (
        <View style={[s.transcriptBar, { backgroundColor: 'rgba(108, 108, 241, 0.08)', borderColor: 'rgba(108, 108, 241, 0.15)' }]}>
          <Text style={[s.transcriptDot, { color: P.violet }]}>🎧</Text>
          <Text style={[s.transcriptText, { color: P.violet, fontStyle: 'normal', fontWeight: '500' }]} numberOfLines={2}>
            {geminiWhisper}
          </Text>
        </View>
      )}

      {/* ─── Suggestions ─── */}
      {suggestions.length > 0 && (
        <ScrollView
          style={s.sugScroll}
          contentContainerStyle={s.sugWrap}
          showsVerticalScrollIndicator={false}
        >
          {suggestions.map((sg, i) => (
            <SuggestionCard key={sg.id} item={sg} index={i} />
          ))}
        </ScrollView>
      )}

      <View style={{ height: 40 }} />
    </SafeAreaView>
  );
}

// ══════════════════════════════════════════════════════════
//  STYLES
// ══════════════════════════════════════════════════════════
const s = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: P.bg,
  },

  /* Header */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop:
      Platform.OS === 'android' ? (StatusBar.currentHeight ?? 44) + 8 : 8,
    paddingBottom: 4,
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 6,
    color: P.text,
    opacity: 0.8,
  },
  gearBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.04)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gearOuter: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: P.textDim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gearInner: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: P.textDim,
  },

  /* Orb zone */
  orbZone: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -16,
  },
  orbTouch: {
    width: ORB * 3,
    height: ORB * 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glowAbs: {
    position: 'absolute',
  },
  orbShell: {
    overflow: 'hidden',
  },

  /* Status */
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 26,
    minHeight: 22,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    marginRight: 9,
  },
  statusLabel: {
    fontSize: 14.5,
    fontWeight: '500',
    color: P.textMuted,
    letterSpacing: 0.5,
  },
  statusLabelActive: {
    color: P.textDim,
  },

  /* Chevrons */
  chevronRow: {
    flexDirection: 'row',
    marginLeft: 10,
    alignItems: 'center',
  },
  chevronChar: {
    fontSize: 20,
    fontWeight: '300',
    color: P.cyan,
    marginHorizontal: 1,
  },

  /* Active chip — no emoji, text only */
  activeChip: {
    paddingHorizontal: 18,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
    marginTop: 12,
  },
  activeChipText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1,
  },

  hintText: {
    fontSize: 12,
    color: P.textMuted,
    marginTop: 16,
    opacity: 0.7,
    letterSpacing: 0.3,
  },

  /* ─── HUD Panel ─── */
  hudPanelCenter: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
    pointerEvents: 'box-none',
  },
  hudFrame: {
    backgroundColor: P.hudBg,
    borderWidth: 1,
    borderColor: P.hudBorder,
    paddingVertical: 6,
    overflow: 'hidden',
  },

  /* HUD frame decoration */
  hudEdgeH: {
    position: 'absolute',
    height: 1,
    backgroundColor: P.cyan,
    opacity: 0.1,
  },
  hudEdgeV: {
    position: 'absolute',
    width: 1,
    backgroundColor: P.cyan,
    opacity: 0.07,
  },

  hudTopBarLeft: {
    position: 'absolute',
    top: 26,
    left: -1,
    width: 8,
    height: 2,
    backgroundColor: P.cyan,
    opacity: 0.4,
  },
  hudTopBarLeftVert: {
    position: 'absolute',
    top: 26,
    left: -1,
    width: 2,
    height: 14,
    backgroundColor: P.cyan,
    opacity: 0.25,
  },

  hudBottomAccentRow: {
    position: 'absolute',
    bottom: 10,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
  },
  hudBottomAccentLine: {
    width: 44,
    height: 2,
    backgroundColor: P.cyan,
    opacity: 0.25,
  },
  hudBottomAccentAngle: {
    width: 18,
    height: 2,
    backgroundColor: P.cyan,
    opacity: 0.45,
    marginLeft: 4,
    transform: [{ skewX: '-35deg' }],
  },
  hudBottomAccentDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: P.cyan,
    opacity: 0.65,
    marginLeft: 6,
  },

  hudScanLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: P.cyan,
  },

  /* Mode list */
  hudListWrap: {
    paddingVertical: 12,
    paddingHorizontal: 4,
  },
  hudModeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 24,
    marginHorizontal: 10,
    marginVertical: 1,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  hudModeItemSelected: {
    borderColor: P.hudSelectedBorder,
    backgroundColor: P.hudSelectedBg,
  },
  hudModeItemPressed: {
    backgroundColor: P.hudItemHover,
  },
  hudModeArrow: {
    fontSize: 15,
    color: '#3C3E5A',
    marginRight: 18,
    fontWeight: '700',
  },
  hudModeArrowSelected: {
    color: P.cyan,
  },
  hudModeLabel: {
    fontSize: 17,
    fontWeight: '600',
    color: '#4A4C6A',
    letterSpacing: 1.2,
  },
  hudModeLabelSelected: {
    color: P.text,
  },

  /* Suggestions */
  sugScroll: {
    maxHeight: SH * 0.22,
    marginHorizontal: 16,
  },
  sugWrap: {
    paddingBottom: 8,
  },
  sugCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: P.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: P.cardBorder,
    borderLeftWidth: 3,
    paddingVertical: 14,
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  sugIcon: {
    fontSize: 15,
    marginRight: 12,
    marginTop: 1,
  },
  sugText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: P.text,
    opacity: 0.88,
  },

  /* ─── Live Transcript Bar ─── */
  transcriptBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: 'rgba(0, 212, 255, 0.06)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(0, 212, 255, 0.12)',
  },
  transcriptDot: {
    fontSize: 8,
    color: P.cyan,
    marginRight: 10,
    opacity: 0.8,
  },
  transcriptText: {
    flex: 1,
    fontSize: 13,
    color: P.textDim,
    fontStyle: 'italic',
    lineHeight: 18,
  },

  /* ─── Settings Panel ─── */
  settingsPanel: {
    position: 'absolute',
    top: SH * 0.12,
    left: SW * 0.06,
    right: SW * 0.06,
    backgroundColor: P.hudBg,
    borderWidth: 1,
    borderColor: P.hudBorder,
    paddingHorizontal: 24,
    paddingVertical: 22,
  },
  settingsTitle: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 3,
    color: P.cyan,
    marginBottom: 20,
    textAlign: 'center',
  },
  settingsLabel: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1,
    color: P.textDim,
    marginBottom: 6,
    marginTop: 12,
  },
  settingsInput: {
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === 'ios' ? 12 : 10,
    fontSize: 14,
    color: P.text,
  },
  settingsSaveBtn: {
    marginTop: 24,
    backgroundColor: P.cyan,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
  },
  settingsSaveText: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 2,
    color: P.bg,
  },
  settingsHint: {
    fontSize: 12,
    color: P.textDim,
    marginTop: 12,
    lineHeight: 18,
    opacity: 0.8,
  },

  /* ─── Toggle Row ─── */
  toggleRow: {
    flexDirection: 'row',
    marginTop: 16,
    marginBottom: 4,
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 11,
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.02)',
  },
  toggleBtnActive: {
    backgroundColor: 'rgba(0, 212, 255, 0.12)',
    borderColor: P.cyan,
  },
  toggleBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: P.textMuted,
  },
  toggleBtnTextActive: {
    color: P.cyan,
  },
});