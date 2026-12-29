---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Engineering rules

These rules adapt [Morty's engineering guidance](https://github.com/portalcrew/morty/blob/887914f7cb1028a64d1dbf2d8d9723e3073dfd8a/AGENTS.md) to ModelPort Chat, a React client and a Cloudflare Worker with D1.

## Boundaries

- Give each persisted record and process one owner. Store historical facts and derive current views. ModelPort owns pricing, quota, and settlement. Display its usage without maintaining a second balance.
- Compose transports, credentials and stores at startup. HTTP and streaming handlers translate protocols and call services. Services own validation and transactions. Only storage issues SQL. The UI may import shared contracts and locale resources, never the Worker or server credentials. Shared contracts cannot depend on implementations.
- Treat incoming messages, tool arguments, files, cached state and configuration as untrusted. Validate and normalize before authorization. Authorize the resolved resource and principal at execution, including after queueing. Keep credentials, prompt contents and upstream error messages out of diagnostics.
- Preserve existing protocols, limits, account isolation, local entry points and stored data. Keep historical migrations immutable. Verify old and new readers in both directions for a changed storage or wire contract.
- Propagate cancellation, bound retries and release timers, connections, reservations and slots on every exit. Never replay an ambiguous generation. Use stable error codes and retain internal causes without returning secrets.
- Prefer readonly values and discriminated outcomes in typed code. Narrow unknown input. Avoid type assertions, non-null assertions and Partial. Explain only non-obvious constraints in comments.

## Acceptance

- For a behavior change, first write one failing Given, When, Then scenario at the nearest user-visible boundary. Keep scenarios only for consequential and distinct behavior. Refactors without behavior changes can rely on existing scenarios.
- Keep only BDD in the automated suite. Use the shared scenario runner, actual protocol or client connections and a disposable database. Use a stateful peer at the external provider port. Check client-visible effects and wire contracts. Avoid unit tests, spies, global patches and tests of repository tooling.
- Every scenario uses the same explicit virtual start time. Advance the clock for deadlines and use events for synchronization. Never wait for elapsed wall time or poll with sleeps. No external inference, production credentials or persistent user data in CI.
- Use the pinned Node version and locked npm dependencies. Run `npm run ci:check` before delivery. Keep localized product copy in locale resources. Keep Markdown changes in separate commits and documentation-only pull requests.

- Keep credentials and test records out of version control. Use local Workers and disposable test data by default. Never commit, deploy or push without explicit authorization. Use PRs and require all checks before merging into main.
- Write concise Chinese comments for non-obvious constraints. Keep local intermediate results in ignored paths and stop only processes started for testing.
