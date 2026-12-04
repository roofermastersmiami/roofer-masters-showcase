import { URL } from "node:url";
export function validateStagingTarget(env = process.env) {
 const ref=env.SUPABASE_STAGING_PROJECT_REF?.trim(), db=env.SUPABASE_STAGING_DATABASE_URL?.trim(), prod=env.SUPABASE_PRODUCTION_PROJECT_REF?.trim();
 if(!ref||!/^[a-zA-Z0-9]{20}$/.test(ref)) throw new Error("SUPABASE_STAGING_PROJECT_REF must be the 20-character staging project ref.");
 if(!db) throw new Error("SUPABASE_STAGING_DATABASE_URL is required.");
 if(!prod||!/^[a-zA-Z0-9]{20}$/.test(prod)) throw new Error("SUPABASE_PRODUCTION_PROJECT_REF must be set as an explicit deny-list value.");
 if(ref===prod) throw new Error("Staging project ref matches the production deny-list.");
 let u; try{u=new URL(db)}catch{throw new Error("SUPABASE_STAGING_DATABASE_URL is not a valid URL.")}
 if(!["postgres:","postgresql:"].includes(u.protocol)) throw new Error("Staging database URL must use postgres:// or postgresql://.");
 if(["localhost","127.0.0.1"].includes(u.hostname)) throw new Error("A local database is not a remote staging target.");
 const user=decodeURIComponent(u.username), direct=u.hostname===`db.${ref}.supabase.co`, pool=u.hostname.endsWith(".pooler.supabase.com")&&user.endsWith(`.${ref}`)&&u.port==="5432";
 if(!direct&&!pool) throw new Error("Database host/user/port does not identify a supported staging connection. Use the direct database host or the Supabase session pooler on port 5432; transaction pooler connections are not supported.");
 if(u.hostname===`db.${prod}.supabase.co`||user.endsWith(`.${prod}`)) throw new Error("Production database target is explicitly forbidden.");
 return {projectRef:ref,databaseUrl:db};
}
function assertJwtRole(env, name, expectedRole) {
 const ref=env.SUPABASE_STAGING_PROJECT_REF;
 const expectedIssuer=`https://${ref}.supabase.co/auth/v1`;
 const token=env[name];
 if(!token) throw new Error(`${name} is required.`);
 const parts=token.split(".");
 if(parts.length!==3) throw new Error(`${name} is not a JWT.`);
 let payload;
 try{payload=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"))}
 catch{throw new Error(`${name} has an unreadable JWT payload.`)}
 if(payload.iss!==expectedIssuer) throw new Error(`${name} issuer does not exactly match the staging project.`);
 if(payload.role!==expectedRole) throw new Error(`${name} must contain the ${expectedRole} role.`);
}
export function assertStagingAnonKey(env=process.env) {
 assertJwtRole(env,"SUPABASE_STAGING_ANON_KEY","anon");
}
export function assertStagingApiKeys(env=process.env) {
 assertStagingAnonKey(env);
 assertJwtRole(env,"SUPABASE_STAGING_SERVICE_ROLE_KEY","service_role");
}
