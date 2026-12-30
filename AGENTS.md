---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Engineering rules

These rules adapt [Morty's engineering guidance](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/AGENTS.md) to a local Node gateway with SQLite.

## Boundaries

- Give each persisted record and process one owner. Store historical facts and derive current views. Keep pricing, quota decisions, scheduling feedback and outcome classification pure.
- Compose transports, credentials and stores at startup. HTTP and WebSocket handlers translate protocols and call services. Services own validation and transactions. Only storage opens SQLite and issues SQL. Shared contracts cannot depend on implementations.
- Treat incoming messages, tool arguments, files, cached state and configuration as untrusted. Validate and normalize before authorization. Authorize the resolved resource and principal at execution, including after queueing. Keep credentials, prompt contents and upstream error messages out of diagnostics.
- Preserve existing protocols, limits, account isolation, local entry points and stored data. Keep historical migrations immutable. Verify old and new readers in both directions for a changed storage or wire contract.
- Propagate cancellation, bound retries and release timers, connections, reservations and slots on every exit. Never replay an ambiguous generation. Use stable error codes and retain internal causes without returning secrets.
- Prefer readonly values and discriminated outcomes in typed code. Narrow unknown input. Avoid type assertions, non-null assertions and Partial. Explain only non-obvious constraints in comments.

## Pull requests and production

- Keep `main` protected. Open a pull request for every change. When authorized to merge a ready code PR, use GitHub native auto-merge with `gh pr merge <number> --auto --squash --match-head-commit <verified-head-sha>` while the required `gateway` check is pending. Never bypass checks or automatically approve reviews. Keep documentation-only PRs separate for review and approval.
- Merging production inputs into `main` automatically releases the affected services. Confirm release scope before requesting a merge. If deployment is outside the user's authorization, keep the PR unmerged. Verify the main workflow and the affected service health after merge. Dispatch a specific production target only for an authorized bootstrap or recovery.

## Acceptance

- For a behavior change, first write one failing Given, When, Then scenario at the nearest user-visible boundary. Keep scenarios only for consequential and distinct behavior. Refactors without behavior changes can rely on existing scenarios.
- Keep only BDD in the automated suite. Use the shared scenario runner, actual protocol or client connections and a disposable ledger. Use a stateful peer at the external provider port. Check client-visible effects and wire contracts. Avoid unit tests, spies, global patches and tests of repository tooling.
- Every scenario uses the same explicit virtual start time. Advance the clock for deadlines and use events for synchronization. Never wait for elapsed wall time or poll with sleeps. No external inference, production credentials or persistent user data in CI.
- Use the pinned Node version and locked npm dependencies. Run `npm run ci:check` before delivery. Keep localized product copy in locale resources. Keep Markdown changes in separate commits and documentation-only pull requests.
