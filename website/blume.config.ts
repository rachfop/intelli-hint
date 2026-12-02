import intelliHint from 'intelli-hint/astro';
import { defineConfig } from 'blume';

export default defineConfig({
  title: 'intelli-hint',
  description: 'IDE-style API hovers for docs sites.',
  github: {
    owner: 'rachfop',
    repo: 'intelli-hint',
    dir: 'website',
  },
  lastModified: 'git',
  deployment: {
    site: 'https://rachfop.github.io',
    base: '/intelli-hint',
  },
  integrations: [
    // Serves public/intelli-hint/names.json and info.json; the deploy base
    // path is prefixed automatically.
    intelliHint(),
  ],
});
