"use strict";
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {indianPhone,validPassword,createProvider}=require('../server/customer-otp');
const root=path.resolve(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
test('Indian phone canonicalization keeps local and country-code forms identical',()=>{
    for(const s of ['9876543210','+91 98765 43210','919876543210']) assert.equal(indianPhone(s),'9876543210');
    for(const s of ['1234567890','+44 9876543210','98765432100','abc',null,9876543210]) assert.equal(indianPhone(s),null);
});
test('New customer passwords respect the bcrypt 72-byte boundary',()=>{
    assert.equal(validPassword('1234567'),false);assert.equal(validPassword('12345678'),true);
    assert.equal(validPassword('a'.repeat(72)),true);assert.equal(validPassword('a'.repeat(73)),false);
    assert.equal(validPassword('é'.repeat(37)),false);
});
test('MSG91 calls use server key and verify the identifier returned by the provider',async()=>{
    const calls=[];const provider=createProvider({authkey:'test-key',widgetId:'test-widget',fetchImpl:async(url,options)=>{
        calls.push([url,JSON.parse(options.body),options.headers]);
        return json({type:'success',message:['request-id','access-token','919876543210'][calls.length-1]});
    }});
    const id=await provider.send('9876543210');assert.equal(id,'request-id');
    await provider.verify(id,'654321','9876543210');
    assert.deepEqual(calls.map(c=>c[0].split('/').at(-1)),['sendOtp','verifyOtp','verifyAccessToken']);
    assert.deepEqual(calls[0][1],{widgetId:'test-widget',identifier:'919876543210'});
    assert.deepEqual(calls[1][1],{widgetId:'test-widget',reqId:'request-id',otp:'654321'});
    assert.deepEqual(calls[2][1],{'access-token':'access-token'});
    assert.ok(calls.every(c=>c[2].authkey==='test-key'));
});
test('Provider errors do not count as verified even when HTTP status is 200',async()=>{
    const provider=createProvider({fetchImpl:async()=>json({type:'error',message:'Invalid OTP'})});
    await assert.rejects(provider.verify('id','123456','9876543210'),e=>e.statusCode===400);
});
test('Provider identifier mismatch fails closed',async()=>{
    let count=0;const provider=createProvider({fetchImpl:async()=>json({type:'success',message:++count===1?'token':'919876543211'})});
    await assert.rejects(provider.verify('id','123456','9876543210'),e=>e.statusCode===400);
});
test('Provider outages and unexpected payloads fail closed without leaking details',async()=>{
    for(const fetchImpl of [async()=>{throw new Error('secret');},async()=>json({type:'success',message:'id'},500),async()=>json({type:'success'})]){
        const provider=createProvider({fetchImpl});
        await assert.rejects(provider.send('9876543210'),e=>e.statusCode===503&&!e.message.includes('secret'));
    }
});
test('OTP database migration is additive and preserves historical business data',()=>{
    const sql=read('database/migrations/009_customer_otp.sql');
    assert.match(sql,/ADD COLUMN IF NOT EXISTS auth_version/);assert.match(sql,/CREATE TABLE IF NOT EXISTS customer_otp_challenges/);
    assert.doesNotMatch(sql,/\b(?:TRUNCATE|DROP TABLE|DELETE FROM)\b/i);
});
test('Signup consumes phone-bound proof and password recovery atomically revokes sessions',()=>{
    const auth=read('server/customer-otp.js'),server=read('server/server.js');
    assert.match(auth,/browser_key=\$2 AND purpose=\$3 AND phone=\$4/);
    assert.match(auth,/verified_at IS NOT NULL\s+AND consumed_at IS NULL AND expires_at>now\(\)/);
    assert.match(auth,/attempts<5/);assert.match(auth,/pg_advisory_xact_lock/);
    assert.match(auth,/auth_version=auth_version\+1/);assert.match(auth,/DELETE FROM user_sessions/);
    assert.match(server,/customerOtp\.consume\(client,req,"signup",phone\)/);
    assert.match(server,/customerOtp\.signupEnabled\(\)/);
    assert.match(server,/Number\(r\.rows\[0\]\.auth_version\) !== req\.session\.customerVersion/);
});
test('Public authentication pages load local scripts and do not embed provider credentials',()=>{
    for(const file of ['public/login.html','public/signup.html','public/forgot-password.html']){
        const html=read(file);
        for(const m of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(\/[^" ]+)"/g)) assert.ok(fs.existsSync(path.join(root,'public',m[1])),m[1]);
        assert.doesNotMatch(html,/authkey|MSG91_AUTH_KEY/i);
    }
    assert.match(read('public/js/customer-otp.js'),/\/api\/auth\/otp\/verify/);
    assert.doesNotMatch(read('public/js/customer-otp.js'),/authkey|api\.msg91\.com/);
});
