# PCOL Snooker — Clean-Room Recreation & 2-Player Online Edition

Faithful clean-room recreation of **PCOL Snooker** (`heyzxz/all-about-pcol`), built from scratch in **TypeScript + Babylon.js + custom GLSL shaders + procedural Web Audio + authoritative Node.js WebSocket multiplayer** — zero external proprietary assets required.

## Quick Start

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3001` in two browser windows (or share the `?room=CODE` invite link across devices on your network) to play **2-Player Online**!

### Development Mode
Run the backend and Vite dev server in separate terminals:
```bash
npm run dev:server   # WebSocket server on :3001
npm run dev          # Vite frontend on :5173 (proxies /ws -> :3001)
```

## Verification Suites
```bash
npm run typecheck      # Strict TypeScript check (client + shared + server)
npm run test:fidelity  # Table geometry + std-sno rules + head-to-head physics comparison vs PCOL
npm run test:mp        # 12-step automated 2-player WebSocket E2E multiplayer test
```

## Features
- **Exact PCOL Physics Core (`src/shared/physics/`)**: Custom event-driven CCD billiard engine with `Mat3` float32 inertia math, `gravity = (0, -19, 0)`, `tPrecision = 3e-4`, `rollingFriction = 0.013`, `airAngularDamping = 0.99`, `frictionS = 0.01`, `frictionP = 0.15` (combined with `max`), `restitution` (`ball: 0.985, ground: 0.3, sidehard: 0.92, sidesoft: 0.45, tunnel: 0, pocket: 0.002`), `tipMass = 0.15`, `tipFriction = 0.9`, `ballRadius = 0.02625`, `ballMass = 1.5`, and parametric 66-polygon snooker collision table with smooth curved pocket-jaw normals.
- **Exact `std-sno` Rules Engine (`src/shared/rules/`)**: Opening break in the D-area, red/color alternation, sequential colors (Y→G→Br→Bl→P→Bk), exact penalty calculation (`-7` on `COLOR_ALL` miss/red hit, `-max(4, offending, target)` otherwise), 3-pass color respot & cue-ball respot, break/max-break/accuracy stats, **plus** real-time `LEFT` remaining points & `LEAD` counter and **Concede Frame**.
- **2-Player Online Multiplayer (`src/server/`, `src/client/network.ts`)**:
  - **Create Room** (6-character room code + copyable `?room=CODE` invite link)
  - **Join Room** by code
  - **Quick Match** automatic pairing
  - Authoritative Node.js server running the identical shared physics & `std-sno` referee
  - Live opponent cue-stick aiming mirror (~18 Hz)
  - Periodic mid-shot keyframe reconciliation + exact final settled snapshot
  - Reconnect token & 60s disconnect grace timer, Concede, and 2/2 Rematch voting
- **Single Play (AI-1 Easy / AI-2 Normal / AI-3 Hard)** & **Free Practice**
- **Instant Shot Replay**: Elevated side overview + auto-generated pocket cameras (`C` to cycle), scrubber, `Space` play/pause, hold `S` for `0.25×` slow motion.
- **Procedural 3D Visuals & Shaders**: Dynamic glossy `pcolBall` shader with box-parallax room reflections, overhead canopy strip specular highlights, inter-ball reflections, and contact AO; `pcolCarpet` baize felt with cotangent-frame micro-normal perturbation; procedural club room, brass/leather pockets, mahogany table, cue stick, and `planebatch`/`powerview` aiming guides.
- **Procedural Web Audio Acoustics**: Cue strike, phenolic ball clacks, cushion thuds, pocket drops, foul & score chimes (toggleable mute button in top-right).

## Controls

| Mode | Input | Action |
|---|---|---|
| Standing | `A / D` or `← / →` or Drag | Orbit around table |
| Standing | `W` or `↑` | Aim down cue |
| Standing | `X` | Hold to crouch |
| Standing | `P` | Place cue ball (when in hand) |
| Standing | `R` | Reset look target |
| Aiming | `A / D`, `← / →`, or Drag (`Shift` fine) | Rotate aim |
| Aiming | `Space` | Shoot |
| Aiming | `Alt/cmd + Drag` or bottom-left Spin Ball | Add side/top/back spin |
| Aiming | `C` | Clear spin |
| Aiming | Mouse Wheel or `Q / E` | Adjust power |
| Aiming | `Alt/cmd + Wheel` or `[ / ]` | Adjust cue elevation (0°–45°) |
| Aiming | `S` or `↓` | Stand back up |
| Replay | `Space` / `S` / `C` / `Esc` | Play-Pause / Hold 0.25× Slow-mo / Cycle Camera / Exit |
| Global | `Esc` / `/` | Pause Menu / Controls Guide |
