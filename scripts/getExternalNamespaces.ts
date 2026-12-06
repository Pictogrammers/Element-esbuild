import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { getDirectories } from './getDirectories.ts';

const nodeModulesDir = 'node_modules';

/**
 * Map each namespace provided by the external packages to its package name.
 *
 * Packages that declare an `exports` map are read from its keys, so
 * `"./pg/*": "./src/components/pg/*\/*.ts"` provides the `pg` namespace.
 * Packages without `exports` fall back to their top-level folders.
 */
export async function getExternalNamespaces(rootDir: string, external: string[] = []) {
  const externalNamespaces = new Map<string, string>();
  for (const packageName of external) {
    const packageDir = join(rootDir, nodeModulesDir, ...packageName.split('/'));
    let namespaces: string[] = [];
    try {
      const pkg = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
      if (pkg.exports && typeof pkg.exports === 'object') {
        for (const key of Object.keys(pkg.exports)) {
          const match = key.match(/^\.\/([a-z][a-z0-9]*)\/\*$/);
          if (match) {
            namespaces.push(match[1]);
          }
        }
      }
    } catch {
      // No readable package.json, use the folder scan below
    }
    if (namespaces.length === 0) {
      namespaces = (await getDirectories(packageDir))
        .filter((folder) => folder !== nodeModulesDir);
    }
    namespaces.forEach((namespace) => {
      externalNamespaces.set(namespace, packageName);
    });
  }
  return externalNamespaces;
}
