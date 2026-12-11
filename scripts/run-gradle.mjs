#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const [, , projectDirArg, ...gradleArgs] = process.argv;

if (!projectDirArg) {
  console.error('Usage: node scripts/run-gradle.mjs <project-dir> [gradle args...]');
  process.exit(1);
}

const repoRoot = process.cwd();
const projectDir = path.resolve(repoRoot, projectDirArg);
// Invoke the checked-in wrapper via Java. No shell quoting or executable-bit dependency,
// including checkouts whose Windows path contains spaces or shell metacharacters.
const wrapperPath = path.join(projectDir, 'gradle', 'wrapper', 'gradle-wrapper.jar');

if (!existsSync(wrapperPath)) {
  console.error(`Gradle wrapper not found: ${wrapperPath}`);
  process.exit(1);
}

const java = process.env.JAVA_HOME
  ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  : 'java';
const child = spawn(java, ['-Xmx64m', '-Xms64m', '-Dorg.gradle.appname=gradlew', '-classpath', wrapperPath,
  'org.gradle.wrapper.GradleWrapperMain', ...gradleArgs], {
  cwd: projectDir,
  stdio: 'inherit',
  shell: false,
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`Gradle terminated by signal ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 0);
});

child.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
