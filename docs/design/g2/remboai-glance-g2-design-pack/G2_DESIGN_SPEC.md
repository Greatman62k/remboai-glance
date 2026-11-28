# RemboAI Glance — G2 Display Design Specification

**Purpose:** implementation-ready reference for the G2 (glasses) display, kept separate from the companion-phone WebView.

**Status:** proposed Glance design system informed by Even Realities' official G2 UI/UX guidelines, official SDK docs, and independent community examples. These wireframes are not official vendor assets, not screenshots from a running app, and not evidence of hardware acceptance.

## 1. Primary source of truth

1. Official [Even Realities Software Design Guidelines in Figma](https://www.figma.com/design/X82y5uJvqMH95jgOfmV34j/Even-Realities---Software-Design-Guidelines--Public-?node-id=2922-80782&t=r9P3fmZ2C2glMlQ9-1). This is the canonical source for vendor layout, components, interaction patterns and visual standards.
2. Official [G2 UI/UX Design Guidelines](https://hub.evenrealities.com/docs/build/design-guidelines).
3. Official [G2 Display & UI System](https://hub.evenrealities.com/docs/build/display).
4. Official [Even Hub starter templates](https://github.com/even-realities/evenhub-templates), especially `asr/` and `text-heavy/`.

## 2. Hardware/display constraints that drive the design

- Canvas: exactly **576 × 288 px** per eye, origin top-left.
- Display: **4-bit grayscale (16 levels)** translated to monochrome green on device. Unlit/black pixels are transparent; the real world remains visible behind them.
- This is **not a DOM/CSS surface**. Lens UI is assembled from SDK text, list and image containers at absolute coordinates. Do not use phone CSS layout assumptions for glasses rendering.
- Per page: at most 8 text/list containers and 4 image containers; exactly one container has `isEventCapture: 1`. Every container ID and name must be unique within the page; names max 16 characters.
- Text containers are plain, left/top aligned; no font-family, point-size, weight, italic or alignment controls. Device firmware uses one LVGL font and silently drops unsupported glyphs. `textColor` (SDK 0.0.14+) is 0–4 brightness; avoid 0 unless physically tested. Borders use their separate grayscale scale.
- Native lists: at most 20 items, each up to 64 characters; row height and per-item styling are not controlled by the app; list changes require page rebuild.
- Image containers: max 288 × 144; artwork should be simple and high-contrast. Do not use photographic content for routine case UI.
- No fill/background property. Use whitespace, short lines, and restrained container borders.

## 3. Design principles for Glance

### One task per screen
Each glasses page answers one question: what needs attention, what is this case about, what is the current draft state, is audio recording, what did speech recognition return, and what happened to the approved reply?

### Glanceable, not dense
Keep the number of simultaneous concepts low. The 400–500 character full-screen text capacity is a technical ceiling, not a design target. These layouts intentionally use roughly 3–7 short lines.

### Phone owns full-text work
The glasses present short context, navigation, recording state and transcript previews. The phone companion WebView owns full transcript inspection, reply/instruction intent selection, full draft editing, exact-text approval and any larger controls. Do not compress the phone editor onto the G2.

### Explicit, truthful status
- Microphone is visibly OFF until the owner explicitly starts it.
- Recording state remains visible until an explicit stop, cap, or lifecycle abort.
- Transcription is not success until the backend responds with `data.transcript`.
- A queued/submitted outbox reply is not delivery confirmation. Use wording like `OUTBOX: QUEUED` and `DELIVERY NOT CONFIRMED` when that is the actual state.
- Case resolution is shown only after the backend confirms the owner action.

### Avoid ambiguous toggles
A tap should be interpreted once. Community reports from real hardware describe one physical press reaching more than one event envelope. Normalize events centrally and deduplicate across event sources; use explicit `startCapture()` and `stopCapture()` state transitions rather than a raw toggle callback. Validate this behavior with SDK 0.0.16 and hardware before claiming it is resolved.

## 4. Proposed screen set

The PNGs are native-pixel wireframes; the SVGs are editable vector approximations. Geometry and SDK-oriented content hints are in `screen-layouts.json`.

| Screen | Primary primitive | Interaction | What stays off-glasses |
|---|---|---|---|
| Inbox | Native `ListContainerProperty` with a selected row | Scroll/select; tap opens case | Full case history and customer profile |
| Case detail | Text container with compact summary | Tap continues; back returns | Full timeline and long customer text |
| Draft preview | Bounded text preview | Open/continue to phone review | Full editable draft and approval action |
| Voice ready | Explicit microphone-off screen | Owner explicitly starts capture | Permission/settings UI |
| Voice recording | Obvious recording indicator and elapsed time | Owner explicitly stops; max 40 sec | Audio waveform/controls not supported or needed |
| Transcript preview | Short, truncated transcript snippet | Continue to phone to choose intent | Full transcript review and intent choice |
| Reply status | Outbox state and delivery caveat | View current status | Delivery/read receipt claims |
| Case resolved | Owner resolution confirmation | Return to inbox | Full audit history |

The copy in the wireframes is illustrative synthetic sample data. Replace it with the existing deterministic fixture only after inspecting that fixture in the repository.

## 5. Layout tokens and conventions

- Safe inset: 24 px left/right for ordinary text.
- Header zone: y≈14–44 px.
- Main content zone: y≈60–226 px.
- Footer/action zone: y≈247–276 px.
- Borders: 1 px for quiet grouping; 2 px only for active capture emphasis. The SVG/P​NG hues represent brightness hierarchy, not arbitrary RGB output on G2.
- Copy: concise uppercase metadata; sentence case for customer language. Prefer simple ASCII or glyphs in the official supported list. Verify any Unicode icon on device.
- Use the native list only for actual selectable rows; do not fake a mobile card deck.

## 6. Implementation notes for SDK 0.0.16

- Preserve existing bridge initialization and app state. Do not add a competing renderer or replace the event handler.
- Use `createStartUpPageContainer` once for the first actual page, then `rebuildPageContainer` for structural changes. Use `textContainerUpgrade` for content-only updates where container IDs/names remain stable.
- Keep `containerTotalNum` equal to the actual combined count. Exactly one page container should set `isEventCapture: 1`.
- `zOrderIndex`, if used, must be set on every container on that page with unique values; otherwise omit it on all containers.
- Validate all props with installed 0.0.16 types. Do not infer list item metrics or text font metrics from a desktop browser.
- Keep simulator limitations separate from actual G2 behavior. A successful SDK method result means the request was accepted, not necessarily that physical pixels were visible.

## 7. Design acceptance

For each screen: capture the simulator output at 576×288; inspect actual text, truncation, borders and event capture; verify interactions and navigation. Then test on physical G2 because the simulator does not establish real-world readability, optical visibility, event semantics or mic capture.

## 8. Reference materials

See `reference-links/REFERENCES.md` for official and community references. Do not copy third-party artwork or code into the product without reviewing its licence and compatibility.
