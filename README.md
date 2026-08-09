# Facebook Group Member Audit

> **REAL REMOVAL IS DISABLED BY DEFAULT.**
>
> v1.7.2.3 can remove exactly one explicitly reviewed Facebook Group member through Facebook's visible UI. The administrator enables the durable real-removal preference once and deliberately chooses **REMOVE** for each reviewed member. MemberHelper then waits for the exact member route, rendered member surface, and bounded DOM stability before performing identity, live member-menu, safe-control, Facebook-confirmation, and result-verification checks automatically. A recent successful preflight survives ordinary UI and service-worker lifecycle changes for ten minutes, but the action still re-discovers the live Facebook control before clicking. There is no bulk or classifier-driven automatic removal, ban, suspend, mute, block, GraphQL mutation replay, or independent API client.

## Project overview

This is a local, unpacked Chrome Manifest V3 extension for human-assisted reconnaissance on Facebook Group member-management pages. The member list supplies discovery, role, and join-age eligibility; one reusable secondary tab traverses observed group-scoped member surfaces and reports what Facebook actually exposes.

Its operational purpose is to discover group members, enforce a strict six-calendar-month eligibility gate, inspect group-specific participation against a configurable recency policy, classify eligible members as `ACTIVE`, `INACTIVE_CANDIDATE`, `UNKNOWN`, or `ERROR`, and support a human moderation review. Simulation remains available; the optional real action is deliberately limited to one confirmed removal at a time.

It does not ask for, retain, or export Facebook credentials, cookies, access tokens, session tokens, authorization headers, full response bodies, request variables, or private messages. It has no backend, remote code, analytics, NPM packages, build step, or cloud storage.

## Safety and scope

The safety model is an implementation constraint plus an explicit, default-off moderator preference:

- No credential extraction, cookie harvesting, access/session-token collection, or authorization-header logging.
- No independent Facebook API client and no replayed GraphQL or Fetch/XHR requests.
- No CAPTCHA, checkpoint, access-control, warning, or rate-limit bypass.
- The only implemented Facebook mutation is a guarded visible-UI `REMOVE_GROUP_MEMBER` action. Ban, block, mute, suspension, content deletion, messaging, promotion, role changes, direct HTTP calls, and GraphQL mutation replay are not implemented.
- A classifier result never initiates removal. Real removal requires a canonical `INACTIVE_CANDIDATE`, separate human remove intent, the default-off feature gate, and one explicit reviewed **REMOVE** click. The guarded foreground preflight and `groupKey + memberId` verification run automatically behind that click.
- Destructive concurrency is hard-limited to one target. There is no bulk, background, or classifier/queue-driven execution. Optional review advancement occurs only after a verified terminal result and never starts the next removal.
- CAPTCHA, checkpoint, warnings, ambiguous controls, identity changes, and unverified prior attempts stop the action fail-closed and disable further real work.
- The only automated Facebook control activation is a uniquely validated, read-only Posts or Comments control inside the inspected member's activity summary. It must pass identity, group, semantic-context, uniqueness, and denylist checks.
- One reusable secondary inspection tab; activity-inspection concurrency is always exactly 1.
- Ambiguous, paginated, mismatched, or failed surfaces remain conservative. `INACTIVE_CANDIDATE` means no meaningful participation was detected inside the configured window; it never means “never participated.”
- `/contributions/` is treated as an observed surface with unknown completeness, not as proof of all participation.

## Installation

1. Download or open this project directory and leave all files together.
2. In Chrome, open `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked**.
5. Select this directory (the directory containing `manifest.json`).
6. Verify that **Facebook Group Member Audit** appears without errors.
7. Optional: pin its toolbar icon. Clicking the icon toggles the panel on supported Facebook Group pages.

After editing extension files, return to `chrome://extensions`, click the extension's **Reload** button, and reload the Facebook tab.

## Workflow and usage

1. Log into Facebook normally in Chrome. Never enter Facebook credentials into this extension.
2. Navigate to the target Facebook Group.
3. Open its **Members**, **People**, or admin membership-management interface.
4. Confirm the floating **GROUP MEMBER AUDIT** panel appears near the lower-right edge.
5. Click **Discover Members**. This inspects member-like profile links already loaded in the DOM.
6. Scroll the Facebook member list normally, at a human pace, so Facebook loads more records. The extension observes lazy-loaded DOM content. Click **Discover Members** again to verify the count.
7. Click **Start / Resume Scan** to build the eligible activity-recon queue. The member list is not treated as an activity source.
8. Check the eligibility totals. Members without an exact date or safely decisive relative age are `JOIN_DATE_UNKNOWN`; members at or inside six calendar months are `GRACE_PERIOD`.
9. Leave the Members page open as the control console and run **Inspect Next Eligible** or **Start Recon Queue**. The extension opens or reuses one dedicated inspection tab; it does not require the selected row to remain rendered.
10. Stage 1 loads `/groups/<group>/user/<member>/` and stops immediately when accepted group activity is dated inside the configured inactivity window or appears in an explicit recent summary window.
11. Otherwise, Stage 2 inspects safe Posts, Comments, Contributions, and other observed same-member activity surfaces, dates historical activity where possible, and determines whether the recency decision is technically reliable.
12. Open **Review Candidates**. Inspect each `INACTIVE_CANDIDATE`, then choose **KEEP**, **REMOVE**, or **SKIP**. If real removal is enabled, **REMOVE** automatically performs the guarded checks and processes only that reviewed member. Diagnostic inspection, simulation, preflight-only operation, and session details remain under **Advanced removal tools**.
13. Click **Export JSON** to download a local results file for downstream review or analysis.

The persisted `WOULD_REMOVE` decision remains separate from automated classification. It does not execute by itself: real removal must be separately enabled in Settings, and the moderator must deliberately click **REMOVE** on that member. Keyboard shortcuts are available while the Review Queue has focus (`K` Keep, `R` Remove, `S` Skip, `N` Next, `O` Open profile) and are ignored while typing. **Advance after decision / confirmed removal** can move the review view forward, but only a new explicit Remove click can initiate another Facebook action.

The settings page is available from the extension details page or from **Diagnostics → Settings**. Defaults are six calendar months of membership, a 180-day inactivity window, a 3000 ms major-navigation delay, a recon batch size of 1, and **Background when possible** inspection-tab behavior. Batch size can be 1, 5, 10, 25, 50, 100, or **All eligible**. Choose **Keep visible** only if Chrome throttles background Facebook rendering during field tests.

## How discovery works

Facebook-specific rules are centralized in `facebook-rules.js` so they can be refined without rewriting the scanner.

Discovery:

- Runs only on `facebook.com/groups/...` pages allowed by the manifest.
- Searches loaded anchors for profile-like Facebook URLs, preferring `/groups/.../user/...` and numeric `profile.php?id=...` forms while excluding common non-profile sections.
- Uses visible link text, `aria-label`, or `title` for a display name.
- Walks to a reasonably sized semantic/list container and reads only its rendered text.
- Derives a stable key from a numeric Facebook ID when visibly present, otherwise a group-user path, username, or normalized profile URL.
- Searches the same selected member container for visible role and join evidence, preserving a short container excerpt, raw join text, parser rule, date precision, exact date or relative age, and eligibility explanation.
- Deduplicates records using `group identifier + derived profile identity`.
- Watches added DOM nodes so normally lazy-loaded records can be discovered as the administrator scrolls.
- Stores source URL, mechanism, timestamps, visible metadata field names, and evidence in IndexedDB.

V1 does **not** automatically drive infinite scroll. This is deliberate: the administrator controls navigation and pacing.

## Six-calendar-month eligibility gate

Eligibility is evaluated before activity classification:

1. Visible administrators and moderators become `EXEMPT`.
2. Exact dates use calendar arithmetic. Relative Facebook ages are interpreted conservatively: relative months strictly greater than the threshold pass, while equality or less remains `GRACE_PERIOD`.
3. Missing, unresolved, or malformed join evidence becomes `JOIN_DATE_UNKNOWN`; activity is not inspected.
4. For exact dates, the extension calculates `eligibleDate = current local calendar date minus gracePeriodMonths`, clipping month-end dates to the last valid target-month day.
5. Only `joinDate < eligibleDate` passes. Equality remains protected as `GRACE_PERIOD`.
6. Only passing records reach the activity classifier.

For August 1, 2026, the six-month cutoff is February 1, 2026. January 31 is eligible; February 1 is still protected. Six months is not converted to 180 days.

The member list does not supply activity evidence. Eligible members receive `AWAITING_ACTIVITY_RECON`; excluded members record `activityInspected: false`, and only secondary-tab reconnaissance can populate participation evidence.

Member and classification records retain `joinDate`, `joinDateRaw`, `joinDateSource`, `joinDatePrecision`, `joinParserRule`, `membershipAgeMonthsApprox`, `minimumMembershipMonths`, `eligibleDate`, `membershipAgeMonths`, `eligibleForActivityReview`, `eligibilityReason`, and evaluation timestamps. “Joined about 7 months ago” safely passes a six-month threshold; “Joined about 6 months ago” and “Joined about 5 months ago” remain protected.

## Activity semantics and recency policy

Classification is group-specific only to the extent that the member-management record currently rendered by Facebook is group-specific.

- `EXEMPT`: an administrator/moderator role is visibly detected; join-date and activity gates stop.
- `JOIN_DATE_UNKNOWN`: Facebook did not expose recognizable join evidence, or the text is unresolved/malformed; activity is not inspected.
- `GRACE_PERIOD`: an exact join date is equal to/later than the calendar cutoff, or a relative age does not strictly exceed the month threshold; activity is not inspected.
- `ACTIVE`: trustworthy same-member, same-group participation falls on or after the configured recency cutoff, or Facebook explicitly places positive activity inside a shorter recent window such as Last 30 days.
- `INACTIVE_CANDIDATE`: the member passed the eligibility gate, inspection was technically sufficient for a recency decision, and no meaningful participation was detected inside the configured inactivity window. Older activity may exist and is retained as moderator context.
- `UNKNOWN`: recency could not be determined reliably because identity/group scope was uncertain, a necessary surface failed, pagination was unresolved, an activity date was ambiguous/undated, or coverage was otherwise technically insufficient.
- `ERROR`: the record is malformed or inspection fails.

The default `inactivityRecencyDays` is 180; Settings offers 90, 120, 180, 270, and 365 days. This day-based activity policy is separate from the six-calendar-month membership gate. The cutoff is inclusive: on August 1, 2026, a 180-day policy has cutoff February 2, 2026; activity on February 2 is recent/`ACTIVE`, while February 1 is stale. Changing the window preserves all captured evidence and allows stored results to be reassessed.

The classifier is intentionally asymmetric. One trustworthy, same-member, same-group signal can establish `ACTIVE` when its timestamp is inside the policy window or its enclosing Facebook context explicitly supplies a qualifying recent window. Accepted authored evidence currently includes:

- A positive Posts or Comments value in the canonical member summary/recent-activity context.
- A positive Reactions value only when Facebook clearly presents it as activity performed by the inspected member.
- An attribution such as `<member> posted to <current group>`.
- A control such as `Actions for this post by <member>` on the member's group-post surface.
- Wording that proves the member authored a comment, such as `<member> received a reaction on their comment`.
- A direct, member-attributed comment link/control on a same-group activity surface.

Recency uses two valid bases. First, a positive count inside an explicit numeric source window—such as `Participation Last 30 days: 1 Post / 7 Comments`—is recent under any policy of at least 30 days even when individual items have no timestamp. Second, item-level dates are compared with the inclusive cutoff. An explicit source window broader than the policy (for example Last 365 days under a 180-day policy) cannot resolve recency without a more precise item date. Vague labels such as “Recent” or “Activity” are not converted to a numeric scope.

For authored posts/comments, v1.6.4.1 binds the accepted authorship DOM node immediately to the smallest semantic activity card (`article`, ARIA article, or a bounded ancestor containing its own timestamp) before evidence is serialized. It considers timestamps only inside that same card, preferring machine/accessibility timestamps, then explicit full dates, month/day labels, and compact relative values. Supported rendered forms include `3h`, `2d`, `3w`, `12w`, Today, Yesterday, abbreviated/full month-and-day, and explicit month/day/year. A yearless label uses the most recent past occurrence relative to the observation date—on August 2, 2026, `Jul 5` is July 5, 2026, while `Dec 20` is December 20, 2025. Materially conflicting card-local candidates remain unresolved. Chart, join, moderation, and neighboring-card dates are never borrowed as activity dates.

Live and stored evidence use separate paths. A live signal follows `authorship DOM node → element-backed candidate → logical card → card-local timestamp → serialized evidence`; the originating Element is retained only in memory until authorship, card binding, and timestamp extraction finish. Accepted live authored records require `candidateProvenance: LIVE_ELEMENT` and `originElementPresent: true`. Headings, relevant-visible-text, section text, and other string-only live fallbacks are diagnostic-only and receive `LIVE_TEXT_ONLY_AUTHORSHIP_REJECTED`. Credible identity/group-matched fallback clues set `unresolvedAuthorshipEvidenceFound` and force `UNKNOWN` rather than an inactivity candidate until a targeted live revisit resolves them. The impossible state where an element-backed candidate loses its node remains `LIVE_AUTHORSHIP_ACCEPTED_WITHOUT_ORIGIN_ELEMENT`. A valid origin whose card cannot be resolved reports `LIVE_ACTIVITY_CARD_NOT_BOUND` with a bounded ancestor summary. Legacy reassessment starts from serialized evidence and preserved card metadata; missing context is reported as `STORED_ACTIVITY_CARD_CONTEXT_UNAVAILABLE` and persists a `LIVE_RECON` revisit intent. Queue items retain their dispatch mode, targeted revisits are prioritized, and the worker records requested versus actual dispatch. Stored reassessment cannot override a pending live revisit; a mismatch is recorded as `DISPATCH_MODE_MISMATCH` and leaves the member safely queued.

Source windows are bound to the semantic subsection that owns the activity count. The Member Summary parser separates Restrictions, Moderation Actions, and Participation before associating Posts, Comments, or Reactions. A `Participation Last 30 days` subsection is valid participation scope; a nearby `Moderation Actions … last 90 days` subsection is not. A surface-wide fallback is allowed only when exactly one plausible Participation window exists. Multiple matching Participation subsections or unassociated counts remain `UNRESOLVED`.

Every parser-v2 scope carries provenance: `scopeParserVersion`, `scopeMigrationSource`, `scopeObservedAt`, and `scopeBindingMethod`. Current live observations use `CURRENT_LIVE_SURFACE`. Locally reconstructed legacy evidence uses `LEGACY_STORED_SURFACE` and includes a sanitized `scopeRepair` record with the previous duration, repaired duration, conflict status, rejected semantic window, selected Participation window, and repair timestamp. This lets later versions distinguish current direct observations from generated legacy state.

Explicit ISO/numeric/month-name dates, safely inferred month/day labels, `today`, `yesterday`, and relative day/week/month/year phrases are parsed without inventing missing timestamps. A month/day without a year uses the most recent non-future occurrence. Approximate dates near the policy boundary remain unresolved. Accepted activity with no item date and no explicit numeric enclosing scope is stored as `UNDATED_GROUP_ACTIVITY` only after card-local extraction was attempted, and normally leaves the result `UNKNOWN`.

Generic engagement received by displayed content, such as `Like: 3 people`, is not member-authored reaction evidence. Likewise, `Participation Last 30 days: 0 Posts / 0 Comments` means only that Facebook explicitly showed zeros for that 30-day window. It is strong recent negative evidence but does not alone cover days 31–180, earlier activity, or reactions. Dated historical participation is stored as `STALE_GROUP_POST`, `STALE_GROUP_COMMENT`, or `STALE_GROUP_REACTION`; it does not protect the member under a shorter current policy.

## Inactivity scoring

The secondary worker now uses two asymmetric stages:

1. The fast positive pass inspects the canonical group-scoped member profile first. Trustworthy recent activity proves `ACTIVE` and stops traversal immediately.
2. Undated or stale authored activity does not short-circuit. The worker inspects additional safe same-member surfaces, records explicit dates/windows, and decides whether the configured recency window was evaluated successfully.

The score is a coverage/confidence aid, **not a removal probability**. Components are: +30 for an explicit `Participation Last 30 days` summary with 0 Posts and 0 Comments; +20 for a rendered Group Posts surface with no accepted authored post; +15 for a rendered member-specific Comments surface with no accepted authored comment; +10 for a rendered Contributions surface with no accepted activity; +10 when multiple independent additional surfaces agree; and +5 when inspection completes without a load failure, pagination, or timeout. Penalties are -25 when any attempted surface failed or timed out, -20 each for uncertain member or group identity, -15 for partial/ambiguous semantics, -15 for unexhausted pagination, and -10 for timeout. Scores are clamped to 0–100.

As of v1.6.0, the score is no longer a hard 70-point classification gate. Classification is policy-first: recent accepted activity → `ACTIVE`; technically sufficient inspection with no activity inside the policy window → `INACTIVE_CANDIDATE`; materially ambiguous/failed recency evaluation → `UNKNOWN`; material worker failure → `ERROR`. A reliable negative decision normally requires the canonical member profile, at least one additional trusted member-specific surface, a meaningful negative basis (an explicit zero recent summary, stale dated activity, or multiple agreeing activity surfaces), and no unresolved identity/group, load, pagination, timeout, unsafe-control, or undated-positive problem. The old minimum-coverage fields and score remain stored for diagnostics and comparison.

## Secondary inspection tab and route reconnaissance

**Inspect Next Eligible** selects the oldest-discovered eligible record still awaiting recon, canonicalizes it to `/groups/<group>/user/<member>/`, and opens or navigates one dedicated Chrome tab. A session in IndexedDB records the control-tab ID, inspection-tab ID, current member, current route, visited/pending routes, observed surfaces, batch progress, and stop reason. Reloading the control page preserves that position; **Resume** continues it.

The secondary tab displays a compact **MEMBER ACTIVITY RECON** panel with the bound member/group identity, route classification, current status, surface count, GraphQL-operation count, page-bridge readiness, and SPA/DOM-observer readiness. **Continue Recon**, **Pause**, **Copy Member Diagnostics**, and **Return to Control Tab** control only the local inspection workflow; none performs a Facebook member/group action.

On every surface, the worker waits for DOM quiet, records headings, activity-related controls/tabs/links, ARIA labels, visible structured activity lines, empty wording, pagination, filters, time-range wording, same-member candidate routes, and correlated sanitized network metadata. It follows only directly observed Facebook group-scoped routes for the same group/member identity, with a maximum of ten queued routes. Controls without a safe observed URL are recorded for refinement rather than guessed or clicked.

`/contributions/` is merely an observed candidate route. Its diagnostic semantics remain incomplete/unknown; the extension does not infer lifetime participation or completeness from its name. Recent accepted evidence is stored as `ACTIVE_EVIDENCE_FOUND` and stops traversal before Contributions. Stale or undated evidence is retained and traversal continues. When traversal ends, the structured recency assessment—not an empty route alone—chooses `INACTIVE_CANDIDATE`, `UNKNOWN`, or `ERROR`.

## Reassess stored results

**Reassess Stored Results** reuses stored surfaces, accepted/rejected evidence, dates, controls, and coverage. Current UNKNOWN records are always considered. Completed records whose stored `inactivityRecencyDays` differs from the current setting are also reconsidered, enabling (for example) a 240-day-old comment to change from candidate under 180 days to ACTIVE under 365 days without deleting evidence.

For v1.4/v1.5/v1.6 records, v1.6.3 treats unversioned/parser-v1 structured scope as untrusted generated state. It first re-parses stored `sectionContexts` into semantic subsections, then requires the positive count/type to occur inside exactly one explicit Participation subsection. That derived subsection overrides conflicting legacy metadata—for example, legacy 90 days from Moderation Actions is replaced by Participation Last 30 days. A legacy structured duration is never used merely because it exists; moderation-only text and ambiguous multiple Participation sections remain unresolved. Parser-v2 `CURRENT_LIVE_SURFACE` evidence is already trusted and is not rewritten unnecessarily.

If stored evidence contains recent participation—by item date or qualifying source window—reassessment returns `ACTIVE`, keeps `activityInspected: true`, and does not revisit Facebook. If it contains only stale/no activity and technical coverage is sufficient, it returns `INACTIVE_CANDIDATE` even when the legacy score is below 70. If the recency decision is insufficient—such as missing member surfaces, failed loads, pagination, a source window broader than policy, or truly undated/unscoped positive activity—the member returns to `AWAITING_ACTIVITY_RECON` for a targeted sequential revisit.

Stored surfaces now retain bounded logical activity-card metadata. When an UNKNOWN has accepted authored evidence plus a same-card timestamp, reassessment parses that timestamp locally before scheduling Facebook navigation. Records created before this metadata existed remain unresolved and receive a targeted revisit; the extension never reconstructs an item date from broad page text.

Reassessment also includes completed ACTIVE records whose summary evidence lacks parser-v2 provenance. Their scopes are repaired locally from stored surfaces and recency is recomputed without Facebook navigation when those surfaces suffice. Valid recent evidence stays ACTIVE; unresolved material can change only under the normal conservative recency rules. Reassessment worklists never define global totals. Both the control UI and JSON export call the unchanged v1.6.2 aggregator over every persisted `members` record for the current `groupKey`, so scope repair cannot truncate discovery, eligibility, or completed-classification counts.

## Review dashboard

**Review Candidates** opens a dashboard whose default filter is **Inactive Candidates**, with tabs for **Unknown**, **Active**, **Errors**, **Kept**, and **Would Remove**. Detail filters cover inactivity over 180/270/365 days, stale activity, no observed activity, confidence, and membership age. Sorts include longest/shortest inactive, oldest member, highest confidence, and alphabetical. Each card emphasizes the configured window, most recent detected participation/date/type, days since participation, stale activity, confidence, coverage badges, join age, evidence, and any manual conflict. Primary controls are `KEEP`, `REMOVE`, `SKIP`, `NEXT`, and `OPEN PROFILE`; persisted human decisions remain separate from automatic classification. A later recent ACTIVE finding after `WOULD_REMOVE` displays `ACTIVE_AFTER_WOULD_REMOVE`.

Since v1.6.5, review membership is rebuilt from the complete persisted `members` store for the current group and joined to `manualDecisions`. It is independent of the current scan run, batch, historical classification snapshot, and any transient review queue. A canonical eligible member whose current `activityReconState` is `INACTIVE_CANDIDATE` appears in Candidates even when optional assessment fields are missing; awaiting members are shown only in the separate “eligible members have not been inspected yet” summary, never in Unknown. Unknown includes only explicit `UNKNOWN_ACTIVITY` (or a compatible historical equivalent). The same normalized review model supplies tab counts and rows, and persisted-versus-rendered mismatches are surfaced in diagnostics instead of an unexplained empty state. v1.6.5.1 presents plain-language evidence by default, with routes, reason codes, raw timestamps, scores, and schema metadata behind a collapsed **Technical details** disclosure. Manual decisions remain separate local metadata, so KEEP or WOULD REMOVE never overwrites classifier output.

## Human Review and Removal Workflow

An automatic `INACTIVE_CANDIDATE` classification only makes a member eligible for review. A moderator must separately select KEEP, WOULD REMOVE, or SKIP; only WOULD REMOVE enters the Removal Queue. The decision stores a bounded evidence and identity snapshot without changing `activityReconState`.

Simulation performs a fresh local preflight, verifies `groupKey + memberId`, compares current classification/evidence with the decision snapshot, blocks ACTIVE/UNKNOWN/ERROR/noneligible/missing members, and requires the full display name. **SIMULATE REMOVE MEMBER** only writes a `SIMULATED_REMOVE_MEMBER` audit entry.

Workflow state is separate from both classification and the human decision. States cover ready/open confirmation, simulated completion/failure, cancellation, stale review, identity mismatch, and classification change. Changing WOULD REMOVE to KEEP or SKIP cancels current execution eligibility but preserves decision history and any prior action log. A completed simulation is idempotent unless a future explicit retry mechanism is added.

### Stable guarded one-click removal (v1.7.2.3)

Real removal defaults off on a fresh install or missing/malformed preference. Enabling it requires typing **ENABLE REAL REMOVAL** in Settings once; the explicit preference then remains enabled across extension updates, browser restarts, and service-worker restarts until the moderator chooses **DISABLE REAL REMOVAL**. **CANCEL CURRENT REMOVAL** releases a safe pre-destructive session without changing that durable preference. Simulation remains available in either mode.

The normal production workflow is **Review candidate → KEEP / REMOVE / SKIP**. A reviewed **REMOVE** click acquires the one-member action session and automatically opens or reuses a visible foreground Facebook group-scoped member tab. MemberHelper then performs the guarded preflight and action-time validation automatically and executes one validated Facebook member removal — there is no typed-name step and no second MemberHelper confirmation button. The action page reloads the canonical member, decision, workflow, evidence, and action history; requires current ELIGIBLE + INACTIVE_CANDIDATE + WOULD_REMOVE state; rejects stale evidence and prior confirmed/unverified real attempts; verifies the route's exact group and member IDs; and stops on Facebook warning/challenge text. It uses the same non-destructive discovery pipeline proven by the diagnostic: inventory one neutral trigger, open it once, verify a newly opened menu, and inspect only that menu. Current membership is verified when the exact member page exposes one uniquely safe group-member removal control in that verified menu. The exact route or join text alone remains insufficient, and explicit former-member wording resolves as `MEMBER_ALREADY_ABSENT`.

Operationally: enable real removal once in Settings, review candidates, then choose KEEP, REMOVE, or SKIP. The preference remains enabled across updates until explicitly disabled; it does not remove anyone by itself.

v1.7.2.1 moves member-page readiness into that shared diagnostic/preflight discovery pipeline. Before trigger inventory, it waits for the exact group/member route, confirms the content script is running, observes the optional read-only MAIN-world bridge, requires bounded member-page signals such as the identity anchor, Group Posts, Contributions, Member Summary, or profile-settings control, and then waits for DOM quiet. Up to three read-only readiness attempts are allowed within a 15-second total timeout; they never click a trigger. Stable semantic ambiguity fails immediately. Exported readiness timing records navigation, route, content-script, bridge, rendered-member, DOM-stable, and trigger-discovery timestamps so a loading race is distinguishable from a genuine missing control.

v1.7.2.2 preserves failed preflight diagnostics before a safe pre-destructive session release and joins the latest preflight, release, workflow, and action records back into the selected Review Queue member. Failed states expose **Technical details** and **COPY DIAGNOSTICS** directly beside the failure; **Advanced removal tools** also offers **COPY LATEST REAL-REMOVAL DIAGNOSTICS**. The bounded record includes exact result/stage/reason, readiness signals and timings, trigger candidates and rejection reasons, record IDs, and release metadata without page dumps or session secrets.

v1.7.2.3 recovers transient foreground loss before a safe click by activating only the session's persisted `actionTabId` and `actionWindowId`, verifying the exact group/member route and content-script handshake again, and repeating readiness/trigger discovery from fresh DOM references. Recovery is limited to two attempts. Route changes, closed tabs/windows, unavailable content scripts, or exhausted focus recovery fail before any destructive click. If focus changes after the Remove-member click, MemberHelper may foreground that same tab to inspect Facebook's existing confirmation state, but it never sends the Remove-member click again.

v1.7.2.4 corrects guarded Facebook action-tab visibility checks by treating Chrome tab/window activation and page visibility as authoritative. `document.hasFocus()` is retained only as diagnostics, preventing extension UI keyboard focus from incorrectly blocking an otherwise valid member-removal action. MemberHelper does not require the Facebook document itself to own keyboard focus. The designated Facebook action tab must instead be active, visible, in the focused browser window, on the verified member route, and responsive to the content script. A hidden or prerendered page still blocks any click and is first recovered through bounded designated tab/window activation; genuinely inactive tabs, unfocused or minimized windows, route changes, and unresponsive content scripts fail with exact reasons (`ACTION_TAB_NOT_ACTIVE`, `ACTION_WINDOW_NOT_FOCUSED`, `ACTION_WINDOW_MINIMIZED`, `ACTION_PAGE_NOT_VISIBLE`, `ACTION_TAB_ROUTE_CHANGED`, `ACTION_CONTENT_SCRIPT_UNAVAILABLE`). Focus diagnostics now report `tabActive`, `windowFocused`, `windowState`, `pageVisibilityState`, `pageVisible`, `documentHasFocus`, and `actionable` separately. Trigger, membership, removal-control, confirmation, click-budget, and post-destructive uncertainty semantics are unchanged.

v1.7.2.5 completes the production one-click removal handoff. A successful guarded preflight initiated by the Review Queue **REMOVE** action now continues directly into fresh action-time validation and Facebook removal, while preflight-only and diagnostic tools remain non-destructive under Advanced. Every session carries an explicit persisted intent: `EXPLICIT_REVIEW_REMOVE_BUTTON` (the Review Queue REMOVE click — the only human confirmation required; it survives service-worker restarts and resumes into fresh action-time revalidation), `PREFLIGHT_ONLY` (Advanced commissioning, intentionally terminal at `REAL_PREFLIGHT_READY_FOR_CONFIRMATION` with zero destructive clicks), and `LEGACY_MANUAL_CONFIRMATION` (inert fallback for historical records — old ready records never auto-execute). The typed-name mechanism no longer gates any production path; it remains only inside the local simulation and legacy commissioning records. Copied diagnostics now record `intent`, `continuedToExecution`, and bounded handoff timestamps (preflight ready, action revalidation, control validation, Facebook confirmation, verification). The Review REMOVE button shows REMOVE → REMOVING… → REMOVED, is double-click safe, and becomes available again only after a safe pre-destructive release.

v1.7.2.6 repairs the Review Queue production-removal entry point so the primary **REMOVE** action always starts an `EXPLICIT_REVIEW_REMOVE_BUTTON` workflow. The intent is fixed at the first persisted boundary — before any session lookup, tab opening, preflight, or route discovery — and can never default to `PREFLIGHT_ONLY`. A fresh REMOVE click safely upgrades a healthy pre-destructive `PREFLIGHT_ONLY` commissioning session to production intent; uncertain/post-destructive sessions are never replaced. The Removal Queue now exposes a primary REMOVE per row, the old Removal-review modal is repurposed as **Advanced removal tools** (Diagnostics / Commissioning / Session sections, with the typed-name input only inside Simulation), and disabled REMOVE controls explain themselves via help text. The obsolete Chrome Options page is removed from the package; all settings, including the durable real-removal preference, live in the in-app Settings panel.

v1.7.2.7 completes the guarded Facebook member-removal lifecycle. After the single validated Remove-member click, Facebook's native confirmation modal is discovered semantically (bounded dialog/option/button inventory, no global text matching), optional ban and content-deletion controls are verified OFF, and only then is exactly one plain removal confirmation clicked. MemberHelper never enables an unsafe option; it may only toggle a confidently identified, known-selected unsafe checkbox OFF (bounded, separately logged), otherwise it stops with an exact failure (`FACEBOOK_CONFIRMATION_UNSAFE_OPTION_SELECTED`, `FACEBOOK_CONFIRMATION_UNSAFE_OPTION_STATE_UNKNOWN`, `FACEBOOK_CONFIRMATION_AMBIGUOUS`). If the moderator completes Facebook's modal manually, MemberHelper observes it, never claims the confirmation click, and reconciles `REAL_REMOVE_CONFIRMED` with `confirmationSource: MANUAL_FACEBOOK_CONFIRMATION_OBSERVED` once fresh membership evidence establishes absence. Confirmed or already-absent members are reconciled into durable member/workflow state (`membershipStatus`, `removalStatus`, `removedAt`, `removedByActionId`, `removalConfirmationSource`), excluded from the executable Removal Queue and Review Queue immediately and across reloads, while their historical records remain for audit and export. Uncertain sessions reconcile only on explicit Facebook absence evidence — never on a missing control alone.

v1.7.2.7 completes the guarded Facebook member-removal lifecycle. After the single validated Remove-member click, Facebook's native confirmation modal is discovered semantically (bounded dialog/option/button inventory — no global text matching), optional ban and content-deletion controls are verified OFF, and only then is exactly one plain removal confirmation clicked. MemberHelper never enables an unsafe option; it may only toggle a confidently identified, known-selected unsafe checkbox OFF (bounded, separately logged), otherwise it stops with an exact failure (`FACEBOOK_CONFIRMATION_UNSAFE_OPTION_SELECTED`, `FACEBOOK_CONFIRMATION_UNSAFE_OPTION_STATE_UNKNOWN`, `FACEBOOK_CONFIRMATION_AMBIGUOUS`). If the moderator completes Facebook's modal manually, MemberHelper observes the disappearance, never claims the confirmation click, and reconciles `REAL_REMOVE_CONFIRMED` with `confirmationSource: MANUAL_FACEBOOK_CONFIRMATION_OBSERVED` once fresh membership evidence establishes absence. Confirmed or already-absent members are reconciled into durable member/workflow state (`membershipStatus`, `removalStatus`, `removedAt`, `removedByActionId`, `removalConfirmationSource`), excluded from the executable Removal Queue and Review Queue immediately and across reloads, while their historical records remain for audit and export. Uncertain sessions reconcile only on explicit Facebook absence evidence, never on a missing control alone.

#### Troubleshooting a failed removal

If a reviewed **REMOVE** fails before Facebook action, expand **Technical details**, then click **COPY DIAGNOSTICS**. The exact stage and failure reason remain available after the pre-destructive session is released and after the Review UI is reconstructed. A readiness or preflight failure means no destructive control was clicked.

Successful preflights are stored as bounded `REAL_REMOVAL_PREFLIGHT` diagnostic records and as a ten-minute authorization snapshot bound to member/group IDs, decision time, recon time, identity, membership, and the selected semantic. The snapshot survives ordinary focus changes, UI reconstruction, control-tab disconnection, and MV3 worker restart; it never contains a DOM Element and never authorizes a stale click. The final action always re-discovers and revalidates the current visible menu/control. Decision, classifier/evidence, identity, route, feature-gate, explicit cancellation, or TTL changes invalidate it.

Real-removal sessions carry explicit lifecycle stage/status, heartbeats, tab ownership, preflight/action IDs, release metadata, and separate `destructiveActionStarted` / `destructiveClickAttempted` flags. The pre-destructive TTL is ten minutes. Every release records its reason, source, previous stage, and time. Failed, explicitly cancelled, invalidated, navigated-away, closed action-tab, or expired pre-destructive sessions release automatically. Ordinary popup/side-panel reconstruction, recoverable focus changes, control-UI disconnection, and a fresh locally valid worker restart do not release a successful preflight. **CANCEL CURRENT REMOVAL** releases safe pre-destructive sessions without disabling future reviewed removal. A session that may have dispatched a destructive click is retained as `REAL_ACTION_STATE_UNCERTAIN`; it cannot be stale-cleared or retried automatically.

The commissioning typed-name step is no longer part of the normal production path. The deliberate reviewed **REMOVE** click is the human action; automatic preflight and action-time live revalidation happen behind it. Facebook's own dialog is validated again, ban wording or selected destructive extras are rejected, and only its scoped removal confirmation may be clicked. The action has a strict one-remove/one-confirmation click budget and never runs in a background tab. A sent click is logged as `REAL_REMOVE_CONFIRMED` only when a success or absence signal verifies it; otherwise it is `REAL_REMOVE_UNVERIFIED`, stops review advancement, and cannot retry automatically. Confirmed or already-absent outcomes may advance the review display when the moderator enables that preference, but they never start another removal.

No ban functionality, GraphQL mutation replay, independent API call, credential handling, CAPTCHA bypass, bulk action, or classifier-driven removal exists. Real removal uses only the authenticated Facebook UI already visible to the administrator.

Commissioning tools remain under **Advanced removal tools**: diagnostic control inspection, preflight-only operation, simulation, session details, and safe stale-session recovery. They do not change the normal one-click workflow and diagnostic/preflight modes still perform zero destructive clicks.

### Live removal-control diagnostic (v1.7.1.3)

The **Review Removal** flow also provides **INSPECT REMOVAL CONTROLS**, including while real removal is disabled. This foreground diagnostic verifies the canonical `groupKey + memberId`, identifies a bounded current-member anchor, inventories visible text and icon-only controls, and ranks neutral action triggers using member proximity, ARIA popup semantics, visibility, enabled state, and explicit rejection of global navigation, chat, composer, and post regions. Facebook's accessibility label **Profile settings see more options** is recognized as the explicit `PROFILE_SETTINGS_MORE_OPTIONS` neutral intent only when it is a visible/enabled button with `aria-haspopup="menu"` on the verified group/member route. If DOM-relative binding is absent, that specific semantic may use the recorded exact-route anchor fallback; generic More, Options, and Actions controls cannot. The diagnostic clicks only when one trigger is uniquely safe, compares menu surfaces before/after that single neutral click, scopes semantic evaluation to the newly opened menu, records the selected control or an explicit ambiguity/failure result, and stops. It never clicks a menu item, never asks for typed-name confirmation, never changes the removal workflow or `moderationActions`, and never enables real removal. Its top-20 bounded trigger inventory and menu-detection diagnostics are exported as `removalControlDiagnostics` and as `review.removalControlDiagnostics`; they are informational only and never authorize a later action.

## Queue behavior

**Start Recon Queue** uses the configured batch size, waits conservatively between members, and reuses the same tab. Batch size limits how many newly processed members complete before that queue stops; concurrency remains exactly one. **All eligible** is stored as the durable `"all"` sentinel and snapshots the keys of currently awaiting eligible members when the queue starts. Completed members are excluded. Members discovered later wait for the next queue start. **Pause**, **Resume**, **Open Current Member**, and **Skip Current** operate on the saved session and continue with the next unprocessed member. Changing the setting affects the next queue start, not an already-running batch.

### Batch-size verification

1. Preserve existing audit data and set **Recon batch size** to 50.
2. Start Recon Queue and confirm the first member is the next awaiting record, not a completed record.
3. Confirm the same single inspection tab is reused and only one member is inspected at a time.
4. Pause mid-batch, resume, and confirm processing continues without restarting completed members.
5. Confirm the batch stops after 50 newly processed members.
6. Change the setting to **All eligible** and start a new queue.
7. Confirm all members that were awaiting when that queue started are processed sequentially; newly discovered members remain for a later start.

The centralized denylist covers Remove, Remove member, Ban, Block, Suspend, Mute, Delete, Message, Invite, Promote, Demote, Report, Decline, Delete post, Remove post, and related state-changing labels. Direct route navigation remains preferred. Stage 2 may now click only a unique, exact Posts or Comments control found inside the current member's Member Summary/Participation region. Before activation it verifies the canonical route's member ID and group ID, the semantic role/context, uniqueness, and the denylist. Generic or duplicate controls are recorded but never clicked.

After a permitted activity-control click, the worker requires a route change, matching active filter, or changed activity-content signature. It then revalidates the same member/group and records headings, relevant text, explicit windows, pagination, empty state, positive/rejected evidence, and semantic ambiguity. A result that fails those checks receives no Posts/Comments negative credit. Recent authored activity stops immediately as ACTIVE; stale/undated authored activity is retained while recency assessment continues.

Logical activity surfaces use an activity type plus compact rendered-content signature. Equivalent Posts buttons, tabs, and routes with the same effective content collapse to one logical surface; the same applies to Comments. This prevents duplicate diagnostics and scoring. The review dashboard shows compact 30d, Posts, Comments, and Contributions coverage badges, with missing coverage labeled “not inspected.”

Newly calculated inactivity assessments use schema version 5. It retains v1.5 control-attempt, trusted-scope, Comments/Posts, pagination, semantic, and logical-surface coverage while adding the policy days, cutoff, dated items, most recent activity, recent/stale/undated status, sufficiency decision, confidence, unresolved coverage problems, normalized positive evidence, bounded card-local timestamp diagnostics, and `SOURCE_WINDOW` / `ITEM_DATE` / `UNRESOLVED` recency bases. The scoring weights remain for diagnostics; 70 is no longer a classification threshold.

## What is proven locally vs. heuristic

Automated checks performed in the development workspace:

- Every JavaScript file passes a syntax check and `manifest.json` parses as MV3 with all referenced files present.
- Development checks exercised representative relative/exact join strings, the strict seven-versus-six-month gate, unrelated text rejection, evidence deduplication, and canonicalization of a `/contributions/` subroute back to its member identity. Mock fixtures cover the additional boundary cases listed below.
- A source audit finds no cookie, credential, request-header, direct HTTP/GraphQL mutation, or independent Facebook API implementation; executable member-removal clicks are confined to `real-removal-dom.js`.
- Facebook DOM clicks are limited to guarded read-only Posts/Comments inspection and the separately gated one-member removal path. The latter may open one neutral member menu, click one exact allowlisted removal control, and click one validated Facebook confirmation. Export JSON separately clicks a locally created download anchor.

Implemented and code-reviewed, but requiring first-run Chrome integration verification:

- Service-worker messaging and extension-owned IndexedDB persistence/resume.
- Floating panel injection, candidate review, clipboard copy, settings, mock cleanup, and browser download behavior.
- Synthetic record loading and eligibility classification through the panel.
- Secondary-tab creation/navigation, Facebook activity surfaces, and page-context response metadata require the instructed one-member real-browser test.

Heuristic and requiring validation against your authenticated Facebook UI:

- Recognition of Facebook profile links and the correct surrounding member card.
- Group name detection from a group-root header anchor or group-specific page metadata; arbitrary headings such as Notifications are rejected.
- English-language role, join-date, warning, and activity-count text patterns.
- Which member profile link/tab, if any, exposes posts, comments, and reactions.
- Whether activity counts refer to lifetime activity in this exact group. Verify the label/context in your UI.

The development environment cannot authenticate to or validate Facebook's current DOM. The extension therefore returns `JOIN_DATE_UNKNOWN` when exact or conservatively decisive relative evidence is absent and `UNKNOWN` when an eligible member lacks complete activity data.

## Diagnostics and passive reconnaissance

Open **Diagnostics** in the panel to see and copy a sanitized report containing:

- Current URL and detected group identifiers/name.
- Count of member-like DOM links.
- Relevant accessibility labels and semantic pagelet names.
- Visible embedded field names related to member/group activity.
- GraphQL operation names observed in embedded page JSON or by the temporally scoped read-only page bridge.
- First-party resource **origin and path only** from the browser Performance API.
- Classification state and recent scanner errors.
- Join parsing totals: found, exact, relative, unresolved, and missing.
- Per-member join diagnostics: display name, short same-container excerpt, raw match, parser rule, exact/relative result, eligibility result, and reason.
- Every observed surface route/label, headings, activity-related controls and ARIA labels, structured activity lines, pagination/filter/range indicators, explicit OBSERVED/INFERRED/UNKNOWN semantics, and stop reason.
- GraphQL operation names, relevant response field names, and numeric/null/boolean activity scalars observed during the inspection.

The isolated content script still uses Performance metadata. A separate `page-bridge.js` runs in Facebook’s main world because that is required to observe responses generated by the page. It wraps Fetch/XHR without modifying requests, clones eligible first-party responses, extracts only relevant field names and numeric/null/boolean scalars, and discards payload text. It never reads or emits headers, cookies, tokens, CSRF values, authentication data, request variables, or unrelated string content. URL queries/fragments are discarded.

## Exact one-member field test

1. Open `chrome://extensions` and click **Reload** for this extension.
2. Reload the Facebook Group Members page.
3. Scroll normally and click **Discover Members**.
4. Click **Start / Resume Scan** and confirm the six-month eligibility totals and eligible-awaiting count.
5. Note the first eligible member you expect the queue to choose (discovery timestamp, then display name, determines order).
6. Click **Inspect Next Eligible** once. Do not click **Start Recon Queue** for this first test.
7. Confirm Chrome opens one secondary tab and that it is the expected `/groups/<group>/user/<member>/` identity.
8. Within a few seconds, verify **MEMBER ACTIVITY RECON** shows the correct name, member ID, group ID, recognized route, and readiness indicators while its status updates as Facebook settles.
9. Verify manually that no destructive control is clicked. Compare headings, links, counts, filters, pagination, and empty wording; do not interpret an empty Contributions view as inactivity.
10. Manually visit an available same-member subroute and verify the panel persists and updates its route/type. Then use **Copy Member Diagnostics**, or return to the control tab and use **Diagnostics → COPY DIAGNOSTIC REPORT**.

This version does not claim complete lifetime inactivity. It records exactly which member-specific surfaces, dates, and windows were observed, then applies the configured recent-participation policy without asserting that the member has never participated.

Click **COPY DIAGNOSTIC REPORT** and send the sanitized text to a coding agent when Facebook's current structure needs a rule update.

### Three-member positive-evidence field test

After the inspection-panel test succeeds, set **Recon batch size** to 5 or 10 and leave **Inspection tab behavior** at **Background when possible**. Test an obvious recent poster, a recent commenter who may not have posted, and an apparently inactive member. The recent poster/commenter should stop as `ACTIVE_EVIDENCE_FOUND` once a qualifying date or explicit recent scope is captured. The apparently inactive member should traverse additional observed surfaces and become `INACTIVE_CANDIDATE` only when the 180-day recency decision is technically sound; failed, paginated, mismatched, or undated evidence remains `UNKNOWN`.

For each member, the stored `activityRecon` record and copied diagnostics report `routesVisited`, `timeToClassificationMs`, `positiveEvidence`, `contributionsVisited`, and `finalReconState`. Verify those five fields against what you observed manually.

### Inactivity-assessment field test

1. Reload v1.6.4.2 at `chrome://extensions`, then reload the Facebook Members control page. Existing v1.4/v1.5/v1.6 audit data is intentionally preserved.
2. Leave **Inactivity window** at 180 days and click **Reassess Stored Results**. Note how many records are decided from stored evidence and how many return to the awaiting queue for unresolved recency coverage.
3. Open **Review Candidates**. Confirm **Inactive Candidates** is the default filter and inspect the policy window, last detected activity, stale activity, confidence, coverage, evidence, and reason codes. Confirm the wording does not claim lifetime inactivity.
4. Use the **Unknown**, **Active**, and **Errors** filters to compare records. Mark one candidate **KEEP**, another **WOULD REMOVE — DRY RUN**, and verify they appear under the corresponding decision filters after reopening/refreshing the view.
5. Start a small normal Recon Queue. Confirm ACTIVE members still stop immediately; a member with no positive signal traverses its observed additional safe surfaces before becoming candidate/unknown/error.
6. Verify an undated authored activity item outside an explicit recent scope remains UNKNOWN. Also verify a failed required surface, uncertain identity/group, or unexhausted pagination prevents a reliable candidate decision.
7. Export JSON and verify automatic classifications, structured `inactivityAssessment`, and `manualDecisions` remain separate.

The browser-runnable regression page `tests/two-stage-assessment-tests.html` covers the original ten two-stage cases. `tests/activity-control-tests.html` covers the twelve v1.5.1 control cases. `tests/recency-policy-tests.html` covers the v1.6.0 inclusive boundary and date policy. `tests/scoped-recency-tests.html` covers source-window precedence and stored-ACTIVE reassessment. `tests/totals-integrity-tests.html` covers v1.6.2 full-store aggregation, `tests/semantic-window-tests.html` covers Participation-vs-Moderation binding, `tests/legacy-scope-repair-tests.html` covers v1.6.3 provenance-aware repair, `tests/visible-activity-timestamp-tests.html` covers v1.6.4 same-card post/comment timestamps and stored reassessment, `tests/live-card-binding-tests.html` covers v1.6.4.1 live DOM binding and live-vs-stored diagnostics, `tests/revisit-dispatch-tests.html` covers v1.6.4.2 targeted LIVE_RECON queue dispatch and loop prevention, `tests/element-provenance-tests.html` covers v1.6.4.3 element-backed live candidates and invariant failures, `tests/live-text-fallback-tests.html` covers v1.6.4.4 rejection of text-only live authorship fallback, and `tests/unresolved-authorship-tests.html` covers v1.6.4.5 classification protection for credible unresolved text-only clues.

## Mock/test mode

1. Open **Diagnostics**.
2. Click **LOAD MOCK TEST DATA**.
3. Click **Start / Resume Scan**.
4. Verify these cases: joined two years ago, seven months ago, exactly six months ago, just inside six months, yesterday, unknown join date, malformed join date, approximate join text, leap day, protected moderator, eligible active types, unknown activity, and malformed record.
5. Confirm that the exact-six-month record is `GRACE_PERIOD` even though its synthetic activity counts are nonzero; activity must not be inspected.
6. Confirm eligible synthetic members enter `AWAITING_ACTIVITY_RECON` and do not become candidates from list/mock activity fields alone. Do not run secondary-tab recon on synthetic profile IDs.
7. Export JSON, reload the Facebook page/extension, and confirm stored results remain.
8. Remove synthetic data from the settings page with **Remove mock records**.

Alternatively, enable **Test mode** in Settings and reload a Facebook Group page to load the same boundary records automatically.

Synthetic profiles use obvious `mock-*` names and must not be confused with Facebook-derived records.

## Persistence and data privacy

All audit state is stored locally in the extension's IndexedDB database, `facebook-group-member-audit`. It survives Facebook reloads, extension service-worker restarts, tab closure, and normal browser restarts. The stores are:

- `members` — discovered identity/profile fields, join evidence, eligibility fields, activity surfaces, and latest inspection state.
- `scanRuns` — discovery/scan records and durable activity-recon sessions, including queue and inspection-tab state.
- `classifications` — automatic eligibility/activity classifications, evidence, score components, and coverage records.
- `manualDecisions` — separate `KEEP`, `WOULD_REMOVE`, `SKIP`, or `UNDECIDED` decisions, bounded decision history/evidence snapshots, notes, and later conflict warnings.
- `removalWorkflows` — current simulation/real confirmation state, identity/evidence snapshots, terminal outcome, and last action ID for each reviewed member.
- `moderationActions` — immutable-style simulated and real attempt records, including bounded UI-control diagnostics, typed-confirmation method, verification signals, result, version, and safety mode.
- `diagnostics` — sanitized initialization, parsing, activity recon, reassessment, and error records.
- `settings` — membership grace period, inactivity recency days, pacing, failure limit, batch size, inspection-tab behavior, test mode, reset timestamp, and the explicit default-off durable real-removal preference.

No audit record leaves Chrome unless the administrator explicitly chooses **Export JSON** or copies a sanitized diagnostic report. The project has no backend, telemetry, cloud storage, or remote JavaScript.

### JSON export

The downloaded JSON contains extension/version and current safety-mode metadata, group identifier/name, export timestamp, settings, aggregate totals, member records, automatic classifications and evidence, manual decisions, removal workflow state, simulated/real moderation action history and verification, bounded real-removal preflights/sessions/diagnostic summaries, and relevant scan runs. The backward-compatible top-level sections remain, with the same decision/workflow/action arrays also grouped under `review`. It intentionally excludes cookies, credentials, tokens, authentication headers, request payloads, raw HTML, and raw Facebook response payloads. Exports are intended for private offline review or downstream analysis and can contain member names/profile URLs; do not commit or share them casually.

## Clear local audit data

Use **Diagnostics → CLEAR ALL AUDIT DATA** or open the extension Settings page and use the red **CLEAR ALL AUDIT DATA** control. A confirmation asks: “Clear all locally stored member audit data? This cannot be undone. Facebook data will not be changed.”

The reset pauses active extension scans/recon, closes extension-created inspection/action tabs, and atomically clears `members`, `scanRuns`, `classifications`, `manualDecisions`, `removalWorkflows`, `moderationActions`, and `diagnostics`. Those stores contain eligibility results, evidence, inspection results, sessions, queues, moderation history, and cached audit metadata. Saved settings—including the explicit real-removal preference—remain unchanged; `lastAuditResetAt` is retained for diagnostics. Facebook cookies, storage, and login state are never cleared; a real removal already confirmed by Facebook cannot be undone by a local reset.

After success, the control panel displays **Audit data cleared. Ready for a fresh discovery run.** All audit and recon counters return to zero.

### Reset verification

1. Record the current grace period, delays, batch size, and inspection-tab behavior.
2. Load mock data from Diagnostics.
3. Run the eligibility scan and create at least one inspection result during a real eligible-member test.
4. Confirm member/result totals are nonzero.
5. Click **CLEAR ALL AUDIT DATA**, then **CLEAR LOCAL AUDIT DATA** in the confirmation.
6. Confirm all audit and recon totals return to zero and the inspection tab closes.
7. Reload Facebook and confirm old members/results do not reappear.
8. Reopen Settings and confirm the values recorded in step 1 are unchanged.
9. Open Diagnostics and confirm `lastAuditResetAt` is present while old diagnostics are absent.
10. Discover members again and verify the workflow starts from fresh records.

## Automatic pauses and pacing

The scanner applies role and join-date exclusion locally without an artificial delay. Secondary recon uses the configurable conservative navigation delay (3000 ms by default). It pauses on common English-language Facebook warning, temporary-block, unusual-activity, security-check, CAPTCHA, login/checkpoint/challenge redirects, unexpected navigation, or a destructive dialog. It never attempts to bypass a warning, challenge, access control, CAPTCHA, or rate limit.

Automatic navigation is limited to the selected member’s canonical group profile and at most ten activity-concept routes actually linked for that same group/member identity. No route name is assumed to establish coverage.

## Troubleshooting

### Panel does not appear

1. Confirm the URL begins with `https://www.facebook.com/groups/` or `https://facebook.com/groups/`.
2. Reload the extension at `chrome://extensions`.
3. Reload the Facebook page.
4. Click the extension toolbar icon to toggle the panel.
5. Check for extension errors on the extension card.

### Counts are low or members are missing

- Go to the actual Members/People/admin membership interface.
- Scroll normally to load member records, then click **Discover Members** again.
- Open Diagnostics and compare **memberLikeDomRecords** with the visible list.
- Facebook may have changed profile URL or card structure; copy the sanitized diagnostic report.

### Everyone is UNKNOWN

Eligible members remain unclassified/awaiting until one-member recon finds a useful read-only activity view. After recon, `UNKNOWN` means recency could not be evaluated reliably—for example because a view failed, identity/group scope did not match, pagination was unresolved, or accepted activity was undated without an explicit recent scope. Use the captured diagnostic report for refinement.

### Everyone is JOIN_DATE_UNKNOWN

Facebook's current member list is not exposing an exact or safely decisive relative join age, or the text format is not recognized. These members are intentionally excluded from activity inspection and review. Open Diagnostics and inspect `joinParsingSummary` plus `memberJoinParsing` to refine the same-row parser without weakening the gate.

### Developer consoles

- Service worker: `chrome://extensions` → this extension → **service worker** / **Inspect views**.
- Content script: open Facebook DevTools (`F12` or **Inspect**), choose the **Console**, and filter for `Group Member Audit`.
- DOM inspection: in Facebook DevTools **Elements**, search for `fbga-panel`; extension UI selectors all use the `fbga-` prefix.
- Diagnostics: panel → **Diagnostics** → **COPY DIAGNOSTIC REPORT**.

## Architecture

This is an unpacked Manifest V3 extension restricted to Facebook Group pages. `manifest.json` loads `page-bridge.js` in Facebook's main world at document start and loads the remaining content scripts in the extension's isolated world at document idle. The service worker owns IndexedDB and tab operations; content scripts communicate with it through Chrome runtime messages.

- `manifest.json` — narrow MV3 entry points and Facebook Group URL scope.
- `service-worker.js` — IndexedDB schema/transactions, atomic audit reset, toolbar/options routing, reusable inspection-tab navigation, and unexpected-route pauses.
- `db-client.js` — small message-based IndexedDB client.
- `facebook-rules.js` — centralized Facebook DOM/text heuristics, join parsing, member URL normalization, safe control identification, evidence extraction, and logical surface deduplication.
- `classifier.js` — eligibility evaluation, activity-date parsing, inclusive recency cutoff, recent/stale/undated evidence assessment, retained coverage scoring, targeted reassessment decisions, and manual-decision conflicts.
- `diagnostics.js` — sanitized semantic/resource reconnaissance, page-bridge event filtering, snapshots, and scanner errors.
- `page-bridge.js` — isolated read-only main-world Fetch/XHR response metadata observer.
- `activity-recon.js` — resumable queue/session controller, single-tab worker, safe Posts/Comments activation, route traversal, Stage 1/Stage 2 evidence persistence, and stored-UNKNOWN reassessment.
- `scanner.js` — same-row member discovery, eligibility queue preparation, persistence/resume, counters, pacing/pauses, canonical subroute cleanup, and mock data.
- `review-queue.js` — pure canonical review-model normalization from current-group members, classification states, and manual decisions; it is independent of scan-run membership and historical schema details.
- `removal-workflow.js` — pure decision snapshots, identity verification, conflict/staleness preflight, review shortcuts/advance rules, removal queue normalization, and simulated action-record construction; it has no Facebook or Chrome API access.
- `real-removal.js` — pure default-off gate, real-action preflight, identity/one-target/idempotency checks, exact removal semantic allowlist, destructive denylist, confirmation-dialog validation, and verification outcome helpers.
- `real-removal-session.js` — pure single-action lock lifecycle, ten-minute preflight TTL, durable ready-token restoration, heartbeat/stage normalization, explicit release metadata, acquisition repair, irreversible uncertain-state protection after a possible destructive dispatch, and the authoritative persisted workflow intent (`EXPLICIT_REVIEW_REMOVE_BUTTON` continues after preflight; `PREFLIGHT_ONLY`/`LEGACY_MANUAL_CONFIRMATION` stop safely).
- `real-removal-focus.js` — pure authoritative action-tab visibility predicate (`tabActive`/`windowFocused`/`windowState`/page visibility; `document.hasFocus()` is diagnostics only) and the bounded two-attempt designated-tab recovery orchestration with exact failure reasons.
- `removal-control-diagnostic.js` — pure diagnostic preflight, bounded trigger ranking, menu-open verification, observed-control normalization, result selection, export-record construction, and the hard diagnostic destructive-click prohibition.
- `real-removal-dom.js` — the only executable real-removal path: a persisted foreground one-member session, automatic guarded preflight, bounded action-time visible-DOM revalidation, safety stop, click budget, verification, and sanitized action logging. Its lowest destructive-click dispatcher rejects diagnostic contexts. It performs no network request or token access.
- `removal-control-diagnostic-dom.js` — the shared non-destructive member-menu discovery layer used by diagnostic inspection and real preflight; it anchors the member region, inventories/ranks neutral triggers, opens at most one trigger, binds evaluation to the new menu surface, and cannot dispatch a destructive click.
- `ui.js`, `ui.css` — control and inspection panels, coverage badges, review dashboard, Removal Queue/History, gated action-session launch, JSON export, diagnostics, in-app Settings (including the durable real-removal preference), and local simulation.
- `content.js` — route-aware initialization, SPA observation, bridge readiness, and service-worker message handling.
- `tests/*.js` — synthetic browser/Node-compatible regression fixtures; no real audit exports or member identities.
- `tests/*.html` — zero-build fixture runners for manual browser use.
- `README.md` — installation, safety, operation, and validation guidance.

## Development and validation

There is no NPM dependency, Node runtime requirement in the extension, package manager, framework, build step, generated bundle, or external CDN. Runtime code is plain JavaScript, HTML, and CSS. Node is useful only as a local syntax/fixture runner.

Validate JavaScript syntax from the repository root:

```sh
for f in *.js tests/*.js; do node --check "$f" || exit 1; done
```

Validate the manifest and all referenced extension files:

```sh
node - <<'NODE'
const fs = require('fs');
const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
const files = [manifest.background.service_worker,
  ...manifest.content_scripts.flatMap((entry) => [...(entry.js || []), ...(entry.css || [])])];
const missing = files.filter((file) => !fs.existsSync(file));
if (manifest.manifest_version !== 3 || missing.length) throw new Error(`Invalid manifest references: ${missing.join(', ')}`);
console.log(`MV3 ${manifest.version}: ${files.length} referenced files present`);
NODE
```

The regression suites can be opened directly in Chrome:

- `tests/activity-evidence-tests.html` — four positive-evidence cases.
- `tests/two-stage-assessment-tests.html` — ten two-stage scoring/conflict cases.
- `tests/activity-control-tests.html` — twelve safe Posts/Comments and reassessment cases.
- `tests/recency-policy-tests.html` — v1.6.0 recency policy, date parsing, boundary, reassessment, and conflict cases.
- `tests/scoped-recency-tests.html` — v1.6.1 explicit source-window and stored-ACTIVE reassessment cases.
- `tests/totals-integrity-tests.html` — v1.6.2 complete-group totals under partial/empty reassessment and one-record reclassification.
- `tests/semantic-window-tests.html` — v1.6.2 section-local source-window binding and moderation-window rejection.
- `tests/legacy-scope-repair-tests.html` — v1.6.3 legacy conflict repair, trusted-current preservation, local ACTIVE recovery, and totals preservation.
- `tests/visible-activity-timestamp-tests.html` — v1.6.4 card-local timestamp precedence, parsing, association rejection, cutoff handling, stale coverage, and local-vs-live reassessment.
- `tests/live-card-binding-tests.html` — v1.6.4.1 immediate live authorship-to-card binding, duplicate-card identity, comment scoping, failure diagnostics, summary conflicts, and candidate-preservation checks.
- `tests/revisit-dispatch-tests.html` — v1.6.4.2 persisted revisit intent, queue dispatch modes, targeted-first ordering helpers, mismatch protection, live-start/completion state transitions, integration classification, and candidate preservation.
- `tests/element-provenance-tests.html` — v1.6.4.3 live DOM element retention, card binding, timestamp extraction, duplicate attribution isolation, and text-only origin failures.
- `tests/live-text-fallback-tests.html` — v1.6.4.4 provenance gating for headings, relevant text, section text, and semantic-control fallback candidates.
- `tests/unresolved-authorship-fixtures.js` — v1.6.4.5 unresolved text-only authorship, classification precedence, and targeted-revisit fixtures.
- `tests/review-queue-tests.html` — v1.6.5.2 browser-visible Review Queue population, schema compatibility, decision persistence, group isolation, count separation, modal contrast, plain-language presentation, rendered Technical details visibility, plus v1.7.2.6 production-card and Advanced-tools presentation fixtures (primary KEEP/REMOVE/SKIP/OPEN PROFILE actions, no typed-name field on the normal card, explained disabled REMOVE, Diagnostics/Commissioning/Session organization, typed input only inside Simulation).
- `tests/removal-workflow-tests.html` — v1.7.0 browser-visible Candidate → WOULD REMOVE → confirmation → simulated-complete workflow and 25 local safety/state regressions.
- `tests/real-removal-tests.html` — v1.7.1 browser-visible synthetic member menu, allowlist/denylist, confirmation, warning, identity, gate, verification, idempotency, and single-target fixtures. It never loads Facebook.
- `tests/removal-control-diagnostic-tests.html` — v1.7.1.3 browser-visible member-anchor/trigger inventory, profile-settings icon-only selection, route-authoritative context, menu-surface verification, semantic evaluation, identity mismatch, and hard zero-destructive-click fixture. It never loads or navigates to Facebook.
- `tests/member-action-trigger-fixtures.js` — pure trigger ranking, unrelated-region rejection, ambiguity, bounded fallback, menu-open verification, and export-sanitization regressions.
- `tests/profile-settings-trigger-fixtures.js` — exact/punctuated/case-normalized profile-settings semantics, route fallback gates, popup-type enforcement, generic-label rejection, ambiguity, and export provenance fixtures.
- `tests/real-preflight-tests.html` — v1.7.1.4 browser-visible shared trigger/menu/control discovery, progress stages, exact selected removal label, typed-confirmation readiness, one neutral click, and hard zero-destructive-click preflight fixture.
- `tests/real-removal-session-fixtures.js` — v1.7.1.5 acquisition, heartbeat, timeout, preflight failure/cancel, modal/tab/restart recovery, stale-clear, completed/aborted repair, concurrency, and post-destructive uncertainty fixtures.
- `tests/membership-presence-fixtures.js` — v1.7.1.6 exact-route, live member-menu removal control, Member Summary, explicit absence, deferred sequencing, and persisted-presence regressions.
- `tests/removal-readiness-fixtures.js` and `tests/removal-readiness-tests.html` — v1.7.2.1 readiness-stage, explicit-timeout, bounded timing export, delayed content/trigger render, DOM-quiet ordering, and zero-destructive-click fixtures.
- `tests/real-removal-diagnostics-fixtures.js` and `tests/real-removal-diagnostics-tests.html` — v1.7.2.2 released-session/preflight correlation, exact failure/readiness/trigger normalization, bounded clipboard output, and browser-visible production failure-panel fixtures.
- `tests/action-tab-focus-fixtures.js`, `tests/durable-real-removal-setting-fixtures.js`, and `tests/action-tab-focus-tests.html` — v1.7.2.3 designated-tab recovery, route/tab failure, fresh trigger rediscovery, post-click no-retry policy, durable upgrade/restart preference, audit-reset preservation, and browser-visible fixtures.
- `tests/action-tab-visibility-fixtures.js` (also run by `tests/action-tab-focus-tests.html`) — v1.7.2.4 authoritative action-tab visibility semantics: `document.hasFocus() === false` never blocks or triggers recovery, side-panel keyboard focus remains valid, inactive tab/unfocused window/minimized window/hidden or prerendered page fail with exact reasons, route mismatch still fails, page-not-visible recovery stops after one successful reacquisition, and exhaustion stays bounded for genuine repeated visibility failure.
- `tests/execution-handoff-fixtures.js` (also run by `tests/real-removal-tests.html`) — v1.7.2.5 intent normalization and execution handoff: production REMOVE continues after preflight, preflight-only/legacy/simulation/diagnostic intents stop, explicit intent beats loose legacy flags, worker-restart intent restoration, historical ready records stay inert, double-click single-session guard, Advanced-tools availability matrix, and no typed-name prerequisite in the production flow.
- `tests/intent-wiring-fixtures.js` (also run by `tests/real-removal-tests.html`) — v1.7.2.6 hard intent regressions: primary Review REMOVE must start `EXPLICIT_REVIEW_REMOVE_BUTTON` at the first persisted boundary, never `PREFLIGHT_ONLY`/`SIMULATION`/`DIAGNOSTIC_ONLY`/`LEGACY_MANUAL_CONFIRMATION`; Advanced preflight-only is the sole `PREFLIGHT_ONLY` origin; fresh REMOVE upgrades healthy commissioning sessions; uncertain/post-destructive/released/stale sessions are never resumed or upgraded.
- `tests/facebook-confirmation-fixtures.js` (also run by `tests/real-removal-tests.html`) — v1.7.2.7 Facebook confirmation modal semantics: ban/content-deletion option state detection, safe deselection conditions, unknown/ambiguous/missing-confirmation blocking, plain Remove/Confirm acceptance in removal-scoped context, manual-completion observation, and the hard no-confirmation-while-unsafe regression.
- `tests/removal-reconciliation-fixtures.js` (also run by `tests/real-removal-tests.html`) — v1.7.2.7 reconciliation: canonical terminal removal outcome from member/workflow/action records, executable Removal Queue exclusion, review-model removed counts, record retention, reload persistence, export/history retention, and already-absent handling with zero destructive clicks.
- `tests/facebook-confirmation-fixtures.js` (also run by `tests/real-removal-tests.html`) — v1.7.2.7 Facebook confirmation modal semantics: ban/content-deletion option state detection, safe deselection conditions, unknown/ambiguous/missing-confirmation blocking, plain Remove/Confirm acceptance in removal-scoped context, the hard no-confirm-while-unsafe regression, and manual-Facebook-confirmation observation.
- `tests/removal-reconciliation-fixtures.js` (also run by `tests/real-removal-tests.html`) — v1.7.2.7 reconciliation: canonical terminal removal outcome from member/workflow/action records, executable Removal Queue exclusion, review-model removed counts, record retention, reload persistence, export/history retention, and already-absent handling with zero destructive clicks.
- `tests/manifest-options-fixtures.js` (Node-only) — v1.7.2.6 manifest/Options removal regressions: no `options_page`/`options_ui`, obsolete options files removed, no runtime references to the removed Options surface, and in-app Settings still exposes the durable real-removal preference.

They can also run under Node by defining a Facebook-like `location`, loading `facebook-rules.js` and `classifier.js`, then requiring the applicable fixture and calling its exported `run()` method. The fixtures are synthetic and anonymized.

For a basic safety audit, search executable source for credential APIs, network mutation code, destructive semantics, and DOM clicks. In v1.7.2.7, real removal clicks must exist only in `real-removal-dom.js`; they are guarded by the durable default-off setting, an explicit reviewed Remove action, a persisted one-target designated action tab, fresh canonical state and route identity, verified current member-management evidence, semantic allowlist/denylist, bounded click budget, and Facebook-dialog validation. Diagnostic and preflight-only sessions share one readiness/discovery layer that permits at most one uniquely selected neutral menu-opening click and performs zero destructive clicks. Pre-destructive locks may be released; a lock carrying a destructive-start/attempt flag cannot be automatically cleared. There must be no `fetch`, XHR, GraphQL mutation, cookie, token, or authorization use in these modules.

## Version history

This repository had no Git commits before the v1.5.1 initial commit. The earlier entries below are therefore a concise reconstruction from the versioned implementation notes and current source, not separate historical commits:

- **v1.1** — introduced the strict six-calendar-month eligibility gate, protected roles, conservative relative join parsing, and `JOIN_DATE_UNKNOWN` protection.
- **v1.3** — introduced the durable secondary inspection tab/session and group-scoped member surface reconnaissance.
- **v1.4** — improved explicit positive activity detection and reuse of a background inspection tab.
- **v1.4.1** — added atomic local audit-data reset while preserving settings.
- **v1.4.2** — expanded recon batch sizes through 100 and the durable `"all"` sentinel without increasing concurrency.
- **v1.5.0** — added two-stage inactivity coverage/scoring, stored-UNKNOWN reassessment, filtered review, and manual-decision conflicts.
- **v1.5.1** — added guarded Posts/Comments control inspection, logical surface deduplication, selective live revisits for missing coverage, and review coverage badges.
- **v1.6.0** — replaced the score-gated lifetime-oriented interpretation with a configurable recent-participation policy, structured recent/stale/undated evidence, inclusive day cutoff, stored-policy reassessment, and recency-oriented review filters/sorts.
- **v1.6.1** — fixed stored ACTIVE reassessment by preserving/reconstructing explicit source-window semantics, added source-vs-item recency diagnostics, recovered erroneously queued v1.6.0 records, and recalculated post-reassessment totals from the full current group state.
- **v1.6.2** — made persisted current-group member records the sole totals source for UI/export and fixed legacy source-window migration to bind Participation counts section-locally while rejecting nearby Moderation durations.
- **v1.6.3** — added parser-versioned scope provenance, explicit Member Summary subsection parsing, conflict-aware local repair of previously mis-migrated scopes, and reassessment of suspect completed ACTIVE evidence without changing full-store totals.
- **v1.6.4** — added same-card visible/accessibility timestamp capture for authored posts/comments, conservative timestamp precedence and year inference, dated stale/recent normalization, local stored-card reassessment, and concise review recency wording.
- **v1.6.4.1** — repaired live authorship-to-card wiring so timestamps are extracted before evidence serialization, added explicit LIVE_DOM versus STORED diagnostics, bounded ancestor failure metadata, and card-identity-safe live deduplication.
- **v1.6.4.2** — made targeted stored-UNKNOWN revisits persist and honor `LIVE_RECON` dispatch intent, prioritized them in the queue, recorded dispatch mismatches, and prevented stored-reassessment loops without changing timestamp or classification semantics.
- **v1.6.4.3** — preserved live authorship origin Elements through candidate acceptance, semantic card binding, and timestamp extraction; separated text-only live failures from genuine card-binding failures without changing dispatch or classification policy.
- **v1.6.4.4** — made live authored-evidence acceptance provenance-gated: only element-backed candidates can affect classification, while headings/relevant-text fallbacks are bounded diagnostics with explicit rejection codes.
- **v1.6.4.5** — made credible text-only live authorship clues unresolved inactivity evidence: they cannot establish ACTIVE, but they block INACTIVE_CANDIDATE and trigger targeted reassessment.
- **v1.6.5** — repaired the Review Queue to reconstruct Candidates, Unknown, Active, and Errors from canonical current-group members plus manual decisions, independent of scan runs and historical schema snapshots; added normalized review-model diagnostics and mismatch-safe empty states.
- **v1.6.5.1** — corrected Unknown/Awaiting count separation, added count/list invariants, improved modal contrast and accessibility, and moved technical review metadata behind a collapsed disclosure with human-readable evidence and inspection times.
- **v1.6.5.2** — corrected the browser fixture to test rendered visibility and disclosure containment rather than incorrectly treating DOM text presence in a closed `<details>` as visible.
- **v1.7.0** — added the DRY-RUN-only removal workflow foundation: decision/evidence snapshots, identity and stale-review preflight, typed-name confirmation, dedicated queue/workflow/action stores, idempotent simulation logging, cancellation/history, export/reset support, and browser-visible fixtures. No Facebook removal implementation was added.
- **v1.7.1** — added default-off, version-acknowledged, explicitly human-initiated real removal for one reviewed member at a time through Facebook's visible UI, with fresh identity/state preflight, narrow removal-label semantics, denylisted alternate actions, foreground enforcement, typed confirmation, Facebook-dialog validation, strict click budget, safety stop, post-action verification, and auditable confirmed/unverified/aborted outcomes. Simulation remains available; bulk, automatic, ban, API, and GraphQL mutation paths remain absent.
- **v1.7.1.1** — added a foreground, diagnostic-only live member-menu inspection available while real removal is disabled. It verifies group/member identity, opens only one neutral action menu, evaluates controls with the production allowlist/denylist, exports bounded observations, preserves workflow/action state, and is hard-blocked from dispatching any destructive click.
- **v1.7.1.2** — repaired live member-action trigger discovery with member-relative and icon-only control inventory, explainable context ranking, fail-closed ambiguity, before/after menu-surface verification, newly opened menu scoping, and bounded fallback diagnostics while preserving the one-neutral-click/zero-destructive-click diagnostic limit.
- **v1.7.1.3** — added conservative support for Facebook's live “Profile settings see more options” neutral member-action trigger, requiring exact group/member route anchoring, button semantics, an explicit menu popup, a named route-authoritative context fallback, unique selection, and unchanged zero-destructive-click diagnostics.
- **v1.7.1.4** — integrated the live-proven member-action trigger, menu verification, and scoped removal-control discovery pipeline into guarded real-removal preflight; added explicit persisted progress/failure reporting and exportable preflight diagnostics. Preflight still performs zero destructive Facebook clicks.
- **v1.7.1.5** — added fail-safe real-removal session lifecycle recovery with explicit stages/heartbeats, a five-minute pre-destructive TTL, automatic failure/cancel/tab/restart repair, guarded stale clearing, bounded export history, and permanent blocking of any session whose destructive action state is uncertain.
- **v1.7.1.6** — moved current-membership verification after live member-menu discovery and accepts one uniquely safe group-member removal control in the verified exact-member menu as strong current-membership evidence. Exact route or join text alone remains insufficient.
- **v1.7.2** — preserves fresh successful preflight authorization across ordinary extension UI and MV3 worker lifecycle events, records exact invalidation/release reasons, and makes reviewed removal a single deliberate **REMOVE** action with automatic guarded preflight and action-time live revalidation. Commissioning tools remain under Advanced; no bulk or classifier-driven removal was added.
- **v1.7.2.1** — aligns automatic one-click removal and diagnostic inspection on one bounded member-page readiness handshake, waiting for exact route, content-script/render signals, and DOM stability before trigger inventory. It adds explicit readiness failure reasons and timing diagnostics without changing trigger or destructive semantics.
- **v1.7.2.2** — makes failed guarded-removal diagnostics directly visible and copyable in Review Queue, preserving bounded readiness, trigger-discovery, record-correlation, and session-release details after a pre-destructive abort.
- **v1.7.2.3** — reacquires the designated Facebook action tab after transient pre-destructive focus loss, revalidates its exact route/content script, and freshly rediscovers controls with a two-attempt limit. Real-removal enablement is now a durable explicit preference across updates; audit reset and current-session cancellation do not disable it.
- **v1.7.2.4** — corrects guarded Facebook action-tab visibility checks by treating Chrome tab/window activation and page visibility as authoritative. `document.hasFocus()` is retained only as diagnostics, preventing extension UI keyboard focus from incorrectly blocking an otherwise valid member-removal action. Adds exact action-tab failure reasons, minimized-window handling, separated focus telemetry, and action-tab visibility fixtures; trigger, membership, removal, confirmation, and post-destructive uncertainty semantics are unchanged.
- **v1.7.2.5** — completes the production one-click removal handoff. A successful guarded preflight initiated by the Review Queue REMOVE action now continues directly into fresh action-time validation and Facebook removal, while preflight-only and diagnostic tools remain non-destructive under Advanced. Adds an authoritative persisted workflow intent, removes typed-name gating from production, keeps historical ready records inert, restores intent across worker restarts, and repairs Review control state (double-click safety, REMOVE → REMOVING… → REMOVED lifecycle, Advanced availability).
- **v1.7.2.6** — repairs the Review Queue production-removal entry point so the primary REMOVE action always starts an `EXPLICIT_REVIEW_REMOVE_BUTTON` workflow. Commissioning controls are moved behind Advanced removal tools, the obsolete typed-name production UI is removed, and the unused Chrome Options page is removed from the extension package (settings, including the durable real-removal preference, move to the in-app Settings panel). Adds a primary REMOVE to Removal Queue rows, intent-wiring/manifest-options/production-UI regression fixtures, and safe upgrade of healthy `PREFLIGHT_ONLY` sessions by a fresh explicit REMOVE click.
- **v1.7.2.7** — completes the guarded Facebook member-removal lifecycle by validating Facebook's native confirmation dialog, ensuring optional ban/content-removal actions remain disabled, verifying the resulting membership state, and reconciling confirmed or already-absent members into local audit state so they no longer remain in executable removal queues. Adds bounded semantic confirmation-modal discovery, safe deselection of known-selected unsafe options, manual-Facebook-confirmation observation, canonical durable removal status, immediate and reload-persistent queue exclusion, and confirmation/reconciliation diagnostics.

## Known limitations

- Facebook's DOM, accessibility labels, routes, and internal response fields change frequently; selectors and text rules will require maintenance.
- Group-name detection is conservative and can return `Unknown`; it deliberately rejects arbitrary headings/navigation labels.
- Member discovery covers records Facebook has rendered/loaded. Manual scrolling is still needed, and a partially loaded list produces a partial audit.
- Activity surfaces often have ambiguous, filtered, ranked, recent, or undocumented semantics. `/contributions/` is not treated as lifetime participation.
- Reaction history may be absent or incomplete. A generic reaction count received by displayed content does not prove the member reacted.
- The extension cannot prove lifetime inactivity. `INACTIVE_CANDIDATE` means no meaningful group participation was detected inside the configured recency window during a technically sufficient inspection.
- Facebook timestamps may be missing, locale-dependent, approximate, or detached from rendered attribution. Undated accepted activity outside an explicit recent scope remains UNKNOWN, and approximate boundary dates are not forced into a class.
- Unexhausted pagination, timeouts, uncertain identity/group matching, unsafe/ambiguous controls, or failed required surfaces preserve `UNKNOWN` or `ERROR`.
- Chrome can throttle a background Facebook tab. Use **Keep visible** only when field testing demonstrates that background rendering is unreliable.
- Text parsing is primarily based on the English Facebook UI examples currently observed.
- Real removal depends on Facebook's changing rendered DOM and English accessibility labels. Ambiguous controls or confirmation dialogs abort; a sent click with ambiguous verification becomes `REAL_REMOVE_UNVERIFIED` and requires manual resolution.

## Safety invariant

`INACTIVE_CANDIDATE` is never an execution instruction. Real removal remains unreachable unless the current canonical record is ELIGIBLE + INACTIVE_CANDIDATE, the moderator supplies separate human removal intent by deliberately clicking **REMOVE** (a persisted `WOULD_REMOVE` decision alone never starts execution), the durable default-off real-removal preference is enabled, fresh local/Facebook identity and state checks pass, the designated action tab is active, visible, and in the focused browser window (keyboard focus may legitimately remain in the extension UI; `document.hasFocus()` is never an authorization condition) or is safely reacquired, the member page reaches the bounded readiness handshake, and the shared discovery layer finds one verified member menu and one safe removal control that establishes current membership. The session's persisted intent is authoritative: `EXPLICIT_REVIEW_REMOVE_BUTTON` automatically continues after a successful preflight into fresh action-time revalidation and one guarded removal; `PREFLIGHT_ONLY` does not. Pre-destructive locks are recoverable and recent ready preflights survive ordinary extension lifecycle events, but a session that may have sent a destructive click cannot be automatically cleared. Only exact plain-removal semantics are accepted; every ambiguity fails closed. There is no batch or classifier-driven removal, ban functionality, mutation replay, direct Facebook API client, cookie/token/credential access, CAPTCHA bypass, or destructive retry loop.
