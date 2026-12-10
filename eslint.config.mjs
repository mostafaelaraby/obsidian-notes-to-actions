import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

// Same rule set as Obsidian's community plugin review. Run from the project root so
// manifest.json, package.json and LICENSE are checked along with the sources.
export default defineConfig([
  // Build output and Node build scripts are not plugin code.
  globalIgnores(['node_modules', 'dist', 'main.js', 'scripts', '.research', '.test-runtime']),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['eslint.config.mjs', 'vitest.config.mjs'],
        },
      },
    },
  },
  // Tests need a real Moment instance to stand in for the one Obsidian provides at run time.
  {
    files: ['package.json'],
    rules: { 'depend/ban-dependencies': ['error', { allowed: ['moment'] }] },
  },
  {
    files: ['tests/**/*.ts'],
    rules: { '@typescript-eslint/no-restricted-imports': 'off' },
  },
]);
