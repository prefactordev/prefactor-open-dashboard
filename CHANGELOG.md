# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Full test suite: unit tests for every metric library, in-process
  sync-engine regression tests, and black-box API regression tests that boot
  the real server over HTTP against a synthetic upstream.
- `pnpm demo` — the whole dashboard running on deterministic synthetic data
  (`scripts/mock-upstream.mjs`), no Prefactor account required.
- ESLint (type-aware) + Prettier, wired into `pnpm verify` and CI.
- GitHub Actions CI: lint, format check, typecheck, tests, and build across
  Linux and Windows.
- Community health files: CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, issue and
  PR templates, Dependabot config.
- `Dockerfile` — two-stage build shipping a runtime image with no
  `node_modules` at all, running as a non-root user with a `/data` volume;
  CI builds it on every push, and a release publishes it to GHCR
  (linux/amd64 + arm64).
- Playwright browser smoke suite (`e2e/`) — every tab rendered in a real
  browser against demo mode, wired into CI with failure traces uploaded.
- Coverage gate in CI: thresholds on the metric libraries (95% lines) and the
  sync engine, enforced by `pnpm test:coverage`.
- Per-tab README screenshots regenerated deterministically from demo mode by
  `pnpm shots`.

### Changed

- **Breaking:** Node 26 or newer is required (was 18.17), and the project
  installs with pnpm instead of npm.
- **Breaking:** the API host can no longer be changed in the Admin panel. Set
  `PREFACTOR_API_HOST` instead. A host saved by an earlier version still applies.
- The Docker image runs on Node 26.
- Current Claude and OpenAI models are priced, including cached tokens and
  long-prompt rates. Claude Sonnet 5 drops to its current list price.
- Responses send a content security policy and other security headers.
- Updated to React 19, Recharts 3 and Vite 8.

### Fixed

- Model ids with a date or provider prefix, such as
  `claude-haiku-4-5-20251001`, are priced instead of counting as $0.
- LLM calls from SDKs that report usage under `result_payload.response` appear
  in the Cost tab. The cache is refetched once after upgrading.
- Admin panel errors no longer include internal error text.
- Runs and spans older than `BACKFILL_HORIZON_DAYS` are no longer refetched on
  every sync.
- A run's finish time is stored in UTC when its status changes.
- Environment variables set to the empty string (common in CI/containers) are
  now treated as unset — previously `PORT=""` bound a random port and
  `BIND_HOST=""` tripped the exposure refusal.
- A non-string model id in a span payload is now reported as `unknown` instead
  of the literal model name `[object Object]`.

## [0.1.0] — 2026-08-09

### Added

- Initial release: Risk, Quality (Prefactor + external evals), and Cost tabs
  over a zero-dependency local server with background sync, SSE live updates,
  and a write-only admin token flow.
