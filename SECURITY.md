---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Security reporting

Keep suspected vulnerabilities and private data out of public issues, discussions, pull requests and logs. Contact a maintainer through a verified private channel. If no channel is listed, request a private contact method without describing the vulnerability. Use GitHub private vulnerability reporting when the repository offers it.

Include the affected revision, deployment mode, impact and minimal reproduction using disposable accounts. Describe the location of sensitive material without including the actual values. Remove prompts, attachments, cookies, access tokens, keys, connection strings, database files and raw traces.

If credentials may have been exposed, revoke or rotate them at the issuer and review affected sessions and deployments. Removing a line from Git does not revoke a credential. Preserve the evidence needed for investigation in restricted storage. Verify account isolation and recovery on an isolated instance before rollout.

Maintainers should review the resolved destination, the identity authorized at execution, the affected data and the blast radius of any migration. Investigate scanner findings before adding exceptions. Scope confirmed false positives to the individual finding with its reason.
