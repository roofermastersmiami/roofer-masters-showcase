import {expect,it} from "vitest";
import {assertStagingApiKeys,validateStagingTarget} from "./guard.mjs";
const ref="abcdefghijklmnopqrst",prod="ponmlkjihgfedcbatsrq";
const env=(extra={})=>({SUPABASE_STAGING_PROJECT_REF:ref,SUPABASE_PRODUCTION_PROJECT_REF:prod,SUPABASE_STAGING_DATABASE_URL:`postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres`,...extra});
it("accepts direct staging target",()=>expect(validateStagingTarget(env()).projectRef).toBe(ref));
it("rejects production ref",()=>expect(()=>validateStagingTarget(env({SUPABASE_STAGING_PROJECT_REF:prod,SUPABASE_STAGING_DATABASE_URL:`postgresql://postgres:pw@db.${prod}.supabase.co/postgres`}))).toThrow(/production deny-list/i));
it("rejects mismatched host",()=>expect(()=>validateStagingTarget(env({SUPABASE_STAGING_DATABASE_URL:`postgresql://postgres:pw@db.${prod}.supabase.co/postgres`}))).toThrow(/does not identify/i));
it("requires production deny-list",()=>expect(()=>validateStagingTarget(env({SUPABASE_PRODUCTION_PROJECT_REF:""}))).toThrow(/explicit deny-list/i));
it("rejects localhost",()=>expect(()=>validateStagingTarget(env({SUPABASE_STAGING_DATABASE_URL:"postgresql://postgres:pw@localhost/postgres"}))).toThrow(/local database/i));
it("checks staging JWT issuer",()=>{const jwt=iss=>`x.${Buffer.from(JSON.stringify({iss})).toString("base64url")}.x`;const keys={SUPABASE_STAGING_PROJECT_REF:ref,SUPABASE_STAGING_ANON_KEY:jwt(`https://${ref}.supabase.co/auth/v1`),SUPABASE_STAGING_SERVICE_ROLE_KEY:jwt(`https://${ref}.supabase.co/auth/v1`)};expect(()=>assertStagingApiKeys(keys)).not.toThrow();expect(()=>assertStagingApiKeys({...keys,SUPABASE_STAGING_ANON_KEY:jwt(`https://${prod}.supabase.co/auth/v1`)})).toThrow(/issuer does not match/i)});

it("accepts a Supabase pooler only when its username identifies staging",()=>expect(validateStagingTarget(env({SUPABASE_STAGING_DATABASE_URL:`postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres`})).projectRef).toBe(ref));
it("rejects a production-qualified pooler username",()=>expect(()=>validateStagingTarget(env({SUPABASE_STAGING_DATABASE_URL:`postgresql://postgres.${prod}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`}))).toThrow(/does not identify/i));
it("rejects non-Postgres protocols",()=>expect(()=>validateStagingTarget(env({SUPABASE_STAGING_DATABASE_URL:"https://db.example.com"}))).toThrow(/postgres/i));
it("rejects a missing staging service-role key",()=>expect(()=>assertStagingApiKeys({SUPABASE_STAGING_PROJECT_REF:ref,SUPABASE_STAGING_ANON_KEY:`x.${Buffer.from(JSON.stringify({iss:`https://${ref}.supabase.co/auth/v1` })).toString("base64url")}.x`})).toThrow(/SERVICE_ROLE_KEY is required/i));
it("rejects a service-role JWT issued by another project",()=>{const jwt=iss=>`x.${Buffer.from(JSON.stringify({iss})).toString("base64url")}.x`;expect(()=>assertStagingApiKeys({SUPABASE_STAGING_PROJECT_REF:ref,SUPABASE_STAGING_ANON_KEY:jwt(`https://${ref}.supabase.co/auth/v1`),SUPABASE_STAGING_SERVICE_ROLE_KEY:jwt(`https://${prod}.supabase.co/auth/v1`)})).toThrow(/issuer does not match/i)});

it("rejects transaction pooler because session advisory locks require a session connection",()=>expect(()=>validateStagingTarget(env({SUPABASE_STAGING_DATABASE_URL:`postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres`}))).toThrow(/session pooler on port 5432/i));
