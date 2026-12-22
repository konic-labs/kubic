// Where the running Kubic is installed, and what updates it there. Only an
// `npm install -g` is updated by Kubic itself; every other install is named
// with the command of the tool that made it.

import { basename, dirname, join } from 'node:path';

export type Install =
  | { readonly kind: 'npm'; readonly prefix: string }
  // `reason` says what this install is, `command` what updates it.
  | {
      readonly kind: 'other';
      readonly reason: string;
      readonly command: string;
    };

// The tools whose global installs a path gives away. Each keeps the package in
// a `node_modules` of its own, where an npm install would break it.
const OTHER_TOOLS: readonly (readonly [
  mark: RegExp,
  tool: string,
  command: string,
])[] = [
  [/\/_npx\//u, 'npx', 'npx kubic@latest'],
  [/\/\.?pnpm\//u, 'pnpm', 'pnpm add -g kubic@latest'],
  [/\/\.bun\//u, 'bun', 'bun add -g kubic@latest'],
  [/\/yarn\//iu, 'yarn', 'yarn global add kubic@latest'],
  [/\/\.?volta\//iu, 'volta', 'volta install kubic@latest'],
];

/**
 * How the package at `root` (its real path) was installed. npm links the
 * command beside a global install and nowhere else, so that link is what tells
 * a global install from a project's own `node_modules`.
 */
export function findInstall(
  root: string,
  platform: NodeJS.Platform,
  exists: (path: string) => boolean,
): Install {
  const modules = dirname(root);
  if (basename(modules) !== 'node_modules') {
    return {
      kind: 'other',
      reason: `it runs from a checkout, ${root}`,
      command: 'git pull && npm ci && npm run build',
    };
  }
  const path = root.replaceAll('\\', '/');
  for (const [mark, tool, command] of OTHER_TOOLS) {
    if (mark.test(path)) {
      return { kind: 'other', reason: `${tool} installed it`, command };
    }
  }
  const windows = platform === 'win32';
  const prefix = windows ? dirname(modules) : dirname(dirname(modules));
  const link = windows
    ? join(prefix, 'kubic.cmd')
    : join(prefix, 'bin', 'kubic');
  if ((windows || basename(dirname(modules)) === 'lib') && exists(link)) {
    return { kind: 'npm', prefix };
  }
  return {
    kind: 'other',
    reason: `it belongs to the project ${dirname(modules)}`,
    command: 'npm install kubic@latest',
  };
}
