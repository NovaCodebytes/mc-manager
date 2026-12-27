import { createClient } from '@supabase/supabase-js';
export const config = __PUBLIC_CONFIG__;
export const inviteOrRecovery = /(?:^|[&#])type=(invite|recovery)(?:&|$)/.test(location.hash);
export const supabase = createClient(config.supabaseUrl, config.publishableKey, {
  auth:{ persistSession:true, autoRefreshToken:true, detectSessionInUrl:true }
});
