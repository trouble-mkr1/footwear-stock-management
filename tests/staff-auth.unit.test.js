"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const staffAuthFactory = require("../server/staff-auth");

const admin = { id:1, username:"hawaowner", display_name:"Owner",role:"owner",is_active:true,auth_version:1,password_hash:"hash" };
const fakeBcrypt = {compare: async (password, hash) => password==="correct" && hash==="hash", hash:async () => "hash"};
function fakeRes() {
 return {code:null,body:null,status(n){this.code=n;return this;},json(x){this.body=x;return this;}};
}

test("Owner and staff login check stored password and account status", async () => {
 const auth=staffAuthFactory({pool:{query:async()=>({rows:[admin]})},bcrypt:fakeBcrypt});
 assert.equal((await auth.authenticate("hawaowner","correct")).role,"owner");
 assert.equal(await auth.authenticate("hawaowner","wrong"),null);
});
test("Disabled administrator is refused even with correct password",async () => {
 const auth=staffAuthFactory({pool:{query:async()=>({rows:[{...admin,is_active:false}]})},bcrypt:fakeBcrypt});
 assert.equal(await auth.authenticate("hawaowner","correct"),null);
});
test("Old or disabled sessions are rejected and valid sessions continue",async () => {
 const auth=staffAuthFactory({pool:{query:async()=>({rows:[admin]})},bcrypt:fakeBcrypt});
 const req={session:{isAdmin:true,role:"admin",adminId:1,adminVersion:1}},res=fakeRes();
 let called=false;
 await auth.confirmSession(req,res,()=>{called=true;});
 assert.equal(called,true);
 assert.equal(req.adminUser.username,"hawaowner");
 req.session.adminVersion=0;
 const bad=fakeRes(); called=false;
 await auth.confirmSession(req,bad,()=>{called=true;});
 assert.equal(bad.code,401);assert.equal(called,false);
});
test("Only owner passes staff-management guard",() => {
 const auth=staffAuthFactory({pool:{},bcrypt:fakeBcrypt});
 const res=fakeRes();let nexted=false;
 auth.requireOwner({adminUser:{role:"staff"}},res,()=>nexted=true);
 assert.equal(res.code,403);assert.equal(nexted,false);
 auth.requireOwner({adminUser:{role:"owner"}},fakeRes(),()=>nexted=true);
 assert.equal(nexted,true);
});
test("Account activity is recorded only for successful admin mutations",async () => {
 const calls=[]; const pool={query: async (...args)=>{calls.push(args);return{}}};
 const auth=staffAuthFactory({pool,bcrypt:fakeBcrypt});
 const events={}; const req={method:"POST",path:"/api/orders",originalUrl:"/api/orders",adminUser:admin};
 const res={statusCode:201,json(payload){return payload},once(name,cb){events[name]=cb;}};
 let nexted=false;
 auth.auditMiddleware(req,res,()=>nexted=true);
 assert.equal(nexted,true);
 res.json({order_id:47}); events.finish();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0][1].slice(3),["order.create","order","47"]);
 assert.ok(!JSON.stringify(calls).includes("password"));
});

test("First verified env login creates the owner exactly once", async () => {
 const oldUser=process.env.ADMIN_USERNAME, oldHash=process.env.ADMIN_PASSWORD_HASH;
 process.env.ADMIN_USERNAME="hawaowner";process.env.ADMIN_PASSWORD_HASH="hash";
 const calls=[];
 const client={
  query:async sql=>{
   calls.push(sql);
   if (/SELECT 1 FROM admin_users/.test(sql)) return {rowCount:0,rows:[]};
   if (/INSERT INTO admin_users/.test(sql)) return {rows:[admin],rowCount:1};
   return {rowCount:0,rows:[]};
  },release(){}
 };
 const pool={query:async()=>({rows:[]}),connect:async()=>client};
 try {
  const auth=staffAuthFactory({pool,bcrypt:fakeBcrypt});
  assert.equal((await auth.authenticate("hawaowner","correct")).role,"owner");
  assert.ok(calls.some(sql=>/pg_advisory_xact_lock/.test(sql)));
  assert.ok(calls.some(sql=>/COMMIT/.test(sql)));
 } finally {
  if (oldUser===undefined) delete process.env.ADMIN_USERNAME;else process.env.ADMIN_USERNAME=oldUser;
  if (oldHash===undefined) delete process.env.ADMIN_PASSWORD_HASH;else process.env.ADMIN_PASSWORD_HASH=oldHash;
 }
});
