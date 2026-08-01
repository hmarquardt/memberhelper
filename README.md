# Facebook Group Member Audit — Dry Run

> **THIS VERSION IS DRY RUN ONLY. IT DOES NOT REMOVE FACEBOOK MEMBERS.**
>
> The extension contains no member-removal, ban, suspend, mute, block, messaging, or other Facebook mutation implementation. **WOULD REMOVE** records a local simulation decision only.

## Project overview

This is a local, unpacked Chrome Manifest V3 extension for human-assisted reconnaissance on Facebook Group member-management pages. The member list supplies discovery, role, and join-age eligibility; one reusable secondary tab traverses observed group-scoped member surfaces and reports what Facebook actually exposes.

Its operational purpose is to discover group members, enforce a strict six-calendar-month eligibility gate, inspect group-specific participation conservatively, classify eligible members as `ACTIVE`, `INACTIVE_CANDIDATE`, `UNKNOWN`, or `ERROR`, and support a human moderation review. It does not currently remove or ban members.

It does not ask for, retain, or export Facebook credentials, cookies, access tokens, session tokens, authorization headers, full response bodies, request variables, or private messages. It has no backend, remote code, analytics, NPM packages, build step, or cloud storage.

## Safety and scope

The safety model is an implementation constraint, not a UI toggle:

- No credential extraction, cookie harvesting, access/session-token collection, or authorization-header logging.
- No independent Facebook API client and no replayed GraphQL or Fetch/XHR requests.
- No CAPTCHA, checkpoint, access-control, warning, or rate-limit bypass.
- No destructive Facebook UI automation and no member removal, ban, mute, suspension, messaging, promotion, or role-change implementation.
- The only automated Facebook control activation is a uniquely validated, read-only Posts or Comments control inside the inspected member's activity summary. It must pass identity, group, semantic-context, uniqueness, and denylist checks.
- One reusable secondary inspection tab; activity-inspection concurrency is always exactly 1.
- Ambiguous, partial, paginated, mismatched, or failed surfaces remain conservative. Missing evidence is never silently converted to zero.
- `/contributions/` is treated as an observed surface with unknown completeness, not as proof of all participation.

## Installation

1. Download or open this project directory and leave all files together.
2. In Chrome, open `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked**.
5. Select this directory (the directory containing `manifest.json`).
6. Verify that **Facebook Group Member Audit — Dry Run** appears without errors.
7. Optional: pin its toolbar icon. Clicking the icon toggles the panel on supported Facebook Group pages.

After editing extension files, return to `chrome://extensions`, click the extension's **Reload** button, and reload the Facebook tab.

## Workflow and usage

1. Log into Facebook normally in Chrome. Never enter Facebook credentials into this extension.
2. Navigate to the target Facebook Group.
3. Open its **Members**, **People**, or admin membership-management interface.
4. Confirm the floating **GROUP MEMBER AUDIT — DRY RUN ONLY** panel appears near the lower-right edge.
5. Click **Discover Members**. This inspects member-like profile links already loaded in the DOM.
6. Scroll the Facebook member list normally, at a human pace, so Facebook loads more records. The extension observes lazy-loaded DOM content. Click **Discover Members** again to verify the count.
7. Click **Start / Resume Scan** to build the eligible activity-recon queue. The member list is not treated as an activity source.
8. Check the eligibility totals. Members without an exact date or safely decisive relative age are `JOIN_DATE_UNKNOWN`; members at or inside six calendar months are `GRACE_PERIOD`.
9. Leave the Members page open as the control console and run **Inspect Next Eligible** or **Start Recon Queue**. The extension opens or reuses one dedicated inspection tab; it does not require the selected row to remain rendered.
10. Stage 1 loads `/groups/<group>/user/<member>/` and stops immediately on accepted positive group activity.
11. Only when Stage 1 finds no positive evidence, Stage 2 inspects safe Posts, Comments, Contributions, and other observed same-member activity surfaces and records their limits.
12. Open **Review Candidates**. Review `INACTIVE_CANDIDATE` records and store a local **KEEP**, **WOULD REMOVE**, or **UNDECIDED** decision.
13. Click **Export JSON** to download a local results file for downstream review or analysis.

**WOULD REMOVE** is simulation only. It writes a manual decision to extension-owned IndexedDB and never opens, clicks, or submits a Facebook removal workflow.

The settings page is available from the extension details page or from **Diagnostics → Settings**. Defaults are six calendar months, a 3000 ms major-navigation delay, a recon batch size of 1, and **Background when possible** inspection-tab behavior. Batch size can be 1, 5, 10, 25, 50, 100, or **All eligible**. Choose **Keep visible** only if Chrome throttles background Facebook rendering during field tests.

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

## Activity semantics

Classification is group-specific only to the extent that the member-management record currently rendered by Facebook is group-specific.

- `EXEMPT`: an administrator/moderator role is visibly detected; join-date and activity gates stop.
- `JOIN_DATE_UNKNOWN`: Facebook did not expose recognizable join evidence, or the text is unresolved/malformed; activity is not inspected.
- `GRACE_PERIOD`: an exact join date is equal to/later than the calendar cutoff, or a relative age does not strictly exceed the month threshold; activity is not inspected.
- `ACTIVE`: after passing the age gate, an explicitly member-scoped activity summary on the group-scoped inspection surface renders a posts, comments, or reactions count greater than zero. Generic engagement counts on content cards are not enough.
- `INACTIVE_CANDIDATE`: no accepted positive signal exists, the inactivity score is at least 70, and all minimum coverage requirements are met. The result means the captured evidence is consistent with inactivity; it is not a claim that the member never participated.
- `UNKNOWN`: the member passed the age gate, but the inactivity score is below 70 or minimum coverage is incomplete. Missing evidence is never treated as zero.
- `ERROR`: the record is malformed or inspection fails.

Every result stores a method and human-readable evidence. A visible zero in only one or two categories is insufficient for inactivity and remains `UNKNOWN`. A member can enter review only when both the current eligibility record and classification explicitly say `eligibleForActivityReview: true`.

The classifier is intentionally asymmetric. One trustworthy, same-member, same-group signal can establish `ACTIVE`; absence needs broad, explainable coverage and still does not prove lifetime inactivity. Accepted positive evidence currently includes:

- A positive Posts or Comments value in the canonical member summary/recent-activity context.
- A positive Reactions value only when Facebook clearly presents it as activity performed by the inspected member.
- An attribution such as `<member> posted to <current group>`.
- A control such as `Actions for this post by <member>` on the member's group-post surface.
- Wording that proves the member authored a comment, such as `<member> received a reaction on their comment`.
- A direct, member-attributed comment link/control on a same-group activity surface.

Generic engagement received by displayed content, such as `Like: 3 people`, is not member-authored reaction evidence. Likewise, `Participation Last 30 days: 0 Posts / 0 Comments` means only that Facebook explicitly showed zeros for that 30-day window. It says nothing by itself about earlier posts, earlier comments, or reactions.

## Inactivity scoring

The secondary worker now uses two asymmetric stages:

1. The fast positive pass inspects the canonical group-scoped member profile first. Any accepted positive summary count, matched authored group post, or matched authored comment proves `ACTIVE` and stops traversal immediately.
2. Only when no positive evidence is found does the worker inspect additional safe same-member surfaces already linked by Facebook. It records scope, explicit windows, load outcomes, pagination, ambiguity, and rejected evidence before calculating an explainable inactivity score.

The score is a coverage/confidence aid, **not a removal probability**. Components are: +30 for an explicit `Participation Last 30 days` summary with 0 Posts and 0 Comments; +20 for a rendered Group Posts surface with no accepted authored post; +15 for a rendered member-specific Comments surface with no accepted authored comment; +10 for a rendered Contributions surface with no accepted activity; +10 when multiple independent additional surfaces agree; and +5 when inspection completes without a load failure, pagination, or timeout. Penalties are -25 when any attempted surface failed or timed out, -20 each for uncertain member or group identity, -15 for partial/ambiguous semantics, -15 for unexhausted pagination, and -10 for timeout. Scores are clamped to 0–100.

`INACTIVE_CANDIDATE` requires both a score of at least 70 and all of these minimum conditions: the canonical profile loaded; an explicit Participation time window was captured; that window explicitly showed 0 Posts and 0 Comments; no accepted positive signal exists; and at least one separate member-specific activity surface loaded. Positive evidence always overrides the score. The stored/UI wording says what was observed—for example, no posts/comments in Facebook's last-30-days summary plus no authored evidence on the inspected surfaces—and never rewrites that as “never participated.”

## Secondary inspection tab and route reconnaissance

**Inspect Next Eligible** selects the oldest-discovered eligible record still awaiting recon, canonicalizes it to `/groups/<group>/user/<member>/`, and opens or navigates one dedicated Chrome tab. A session in IndexedDB records the control-tab ID, inspection-tab ID, current member, current route, visited/pending routes, observed surfaces, batch progress, and stop reason. Reloading the control page preserves that position; **Resume** continues it.

The secondary tab displays a compact **MEMBER ACTIVITY RECON** panel with the bound member/group identity, route classification, current status, surface count, GraphQL-operation count, page-bridge readiness, and SPA/DOM-observer readiness. **Continue Recon**, **Pause**, **Copy Member Diagnostics**, and **Return to Control Tab** control only the local inspection workflow; none performs a Facebook member/group action.

On every surface, the worker waits for DOM quiet, records headings, activity-related controls/tabs/links, ARIA labels, visible structured activity lines, empty wording, pagination, filters, time-range wording, same-member candidate routes, and correlated sanitized network metadata. It follows only directly observed Facebook group-scoped routes for the same group/member identity, with a maximum of ten queued routes. Controls without a safe observed URL are recorded for refinement rather than guessed or clicked.

`/contributions/` is merely an observed candidate route. Its diagnostic semantics remain incomplete/unknown; the extension does not infer lifetime participation or completeness from its name. An explicit positive member-summary count, matched “member posted to current group” attribution, matched post-action attribution, or wording proving ownership of a comment is stored as `ACTIVE_EVIDENCE_FOUND` and stops traversal before Contributions. Zero summary counts and generic engagement received by content remain non-conclusive. When traversal ends without positive evidence, the structured assessment—not an empty route alone—chooses `INACTIVE_CANDIDATE`, `UNKNOWN`, or `ERROR`.

## Reassess Existing Unknowns

**Reassess Existing Unknowns** recalculates v1.4 stored `UNKNOWN_ACTIVITY` / `NO_ACTIVITY_EVIDENCE_YET` records without discarding their surfaces or evidence. Sufficient stored coverage is scored locally. If a record lacks minimum coverage, contains a failed/timed-out surface, or has unexhausted pagination, it is returned to `AWAITING_ACTIVITY_RECON` so the next normal queue can revisit Facebook. Existing `ACTIVE` records are never selected.

In v1.5.1, reassessment also calculates whether missing Posts or Comments coverage could materially lift the current UNKNOWN to the unchanged 70-point threshold. The common stored 60-point case with Posts and Contributions but no Comments is queued for a live Facebook revisit because a validated Comments surface could add 15 points. Existing stored surfaces are preserved, the member returns to `AWAITING_ACTIVITY_RECON`, and the normal one-tab queue attempts the missing live coverage sequentially. A record that already contains valid Comments coverage is scored immediately and is not revisited merely to repeat that surface.

## Review dashboard

**Review Candidates** opens a dashboard whose default filter is **Inactive Candidates**, with additional filters for **Unknown**, **Active**, **Errors**, **Kept**, and **Would Remove**. Each record shows join evidence, membership age, score, confidence, known time window, inspected routes, timestamp, evidence, reason codes, and any manual decision conflict. `KEEP`, `WOULD_REMOVE`, and `UNDECIDED` are stored separately from the automatic classification. `WOULD REMOVE` is available only for a current `INACTIVE_CANDIDATE` and remains a local simulation. If a later inspection proves an already marked member ACTIVE, the dashboard displays an `ACTIVE_AFTER_WOULD_REMOVE` warning and requires human review.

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

After a permitted activity-control click, the worker requires a route change, matching active filter, or changed activity-content signature. It then revalidates the same member/group and records headings, relevant text, explicit windows, pagination, empty state, positive/rejected evidence, and semantic ambiguity. A result that fails those checks receives no Posts/Comments negative credit. Positive authored activity still stops immediately as ACTIVE.

Logical activity surfaces use an activity type plus compact rendered-content signature. Equivalent Posts buttons, tabs, and routes with the same effective content collapse to one logical surface; the same applies to Comments. This prevents duplicate diagnostics and scoring. The review dashboard shows compact 30d, Posts, Comments, and Contributions coverage badges, with missing coverage labeled “not inspected.”

Newly calculated inactivity assessments use coverage schema version 2, which adds control-attempt details, trusted member/group flags, explicit Comments/Posts coverage fields, pagination/empty-state information, semantic status, and logical surface identities. The scoring weights and 70-point threshold are unchanged from v1.5.0.

## What is proven locally vs. heuristic

Automated checks performed in the development workspace:

- Every JavaScript file passes a syntax check and `manifest.json` parses as MV3 with all referenced files present.
- Development checks exercised representative relative/exact join strings, the strict seven-versus-six-month gate, unrelated text rejection, evidence deduplication, and canonicalization of a `/contributions/` subroute back to its member identity. Mock fixtures cover the additional boundary cases listed below.
- A source audit finds no cookie, credential, request-header, Facebook removal, or mutation implementation.
- The only Facebook DOM `click()` call is the guarded activation of a unique read-only Posts/Comments activity control. Export JSON separately clicks a locally created download anchor.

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

This version does not claim complete lifetime-inactivity detection. It records exactly which member-specific surfaces and time windows were observed, then applies a conservative review threshold without asserting that the member has never participated.

Click **COPY DIAGNOSTIC REPORT** and send the sanitized text to a coding agent when Facebook's current structure needs a rule update.

### Three-member positive-evidence field test

After the inspection-panel test succeeds, set **Recon batch size** to 5 or 10 and leave **Inspection tab behavior** at **Background when possible**. Test an obvious poster, a commenter who may not have posted, and an apparently inactive member. The poster should stop as `ACTIVE_EVIDENCE_FOUND` on the canonical profile without visiting Contributions. The commenter should stop when an accepted member-summary or authored-comment candidate appears. The apparently inactive member should traverse additional observed surfaces and become `INACTIVE_CANDIDATE` only if its score reaches 70 and every minimum-coverage condition passes; otherwise it remains `UNKNOWN_ACTIVITY` or ends in `INSPECTION_ERROR`.

For each member, the stored `activityRecon` record and copied diagnostics report `routesVisited`, `timeToClassificationMs`, `positiveEvidence`, `contributionsVisited`, and `finalReconState`. Verify those five fields against what you observed manually.

### Inactivity-assessment field test

1. Reload v1.5.1 at `chrome://extensions`, then reload the Facebook Members control page. Existing v1.4/v1.5 audit data is intentionally preserved.
2. Click **Reassess Existing Unknowns**. Note how many records were scored from stored surfaces and how many were returned to the awaiting queue for missing/ambiguous coverage. Existing ACTIVE records must not change.
3. Open **Review Candidates**. Confirm **Inactive Candidates** is the default filter and inspect the score components, explicit window, loaded surfaces, timestamp, evidence, and reason codes. Confirm the wording does not claim lifetime inactivity.
4. Use the **Unknown**, **Active**, and **Errors** filters to compare records. Mark one candidate **KEEP**, another **WOULD REMOVE — DRY RUN**, and verify they appear under the corresponding decision filters after reopening/refreshing the view.
5. Start a small normal Recon Queue. Confirm ACTIVE members still stop immediately; a member with no positive signal traverses its observed additional safe surfaces before becoming candidate/unknown/error.
6. Verify a 0 Posts / 0 Comments summary without a clearly captured `Participation Last 30 days` context remains UNKNOWN. Also verify a failed additional surface, uncertain identity/group, or unexhausted pagination prevents candidate classification when the score/minimum gate is not met.
7. Export JSON and verify automatic classifications, structured `inactivityAssessment`, and `manualDecisions` remain separate.

The browser-runnable regression page `tests/two-stage-assessment-tests.html` covers the original ten two-stage cases. `tests/activity-control-tests.html` covers the twelve v1.5.1 control cases: positive and negative Comments results, generic/ambiguous control rejection, group mismatch, pagination, Posts equivalence, stored-UNKNOWN revisit decisions, the realistic 60-to-75 transition, positive override, and destructive-action exclusion.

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
- `manualDecisions` — separate `KEEP`, `WOULD_REMOVE`, or `UNDECIDED` decisions and later conflict warnings.
- `diagnostics` — sanitized initialization, parsing, activity recon, reassessment, and error records.
- `settings` — grace period, pacing, failure limit, batch size, inspection-tab behavior, test mode, and reset timestamp.

No audit record leaves Chrome unless the administrator explicitly chooses **Export JSON** or copies a sanitized diagnostic report. The project has no backend, telemetry, cloud storage, or remote JavaScript.

### JSON export

The downloaded JSON contains extension/version and DRY RUN metadata, group identifier/name, export timestamp, settings, aggregate totals, member records, automatic classifications and evidence, manual decisions, and relevant scan runs. It intentionally excludes cookies, credentials, tokens, authentication headers, and raw Facebook response payloads. Exports are intended for private offline review or downstream analysis and can contain member names/profile URLs; do not commit or share them casually.

## Clear local audit data

Use **Diagnostics → CLEAR ALL AUDIT DATA** or open the extension Settings page and use the red **CLEAR ALL AUDIT DATA** control. A confirmation asks: “Clear all locally stored member audit data? This cannot be undone. Facebook data will not be changed.”

The reset pauses active extension scans/recon, closes the extension-created inspection tab, and atomically clears `members`, `scanRuns`, `classifications`, `manualDecisions`, and `diagnostics`. Those stores contain eligibility results, evidence, inspection results, sessions, queues, and cached audit metadata. The `settings` store is preserved, with `lastAuditResetAt` added for diagnostics. Facebook cookies, storage, login state, members, and group data are never touched.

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

Eligible members remain unclassified/awaiting until one-member recon finds a useful read-only activity view. After recon, `UNKNOWN` means the view was absent, partial, or ambiguously scoped. Never reinterpret it as inactivity; use the captured diagnostic report for the next selector refinement.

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
- `classifier.js` — eligibility evaluation, positive-evidence override, inactivity scoring, minimum coverage, UNKNOWN reassessment decisions, and manual-decision conflicts.
- `diagnostics.js` — sanitized semantic/resource reconnaissance, page-bridge event filtering, snapshots, and scanner errors.
- `page-bridge.js` — isolated read-only main-world Fetch/XHR response metadata observer.
- `activity-recon.js` — resumable queue/session controller, single-tab worker, safe Posts/Comments activation, route traversal, Stage 1/Stage 2 evidence persistence, and stored-UNKNOWN reassessment.
- `scanner.js` — same-row member discovery, eligibility queue preparation, persistence/resume, counters, pacing/pauses, canonical subroute cleanup, and mock data.
- `ui.js`, `ui.css` — control and inspection panels, coverage badges, review dashboard, JSON export, diagnostics, and local decision simulation.
- `content.js` — route-aware initialization, SPA observation, bridge readiness, and service-worker message handling.
- `options.html`, `options.js`, `options.css` — local settings and mock cleanup.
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
const files = [manifest.background.service_worker, manifest.options_page,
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

They can also run under Node by defining a Facebook-like `location`, loading `facebook-rules.js` and `classifier.js`, then requiring the applicable fixture and calling its exported `run()` method. The fixtures are synthetic and anonymized.

For a basic safety audit, search executable source for credential APIs, destructive mutation names, and DOM clicks. At v1.5.1, the expected `.click()` results are the guarded read-only activity control in `activity-recon.js` and the local JSON download anchor in `ui.js`.

## Version history

This repository had no Git commits before the v1.5.1 initial commit. The earlier entries below are therefore a concise reconstruction from the versioned implementation notes and current source, not separate historical commits:

- **v1.1** — introduced the strict six-calendar-month eligibility gate, protected roles, conservative relative join parsing, and `JOIN_DATE_UNKNOWN` protection.
- **v1.3** — introduced the durable secondary inspection tab/session and group-scoped member surface reconnaissance.
- **v1.4** — improved explicit positive activity detection and reuse of a background inspection tab.
- **v1.4.1** — added atomic local audit-data reset while preserving settings.
- **v1.4.2** — expanded recon batch sizes through 100 and the durable `"all"` sentinel without increasing concurrency.
- **v1.5.0** — added two-stage inactivity coverage/scoring, stored-UNKNOWN reassessment, filtered review, and manual-decision conflicts.
- **v1.5.1** — added guarded Posts/Comments control inspection, logical surface deduplication, selective live revisits for missing coverage, and review coverage badges.

## Known limitations

- Facebook's DOM, accessibility labels, routes, and internal response fields change frequently; selectors and text rules will require maintenance.
- Group-name detection is conservative and can return `Unknown`; it deliberately rejects arbitrary headings/navigation labels.
- Member discovery covers records Facebook has rendered/loaded. Manual scrolling is still needed, and a partially loaded list produces a partial audit.
- Activity surfaces often have ambiguous, filtered, ranked, recent, or undocumented semantics. `/contributions/` is not treated as lifetime participation.
- Reaction history may be absent or incomplete. A generic reaction count received by displayed content does not prove the member reacted.
- The extension cannot currently prove lifetime inactivity. `INACTIVE_CANDIDATE` means the observed evidence met a review threshold, not that the member never participated.
- Unexhausted pagination, timeouts, uncertain identity/group matching, or failed surfaces reduce confidence and generally preserve `UNKNOWN`.
- Chrome can throttle a background Facebook tab. Use **Keep visible** only when field testing demonstrates that background rendering is unreliable.
- Text parsing is primarily based on the English Facebook UI examples currently observed.
- No destructive moderation action exists; final decisions and any Facebook action remain manual.

## Safety invariant

`simulateRemovalDecision(member, classification)` writes only to the `manualDecisions` IndexedDB store after confirming a current eligible `INACTIVE_CANDIDATE`. There is deliberately no corresponding Facebook removal function, no destructive selector clicking, no GraphQL mutation, no Facebook API client, and no code that submits Facebook moderation dialogs or forms.
