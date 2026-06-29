// @ts-check
import { defineConfig } from 'astro/config';

import react from '@astrojs/react';

// https://astro.build/config
export default defineConfig({
  // Deployed at https://sudoku.hmorjan.dev/ (subdomain root).
  base: '/',
  integrations: [react()]
});