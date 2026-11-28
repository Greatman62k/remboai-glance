# G2 UI references and why they matter

## Official Even Realities

- [Software Design Guidelines — Figma](https://www.figma.com/design/X82y5uJvqMH95jgOfmV34j/Even-Realities---Software-Design-Guidelines--Public-?node-id=2922-80782&t=r9P3fmZ2C2glMlQ9-1) — canonical components, spacing, color/green canvas and interaction design. Start here for visual standards.
- [UI/UX Design Guidelines](https://hub.evenrealities.com/docs/build/design-guidelines) — exact 576×288 constraints, icon construction, fake buttons, selection borders, progress and safe glyphs.
- [Display & UI System](https://hub.evenrealities.com/docs/build/display) — SDK container geometry, limits, text, native lists, brightness, supported image sizes and update behavior.
- [Official Video Series — EP 07: Build a Real UI](https://hub.evenrealities.com/docs/learn/videos) — containers, lists and page lifecycle. EP 08 covers gestures/events; EP 09 covers microphone/device APIs.
- [Official starter templates](https://github.com/even-realities/evenhub-templates) — `asr/` demonstrates live speech-to-text mirrored to glasses + phone; `text-heavy/` demonstrates paginated text. Use as implementation references, not as a finished premium visual design.

## Community G2 implementation references

- [Even G2 SDK demo app](https://github.com/nickustinov/demo-app-g2) — runnable screens for plain text, borders/padding, Unicode, native lists, image tiling, container limits and event inspection. Inspect `g2/renderer.ts` for actual container positioning.
- [Even G2 development notes](https://github.com/nickustinov/even-g2-notes) — detailed display, font, container and interaction behavior. Particularly useful: `docs/display.md`, `docs/input-events.md`, `docs/page-lifecycle.md`.
- [Even G2 field notes — real hardware](https://github.com/nr666-dev/even-g2-field-notes) — hardware-measured observations about duplicate press events, event-source loss depending on capture container, foreground/background and audio. Treat as community observations tied to its SDK/app versions; verify on our SDK 0.0.16.
- [OcuClaw LiveUI](https://ocuclaw.com/liveui) — examples of list-with-details, checklist, paged text and compact cards. Useful for choosing interaction patterns; it is a community product example, not the vendor UI kit.
- [Hub Preview Studio](https://github.com/zijiebuzhuang/hub-preview-studio) — side-by-side phone WebView and 576×288 glasses preview with PNG/JSON exports. Its text metrics and native list behavior are approximate; it is a development preview only.
- [G2 two-column list](https://github.com/fuschini/g2-two-column-list) — runnable two-column list example; consider only where a split layout has a clear information benefit.
- [Awesome Even Realities G2](https://github.com/pangoleen/awesome-even-realities-g2) — curated directory to find further G2 samples, tools and design systems.

## Surface separation reminder

A number of community projects contain both a companion-phone browser interface and glasses UI. Do not mistake a dark mobile WebView screenshot for an actual G2 lens design. For Glance, make all decisions for the glasses against a 576×288 output and keep the phone editor as a separate companion surface.

## Licence and attribution

This pack contains original RemboAI Glance concept wireframes and authored design notes. It links to independent projects for reference; it does not bundle their code, images, icons or fonts. Review each referenced project's licence before copying any implementation or asset.
