export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export type CheckCategory =
  | 'runtime'
  | 'packages'
  | 'services'
  | 'environment'
  | 'tools'
  | 'ecosystem'
  | 'custom';

export type Platform = 'win32' | 'darwin' | 'linux';

export interface EvidenceItem {
  /** Relative file path (e.g. ".nvmrc", "package.json") */
  file: string;
  /** Optional 1-based line number */
  line?: number;
  /** Short excerpt or key name (never secret values) */
  detail?: string;
}

export interface CheckResult {
  id: string;
  title: string;
  category: CheckCategory;
  status: CheckStatus;
  message: string;
  evidence: EvidenceItem[];
  /** Suggested command(s) or action to fix — printed, never executed */
  fix?: string;
  /** Longer explanation shown by `whyrepo explain <check>` */
  explain?: string;
  /** Extra non-sensitive structured metadata */
  details?: Record<string, unknown>;
  /** Execution duration in ms */
  durationMs?: number;
}

export interface SingleCheckOutcome {
  status: CheckStatus;
  message: string;
  evidence?: EvidenceItem[];
  fix?: string;
  explain?: string;
  details?: Record<string, unknown>;
}

export interface CommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  command: string;
  error?: string;
}

export interface SafeRunner {
  /** Run an allow-listed read-only command. Throws if not allow-listed. */
  run(cmd: string, args?: string[], options?: { timeoutMs?: number; cwd?: string }): Promise<CommandResult>;
  /** Check whether a binary exists on PATH without executing it. */
  findOnPath(name: string): string | null;
  /** Check if a local TCP port can be bound on loopback. */
  checkPort(port: number, host?: string): Promise<{ inUse: boolean; owner?: string }>;
}

export interface FileInfo {
  exists: boolean;
  readText(): string | null;
  readJson<T = unknown>(): T | null;
  mtimeMs: number | null;
}

export interface WorkspaceInfo {
  name: string;
  path: string;
  relPath: string;
  packageJson: Record<string, unknown> | null;
}

export interface RepoContext {
  root: string;
  platform: Platform;
  env: Record<string, string | undefined>;
  exists(relPath: string): boolean;
  readText(relPath: string): string | null;
  readJson<T = unknown>(relPath: string): T | null;
  statMtime(relPath: string): number | null;
  listDir(relPath?: string): string[];
  findLine(relPath: string, pattern: string | RegExp): number | undefined;
  packageJson: Record<string, unknown> | null;
  workspaces: WorkspaceInfo[];
  lockfiles: string[];
  composeFiles: string[];
  envTemplates: string[];
  envFiles: string[];
}

export interface RunContext {
  repo: RepoContext;
  runner: SafeRunner;
  config: WhyRepoConfig;
  nodeVersion: string;
}

export interface CheckPlugin {
  id: string;
  title: string;
  category: CheckCategory;
  description: string;
  whatItChecks?: string[];
  /** Return true if this check applies to the repository. */
  detect(repo: RepoContext): boolean | Promise<boolean>;
  /** Run the check and return one or more outcomes. */
  run(context: RunContext): Promise<SingleCheckOutcome | CheckResult | Array<SingleCheckOutcome | CheckResult>>;
}

export interface WhyRepoConfig {
  /** Check IDs, categories, or scoped rules (e.g. "required-tools:jq") to silence. */
  ignore?: string[];
  /** Override severity for specific check IDs. */
  severityOverrides?: Record<string, 'warn' | 'fail' | 'skip'>;
  /** Additional local ports to check even if not declared in docker-compose. */
  ports?: Array<number | { port: number; label?: string }>;
  /** Custom env template files to inspect (defaults to .env.example, .env.sample, .env.template). */
  envTemplates?: string[];
  /** Custom local env files to compare against (auto-detected if omitted). */
  envFiles?: string[];
  /** Custom checks registered by the repository. */
  customChecks?: CheckPlugin[];
  /** Whether to treat missing optional/placeholder env values as warn vs fail. */
  placeholderSeverity?: 'warn' | 'fail';
}

export interface DoctorSummary {
  pass: number;
  warn: number;
  fail: number;
  skip: number;
  total: number;
  durationMs: number;
}

export interface NestedProject {
  relPath: string;
  markers: string[];
}

export interface DoctorReport {
  schemaVersion: string;
  toolVersion: string;
  generatedAt: string;
  repo: {
    name: string;
    path: string;
    workspaces: number;
    lockfiles: string[];
    composeFiles: string[];
    nestedProjects: NestedProject[];
    topLevelSummary?: string;
  };
  system: {
    platform: Platform;
    arch: string;
    nodeVersion: string;
  };
  summary: DoctorSummary;
  results: CheckResult[];
  configFile: string | null;
}
