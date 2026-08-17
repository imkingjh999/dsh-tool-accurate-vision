import { defineConfig } from 'tsdown'

/**
 * Self-contained build: transpiles src/ → lib/ without project references or
 * monorepo context. All @deepseek-ai/* packages are peerDependencies, so
 * tsdown keeps them as external imports resolved by the DSH profile at load
 * time. This same config backs both `pnpm build` and the `prepare` script that
 * pnpm runs after a git install.
 */
export default defineConfig({
  // Three entries: the Cordis host plugin (index, needs the DSH peers) plus
  // the pure, dependency-free modules (parse, render) importable standalone.
  entry: ['src/index.ts', 'src/parse.ts', 'src/render.ts'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  dts: true,
  clean: true,
  fixedExtension: false,
})
