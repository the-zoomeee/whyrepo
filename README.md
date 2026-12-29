# whyrepo

A zero-dependency, safe-by-design diagnostic CLI that tells you **why a repo won't run on your machine** — and prints the exact command to fix it.

## What's included (and improved beyond the MVP spec)

- **Zero runtime dependencies** — instant startup, runs even when `npm install` is broken.
- **Cross-platform out of the box** — Windows, macOS, and Linux, with platform-aware fix hints and port-owner detection (`netstat`/`tasklist`, `lsof`/`ss`).
- **Safe by design**:
  - Only runs a strict allow-list of read-only version/info commands (`node --version`, `docker info`, etc.).
  - Never executes repo scripts or unknown binaries — tool checks traverse `PATH` directly via filesystem reads.
  - Never prints, logs, or serializes environment variable values.
  - Declarative `whyrepo.config.json` loads automatically; JS config (`whyrepo.config.mjs`) with custom checks requires explicit `--trust-config`.
- **Checks**:
  - `runtime-node`: `.nvmrc`, `.node-version`, `.tool-versions`, `.mise.toml`/`mise.toml`, `package.json#engines.node`, `volta.node`, LTS codenames, plus version-manager detection (`nvm`, `fnm`, `volta`, `asdf`, `mise`).
  - `ci-drift`: compares GitHub Actions and devcontainer runtime versions for Node, Python, Go, Rust, Java, .NET, Ruby, and PHP against repository pins; it also checks local Node and CI services.
  - `package-manager`: `packageManager`, `devEngines.packageManager`, lockfiles, missing PM, major version mismatch, and **conflicting lockfiles** warning.
  - `dependencies`: `node_modules` existence, Yarn PnP awareness, content-level npm lockfile diffing (`package-lock.json` vs `node_modules/.package-lock.json`), and fallback timestamp checks.
  - `build-readiness`: Prisma client generation status and unbuilt monorepo workspace `dist/` outputs.
  - `monorepo-workspaces`: workspace discovery (`package.json#workspaces`, `pnpm-workspace.yaml`) and per-workspace Node engine checks.
  - `env-vars`: `.env.example`/`.env.sample`/`.env.template` vs `.env*` and shell env — flags missing keys, empty/placeholder values, duplicates, and invalid `*_PORT` / `*_URL` syntax (values strictly redacted).
  - `local-services`: probes whether localhost Postgres/Redis/MySQL/Mongo/AMQP URLs in `.env*` are actually listening.
  - `platform-compat`: inspects `.node` binary headers for WSL/Linux vs Windows/macOS mismatches, checks native addon build tools, and checks `git core.longpaths` on Windows monorepos.
  - `docker-services`: parses Compose services, images, and short/long/interpolated ports; checks Docker CLI, daemon, and Compose plugin.
  - `ports`: TCP loopback bind check for Compose ports, devcontainer `forwardPorts`, configured ports, and dev script ports — reports owning process where allowed.
  - `required-tools`: infers leading CLI commands from `package.json` scripts and `Makefile` targets with smart builtin/local-bin filtering and line-number evidence.
  - `ecosystem-python`, `ecosystem-go`, `ecosystem-rust`, `ecosystem-java`, `ecosystem-dotnet`, `ecosystem-ruby`, `ecosystem-php`: lightweight language/toolchain checks that activate only when detected.
  - `git` & `maintainer-hygiene`: verifies `git` is installed and surfaces gentle onboarding hints (missing Node pin, lockfile, or `.env.example`).

## Usage

```bash
# Run without installing (from npm):
npx whyrepo

# Or install globally:
npm install -g whyrepo
whyrepo

# Or run directly from source:
node ./bin/whyrepo.js

# Common commands & flags
whyrepo --json
whyrepo --ci
whyrepo --ci --strict
whyrepo --verbose
whyrepo fix --dry-run   # preview safe allow-listed fixes
whyrepo fix             # apply fixes with interactive [y/N] confirmation
whyrepo explain env-vars
whyrepo report > whyrepo-report.md
whyrepo init            # creates whyrepo.config.json
whyrepo init --js       # creates whyrepo.config.mjs (with customChecks template)
whyrepo --trust-config  # enables JS config & custom checks
whyrepo --only runtime-node,env-vars
whyrepo --skip tools
whyrepo --cwd ../other-repo
whyrepo --list
```

## Example output

```
whyrepo v1.0.0  my-app

✔ Node 20.11.4 (matches .nvmrc)
✖ pnpm not found (repo uses pnpm-lock.yaml)  →  corepack enable  (or npm install -g pnpm)
⚠ Port 5432 is in use by postgres.exe (PID 1234) (docker-compose expects db (postgres:16))
✖ Missing env keys from .env.example: STRIPE_KEY, DATABASE_URL

Summary: 1 passed, 1 warning, 2 failed in 42ms
```

## Running tests

```bash
npm test
```

## Architecture note

Source files are strict ES modules with full TypeScript definitions (`src/types.d.ts`) and `tsconfig.json` (`strict: true`, `checkJs: true`), so they run directly on Node 18.18+ with zero build step and zero dependencies.
