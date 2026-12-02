import docIntelliHint from 'doc-intelli-hint/astro';
import { defineConfig } from 'blume';

export default defineConfig({
  title: 'doc-intelli-hint',
  description: 'IDE-style API hovers for docs sites.',
  github: {
    owner: 'rachfop',
    repo: 'doc-intelli-hint',
    dir: 'website',
  },
  lastModified: 'git',
  deployment: {
    site: 'https://rachfop.github.io',
    base: '/doc-intelli-hint',
  },
  integrations: [
    // Serves public/doc-intelli-hint/names.json and info.json; the deploy base
    // path is prefixed automatically.
    docIntelliHint(),
  ],
});
