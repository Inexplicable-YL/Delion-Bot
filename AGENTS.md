# Nisyro

**This file is maintained by humans. Agents may modify it only with the user's explicit authorization.** This exception applies to the editing restriction in [CONTRIBUTING.md](CONTRIBUTING.md).

## Goal and deliverables

Read [README.md](README.md) first. Identify the intended outcome, deliverables and observable acceptance criteria. Use the affected module's contract and implementation to resolve routine decisions. Ask only when missing information materially changes the result, cost or authorization.

For implementation requests, keep working within the granted scope until the result is verified or genuinely blocked. Preserve existing work and clean up only what your change made obsolete. For questions, reviews and plans, deliver the requested analysis. Apply skill guidance only to the relevant task. The requested language and format take precedence over skill defaults.

## Acceptance criteria

- Check the actual result against the request. For a fix, reproduce the failure when possible and repeat the same check after the change. Cover important regressions through observable behavior. TypeScript tests mirror `src/` under `test/`. Go tests stay in their packages under `helper/`.
- Choose relevant [project checks](docs/CHECKS.md). Use `pnpm test <path>` for targeted tests, `pnpm check:docs` for documentation and `pnpm check:deps` for module boundaries. Inspect UI changes in the running app. Use `pnpm check` for full validation and `pnpm smoke` on a built desktop app.
- Diagnose failures, fix the cause and rerun the affected checks. Try another approach if necessary. Preserve the acceptance criteria and existing checks. Lint suppressions and violation baselines may only shrink.
- Review the diff and report the result with evidence. Distinguish simulated checks from real platform tests. If blocked, complete independent work and identify the remaining gap and what would unblock it.

## Project boundaries

- Nisyro is local-first and uses its own data directory without legacy imports. Validate external input at the boundary and pass typed values inward. Check new dependencies for maintenance, license and size.
- Follow [module boundaries](docs/adr/0001-modular-monolith.md). Keep `core` independent of features and `ui` free of business logic. Expose modules through `index.ts` for main, `view/index.ts` for views and `contract.ts` for shared IPC. Views use only `core/protocol` from core and reach the shell through host interfaces. Modules may import only `app/module.ts` from app.
- Confirm the versioning strategy before changing the [Agent protocol](docs/adr/0004-agent-protocol.md). Write an [ADR](docs/adr/README.md) and obtain consent before introducing a new cross-module concept.
- Follow [renderer state ownership](docs/adr/0009-renderer-state.md). Use TanStack Query for reads, domain stores for event streams, actions for navigation and ref callbacks for resource cleanup. React Effects, `getDerivedStateFromProps`, manual `useMemo` or `useCallback` and render timing workarounds are forbidden.
- [DESIGN.md](DESIGN.md) governs UI choices. Use `ui` components and tokens, avoiding arbitrary values and Tailwind palette colors. Preserve [token names and hierarchy](docs/adr/0018-design-token-freeze.md). Keep user-facing strings in [both locales](docs/adr/0030-interface-i18n.md).
- Use TypeScript for scripts. Keep JS and TS free of comments except `@vitest-environment`. When committing, format changed files and use focused Conventional Commits. Reserve changelog entries for PRs and published branches.

## Directory map

Keep this tree in sync with the paths and modules it lists.

```text
nisyro/
├─ src/
│  ├─ core/                   Agent kernel; depends only on Pi and Node
│  │  ├─ protocol/            Agent protocol, contract utilities, shared vocabulary (files, remote, workbench), desktop-private view types
│  │  ├─ agent/               Pi integration, sessions, sidechats, subagents, and background tasks
│  │  ├─ capabilities/        Tools, Skills, MCP, web access, and the registry
│  │  ├─ data/                Core tables and retention policy
│  │  ├─ remote/              Remote execution backend and helper channel
│  │  └─ ports.ts             Host ports (HostPorts)
│  ├─ ui/                     Design System (forked from beautiful-ui): controls, tree, file icons, zero business dependencies
│  ├─ modules/                Feature modules (chat, connectors, deploy, document, library, notifications,
│  │                          onboarding, remotes, review, schedule, search, settings, telemetry, terminal, update, workspace)
│  └─ app/                    Host and shell
│     ├─ module.ts            Module and view definitions; the only app file modules may reference
│     ├─ modules.ts           Main-process module list
│     ├─ contracts.ts         IPC contract list
│     ├─ views.ts             Renderer view list
│     ├─ main/                Electron entry, database, IPC registration, and host port implementations
│     ├─ preload/             contextBridge and bridges allowlisted by contract
│     └─ renderer/            Shell UI: shell, workbench, navigation, settings, tray menu, remote project wizard, styles
├─ test/                      TypeScript tests mirroring src/ (app, core, modules, ui), plus architecture checks
├─ helper/                    Go remote helper: assembly in main.go, one package per concern under internal/
├─ scripts/                   Development, smoke, packaging, and validation scripts
├─ docs/                      Development docs, terms of use, ADRs, and interface references
├─ experiments/               Historical selection record; neither built nor shipped
├─ vendor/                    Vendored helper, search tools, and OpenSSH
├─ assets/                    Icons and brand assets
└─ build/                     Build resources such as packaging icons
```
