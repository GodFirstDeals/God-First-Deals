import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Keep the Cloudflare Pages Function and browser bundle on the same two
// existing variable names. Only these explicitly selected public values are
// injected into browser code; no other SUPABASE_* variables are exposed.
const supabaseUrl = process.env.SUPABASE_URL ?? '';
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY ?? '';

export default defineConfig({
  site: 'https://godfirstdeals.com',
  output: 'static',
  integrations: [sitemap()],
  build: { assets: '_assets' },
  vite: {
    define: {
      __GFD_SUPABASE_URL__: JSON.stringify(supabaseUrl),
      __GFD_SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(supabasePublishableKey)
    }
  }
});
