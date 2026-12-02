import doctip from 'doctip/astro';
import { defineConfig } from 'blume';

export default defineConfig({
  title: 'doctip',
  description: 'IDE-style API hovers for docs sites.',
  github: {
    owner: 'rachfop',
    repo: 'doctip',
    dir: 'website',
  },
  lastModified: 'git',
  deployment: {
    site: 'https://rachfop.github.io',
    base: '/quick-ref',
  },
  integrations: [
    // Serves public/doctip/names.json and info.json; the deploy base
    // path is prefixed automatically.
    doctip(),
  ],
});
