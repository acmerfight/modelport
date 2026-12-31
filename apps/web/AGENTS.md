---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Web architecture

Apply the [repository rules](../../AGENTS.md) and these Web constraints. The rendering boundaries adapt [Morty's Web guidance](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/packages/web/AGENTS.md).

Follow the [design standard](DESIGN.md) for every visual or interaction change. Include comparable desktop and narrow-screen captures and the keyboard and touch checks performed in review evidence. Keep screenshots outside Git.

## Rendering and state must remain separate

React renders a snapshot and forwards user intent. A view-model owns the business operation from validation through completion. A component disappearing or React repeating a mount must never send a message, change an account, charge points or restart a workflow.

### View-models

- Use Zustand vanilla store factories scoped to a session, screen or resource. Keep construction pure. Start requests, timers and subscriptions to external resources only through explicit lifecycle actions. Provide matching cancellation and cleanup. Keep React and DOM hooks out of stores and services.
- Own validation, asynchronous work, transitions, derived business data and user-facing failure mapping. Compute whether a message can be sent from the current draft, model, entitlement and active operation. Recheck inside the action before sending.
- Keep independent processes separate. A search supersedes the previous search. Leaving a session stops its requests and child resources. A stale response must never publish to a new account, selection or draft. Use explicit actions and result callbacks. Never wire business transitions through store.subscribe.
- Model pending, cancelled, uncertain and completed work explicitly. Preserve recoverable drafts. Check persisted history after an interrupted generation before offering another submission. The gateway owns the ledger. Display its usage without a second local balance.
- Create or inject clients at the owning boundary. Services handle transport, streaming and browser I/O. Accept cancellation, enforce deadlines and validate responses. Do not import UI code from services.

### Ownership checks

- Expose read-only store snapshots to rendering code. A named action is the only way to change the owning store. Model loading, successful data and failure as distinct variants. A refresh may keep a previous result only when its meaning remains explicit.
- Read the catalog to derive the selected model and effort. Compute send eligibility from the same projection in the renderer and the submit action. Keep tool availability and attachment privacy in the shared tool policy. The Worker rechecks the current grant before dispatch.
- The member directory owns list and per-member queries. The administrator command owns submission and the one-time receipt. Keep the two lifetimes separate. Derive the next action from the access variant. Only a pending suspension can be retried automatically.
- Propagate cancellation when a query is superseded or its session ends. Drop late results from native operations without a cancellation API. Release workers, listeners and object URLs. Keep the Worker generation deadline shorter than the browser wait and the database claim lifetime.

### Views

- Receive the relevant store, subscribe using Zustand useStore and pass projected values and named callbacks to components. Keep route presentation here. Route loading, session transitions and navigation decisions belong to the owning view-model. Pass navigation as a callback.
- No React hooks, custom hooks, direct store reads or writes, service calls, timers, validation or asynchronous workflows in views. The composition root starts the session outside rendering. Render under StrictMode.

### Components

- Render readonly props. Type-only references to view-models and services are allowed. Runtime imports of views, stores, business schemas or services are forbidden. Keep component hooks limited to visual concerns such as focus, scrolling, disclosure, animation, measurement and uncontrolled input refs.
- Attaching a DOM node may acquire listeners, observers, image previews and object URLs needed to present that element. Release them on detach. Repeated attach, detach and attach must leave the same visible result. Keep layout effects in components/utils. Any unusual visual effect needs a short explanation of why it is necessary.
- Keep keyboard controls and focus restoration usable in dialogs and at narrow widths. Show a repeated option label as a tooltip only when clipped. In vertical lists place tooltips to the side and flip at the viewport edge.
- Keep credentials and private images out of persistent browser storage. Localize product copy in the shared locale. Use concise Chinese comments only for non-obvious constraints in this workspace.

## Worker and verification

- Browser and shared code cannot access Worker internals or secrets. Resolve the signed-in account and verify the target resource at execution. Only Worker storage issues D1 SQL. Use append-only migrations and keep account isolation across logout, reset and revocation.
- Treat streamed text as a preview. Normalize the terminal output once for both live completion and delivery recovery. Store clean text, source links, citation positions, image and receipt atomically. Render only verified HTTP(S) destinations. Keep links without reliable positions in a separate reference list. Never infer an inline citation from a search result order or an opaque provider ID.
- Exercise real Worker routes and disposable storage. Verify complete browser journeys through accessible controls without reading stores or mounting isolated components. Check successful use, refresh, stale results, cancellation and recovery at the closest observable boundary. See [acceptance](../../docs/TESTING.md).
- Keep test data and credentials out of Git. Use local Workers by default, write intermediate files to ignored locations and stop only resources started for testing. Follow the [repository delivery rules](../../AGENTS.md#verification-and-delivery). The user's deployment request covers the Web release and its verification without a second confirmation.
