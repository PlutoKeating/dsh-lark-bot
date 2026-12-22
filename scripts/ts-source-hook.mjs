// Lets a script import the TypeScript sources directly:
// node --experimental-transform-types --import ./scripts/ts-source-hook.mjs <script>
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const SOURCES = new URL('../src/', import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js')) {
      const url = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (url.href.startsWith(SOURCES) && existsSync(fileURLToPath(url))) {
        return { url: url.href, shortCircuit: true, format: 'module-typescript' };
      }
    }
    return next(specifier, context);
  },
});
