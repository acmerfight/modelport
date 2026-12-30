---
metadata:
  change-policy: >-
    Keep Markdown changes in a separate documentation-only pull request for review and approval.
---

# Contributing to ModelPort

Start with the [engineering rules](../AGENTS.md), [Web boundaries](../apps/web/AGENTS.md) and [glossary](GLOSSARY.md). For a product question, see [support](../SUPPORT.md). Report sensitive issues through the [security process](../SECURITY.md).

## Prepare a change

Describe the observable result in one sentence. Identify the owner of each fact, what can be derived and what callers will need to know. If a change affects accounts, settlement or an external contract, describe the consequences before implementing it.

Write issues and PRs in English. Include the problem, desired outcome, a minimal reproduction and sanitized evidence. Give the PR an imperative Conventional Commits title such as `refactor(web): separate conversation state from rendering` or `docs: explain how to review a release`. Fill out the PR template. Keep user content, local configurations and credentials out of examples.

## Local setup

Use Git, the Node version in .nvmrc and the npm version pinned in package.json. With nvm installed, run these commands in the repository root.

```sh
nvm install
npm ci --ignore-scripts
npm run setup:local
git config --local core.hooksPath .githooks
npm run dev
```

The setup creates local Web settings if needed and verifies voice assets. The dev server listens on [localhost](http://127.0.0.1:8787/). See [Web setup](../apps/web/README.md) for the gateway connection. Protect local credentials and D1 state. Keep worktrees isolated. Stop only processes started for your task.

## Before review

- Run the [checks for the affected behavior](TESTING.md) and review the complete diff. Use English comments for shared code. Follow the local Web rule for concise Chinese comments. Prefer names and types to narration.
- Use one PR for code, configuration, lockfile and relevant scenarios. Use another for Markdown, including deletions, moves, templates and edited guides. Keep the commits separate too. For each Markdown file except SKILL.md copy this file's metadata.change-policy block into the YAML header.
- The hook checks the index and runs static checks for code. CI checks the proposed merge against the base revision, including both sides of renames. The title, documentation split and immutable D1 migrations are checked even when no application build is needed.
- Review [the exact head](CODE_REVIEW.md). State which services can deploy and what evidence will confirm success. A request to commit and deploy covers all PRs needed for that task through production verification. Apply it once across the [delivery process](../AGENTS.md#verification-and-delivery). Wait for the main workflow and health checks before advancing main again. See [release and recovery](guides/DEPLOYMENT.md).
