import { buildReadinessCheck } from './build-readiness.js';
import { ciDriftCheck } from './ci-drift.js';
import { dependenciesCheck } from './dependencies.js';
import { dockerServicesCheck } from './docker-services.js';
import { dotnetCheck, goCheck, javaCheck, phpCheck, pythonCheck, rubyCheck, rustCheck } from './ecosystems.js';
import { envVarsCheck } from './env-vars.js';
import { maintainerHygieneCheck } from './hygiene.js';
import { localServicesCheck } from './local-services.js';
import { gitCheck, monorepoCheck } from './monorepo.js';
import { packageManagerCheck } from './package-manager.js';
import { platformCompatCheck } from './platform-compat.js';
import { portsCheck } from './ports.js';
import { requiredToolsCheck } from './required-tools.js';
import { runtimeNodeCheck } from './runtime-node.js';

/** @type {import('../types.js').CheckPlugin[]} */
export const BUILTIN_CHECKS = [
  runtimeNodeCheck,
  ciDriftCheck,
  packageManagerCheck,
  dependenciesCheck,
  buildReadinessCheck,
  monorepoCheck,
  envVarsCheck,
  localServicesCheck,
  platformCompatCheck,
  dockerServicesCheck,
  portsCheck,
  requiredToolsCheck,
  pythonCheck,
  goCheck,
  rustCheck,
  javaCheck,
  dotnetCheck,
  rubyCheck,
  phpCheck,
  gitCheck,
  maintainerHygieneCheck,
];
