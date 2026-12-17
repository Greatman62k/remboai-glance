# RemboAI Glance

**Your AI receptionist handles routine work. You handle the decisions on your Even Realities G2.**

**Hackathon:** Heads Up: Even Realities Hackathon 2026
**Track:** Messaging & News · **Special prize:** Best Telegram Integration · [Judging criteria](https://dorahacks.io/hackathon/even-realities/detail#judging)

RemboAI Glance is a glasses-first escalation client for salon and barbershop owners. It extends RemboAI's customer-reception workflow by bringing conversations that need human judgement to the owner's G2. The owner can inspect customer-visible context, prepare or dictate a reply, review the exact outgoing text, approve it, check its submission status, and resolve the case. The phone is a companion for pairing, recovery, and optional editing, and the normal operating surface is the glasses.

Glance does not mirror a messaging app on smart glasses. It gives a busy owner a safe, focused way to handle the exceptions their receptionist should not decide alone.

> **Status:** The connected Glance workflow has been exercised using real backend case data. The screenshots include captures taken live from the running Even Hub Simulator, and fixture examples are identified as synthetic. Physical G2 microphone and ring acceptance, and packaged-WebView networking, remain separate verification items. See [Verification and limitations](#verification-and-limitations).

**Prior work:** The [RemboAI backend](https://github.com/Greatman62k/remboai) existed before this hackathon.

## Contents

- [At a glance](#at-a-glance)
- [Demo](#demo)
- [Judge quickstart](#judge-quickstart-interactive-synthetic-demo)
- [Built during the hackathon](#built-during-the-hackathon)
- [The problem](#the-problem)
- [Example](#example)
- [Why it matters](#why-it-matters)
- [What makes Glance different](#what-makes-glance-different)
- [The owner workflow](#the-owner-workflow)
- [Designed for the G2 display and controls](#designed-for-the-g2-display-and-controls)
- [Voice input with an explicit human decision](#voice-input-with-an-explicit-human-decision)
- [Reply state and safety](#reply-state-and-safety)
- [Design decisions](#design-decisions)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Technology](#technology)
- [Run the Glance client locally](#run-the-glance-client-locally)
- [Verification and limitations](#verification-and-limitations)
- [Security notes](#security-notes)
- [Roadmap](#roadmap)
- [FAQ](#faq)
- [Acknowledgements](#acknowledgements)
- [License](#license)

<p align="center">
  <img src="docs/glasses-first-captures/inbox.png" alt="RemboAI Glance inbox on the Even Hub G2 simulator" width="48%" />
  <img src="docs/glasses-first-captures/case-page-1.png" alt="Customer case context on the Even Hub G2 simulator" width="48%" />
</p>
<p align="center"><sub>Native 576 × 288 frames captured from the running Even Hub Simulator, not design mockups or physical G2 photos. Screens marked Glance Demo or Simulation show fixture content. Live backend case data was tested separately.</sub></p>

---

## At a glance

| | |
|---|---|
| **Built for** | Salon and barbershop owners who are serving customers while enquiries arrive |
| **Wearable** | Even Realities G2, through Even Hub |
| **Primary workflow** | Escalation inbox → case context → reply preparation → exact-text review → approval → outcome → resolution |
| **Customer channel in the demo** | Telegram |
| **Companion phone** | Pairing, recovery, device administration, and optional long-form editing |
| **Backend** | The existing RemboAI platform, extended with a dedicated Glance API |

## Demo

**Demo video:** [Watch RemboAI Glance on Even Realities G2](https://youtu.be/GC5JCG9KSKU)

The walkthrough follows one escalation from inbox to resolution: opening a case, reading its context, preparing a draft by voice, reviewing the exact text page by page, approving it, and checking the outcome.

The self-guided judge walkthrough below runs in the Even Hub Simulator with synthetic records. Separately, the connected Glance workflow has been exercised against real backend case data. The fixture walkthrough is not footage of physical glasses and does not make live backend or ASR requests. To step through the repeatable fixture screens, see [Synthetic screen previews](#synthetic-screen-previews).

### Judge quickstart: interactive synthetic demo

From the repository root, install the locked dependencies and start the local UI in fixture mode. The installed Vite version requires Node.js **20.19 or newer in the 20.x series, or 22.12 and newer**; the lockfile supplies Even Hub SDK 0.0.16 and Simulator 0.9.5.

```bash
npm ci
VITE_GLANCE_DEMO_FIXTURES=true npm run dev -- --host 127.0.0.1
```

In a second terminal, launch the simulator:

```bash
npm exec -- evenhub-simulator -- 'http://127.0.0.1:5173' --automation-port 9898 --no-glow
```

In the companion WebView, choose **Open synthetic development demo**. Use a fresh local origin or browser profile without a saved Glance session so startup does not validate an earlier live session first. Then follow the G2 workflow from Inbox through case review, simulated voice, exact-text review, approval, outcome, and resolution. Cases, AI drafts, transcript, reply status, and resolution are fixture behavior—not live AI or ASR. The microphone stays off, and the demo flow does not call the backend or send a message. For a single screen at a time, use the [`g2-preview` routes](#synthetic-screen-previews).

## Built during the hackathon

- **The Glance G2 client:** TypeScript and Vite app with native 576 × 288 layouts, paginated case context, and SDK event handling for touch and ring input.
- **The dedicated Glance API:** authenticated endpoints on the RemboAI backend for pairing, inbox, case context, drafts, transcription, reply approval, outcome, and resolution.
- **The voice flow:** bounded, owner-started G2 microphone capture, with a choice between using a transcript as a reply or as an instruction.
- **Exact-text approval:** page-by-page review followed by a separate confirmation action.
- **Reply outcome tracking:** distinct queued, submitted, delivered, failed, and unknown states, with owner acknowledgement for unknown outcomes.
- **Safe retries:** payload-bound idempotency records that survive a WebView interruption.

## The problem

A salon owner can be in the middle of a haircut, colour treatment, or consultation while customer messages continue to arrive. Some questions are routine: service information, opening hours, or supported booking requests. Others need the owner's judgement: an exception, a complaint, a special request, or a detail the receptionist should not invent.

Making the owner inspect every message creates constant interruptions. Letting automation answer every message creates a different risk: the system may make a business decision that belongs to a person.

## Example

A customer asks, "Are walk-ins still accepted this afternoon?" The question needs the owner's confirmation, so RemboAI raises an escalation. While finishing a colour treatment, the owner opens the case on G2, checks the conversation, prepares a short reply, reviews the exact wording page by page, and approves it. Glance then shows the reply's actual submission state. If the sending outcome is uncertain, it does not send the message again automatically.

This is an illustrative scenario using synthetic demo content, not a real customer conversation.

## Why it matters

Glance reduces avoidable interruptions while keeping the owner in charge of consequential customer decisions. It gives the owner a compact view of the conversation, a way to prepare a response while working, and a deliberate approval step before the response enters the sending queue.

The design has three operational goals: keep routine work moving, preserve human judgement for exceptions, and make the outcome of an approved reply visible so the owner never has to assume it.

## What makes Glance different

- **Built around exceptions:** Glance connects to the receptionist's owner-escalation workflow, so the owner sees the cases that need judgement and skips the routine stream.
- **Context first:** the owner can inspect the customer-visible case history before preparing a reply.
- **Voice assists drafting:** spoken input creates or revises a draft. Only a separate approval action can queue a reply.
- **Inspectable approval:** the owner reads the exact final text page by page and then confirms it.
- **Honest outcomes:** queued, submitted, delivered, failed, and unknown are separate states, and provider acceptance is never reported as customer delivery.

Responsibility is split as follows:

- RemboAI handles supported routine customer interactions through its receptionist workflows.
- When a conversation needs a person, the backend records an owner escalation.
- Glance puts the case and its relevant customer-visible context on the G2.
- The owner remains responsible for the final decision and any outgoing reply.

## The owner workflow

The normal operating loop stays on the glasses. The paired phone is not required to inspect a case, prepare a reply, review it, approve it, check its outcome, or resolve it.

```mermaid
---
config:
  theme: base
  look: classic
  themeVariables:
    background: "#FFFFFF"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
---
flowchart TD
    A[Customer sends a message] --> B[RemboAI receptionist processes the conversation]
    B --> C{Can the receptionist safely handle it?}
    C -->|Yes| D[Handle the supported enquiry or booking flow]
    D --> E[Respond to the customer]
    C -->|Needs owner judgement| F[Create or update an owner escalation]
    F --> G[Case appears in Glance Inbox]
    G --> H[Owner opens the case on G2]
    H --> I[Review customer-visible context]
    I --> J{Prepare the reply}
    J -->|AI suggestion| K[Generate a contextual draft]
    J -->|Voice| L[Record on G2 and transcribe]
    L --> M{Choose transcript intent}
    M -->|Use as reply| N[Create owner-authored draft]
    M -->|Use as instruction| O[Revise an eligible AI draft]
    K --> P[Review the draft]
    N --> P
    O --> P
    P --> Q[Read the exact outgoing text page by page]
    Q --> R[Separate explicit approval on G2]
    R --> S[Approved reply enters backend outbox]
    S --> T[Inspect the actual reply outcome]
    T --> V{Is the outcome known?}
    V -->|Yes| W[Resolve the case with a reason]
    V -->|Unknown| X[Review warning and acknowledge uncertainty]
    X --> W

    classDef external fill:#0000FF,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef backend fill:#008000,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef owner fill:#FFA500,stroke:#000000,color:#000000,stroke-width:1px
    classDef wearable fill:#0000FF,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef complete fill:#008000,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef warning fill:#FF0000,stroke:#000000,color:#000000,stroke-width:1px
    class A external
    class B,C,D,K,O backend
    class F,J,M,Q,R,T,V owner
    class G,H,I,L,N,P wearable
    class E,S,W complete
    class X warning
```

### What the owner can do

| Glance area | Purpose |
|---|---|
| **Inbox** | Browse owner work and open an escalation without opening the phone |
| **Case** | Inspect bounded pages of customer-visible conversation context and the current case state |
| **Voice** | Start a short, owner-initiated G2 microphone recording and choose how its transcript is used |
| **Outcome** | Inspect reply submission state, acknowledge an uncertain result when required, and resolve the case |
| **Schedule** | View the owner's salon-local daily schedule as a read-only supporting view |

A generated draft is a suggestion and a transcript is input. Neither sends anything until the owner reviews and approves the final text.

See [Glasses-first workflow details](docs/glasses-first-workflow.md) for the interaction model, recovery behavior, performance notes, and simulator capture references.

## Designed for the G2 display and controls

The G2 display is a compact **576 × 288** surface. Glance uses four reusable native layout families instead of shrinking a phone interface onto the glasses: home/inbox, case and reply workspace, voice interaction, and outcome/confirmation. Long messages are paginated to keep the text legible.

| Input | Glance behaviour |
|---|---|
| Swipe or scroll up/down | Browse inbox rows, conversation context, draft/transcript/reply pages, and sequential review pages |
| Single click | Open the selected inbox case. On other screens, move focus between available actions |
| Double-click | Activate the visibly selected action |
| Native contextual menu | Provide named shortcuts for the current screen |
| Long press/release | Reserved for Even Hub's contextual menu. Glance does not use it for critical actions |

On the inbox root, double-click invokes Even Hub's system exit confirmation. The same selection and activation model applies to supported G2 touch and ring event sources. Physical ring and temple behaviour still requires device validation. See [Verification and limitations](#verification-and-limitations).

Case resolution is an exception to generic double-click activation: the owner selects a reason, then chooses the named **Confirm resolve** menu action. A generic double-click on the reason list cannot resolve the case.

### Exact-text approval

Before approval, Glance divides the outgoing reply into ordered pages of up to five wrapped text lines. The owner advances through the pages in order, and only after the review sequence is complete does the final-confirmation action become available.

Review progress resets if the text changes, the case version changes, the owner cancels, or the app resumes from a background interruption. If the G2 renderer may alter unsupported characters, Glance offers an explicit **Create ASCII copy** action. It creates a new version of the text, and the owner reviews it from the beginning before approving.

<p align="center">
  <img src="docs/glasses-first-captures/draft.png" alt="Draft preview on the G2 simulator" width="48%" />
  <img src="docs/glasses-first-captures/approval-review.png" alt="Page-by-page outgoing text review on the G2 simulator" width="48%" />
</p>
<p align="center"><sub>Draft preparation and exact-text review using synthetic simulator content.</sub></p>

## Voice input with an explicit human decision

Voice is an optional way to prepare or revise a reply while the owner's hands are occupied. It grants no permission to approve, send, or resolve anything.

1. The owner navigates to **Voice** and explicitly selects **Start**.
2. Glance opens the G2 microphone and accepts only glasses-source audio events. There is no phone-microphone fallback.
3. Audio is captured as mono, 16 kHz, signed 16-bit little-endian PCM, with a 40-second limit (1,280,000 bytes).
4. The bounded audio buffer is submitted to the authenticated Glance transcription endpoint.
5. The owner chooses **Use as reply**, **Use as instruction**, or cancel.
6. The resulting draft goes through the same exact-text approval process as any other draft.

**Use as reply** creates an owner-authored manual draft. **Use as instruction** is available only when an eligible current, unexpired, unedited AI draft exists, and it revises that draft.

The microphone closes on stop, cancellation, backgrounding, navigation, errors, session loss, or page exit, and recording never resumes automatically after suspension.

**Data handling:** audio is not persisted and is cleared after upload, failure, cancellation, or navigation. The transcript stays in active app memory until the owner chooses an intent. After that choice, a pending idempotency record may temporarily hold the selected draft or revision payload so an interrupted write can reuse the same action key, and it is cleared on success. Neither audio nor transcript is written to logs or analytics.

<p align="center">
  <img src="docs/glasses-first-captures/voice-ready.png" alt="Voice ready screen on the G2 simulator" width="31%" />
  <img src="docs/glasses-first-captures/voice-recording.png" alt="Simulated voice recording screen on the G2 simulator" width="31%" />
  <img src="docs/glasses-first-captures/transcript-preview.png" alt="Transcript preview on the G2 simulator" width="31%" />
</p>
<p align="center"><sub>Voice UI states shown in the simulator. These captures do not represent a live microphone recording or a successful ASR-provider transaction.</sub></p>

The connected voice workflow has also been exercised while Glance was using real backend case data. The captures above are live simulator captures of UI states, with simulated recording and transcript states labeled in the display. They do not establish physical G2 microphone behavior.

## Reply state and safety

Glance keeps approval, provider submission, delivery, and case resolution visibly separate.

| State | Meaning |
|---|---|
| **Queued** | RemboAI has durably recorded the approved reply for sending |
| **Sending** | The backend is attempting provider submission |
| **Submitted** | The messaging provider accepted the send request. This does not prove that the customer received or read it |
| **Delivered** | A provider delivery receipt was received, where that channel supports one |
| **Failed** | The provider definitively rejected the submission or the backend recorded a known failure |
| **Unknown** | The outcome is ambiguous. The customer may already have received the message, so Glance does not blindly retry |

For the Telegram demonstration, provider acceptance is not presented as customer delivery confirmation. An unknown outcome requires an explicit owner acknowledgement before resolution. Resolving a case does not mark a payment as paid, issue a refund, or otherwise alter payment state.

<p align="center">
  <img src="docs/glasses-first-captures/reply-status.png" alt="Queued reply status on the G2 simulator" width="48%" />
  <img src="docs/glasses-first-captures/resolve.png" alt="Case resolution screen on the G2 simulator" width="48%" />
</p>
<p align="center"><sub>A queued reply and the normal resolution flow, using synthetic simulator content.</sub></p>

Further safeguards:

- **Owner-scoped authority:** the paired session determines salon and owner access. The client does not supply salon, customer, recipient, or channel IDs as authority.
- **Server-side revalidation:** the backend checks the current owner-to-salon relationship whenever it handles an authenticated request.
- **Version-aware actions:** stale case or draft state is rejected rather than applied to outdated context.
- **Idempotent writes:** a pending action keeps its key and exact payload across a WebView interruption, so a retry does not create a duplicate action.
- **Bounded voice capture:** only an owner-started G2 microphone session is accepted.

## Design decisions

- **Why review text page by page?** The G2 has a 576 × 288 display. Pagination keeps the final wording readable and gives the owner a deliberate review sequence before approval.
- **Why no automatic sending?** A customer-facing commitment belongs to the business owner. An AI suggestion is not permission to send it.
- **Why can voice not approve?** Transcription can be incomplete or incorrect. Voice can prepare a draft, but a separate explicit action is required to approve it.
- **Why create an ASCII copy?** Some characters may not render consistently on the G2. Glance creates a visibly display-safe copy and requires a fresh review because the text has changed.
- **Why avoid automatic retries after an unknown outcome?** A provider may have accepted a message even when the response was lost. Resending could create a duplicate, so the owner must inspect and acknowledge the uncertainty.

## Architecture

RemboAI Glance is a separate G2-facing client integrated with the existing RemboAI backend. The backend remains authoritative for salon ownership, case state, drafts, approval, outbox dispatch, reply status, and resolution.

```mermaid
---
config:
  theme: base
  look: classic
  themeVariables:
    background: "#FFFFFF"
    textColor: "#000000"
    lineColor: "#000000"
    edgeLabelBackground: "#FFFFFF"
    actorBkg: "#FFFFFF"
    actorBorder: "#000000"
    actorTextColor: "#000000"
    actorLineColor: "#000000"
    signalColor: "#000000"
    signalTextColor: "#000000"
    labelBoxBkgColor: "#FFFFFF"
    labelBoxBorderColor: "#000000"
    labelTextColor: "#000000"
    loopTextColor: "#000000"
---
flowchart LR
    C[Customer] --> TG[Telegram in the demo]
    TG --> CH[RemboAI channel adapter]
    CH --> RB[RemboAI receptionist backend]
    RB -->|Routine supported interaction| AUTO[Booking or enquiry workflow]
    AUTO --> TG
    RB -->|Needs human judgement| CASE[Salon-scoped escalation case]
    CASE --> API[Authenticated Glance API]

    subgraph Wearable[Even Realities G2 experience]
        G2[G2 display and input]
        HUB[Even Hub bridge / paired companion]
        WEB[RemboAI Glance client]
        G2 <--> HUB
        HUB <--> WEB
    end

    WEB <-->|HTTPS API requests| API

    classDef external fill:#0000FF,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef backend fill:#008000,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef owner fill:#FFA500,stroke:#000000,color:#000000,stroke-width:1px
    classDef wearable fill:#0000FF,stroke:#000000,color:#FFFFFF,stroke-width:1px
    classDef complete fill:#008000,stroke:#000000,color:#FFFFFF,stroke-width:1px
    class C,TG external
    class CH,RB,API backend
    class CASE owner
    class G2,HUB,WEB wearable
    class AUTO complete
```

### Main client responsibilities

| Module | Responsibility |
|---|---|
| `src/main.ts` | Wait for the Even Hub bridge, create/rebuild native pages, and route SDK events |
| `src/glasses-ui.ts` | Construct bounded native layouts for the 576 × 288 display |
| `src/app.ts` | Coordinate inbox, schedule, case, voice, draft, review, reply status, and resolution workflows |
| `src/client.ts` | Typed authenticated Glance API client, request timeouts, request IDs, retry-after handling, and no-store requests |
| `src/session.ts` | Pairing exchange and revocable session handling |
| `src/workflow.ts` | Workflow helpers and payload-bound pending idempotency records |
| `src/evenhub-events.ts` | Parse SDK input, audio-source, and display-lifecycle events |
| `src/audio-capture.ts` | Bounded, owner-initiated G2 microphone capture |
| `src/voice-intents.ts` | Keep owner-authored replies separate from instructions that revise an eligible AI draft |
| `src/demo-fixtures.ts` | Synthetic records for offline simulator previews only |

### Glance API surface used by the client

The client is configured against the `/api/v1/glance` API root and uses the following operations:

| Operation | Purpose |
|---|---|
| `POST /pairing/exchange` | Exchange a one-time owner pairing code for a device session |
| `DELETE /sessions/current` | Revoke the current paired session |
| `GET /attention` and `GET /inbox` | Retrieve bounded owner attention and open-case views |
| `GET /schedule` | Retrieve the authenticated owner's salon-local daily schedule |
| `GET /cases/{case_id}` and `GET /cases/{case_id}/status` | Retrieve case context and current case status |
| `POST /cases/{case_id}/drafts` | Generate a contextual AI draft |
| `POST /cases/{case_id}/drafts/manual` | Create an owner-authored draft |
| `POST /cases/{case_id}/drafts/{draft_id}/revise` | Revise an eligible AI draft using an owner instruction |
| `POST /transcriptions` | Transcribe bounded raw G2 PCM audio |
| `POST /cases/{case_id}/replies` and `GET /replies/{reply_id}` | Approve/queue the exact reply and inspect its outcome |
| `POST /cases/{case_id}/resolve` | Resolve the case through the backend's guarded workflow |

The paired session is the authority boundary. The client uses bearer authentication, omits cookies, and requests `no-store` responses. The browser-stored bearer token is revocable but is not a native Keychain or Keystore secret. See [Security notes](#security-notes).

## Project structure

This tree is generated from files known to Git. After adding, removing, or moving project files, run `npm run docs:tree` and commit the refreshed README.

<!-- PROJECT_TREE:START -->
```text
remboai-glance/
├── .github/
│   ├── workflows/
│   │   ├── ci.yml
│   │   └── codeql.yml
│   └── dependabot.yml
├── docs/
│   ├── design/
│   │   └── g2/
│   │       └── remboai-glance-g2-design-pack/
│   │           ├── reference-links/
│   │           │   └── REFERENCES.md
│   │           ├── wireframes/
│   │           │   ├── 01-inbox.svg
│   │           │   ├── 02-case-detail.svg
│   │           │   ├── 03-draft-preview.svg
│   │           │   ├── 04-voice-ready.svg
│   │           │   ├── 05-voice-recording.svg
│   │           │   ├── 06-transcript-preview.svg
│   │           │   ├── 07-reply-status.svg
│   │           │   ├── 08-case-resolved.svg
│   │           │   └── [16 visual assets]
│   │           ├── AGENT_TASK.md
│   │           ├── G2_DESIGN_SPEC.md
│   │           ├── README.md
│   │           └── screen-layouts.json
│   ├── glasses-first-captures/
│   │   └── [16 visual assets]
│   ├── BACKEND_PATCH_GUIDE.md
│   ├── glasses-first-workflow.md
│   └── security-headers.md
├── public/
│   ├── favicon.svg
│   └── icons.svg
├── scripts/
│   ├── check-app-manifest.ts
│   ├── check-production-csp.mjs
│   └── update-readme-tree.mjs
├── src/
│   ├── assets/
│   │   ├── typescript.svg
│   │   ├── vite.svg
│   │   └── [1 visual assets]
│   ├── api-validation.ts
│   ├── app-state.ts
│   ├── app-workflows.ts
│   ├── app.ts
│   ├── audio-capture.ts
│   ├── client.ts
│   ├── config.ts
│   ├── demo-fixtures.ts
│   ├── display-writer.ts
│   ├── evenhub-events.ts
│   ├── g2-preview.ts
│   ├── glasses-ui.ts
│   ├── main.ts
│   ├── page-validation.ts
│   ├── phone-ui.ts
│   ├── polling.ts
│   ├── runtime-metrics.ts
│   ├── security-policy.ts
│   ├── session.ts
│   ├── simulator-audio-close.ts
│   ├── simulator-audio-source.ts
│   ├── state-view.ts
│   ├── style.css
│   ├── types.ts
│   ├── voice-intents.ts
│   ├── workflow.ts
│   └── workspace.ts
├── tests/
│   ├── api-validation.test.ts
│   ├── app-lifecycle.test.ts
│   ├── audio-capture.test.ts
│   ├── backend-integration.ts
│   ├── config.test.ts
│   ├── display-writer.test.ts
│   ├── glasses-display-robustness.test.ts
│   ├── glasses-first-workflow.test.ts
│   ├── glasses-ui.test.ts
│   ├── polling.test.ts
│   ├── render-escaping.test.ts
│   ├── security-policy.test.ts
│   ├── session-api.test.ts
│   ├── simulator-audio-close.test.ts
│   ├── simulator-audio-source.test.ts
│   ├── transcription-api.test.ts
│   ├── unicode-safety.test.ts
│   ├── voice-controller.test.ts
│   ├── voice-intents.test.ts
│   ├── workflow.test.ts
│   └── workspace.test.ts
├── .env.example
├── .gitignore
├── LICENSE
├── README.md
├── app.json
├── index.html
├── package-lock.json
├── package.json
├── tsconfig.core.json
├── tsconfig.json
└── vite.config.ts
```
<!-- PROJECT_TREE:END -->

## Technology

**Glance client**

- TypeScript and Vite
- Even Hub SDK `@evenrealities/even_hub_sdk` 0.0.16
- Even Hub CLI and Simulator 0.9.5 for development and local display testing
- Native G2 page/container rendering and SDK event handling

**RemboAI backend**

- Python 3.13 and FastAPI
- PostgreSQL for business, case, draft, and outbox state
- Redis for short-lived coordination and rate limiting
- Configurable language-model and ASR integrations
- Telegram Bot API for the submission demonstration. Other channel code in the broader backend has not been accepted end-to-end through Glance

## Run the Glance client locally

### Requirements

- Node.js and npm
- The dependencies pinned in `package-lock.json`
- Even Hub Simulator 0.9.5 for local G2 display testing

### Install

```bash
npm ci
```

### Configure

This step is optional for the judge quickstart above. The synthetic simulator demo needs no `.env.local` or backend; configure an API root only when developing against a separately running Glance backend.

Copy the example environment file:

```bash
cp .env.example .env.local
```

Set the API root in `.env.local`:

```dotenv
VITE_GLANCE_API_BASE=https://<your-remboai-host>/api/v1/glance
VITE_GLANCE_DEMO_FIXTURES=false
```

The configured URL is the intended API root. Production builds accept only `https://remboai.duckdns.org/api/v1/glance`. For a custom production host, update `PRODUCTION_API_HOSTS` in `src/config.ts` and the `network.whitelist` in `app.json` together, then verify the packaged app's networking permission. Development builds allow only the explicit local hosts in `src/config.ts`. A successful production or staging connection from the packaged Even Hub WebView has **not** yet been verified. Do not put bearer tokens, provider credentials, database URLs, or other secrets in Vite variables, because they are compiled into the client bundle.

### Start development and run checks

```bash
npm run dev
npm run typecheck:core
npm test
npm run build
npm run check:csp        # production CSP is present and restrictive
npm run check:manifest   # app.json whitelist and SDK version match src/config.ts
npm run pack             # build, verify, and package remboai-glance.ehpk with evenhub-cli
```

`npm run check` runs the typecheck, tests, build, and both verification scripts. Backend changes that complement this client (ETag/`304`, CORS, `Retry-After`, remote device revoke) are described in [docs/BACKEND_PATCH_GUIDE.md](docs/BACKEND_PATCH_GUIDE.md). The whole `src` tree is type-checked with `strict` enabled.

### Release the Even Hub package

Push a version tag such as `v0.1.0` to run the release workflow. It reruns CI, checks that the tag matches both `package.json` and `app.json`, builds `remboai-glance.ehpk`, and attaches it to a GitHub Release. This publishes a downloadable package on GitHub; it does not upload, promote, or distribute the app through Even Hub. Update both app versions before creating the next tag.

### Open the simulator

```bash
npm exec -- evenhub-simulator -- 'http://127.0.0.1:5173' --automation-port 9898 --no-glow
```

The simulator exposes a 576 × 288 display. Its `/api/ping` endpoint only indicates that the simulator process is ready. It does not prove that the WebView, Even Hub bridge, startup page, or framebuffer is ready. Wait for the app to report `G2 connected · 576 × 288`, or confirm that the glasses display contains a rendered frame, before capturing.

### Synthetic screen previews

Development builds support `?g2-preview=` states for offline UI walkthroughs:

`inbox`, `schedule`, `case`, `case-older`, `draft`, `voice-ready`, `voice-recording`, `transcript-preview`, `approval-review`, `approval-confirm`, `reply-status`, `resolve`, and `case-resolved`.

For example:

```bash
npm exec -- evenhub-simulator -- 'http://127.0.0.1:5173/?g2-preview=voice-recording' --automation-port 9898 --no-glow
```

These routes use synthetic fixtures, skip saved-session loading and backend polling, and never start the microphone. Recording states are marked as simulation with the microphone off. They are for UI review only. They send no customer messages and say nothing about backend or provider behaviour.

### Optional simulator host-microphone check

Simulator 0.9.5 can stream a selected computer audio input as glasses-source PCM. Use `evenhub-simulator --list-audio-input-devices` and select a host input with `--aid`; for example, Linux PulseAudio commonly exposes `alsa:pulse`. This is host-microphone input, not proof of physical G2 microphone behaviour. A previously paired session in the simulator WebView is enough for the authenticated transcription request; a second phone is not needed while that session remains valid.

In this local Linux check, `audioControl(true, Glasses)` opened the host stream and emitted 100 ms PCM events. `audioControl(false)` returned `false`, but the PCM stream stopped and the PulseAudio source-output disappeared. The development-only compatibility path is disabled by default and can be opted into with `VITE_GLANCE_SIMULATOR_AUDIO_CLOSE_FALLBACK=true`; it accepts the simulator's false result only after recent glasses PCM is followed by 700 ms with no further frames. Ongoing PCM, stale/no PCM, a failed open, and production builds still fail closed. Do not enable this fallback on physical hardware.

Simulator 0.9.5 also places raw PCM arrays in its local debug console when audio events arrive. Do not read or export that console during microphone capture; clear its in-memory console after a local test. Use synthetic spoken content only. The app itself does not log or persist the audio or transcript. A transcript is shown as ready only after the authenticated backend returns `data.transcript`.

## Verification and limitations

The repository includes automated tests for the client workflow, SDK event handling, native page payloads, request behaviour, voice-intent separation, and bounded PCM capture. The simulator provides local visual and interaction checks. These checks do not replace physical-device and live-service acceptance.

| Area | Evidence available in this repository | Still needs separate acceptance |
|---|---|---|
| G2 screen layout | Native 576 × 288 synthetic captures from Even Hub Simulator 0.9.5 | Physical G2 display and layout behavior |
| Client workflow and API client | A connected simulator run using real backend case data, automated tests, and the deterministic fixture walkthrough | The fixture walkthrough itself makes no live requests; packaged-WebView acceptance remains |
| Backend integration | [The integration harness](tests/backend-integration.ts) passed locally on 2026-11-26 against isolated FastAPI and Caddy services; it is separate from `npm test` and uses synthetic records and provider stubs | Live external provider behavior is not covered by this harness |
| Voice capture and transcription | Connected voice workflow exercised with real backend case data, plus bounded PCM and injected audio-event tests | Physical G2 microphone capture and packaged-device verification; fixture recording screenshots keep the microphone off |
| G2 and ring inputs | SDK event parsing and simulator interaction checks | Physical ring and temple input behavior |
| Locked-phone lifecycle | Client recovery behavior and automated lifecycle tests | Official Beta Testing with the phone locked for the required interval |
| Packaged networking | Configurable API base and authenticated client behavior | HTTPS and CORS acceptance from the packaged Even Hub WebView origin |
| Telegram delivery | Reply-state handling and isolated/intercepted test paths | Live Telegram submission; provider acceptance must not be described as customer delivery |

The simulator may default to a zero-sample input; select a host audio device for a local speech test. Automated voice-capture tests inject controlled PCM events and do not establish that the physical G2 microphone captured speech. Android may suspend the WebView while it is backgrounded. Glance closes microphone capture on suspension and does not claim that recording continues or resumes automatically.

## Security notes

- Production builds inject a restrictive, API-origin-scoped Content Security Policy. An HTTP host must also set `frame-ancestors 'none'`; see [Production browser security policy](docs/security-headers.md). Packaged Even Hub WebView acceptance is still required.
- Pairing codes are exchanged for revocable owner sessions, and the backend revalidates owner and salon authority on requests.
- The frontend bearer token, active owner draft, and pending idempotent-action payloads are stored in browser `localStorage`. This is not equivalent to native Keychain or Keystore storage. Do not use a shared device profile. A pending idempotency record is deliberately not expired automatically: deleting it while a write outcome is uncertain could allow a duplicate customer message. The one exception is an explicit, server-confirmed **Revoke this device**, which also wipes the pending-action payloads and the saved workspace so customer-facing reply text does not outlive the session. Involuntary session loss (expiry, remote revocation) keeps them so an uncertain write can still be reconciled after re-pairing.
- The Even Hub SDK in this repository does not expose a verified secure-storage adapter. Moving credentials to native secure storage and choosing a retention policy for unreconciled payloads remain platform work; do not substitute local encryption with a key stored in the same browser profile.
- Authenticated API requests use bearer authorization, omit cookies, and set `cache: no-store`.
- The backend is authoritative. Browser state is never treated as the source of truth for case context, approval, or reply status.
- Audio and transcript handling is described under [Voice input](#voice-input-with-an-explicit-human-decision).
- Synthetic fixtures are isolated from live API calls and sending behaviour.
- Never commit `.env.local` or expose backend secrets, pairing keys, provider credentials, or database connection strings in the client bundle.

## Roadmap

The next validation steps are:

- Complete the end-to-end workflow on physical G2 hardware, including supported ring and temple inputs.
- Verify G2 microphone capture and live transcription with the packaged app.
- Complete HTTPS staging and packaged Even Hub WebView CORS acceptance.
- Validate the glasses-first workflow with the phone locked and document any lifecycle restrictions.

These are validation tasks, and none of them is a claim of completed hardware acceptance.

## FAQ

**Can Glance send a reply without the owner's approval?**
No. AI generation and voice transcription only prepare drafts. The owner must review the exact final text and approve it separately.

**Does "Submitted" mean the customer received the message?**
No. It means the messaging provider accepted the request. It is not proof of delivery or reading.

**What happens when the send outcome is unknown?**
Glance does not automatically resend. The owner can check the status and must explicitly acknowledge the uncertainty before resolving the case.

**What happens if the glasses disconnect or the WebView is suspended during an action?**
Glance refreshes server state when it resumes. An unresolved write retains its original idempotency key and payload, so recovery does not create a new action. An interrupted microphone recording is discarded and must be started again.

**What happens when the session expires?**
Authenticated requests stop. The owner must pair the device again through the supported owner channel.

**Does the phone have to remain unlocked?**
The workflow is designed to keep normal case handling on G2, but the complete locked-phone experience has not yet been accepted on physical hardware. Android may suspend the companion WebView when backgrounded.

## Acknowledgements

Thanks to Even Realities for the Even Hub SDK and simulator used to build and test the G2 experience.

## License

Released under the GNU General Public License v3. Copyright (c) 2026 RemboAI. See the full [GNU GPLv3 License](LICENSE).

---

**RemboAI Glance: Customer escalations, one glance away.**
