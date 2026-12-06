#!/usr/bin/env node

import { build, context } from 'esbuild';
import chokidar from 'chokidar';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join, sep, dirname } from 'node:path';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';

import { fileExists } from '../scripts/fileExists.ts';
import { folderExists } from '../scripts/folderExists.ts';
import { playgroundPlugin } from '../scripts/playgroundPlugin.ts';
import { htmlDependentsPlugin } from '../scripts/htmlDependentsPlugin.ts';
import { rebuildNotifyPlugin } from '../scripts/rebuildNotifyPlugin.ts';
import { createPlaygroundIndex } from '../scripts/createPlaygroundIndex.ts';
import { getDirectories } from './getDirectories.ts';
import { getExternalNamespaces } from './getExternalNamespaces.ts';
import { resolveExternal } from './resolveExternal.ts';

interface CopyGroup {
  from: string;
  to: string;
  exclude: string[];
}

(async () => {

const plugins = [rebuildNotifyPlugin];

const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const red = (text: string) => `\x1b[31m${text}\x1b[0m`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const defaultDir = join(__dirname, '..', 'default');
const configFile = 'element.config.ts';
const rootDir = process.cwd();
const fullConfigPath = pathToFileURL(configFile);
if (!(await fileExists(configFile))) {
  console.log(red('Missing element.config.ts in root.'), 'Add with content:');
  console.log('export default {');
  console.log(`  namespace: 'hello',`);
  console.log('}');
  process.exit();
}
const config = await import(fullConfigPath.href);

const {
  namespace,
  external,
  title,
  navigation,
  repo,
  repoComponent,
  copy,
} = config.default;
const nodeModulesDir = 'node_modules';
const distDir = 'dist';
const srcDir = 'src';
const componentsDir = 'components';

// Ensure dist exists before writing index.html, favicon.svg, main.js
await mkdir(join(rootDir, distDir), { recursive: true });

// Get local namespaces
const localNamespaces = await getDirectories(join(rootDir, srcDir, componentsDir));
// Get external namespaces; namespace, packageName
const externalNamespaces = await getExternalNamespaces(rootDir, external);
// Resolve node_modules
//plugins.push(resolveExternal({
//  external: external ?? [],
//}));
// Autoload referenced html elements
plugins.push(htmlDependentsPlugin({
  localNamespaces,
  externalNamespaces,
}));

const entryPoints: string[] = [];
if (namespace) {
  console.log(green('Building app...'));
  entryPoints.push(`./${srcDir}/${componentsDir}/${namespace}/app/app.ts`);
  // Handle index.html
  const indexFile = 'index.html';
  if (await fileExists(join(rootDir, srcDir, indexFile))) {
    await copyFile(
      join(rootDir, srcDir, indexFile),
      join(rootDir, distDir, indexFile)
    );
  } else {
    let indexContent = await readFile(join(defaultDir, indexFile), 'utf8');
    indexContent = indexContent.replace(
      '<title>Default</title>',
      `<title>${title ?? 'Default'}</title>`
    );
    indexContent = indexContent.replace(
      '<namespace-app></namespace-app>',
      `<${namespace}-app></${namespace}-app>`
    );
    await writeFile(join(rootDir, distDir, indexFile), indexContent);
  }
  // Handle favicon.svg
  const faviconSvg = 'favicon.svg';
  if (await fileExists(join(rootDir, srcDir, faviconSvg))) {
    await copyFile(
      join(rootDir, srcDir, faviconSvg),
      join(rootDir, distDir, faviconSvg)
    );
  } else {
    await copyFile(
      join(defaultDir, faviconSvg),
      join(rootDir, distDir, faviconSvg)
    );
  }
} else {
  console.log(green('Building components...'));
  if (!(await folderExists(join(srcDir, componentsDir)))) {
    console.log(red('Missing required "src/components" directory.'))
    process.exit();
  }
  const playgroundFile = 'playground.html';
  const indexFile = 'index.html';
  entryPoints.push('playground-entry');
  plugins.push(
    playgroundPlugin({
      after: async (namespaces: any[]) => {
        const indexContent = await createPlaygroundIndex({
          mode: 'dev',
          rootDir,
          srcDir,
          indexFile,
          defaultDir,
          playgroundFile,
          title,
          repo,
          repoComponent,
          navigation,
          namespaces,
        });
        await writeFile(join(rootDir, distDir, indexFile), indexContent);
      }
    })
  );
}

let ctx = await context({
  entryPoints,
  outfile: `./${distDir}/main.js`,
  bundle: true,
  format: 'esm', // Use ES Modules
  target: 'es2024', // Target ES6 syntax
  sourcemap: true, // needed for debug
  minify: false,
  loader: {
    '.css': 'text'
  },
  plugins,
});

// initial rebuild
await ctx.rebuild();
// copy folders and files
(copy ?? []).forEach(async ({ from, to, exclude }: CopyGroup) => {
  const toParts = to.split(sep);
  const fromParts = from.split(sep);
  if (fromParts[fromParts.length - 1] === '') {
    console.log(red('element.config.ts "copy" "from" should not end with a "/". Ex: "assets" not "assets/".'));
    process.exit();
  }
  if (toParts[toParts.length - 1] === '') {
    console.log(red('element.config.ts "copy" "to" should not end with a "/". Ex: "assets" not "assets/".'));
    process.exit();
  }
  if (exclude) {
    let excludePath = fromParts.join('/');
    for(let ex of exclude) {
      if (excludePath.includes(ex)) {
        // skip excludes
        return;
      }
    }
  }
  if (await folderExists(join(rootDir, srcDir, ...fromParts))) {
    await cp(join(rootDir, srcDir, ...fromParts), join(rootDir, distDir, ...toParts), { recursive: true });
  } else if (await fileExists(join(rootDir, srcDir, ...fromParts))) {
    await copyFile(join(rootDir, srcDir, ...fromParts), join(rootDir, distDir, ...toParts));
  }
});

// Editors and tools save atomically through short-lived temp files (ex:
// "file.ts.tmp.1234.abcd", vim ".swp", emacs "file~") that are renamed or
// deleted right after, often before a copy can read them.
const TEMP_FILE = /(\.tmp\.[^\\/]*|\.sw[px]|~)$/;

// any change to src should trigger rebuild
const watcher = chokidar.watch('src', {
  ignoreInitial: true, // Don't trigger on startup
  ignored: (path: string) => TEMP_FILE.test(path),
});

watcher.on('all', async (event, path) => {
  // An async listener's rejection would crash the dev server; log instead.
  try {
    await handleWatchEvent(event, path);
  } catch (e) {
    console.error(red('Watch failed:'), path, e);
  }
});

const handleWatchEvent = async (event: string, path: string) => {
  if (!namespace) {
    const parts = path.split(sep);
    // non destructive
    if (event === 'change' || event === 'add') {
      (copy ?? []).forEach(async ({ from, to, exclude }: CopyGroup) => {
        const withoutSrc = parts.slice(1).join('/');
        if (withoutSrc.startsWith(from)) {
          console.log('copy after', withoutSrc, from, to, exclude);
          /*if (await folderExists(join(rootDir, ...parts))) {
            await copyFile(join(rootDir, ...parts), join(rootDir, distDir, to, ...parts.slice(1)));
          } else if (await fileExists(join(rootDir, ...parts))) {
            await copyFile(join(rootDir, ...parts), join(rootDir, distDir, to, ...parts.slice(1)));
          }*/
        }
      });
      if (await folderExists(join(rootDir, ...parts))) {
        
      }
    }
  }
  try {
    await ctx.rebuild();
  } catch (e) {
    console.error('Rebuild failed:', e);
  }
};

let { port } = await ctx.serve({
  servedir: distDir,
});
console.log(green('Dev server started at'), `localhost:${port}`);

})();