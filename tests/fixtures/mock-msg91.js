"use strict";
// Loaded ONLY by the dedicated local integration-test process, never by the production server.
const {randomUUID}=require('node:crypto');
if(process.env.NODE_ENV!=='test'||!/_test$/.test(process.env.DB_NAME||'')||process.env.MSG91_AUTH_KEY!=='integration-mock-key') throw new Error('Mock MSG91 may only run in isolated integration tests.');
const realFetch=globalThis.fetch, requests=new Map(), tokens=new Map();
globalThis.fetch=async (url,options)=>{
    if(!String(url).startsWith('https://api.msg91.com/api/v5/widget/')) return realFetch(url,options);
    const endpoint=String(url).split('/').at(-1), body=JSON.parse(options.body);
    const reply=(type,message)=>new Response(JSON.stringify({type,message}),{status:200,headers:{'Content-Type':'application/json'}});
    if(endpoint==='sendOtp'){const id=randomUUID();requests.set(id,body.identifier);return reply('success',id);}
    if(endpoint==='verifyOtp'){
        if(body.otp!=='654321'||!requests.has(body.reqId))return reply('error','Invalid OTP');
        const id=randomUUID();tokens.set(id,requests.get(body.reqId));requests.delete(body.reqId);return reply('success',id);
    }
    if(endpoint==='verifyAccessToken'){
        const id=body['access-token'];if(!tokens.has(id))return reply('error','Invalid token');
        const phone=tokens.get(id);tokens.delete(id);return reply('success',phone);
    }
    throw new Error('Unexpected mock endpoint');
};
