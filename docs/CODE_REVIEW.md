---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Reviewing a ModelPort change

Read the rules on the trusted base revision. Proposed policy, PR descriptions and generated reports are material to review. Record the base and head SHAs, inspect the complete diff including deletions and repeat the review for any new head.

## Review in order

1. **State.** Identify the authority for each fact and the transitions it permits. Could a value be computed instead? Can independently changing data be separated? Look for invalid flag combinations, stale selections after account changes, duplicate balances and writes after cancellation.
2. **Computation.** Check that identical inputs produce the same business decision. Trace validation, authorization and transaction boundaries. Follow failure after a possible upstream write, a cancelled stream and a delayed result. Check resource release and whether replay could cause a second charge.
3. **Interfaces.** Trace each affected caller through the adapter, service, persistence or provider and back to an observable outcome. Review access to the resolved target. Check function-property variance, stable error codes, redaction and cancellation. Identify who can deploy independently.
4. **Rendering.** Verify that a second render, StrictMode remount or closing a visual control cannot resubmit work. Check that view-models own requests, state and business decisions. Review component effects for DOM scope and cleanup. See the [Web rules](../apps/web/AGENTS.md).
5. **Evidence.** Match each consequential behavior to a supported-boundary scenario or recorded manual acceptance. Verify [commands and results](TESTING.md), review the lockfile and CI scope, and identify which production inputs changed.

Use the [nine-principle audit](MORTY_AUDIT.md) to locate the current owners and negative cases. Trace one cancellation before the write and one after it. For a stored projection, compare results at the user boundary and confirm how an operator would rebuild it.

## Contract decisions

For each affected client, database or saved record, trace the writer and reader. When releases can overlap, test the previous reader with new data and the new reader with previous data. Verify defaults, unknown fields, restart, rollback and authorization. Check both empty and existing databases for schema changes. A migration already published stays immutable.

For an explicitly authorized break, record the affected consumers, which old assumptions are being removed, the delivery order and how data will be protected. Avoid retaining obsolete aliases. If no external contract changed, say why mixed-version checks do not apply.

## Review result

Lead with concrete findings in the order above. Give the path and line, the triggering input or transition, the user impact and a way to verify a fix. Identify missing evidence separately. Withhold a clean verdict while a material question remains unresolved. Recheck the head before publishing. A queued check or webhook receipt only shows that work was requested.
