import { extractVersion, satisfiesRange } from '../semver.js';

const JAVA_PROJECT_MARKERS = [
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  '.java-version',
  '.sdkmanrc',
];

/** @type {import('../types.js').CheckPlugin} */
export const pythonCheck = {
  id: 'ecosystem-python',
  title: 'Python runtime',
  category: 'ecosystem',
  description: 'Detects Python projects (.python-version, pyproject.toml, requirements.txt) and checks installed Python version and virtualenv.',
  whatItChecks: [
    'Reads .python-version and pyproject.toml#requires-python.',
    'Checks whether python3 or python is installed and satisfies the declared version.',
    'Notes whether a local virtualenv (.venv / venv) exists when pyproject.toml or requirements.txt is present.',
  ],
  detect(repo) {
    return (
      repo.exists('.python-version') ||
      repo.exists('pyproject.toml') ||
      repo.exists('requirements.txt')
    );
  },
  async run(ctx) {
    const { repo, runner } = ctx;
    let verRes = await runner.run('python3', ['--version']);
    let cmd = 'python3';
    if (!verRes.ok) {
      verRes = await runner.run('python', ['--version']);
      cmd = 'python';
    }

    const reqFile = repo.exists('.python-version') ? '.python-version' : repo.exists('pyproject.toml') ? 'pyproject.toml' : 'requirements.txt';

    if (!verRes.ok) {
      const fix = repo.platform === 'darwin'
        ? 'brew install python'
        : repo.platform === 'win32'
          ? 'winget install Python.Python.3.12'
          : 'sudo apt install python3';
      return {
        status: 'fail',
        message: `Python not found (repo contains ${reqFile})`,
        evidence: [{ file: reqFile }],
        fix,
      };
    }

    const current = extractVersion(verRes.stdout || verRes.stderr);
    const pyVersionPin = repo.readText('.python-version')?.split(/\r?\n/)[0]?.trim();
    const pyproject = repo.readText('pyproject.toml');
    const reqMatch = pyproject ? /requires-python\s*=\s*['"]([^'"]+)['"]/.exec(pyproject) : null;
    const expected = pyVersionPin || reqMatch?.[1] || null;

    if (expected && current) {
      const ok = satisfiesRange(current.raw, expected);
      if (ok === false) {
        return {
          status: 'fail',
          message: `Python ${current.raw} does not match ${pyVersionPin ? '.python-version' : 'pyproject.toml'} (${expected})`,
          evidence: [{ file: pyVersionPin ? '.python-version' : 'pyproject.toml', detail: expected }],
          fix: `Install Python ${expected} (e.g. via uv, pyenv, or system package manager)`,
        };
      }
    }

    const hasVenv = repo.exists('.venv') || repo.exists('venv');
    if (!hasVenv) {
      return {
        status: 'warn',
        message: `Python ${current?.raw ?? ''} found (${cmd}), but no local .venv detected`,
        evidence: [{ file: reqFile }],
        fix: `${cmd} -m venv .venv`,
      };
    }

    return {
      status: 'pass',
      message: `Python ${current?.raw ?? ''} (${cmd})${expected ? `, matches ${expected}` : ''} with virtualenv`,
      evidence: [{ file: reqFile }],
    };
  },
};

/** @type {import('../types.js').CheckPlugin} */
export const goCheck = {
  id: 'ecosystem-go',
  title: 'Go toolchain',
  category: 'ecosystem',
  description: 'Checks installed Go version against go.mod.',
  whatItChecks: [
    'Reads the `go <version>` directive from go.mod.',
    'Runs allow-listed `go version` and checks compatibility.',
  ],
  detect(repo) {
    return repo.exists('go.mod');
  },
  async run(ctx) {
    const { repo, runner } = ctx;
    const goMod = repo.readText('go.mod') || '';
    const match = /^go\s+(\d+\.\d+(?:\.\d+)?)/m.exec(goMod);
    const required = match?.[1];

    const res = await runner.run('go', ['version']);
    if (!res.ok) {
      return {
        status: 'fail',
        message: `Go not found (go.mod requires ${required || 'Go'})`,
        evidence: [{ file: 'go.mod', line: repo.findLine('go.mod', /^go\s+/), detail: required }],
        fix: repo.platform === 'darwin' ? 'brew install go' : repo.platform === 'win32' ? 'winget install GoLang.Go' : 'https://go.dev/dl/',
      };
    }

    const current = extractVersion(res.stdout);
    if (required && current && satisfiesRange(current.raw, `>=${required}`) === false) {
      return {
        status: 'fail',
        message: `Go ${current.raw} is older than go.mod requirement (>=${required})`,
        evidence: [{ file: 'go.mod', line: repo.findLine('go.mod', /^go\s+/), detail: `go ${required}` }],
        fix: `Upgrade Go to >=${required}: https://go.dev/dl/`,
      };
    }

    return {
      status: 'pass',
      message: `Go ${current?.raw ?? ''}${required ? ` (satisfies go.mod ${required})` : ''}`,
      evidence: [{ file: 'go.mod', line: repo.findLine('go.mod', /^go\s+/) }],
    };
  },
};

/** @type {import('../types.js').CheckPlugin} */
export const rustCheck = {
  id: 'ecosystem-rust',
  title: 'Rust toolchain',
  category: 'ecosystem',
  description: 'Checks installed rustc/cargo against Cargo.toml and rust-toolchain.toml.',
  whatItChecks: [
    'Detects Cargo.toml and rust-toolchain.toml / rust-toolchain.',
    'Runs allow-listed `rustc --version` and checks channel/version.',
  ],
  detect(repo) {
    return repo.exists('Cargo.toml') || repo.exists('rust-toolchain.toml') || repo.exists('rust-toolchain');
  },
  async run(ctx) {
    const { repo, runner } = ctx;
    const res = await runner.run('rustc', ['--version']);
    if (!res.ok) {
      return {
        status: 'fail',
        message: 'Rust (rustc) not found (Cargo.toml present)',
        evidence: [{ file: 'Cargo.toml' }],
        fix: repo.platform === 'win32'
          ? 'winget install Rustlang.Rustup'
          : 'curl --proto "=https" --tlsv1.2 -sSf https://sh.rustup.rs | sh',
      };
    }

    const current = extractVersion(res.stdout);
    const cargo = repo.readText('Cargo.toml') || '';
    const msrvMatch = /rust-version\s*=\s*['"](\d+\.\d+(?:\.\d+)?)['"]/.exec(cargo);
    if (msrvMatch && current && satisfiesRange(current.raw, `>=${msrvMatch[1]}`) === false) {
      return {
        status: 'fail',
        message: `rustc ${current.raw} is older than Cargo.toml rust-version (${msrvMatch[1]})`,
        evidence: [{ file: 'Cargo.toml', line: repo.findLine('Cargo.toml', 'rust-version'), detail: msrvMatch[1] }],
        fix: 'rustup update',
      };
    }

    return {
      status: 'pass',
      message: `rustc ${current?.raw ?? ''}${msrvMatch ? ` (satisfies rust-version ${msrvMatch[1]})` : ''}`,
      evidence: [{ file: 'Cargo.toml' }],
    };
  },
};

/** @type {import('../types.js').CheckPlugin} */
export const javaCheck = {
  id: 'ecosystem-java',
  title: 'Java JDK',
  category: 'ecosystem',
  description: 'Detects Maven and Gradle projects and checks that a Java development kit is installed.',
  whatItChecks: [
    'Detects Java projects from Maven, Gradle, .java-version, or SDKMAN configuration.',
    'Runs the read-only `javac --version` command to verify a JDK is available.',
  ],
  detect(repo) {
    return JAVA_PROJECT_MARKERS.some((file) => repo.exists(file));
  },
  async run({ repo, runner }) {
    const marker = JAVA_PROJECT_MARKERS.find((file) => repo.exists(file)) ?? 'Java project files';
    const res = await runner.run('javac', ['--version']);
    if (!res.ok) {
      return {
        status: 'fail',
        message: `Java JDK not found (repo contains ${marker})`,
        evidence: [{ file: marker }],
        fix: 'Install a JDK from https://adoptium.net/',
      };
    }

    const current = extractVersion(res.stdout || res.stderr);
    return {
      status: 'pass',
      message: `Java JDK ${current?.raw ?? 'found'} (javac)`,
      evidence: [{ file: marker }],
    };
  },
};

/** @type {import('../types.js').CheckPlugin} */
export const dotnetCheck = {
  id: 'ecosystem-dotnet',
  title: '.NET SDK',
  category: 'ecosystem',
  description: 'Detects .NET projects and checks that the SDK selected for the repository is available.',
  whatItChecks: [
    'Detects .NET solution and project files or global.json.',
    'Runs the read-only `dotnet --version` command from the repository so global.json SDK selection is respected.',
  ],
  detect(repo) {
    return repo.exists('global.json') ||
      repo.listDir().some((file) => /\.(csproj|fsproj|vbproj|sln|slnx)$/i.test(file));
  },
  async run({ repo, runner }) {
    const projectFile = repo.listDir().find((file) => /\.(csproj|fsproj|vbproj|sln|slnx)$/i.test(file));
    const marker = repo.exists('global.json') ? 'global.json' : projectFile ?? '.NET project files';
    const res = await runner.run('dotnet', ['--version'], { cwd: repo.root });
    if (!res.ok) {
      return {
        status: 'fail',
        message: `No compatible .NET SDK found (repo contains ${marker})`,
        evidence: [{ file: marker }],
        fix: 'Install a compatible .NET SDK from https://dotnet.microsoft.com/download',
      };
    }

    const current = extractVersion(res.stdout || res.stderr);
    return {
      status: 'pass',
      message: `.NET SDK ${current?.raw ?? (res.stdout || 'found')} selected for this repository`,
      evidence: [{ file: marker }],
    };
  },
};


/** @type {import('../types.js').CheckPlugin} */
export const rubyCheck = {
  id: 'ecosystem-ruby',
  title: 'Ruby runtime',
  category: 'ecosystem',
  description: 'Detects Ruby projects and checks the installed version against .ruby-version when present.',
  whatItChecks: [
    'Detects Gemfile, gemspec, or .ruby-version project markers.',
    'Runs the read-only `ruby --version` command and checks a numeric .ruby-version pin.',
  ],
  detect(repo) {
    return repo.exists('Gemfile') || repo.exists('.ruby-version') ||
      repo.listDir().some((file) => /\.gemspec$/i.test(file));
  },
  async run({ repo, runner }) {
    const marker = repo.exists('.ruby-version')
      ? '.ruby-version'
      : repo.exists('Gemfile')
        ? 'Gemfile'
        : repo.listDir().find((file) => /\.gemspec$/i.test(file)) ?? 'Ruby project files';
    const res = await runner.run('ruby', ['--version']);
    if (!res.ok) {
      const fix = repo.platform === 'darwin'
        ? 'brew install ruby'
        : repo.platform === 'win32'
          ? 'Install Ruby from https://rubyinstaller.org/'
          : 'sudo apt install ruby-full';
      return {
        status: 'fail',
        message: `Ruby not found (repo contains ${marker})`,
        evidence: [{ file: marker }],
        fix,
      };
    }

    const current = extractVersion(res.stdout || res.stderr);
    const pin = repo.readText('.ruby-version')?.split(/\r?\n/)[0]?.trim().replace(/^ruby-/, '');
    if (pin && current && satisfiesRange(current.raw, pin) === false) {
      return {
        status: 'fail',
        message: `Ruby ${current.raw} does not match .ruby-version (${pin})`,
        evidence: [{ file: '.ruby-version', detail: pin }],
        fix: `Install Ruby ${pin} with a version manager such as mise or ruby-build`,
      };
    }

    return {
      status: 'pass',
      message: `Ruby ${current?.raw ?? 'found'}${pin ? ` (matches .ruby-version ${pin})` : ''}`,
      evidence: [{ file: marker }],
    };
  },
};

/** @type {import('../types.js').CheckPlugin} */
export const phpCheck = {
  id: 'ecosystem-php',
  title: 'PHP runtime',
  category: 'ecosystem',
  description: 'Detects Composer and PHP projects and checks the installed version against .php-version when present.',
  whatItChecks: [
    'Detects composer.json, composer.lock, artisan, or .php-version project markers.',
    'Runs the read-only `php --version` command and checks a numeric .php-version pin.',
  ],
  detect(repo) {
    return ['composer.json', 'composer.lock', 'artisan', '.php-version'].some((file) => repo.exists(file));
  },
  async run({ repo, runner }) {
    const marker = ['.php-version', 'composer.json', 'composer.lock', 'artisan'].find((file) => repo.exists(file)) ?? 'PHP project files';
    const res = await runner.run('php', ['--version']);
    if (!res.ok) {
      const fix = repo.platform === 'darwin'
        ? 'brew install php'
        : repo.platform === 'win32'
          ? 'Install PHP from https://windows.php.net/download/'
          : 'sudo apt install php-cli';
      return {
        status: 'fail',
        message: `PHP not found (repo contains ${marker})`,
        evidence: [{ file: marker }],
        fix,
      };
    }

    const current = extractVersion(res.stdout || res.stderr);
    const pin = repo.readText('.php-version')?.split(/\r?\n/)[0]?.trim().replace(/^php-/, '');
    if (pin && current && satisfiesRange(current.raw, pin) === false) {
      return {
        status: 'fail',
        message: `PHP ${current.raw} does not match .php-version (${pin})`,
        evidence: [{ file: '.php-version', detail: pin }],
        fix: `Install PHP ${pin} (https://www.php.net/downloads.php)`,
      };
    }

    return {
      status: 'pass',
      message: `PHP ${current?.raw ?? 'found'}${pin ? ` (matches .php-version ${pin})` : ''}`,
      evidence: [{ file: marker }],
    };
  },
};
