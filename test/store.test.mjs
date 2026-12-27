import test from 'node:test';
import assert from 'node:assert/strict';
import { supabaseConfig } from '../supabase.mjs';
test('configuration Supabase exige HTTPS et les bons types de clés',()=>{
  const env={SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test',SUPABASE_SECRET_KEY:'sb_secret_test'};
  assert.equal(supabaseConfig(env).url,env.SUPABASE_URL);
  assert.throws(()=>supabaseConfig({...env,SUPABASE_URL:'http://example.supabase.co'}));
  assert.throws(()=>supabaseConfig({...env,SUPABASE_PUBLISHABLE_KEY:env.SUPABASE_SECRET_KEY}));
  assert.throws(()=>supabaseConfig({...env,SUPABASE_SECRET_KEY:env.SUPABASE_PUBLISHABLE_KEY}));
  assert.throws(()=>supabaseConfig({...env,SUPABASE_URL:'https://example.supabase.co/rest'}));
});
