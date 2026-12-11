import { createClient } from '@supabase/supabase-js';

declare const __GFD_SUPABASE_URL__: string;
declare const __GFD_SUPABASE_PUBLISHABLE_KEY__: string;

const supabaseUrl = __GFD_SUPABASE_URL__;
const supabasePublishableKey = __GFD_SUPABASE_PUBLISHABLE_KEY__;

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

export const supabaseConfigurationError =
  !isHttpsUrl(supabaseUrl) || !supabasePublishableKey
    ? 'Supabase sign-in is not configured in the Cloudflare production build. Please contact the site administrator.'
    : null;

// Use inert placeholders when build configuration is absent so the admin
// module can still initialize and display the actionable configuration error
// instead of crashing before its safe sign-in handler is registered.
export const supabase = createClient(
  isHttpsUrl(supabaseUrl) ? supabaseUrl : 'https://configuration-missing.supabase.co',
  supabasePublishableKey || 'missing-publishable-key'
);
