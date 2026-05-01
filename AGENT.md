# Mechanism Tester — Agent Handoff

## What this is
Browser/Electron app for prototyping 2D physical mechanisms before building them. Think steering linkages, crank-sliders, rotational-to-linear motion. Physics via Planck.js (Box2D port).

## Stack
- Vanilla HTML/CSS/JS — no build step for the web app itself
- Planck.js v1.0.0 — bundled locally at `js/planck.min.js` (NOT from CDN — Brave blocks it)
- Electron 29 — desktop wrapper (`main.js`)
- electron-builder 24 — packaging (`npm run build:win` / `npm run build:linux`)
- `npx serve -p 3737 .` — dev server (reads `serve.json` for CSP headers)

## File layout
```
index.html       — full app shell (topbar, toolbar, canvas, props panel, modal)
style.css        — CSS variables for 3 themes (light/dark/blueprint)
js/app.js        — ALL app logic (~1200 lines, no modules)
js/planck.min.js — physics engine, local copy
main.js          — Electron main process
package.json     — electron + electron-builder
serve.json       — CSP headers for dev server
AGENT.md         — this file
```

## Architecture (js/app.js)
- `APP` — single global state object: bodies[], joints[], camera, sim state
- **Coordinate system**: physics Y-up (meters) ↔ screen Y-down (pixels). `w2s(wx,wy)` = world→screen, `s2w(sx,sy)` = screen→world. Default scale = 80px/m.
- **Body data** (`bd`): `{id, body, shapeType, shapeParams, ex, ey, ea, color, zIndex, label, isStatic, ignoreGravity, density, friction, restitution}`
- **Joint data** (`jd`): `{id, joint, type, bodyAId, bodyBId, laA, laB, motorOn, motorSpeed(rad/s), maxTorque, axisAngle, sliderMotorOn, sliderSpeed, maxForce, lockedToWorld, _unlockedBodyAId, _unlockedLaA}`
- `filterMaskBits: 0` on all fixtures — collisions globally disabled
- `collideConnected: false` on all joints

## Tools (keyboard shortcuts)
`V` select, `R` rect, `C` circle, `P` pivot, `M` motor, `S` slider, `X` delete, `Space` play/pause, `0` reset view

## Joint placement
Tool name → joint type mapping done in handleMouseDown:
```js
const jointType = { addPivot: 'pivot', addMotor: 'motor', addSlider: 'slider' }[tool];
placeJoint(jointType, snapped.x, snapped.y);
```
Single click on 1 body → world anchor. Click on 2 overlapping bodies → body-to-body joint.

## Key mechanics
- **hitTestBodies**: manual bbox/circle math (NOT fixture.testPoint — unreliable without world.step)
- **Per-body gravity**: `bd.ignoreGravity` → `body.setGravityScale(0)` applied in `startSim()`
- **Lock to World**: joint checkbox that changes bodyAId to 'world', stores original in `_unlockedBodyAId`
- **Motor speed**: stored internally as rad/s, UI displays/accepts RPM (converted on read/write)

## How to build a crank mechanism (common use case)
1. Draw a circle
2. Draw a rectangle overlapping the circle's edge
3. Motor tool → click circle center (world anchor) → circle spins in place
4. Pivot tool → click where circle and rectangle overlap → connecting rod
5. Play → circle rotates, rectangle swings under gravity

## Running
```bash
# Dev (web preview at localhost:3737)
npx serve -p 3737 .

# Desktop
npm start

# Package
npm run build:win    # → dist/*.exe installer
npm run build:linux  # → dist/*.AppImage
```

## Known issues / things to watch
- CSP: Brave/Edge block CDN scripts — Planck.js must stay local (`js/planck.min.js`)
- `filterMaskBits` property name in Planck.js v1.0.0 is correct (confirmed via `m_filterMaskBits`)
- `body.setGravityScale()` is a standard Planck.js API, works correctly
- The preview server (Claude Code's internal preview) uses the same Chromium engine — good for testing
- Save/load uses `.mech` JSON files via browser download/upload

## What works
- Shapes: rectangle (drag to size), circle (center→radius drag)
- Joints: pivot, motor (revolute+motor), slider (prismatic)
- Joint icons: cyan P (pivot), orange M+arc (motor), green S+rail (slider)
- Properties panel: label, color, z-index, static, no-gravity, size, physics params, motor RPM/torque, slider speed/force/angle, lock-to-world
- Themes: light, dark, blueprint
- Camera: pan + zoom
- Save/Load: JSON `.mech` files
- Electron packaging: win (NSIS installer) + linux (AppImage)
