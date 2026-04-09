# UI Changelog — Wingman AI

## v2.0 — "AI Presence" Overhaul (2026-03-12)

### Orb
- **Removed** grid mesh / radar pattern entirely (orbMesh, gridLines)
- **Added** 15 floating particles inside the orb — each with independent fade + float animations
- Particles use cyan / blue / violet colors distributed in a circle
- **Replaced** hard gradient simulation with stacked radial layers (violet base → blue mid → cyan highlight)
- Orb now **breathes even when idle** (subtle 2.5s scale pulse)
- Active state: faster breathing (1.4s), brighter particles

### Halo / Glow
- **Removed** rigid ring borders (orbGlowOuter borderWidth, orbGlowMiddle solid fill)
- **Replaced** with soft diffuse halo — two layers (cyan outer, violet inner) with large shadowRadius
- Halo pulses and scales independently during active state
- No hard edges anywhere

### Tap Interaction
- **Added** ripple ring animation on orb tap — expands outward and fades (premium feel)

### Colors
- Upgraded palette: cyan (#00D4FF) → blue (#3B82F6) → violet (#8B5CF6)
- Bloom effect via shadow layers on orb and halo

### Mode Selector
- **Added** emoji icons to each mode pill (💬 Social, 🤝 Sales, ❤️ Dating, etc.)
- Selected pill now has cyan glow shadow + gradient border (not just color swap)
- Slightly larger padding, more rounded

### Button
- **Removed** bottom accent line (btnAccentLine)
- Button text now cyan when idle ("● Activate"), red when active ("■ Stop")
- Added subtle cyan shadow glow to idle button

### Status
- Added "Wingman" title header (uppercase, letterSpaced)
- Idle shows "Ready when you are" below orb
- Active shows green dot + "Listening · 0:00"

### API Keys
- **Baked in default Deepgram + Groq keys** as initial state values
- Updated `storage.ts` to fall back to defaults if no saved keys
- App works out of the box without entering settings

### Code Cleanup
- Renamed style object from `styles` to `S` (shorter)
- Removed unused imports (SafeAreaView, Alert, Image)
- Extracted `OrbParticle` as a separate component
- Memoized particle array with `useMemo`
