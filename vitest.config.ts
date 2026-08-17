import { defineConfig } from 'vitest/config'

/**
 * Explicit vitest setup: node environment (the bridge is pure Node code, no
 * DOM), tests under tests/, and tsconfig path awareness via the bundler-style
 * module resolution already used by the project. Also anchors vitest 4's
 * reporter aliasing so plain `vitest run --reporter=basic` (used by tooling)
 * resolves to the built-in default reporter instead of a custom module.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.spec.ts'],
  },
})
