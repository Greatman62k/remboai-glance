# RemboAI Glance — G2 UI design pack

This design pack is intended to be fed directly to the implementation agent. It contains native 576×288 wireframes, editable SVGs, SDK-oriented geometry JSON, a practical design specification, references and an implementation prompt.

## Contents

- `G2_DESIGN_SPEC.md` — display constraints and Glance-specific design rules.
- `AGENT_TASK.md` — ready-to-use task for the frontend agent.
- `screen-layouts.json` — proposed container positions, text, IDs, capture flags and list item data.
- `wireframes/*.png` — native 576×288 concept frames.
- `wireframes/*-3x.png` — 3× pixelated previews for visual inspection.
- `wireframes/*.svg` — editable vector approximations.
- `reference-links/REFERENCES.md` — official and community source links.

**Important:** these are proposed RemboAI designs, not official Even Realities screens and not captures from a running RemboAI build. RGB/green tones in the previews convey hierarchy only. The hardware uses 4-bit monochrome green with unlit pixels transparent. The native firmware font/line-height must be verified in simulator and on actual G2.

## Recommended use

1. Open the Figma file linked in `reference-links/REFERENCES.md` for vendor design principles and components.
2. Give the complete zip to the frontend coding agent. Start with `AGENT_TASK.md`.
3. Have the agent inspect the installed SDK 0.0.16 declarations and existing renderer before changing code.
4. Verify the inbox in a 576×288 simulator capture before implementing all screens.
5. Treat simulator images as simulator evidence only; hardware fit, gestures, optical contrast and microphone capture still require a physical G2.
