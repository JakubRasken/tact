import { globSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import ts from 'typescript';
import { expect, test } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8');

for (const dir of ['.', 'apps/api', 'apps/web', 'packages/shared']) {
  test(`${dir} declares its imports and uses its dependencies`, () => {
    const manifest = JSON.parse(read(`${dir}/package.json`));
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    const used = new Set<string>();
    const record = (specifier: string) => {
      if (specifier.startsWith('.') || isBuiltin(specifier)) return;
      used.add(specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/'));
    };

    const source = dir === '.' ? 'tests' : `${dir}/src`;
    for (const file of globSync([`${source}/**/*.{ts,tsx,css}`, `${dir}/*.config.ts`])) {
      const text = read(file);
      if (file.endsWith('.css')) {
        for (const match of text.matchAll(/@import\s+['"]([^'"]+)/g)) record(match[1]);
      } else {
        for (const ref of ts.preProcessFile(text, true, true).importedFiles) record(ref.fileName);
        if (/@vitest-environment\s+jsdom\b/.test(text)) used.add('jsdom');
      }
    }

    // Include ambient types, React's implicit declarations and command-line tools.
    const config = JSON.parse(read(`${dir === '.' ? source : dir}/tsconfig.json`));
    for (const type of config.compilerOptions.types ?? []) record(type === 'node' ? '@types/node' : type);
    for (const name of ['react', 'react-dom']) {
      if (used.has(name)) used.add(`@types/${name}`);
    }
    for (const command of Object.values<string>(manifest.scripts)) {
      for (const match of command.matchAll(/(?:^|&&\s+)(tsc|vite|vitest|wrangler|concurrently)\b/g)) {
        used.add(match[1] === 'tsc' ? 'typescript' : match[1]);
      }
    }

    expect([...used].filter(name => !declared.includes(name)), 'undeclared imports').toEqual([]);
    expect(declared.filter(name => !used.has(name)), 'no reference found').toEqual([]);
  });
}
