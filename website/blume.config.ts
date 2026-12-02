import quickRef from 'quick-ref/astro';
import { defineConfig } from 'blume';

export default defineConfig({
  title: 'quick-ref',
  description: 'IDE-style API hovers for docs sites.',
  github: {
    owner: 'rachfop',
    repo: 'quick-ref',
    dir: 'website',
  },
  lastModified: 'git',
  deployment: {
    site: 'https://rachfop.github.io',
    base: '/quick-ref',
  },
  integrations: [
    // Serves public/quick-ref/names.json and info.json; the deploy base
    // path is prefixed automatically.
    quickRef(),
  ],
});
