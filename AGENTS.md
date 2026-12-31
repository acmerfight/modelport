---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Engineering rules

These repository rules adapt [Morty's engineering guidance](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/AGENTS.md) to ModelPort. Apply the [Web rules](apps/web/AGENTS.md) in that workspace. Read [contributing](docs/CONTRIBUTING.md) before proposing a change and follow [review](docs/CODE_REVIEW.md) and [acceptance](docs/TESTING.md) during delivery.

Every UI or UX change must follow the [ModelPort design standard](apps/web/DESIGN.md). Read it before implementation and verify the affected flows against its acceptance checklist.

## State

- Start with the facts needed to reproduce the outcome. Derive labels, totals, eligibility and other projections from those facts. Persist a snapshot only when its historical value matters, as with the price applied to an earlier charge.
- Separate data that changes for different reasons, expires independently, has different owners or requires different access. A single screen can display many records. It does not own those records.
- Give each rule and writable record one owner. The gateway owns quota, scheduling and settlement. The Worker owns Web accounts and conversations. React renders state owned by view-models. An upstream usage report and a local estimate must remain distinguishable.
- Use discriminated variants for mutually exclusive states. Name the permitted transitions and the facts each needs. Avoid collections of optional fields or flags that admit contradictory outcomes. A draft can outlive a stream.
- Normalize persistent data and enforce invariants with keys, constraints and transactions at the owning database. Every derived index or cache needs an invalidation and rebuild path. Never use a stale cache to extend access.

Before adding a stored value, identify the facts from which it could be computed. A materialized total needs an owner, a measured workload, an atomic update rule and a way to reconcile and rebuild it. Record the comparison and the verification command in [testing](docs/TESTING.md). A historical snapshot records a fact at the time of an event. It must not track subsequent changes to a live preference.

## Computation

- Keep pricing, quota decisions, scheduling feedback, validation and outcome classification deterministic. Pass time, identity, configuration and observations in as values. Separate calculation from I/O, mutation and reporting.
- Compose dependencies once at the application boundary. An HTTP, WebSocket or CLI adapter decodes the request and translates the outcome. A service coordinates an operation. Providers implement external I/O. Only storage opens the database and issues SQL. Shared contracts and domain rules stay independent of implementations.
- Prefer small functions with clear inputs. Extract a shared rule when callers must agree. Keep unrelated behavior independent even if it happens to look similar.

## Interfaces

- Expose a business action such as reserving points or revoking a key. Specify its preconditions, authority, observable success, failure after a possible write, concurrency and safe retry behavior. Protect invariants atomically where the state lives, even when the UI disables an action.
- Give ports the minimum capability needed. Use readonly fields on protocol messages and domain values. Declare callback and port operations as readonly function properties so strict parameter variance applies. Narrow unknown input with a schema or guard. Avoid any, Partial, type assertions and non-null assertions. Const assertions are allowed.
- Use ordinary TypeScript ESM modules and explicit source extensions. Reserve TSX for React and CTS for the VS Code host. Avoid parallel entry points, compatibility wrappers and unused exports.
- For a change to a wire format, storage layout or supported client behavior, identify the affected peers and the rollout order. Verify both directions when versions can overlap. An explicit decision to break compatibility applies only to the named contract. Protect account isolation, stored data and in-flight settlements. Keep published migrations immutable. Append a new migration and test both upgrade and empty initialization.

Use readonly collections inside protocol and domain types, including nested arrays and maps. Build an outgoing request in a local draft, then expose its readonly type at the boundary. The source policy checks property and method signatures, collection types, raw error construction, comparisons with message text and explicit fetch signals. Review whether the signal is actually bounded and propagated. Syntax alone cannot prove that a cancelled operation released its resources.

## Trust and failure handling

- Treat client, model, tool, configuration, file and persisted inputs as untrusted. Decode, validate, normalize and resolve sensitive destinations. Check the requested and resolved targets, capability and current principal at execution, including after waiting in a queue. A previous decision or UI confirmation cannot grant access.
- Keep authentication, administration and inference privileges separate. Record a request identifier and safe outcome for diagnosis. Never log keys, cookies, authorization links, private prompts, attachments or raw upstream errors. Return only sanitized messages.
- Branch on stable error codes or typed failures. Retain internal causes when translating errors. Distinguish cancellation, timeout, known refusal and uncertain completion. Never replay an ambiguous generation or debit. Reconcile it through the owning service.
- Propagate cancellation through external work. Bound connection setup, finite requests, stream liveness and retries. Repeat only operations safe to retry. The owner releases listeners, timers, child processes, locks, connections, slots and reservations on every exit. Discard late results from cancelled work.

## Verification and delivery

- Use pinned Node and locked npm dependencies. Before delivery run `npm run ci:check` and the relevant acceptance checks. Every behavior change starts with a failing Given, When, Then example at a supported user boundary. Keep the automated suite behavioral. Do not test repository tooling, private state or collaborator call counts. Mechanical refactors may rely on existing scenarios.
- Keep fixtures disposable. Use the shared scenario runner, one virtual start time, event-driven synchronization and real product boundaries. Replace only an external provider through a stateful port. No wall-clock sleeps, spies, global patches, request interception, production credentials or external inference in CI.
- Keep product copy in locale resources. Prefer self-explanatory code. Comments should explain a non-obvious constraint or decision. Preserve attribution, license notices and necessary directives.
- Put the change policy from this file in the YAML frontmatter of every Markdown document except SKILL.md. Submit Markdown additions, deletions and renames separately from code, in documentation-only commits and PRs for review and approval. Discuss proposed changes to a documented constraint separately before relying on the new policy.
- A request to commit and deploy authorizes the entire delivery of that task, including commits, pushes, all related code and documentation PRs, merges, deployment of affected services and release verification. Carry that authorization through every step without asking the user again. Follow any narrower scope the user specifies.
- Protect main. Use a PR for every change. Check the release scope and use GitHub native auto-merge for ready code PRs while required checks are pending. Pin the reviewed head with `gh pr merge <number> --auto --squash --match-head-commit <sha>`. Never bypass checks or automate approvals.
- A merge to main can deploy both services. Verify the main workflow and affected public health checks before advancing main again. Dispatch a specific production target only for an authorized bootstrap or recovery.
