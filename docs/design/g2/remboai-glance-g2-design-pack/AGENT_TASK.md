# Agent task — implement the RemboAI Glance G2 design references

You are working only in the existing `remboai-glance` frontend repository. This pack is a set of design references; it is not permission to replace the current architecture.

## Mandatory references

Read `G2_DESIGN_SPEC.md`, `screen-layouts.json`, and all native PNG/SVG wireframes in this pack. Also inspect the official Figma source and SDK 0.0.16 declarations:

- https://www.figma.com/design/X82y5uJvqMH95jgOfmV34j/Even-Realities---Software-Design-Guidelines--Public-?node-id=2922-80782&t=r9P3fmZ2C2glMlQ9-1
- https://hub.evenrealities.com/docs/build/design-guidelines
- https://hub.evenrealities.com/docs/build/display
- https://github.com/nickustinov/demo-app-g2
- https://github.com/nickustinov/even-g2-notes
- https://github.com/nr666-dev/even-g2-field-notes
- https://ocuclaw.com/liveui

## Task

Audit the current `src/` glasses renderer and implement the eight proposed glasses screens in the existing state/rendering architecture, adapting to the actual application and SDK 0.0.16 types. Do not rebuild the phone WebView using these wireframes; this is the G2 surface only.

### Screens

1. Inbox with a real native list and clear selected-row indication.
2. Case detail with short, bounded customer-visible context.
3. Draft preview only. Full edit and exact approval stay in phone WebView.
4. Voice ready with microphone visibly OFF and an explicit start action.
5. Voice recording with clear live indicator, elapsed duration and explicit stop action.
6. Transcript preview with safe truncation. Intent selection remains in the phone UI.
7. Reply status with truthful outbox wording; never imply delivery/read if backend only confirms queued/submitted.
8. Case resolved only after the backend confirms explicit resolution.

### G2 design rules

- 576×288 coordinates only; use absolute SDK container geometry. No CSS/flexbox/DOM assumptions on glasses.
- Respect 4-bit greyscale green, transparent/unlit background, container budget (8 text/list + 4 image), exactly one `isEventCapture: 1`, unique IDs/names (max 16 chars).
- Do not attempt font size/weight/alignment styling. The SVG/PNG font is illustrative; native firmware font is authoritative.
- Keep content much shorter than technical capacity. Do not use 400–500 character full-screen content as a target.
- Use only verified firmware glyphs; verify glyphs on 0.0.16 simulator/hardware.
- Use native list selection/scroll where it helps. Remember list limitations: 20 items, 64 chars per item, no row-height or per-item styling and list updates require rebuild.
- For content-only updates, prefer textContainerUpgrade; rebuild only when layout/container structure changes.
- Do not introduce images unless they improve scanability and can be rendered cleanly at native pixel size.

### Interaction and audio safeguards

- Preserve a single shared `onEvenHubEvent` handler. Do not introduce a competing event listener.
- Normalize event envelopes centrally; `CLICK_EVENT=0` may be omitted from wire events. Do not mistake missing `eventType` on an absent event envelope for a click.
- Real-hardware community reports describe duplicate tap observations across text/sys event paths. Verify the SDK 0.0.16 behavior and add cross-envelope physical-press deduplication where justified. Do not toggle recording blindly on each raw event. Use idempotent explicit `startCapture()` and `stopCapture()` transitions.
- Never auto-start recording. Stop on cancellation, app background, disconnect, session loss and errors.
- The simulator's `alsa:null` zero-sample input is not evidence of working microphone capture. Preserve the existing truthful status/error handling.

## Workflow

1. Inspect branch, HEAD, clean state and current renderer.
2. Compare wireframes to current screens, identify the precise rendering failure before large edits.
3. Implement a minimal first screen, validate with SDK 0.0.16 and 576×288 capture, then build remaining screens.
4. Keep the phone WebView layout separate.
5. Add tests for container counts, unique IDs/names, exactly one capture target, truncation, navigation, state rendering, lifecycle cleanup and duplicate event handling.
6. Capture all eight actual G2 simulator screens at 576×288 and inspect them. Label these as simulator captures, not physical-device acceptance.
7. Run `npm test`, `npm run build`, SDK package validation and `git diff --check`.
8. Report actual screenshots, test results and remaining hardware/real ASR/staging gates.

Do not copy third-party code or artwork into the product without checking its licence. Do not change backend routes, draft/outbox semantics, session auth, customer messaging or the mandatory explicit approval workflow. Do not push.
