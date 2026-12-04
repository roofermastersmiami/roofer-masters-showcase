import {expect,it} from "vitest";
import {bootstrapStagingCompany} from "./bootstrap.mjs";

const projectRef="abcdefghijklmnopqrst";
const userId="6b2f5a3e-3c4d-4f5a-8b9c-123456789abc";

function fakeSql({existingCompany=null,existingMembership=null}={}) {
  const state={company:existingCompany,membership:existingMembership,companyInserts:0,membershipInserts:0};
  const tx=async(strings,...values)=>{
    const query=strings.join(" ").replace(/\s+/g," ").trim().toLowerCase();
    if(query.startsWith("select id, name, created_by from public.crm_companies")) return state.company?[state.company]:[];
    if(query.startsWith("insert into public.crm_companies")) {
      state.companyInserts++;
      state.company={id:"c1",name:values[0],created_by:values[1]};
      return [{id:"c1"}];
    }
    if(query.startsWith("select role from public.crm_company_memberships")) return state.membership?[state.membership]:[];
    if(query.startsWith("insert into public.crm_company_memberships")) {
      state.membershipInserts++;
      state.membership={role:"owner"};
      return [];
    }
    throw new Error(`Unexpected bootstrap SQL: ${query}`);
  };
  return {state,begin:fn=>fn(tx)};
}

const serviceKey="staging-service-role-secret-never-log";
const authResponse=(status,body)=>({ok:status>=200&&status<300,status,json:async()=>body});

it("creates a verified staging Auth owner and company idempotently",async()=>{
  const sql=fakeSql();
  let adminCreateCalls=0;
  const fetchImpl=async(url,options)=>{
    expect(url).toBe(`https://${projectRef}.supabase.co/auth/v1/admin/users`);
    expect(options.headers.apikey).toBe(serviceKey);
    expect(options.headers.Authorization).toBe(`Bearer ${serviceKey}`);
    adminCreateCalls++;
    return authResponse(201,{id:userId,email:`crm-staging-bootstrap-${projectRef}@example.com`,user_metadata:{staging_bootstrap:true,staging_project_ref:projectRef}});
  };
  const result=await bootstrapStagingCompany({sql,projectRef,serviceRoleKey:serviceKey,fetchImpl});
  expect(result.userId).toBe(userId);
  expect(sql.state.company.created_by).toBe(userId);
  expect(sql.state.company.name).toBe(`Roofer Masters Staging ${projectRef.slice(0,6)}`);
  expect(sql.state.membership.role).toBe("owner");
  expect(sql.state.companyInserts).toBe(1);
  expect(sql.state.membershipInserts).toBe(1);
  expect(adminCreateCalls).toBe(1);
});

it("refuses to claim a pre-existing unrelated company",async()=>{
  const sql=fakeSql({existingCompany:{id:"foreign",name:"Production Company",created_by:"other-user"}});
  const fetchImpl=async()=>authResponse(201,{id:userId,user_metadata:{staging_bootstrap:true,staging_project_ref:projectRef}});
  await expect(bootstrapStagingCompany({sql,projectRef,serviceRoleKey:serviceKey,fetchImpl})).rejects.toThrow(/not the verified bootstrap company/i);
  expect(sql.state.companyInserts).toBe(0);
});

it("refuses ambiguous multiple-company staging data",async()=>{
  const sql=fakeSql();
  sql.begin=fn=>fn(async(strings,...values)=>{
    if(strings.join(" ").toLowerCase().includes("select id, name, created_by")) return [{id:"one"},{id:"two"}];
    throw new Error("unexpected SQL");
  });
  const fetchImpl=async()=>authResponse(201,{id:userId,user_metadata:{staging_bootstrap:true,staging_project_ref:projectRef}});
  await expect(bootstrapStagingCompany({sql,projectRef,serviceRoleKey:serviceKey,fetchImpl})).rejects.toThrow(/clean database/i);
});

it("reuses only the marked Auth user and existing owner company after a retry",async()=>{
  const company={id:"c1",name:`Roofer Masters Staging ${projectRef.slice(0,6)}`,created_by:userId};
  const sql=fakeSql({existingCompany:company,existingMembership:{role:"owner"}});
  const fetchImpl=async(url,options)=>{
    if(options.method==="POST") return authResponse(422,{});
    expect(url).toContain("/auth/v1/admin/users?page=1&per_page=1000");
    return authResponse(200,{users:[{
      id:userId,
      email:`crm-staging-bootstrap-${projectRef}@example.com`,
      user_metadata:{staging_bootstrap:true,staging_project_ref:projectRef},
    }]});
  };
  const result=await bootstrapStagingCompany({sql,projectRef,serviceRoleKey:serviceKey,fetchImpl});
  expect(result.userId).toBe(userId);
  expect(sql.state.companyInserts).toBe(0);
  expect(sql.state.membershipInserts).toBe(0);
});
