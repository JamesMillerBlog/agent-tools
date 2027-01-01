import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude,
      'test/blog-proof-container.test.mjs',
      'test/blog-proof-vitest-config.test.mjs',
    ],
  },
});
