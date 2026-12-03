"use strict";
const { randomUUID, createHash } = require('node:crypto');

function indianPhone(raw) {
    if (typeof raw !== 'string' || !/^[+0-9()\s-]+$/.test(raw.trim())) return null;
    const digits = raw.replace(/\D/g, '');
    const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
    return /^[6-9][0-9]{9}$/.test(local) ? local : null;
}
function validPassword(value) {
    return typeof value === 'string' && value.length >= 8 && Buffer.byteLength(value, 'utf8') <= 72;
}
function otpError(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }
const unavailable = () => otpError(503, 'Mobile verification is temporarily unavailable. Please try again later.');
const invalidProof = () => otpError(400, 'Verify your mobile number again before continuing.');
const keyFor = req => createHash('sha256').update(req.sessionID).digest('hex');
const validId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function createProvider({ authkey, widgetId, fetchImpl = globalThis.fetch }) {
    async function call(endpoint, body) {
        let response, data;
        try {
            response = await fetchImpl(`https://api.msg91.com/api/v5/widget/${endpoint}`, {
                method: 'POST', headers: { authkey, 'Content-Type': 'application/json' },
                body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: 'error'
            });
            data = await response.json();
        } catch (_) { throw unavailable(); }
        if (!response.ok) {
            if (endpoint === 'verifyOtp' && response.status === 400) throw otpError(400,'Incorrect or expired OTP.');
            throw unavailable();
        }
        if (data?.type !== 'success' || typeof data.message !== 'string' || !data.message) {
            if (endpoint === 'verifyOtp') throw otpError(400, 'Incorrect or expired OTP.');
            throw unavailable();
        }
        return data.message;
    }
    return {
        send: phone => call('sendOtp', { widgetId, identifier: `91${phone}` }),
        async verify(requestId, otp, phone) {
            const token = await call('verifyOtp', { widgetId, reqId: requestId, otp });
            const verified = await call('verifyAccessToken', { 'access-token': token });
            if (indianPhone(verified) !== phone) throw invalidProof();
        }
    };
}
function createCustomerOtp({ pool, bcrypt, provider = createProvider({authkey:process.env.MSG91_AUTH_KEY,widgetId:process.env.MSG91_WIDGET_ID}) }) {
    const { rateLimit } = require('express-rate-limit');
    const configured = () => process.env.CUSTOMER_OTP_ENABLED === 'true' && Boolean(process.env.MSG91_AUTH_KEY && process.env.MSG91_WIDGET_ID);
    const signupEnabled = () => configured() && process.env.CUSTOMER_SIGNUP_ENABLED === 'true';
    const enabledFor = purpose => purpose === 'signup' ? signupEnabled() : purpose === 'reset' && configured();
    const limit = (windowMs, max) => rateLimit({windowMs,limit:max,standardHeaders:true,legacyHeaders:false,message:{error:'Too many requests. Please try again later.'}});
    async function transaction(fn) {
        const client = await pool.connect();
        try { await client.query('BEGIN'); const result = await fn(client); await client.query('COMMIT'); return result; }
        catch (e) { await client.query('ROLLBACK').catch(()=>{}); throw e; }
        finally { client.release(); }
    }
    function respondError(res, e) {
        if (!e.statusCode) console.error('Customer verification database error:', e.code || e.name);
        return res.status(e.statusCode || 500).json({error:e.statusCode ? e.message : 'Unable to complete verification. Please try again.'});
    }
    async function findCustomer(client, phone) {
        const result = await client.query(`SELECT id, auth_version FROM customers WHERE regexp_replace(phone,'[^0-9]','','g') IN ($1,$2)`, [phone,`91${phone}`]);
        return result.rows.length === 1 ? result.rows[0] : null;
    }
    async function anyCustomer(client, phone) {
        return (await client.query(`SELECT 1 FROM customers WHERE regexp_replace(phone,'[^0-9]','','g') IN ($1,$2) LIMIT 1`,[phone,`91${phone}`])).rowCount > 0;
    }
    async function reserve(req, phone, purpose) {
        const id = randomUUID(), browser = keyFor(req);
        // Serialize SMS reservations across all replicas, including failures. No network call holds the lock.
        return transaction(async client => {
            await client.query('SELECT pg_advisory_xact_lock(8927152)');
            await client.query("DELETE FROM customer_otp_challenges WHERE created_at < now() - interval '2 days'");
            const stats = (await client.query(`SELECT count(*) FILTER (WHERE created_at > now()-interval '1 day') AS daily,
                count(*) FILTER (WHERE phone=$1 AND created_at > now()-interval '1 hour') AS phone_hour,
                count(*) FILTER (WHERE phone=$1 AND created_at > now()-interval '1 day') AS phone_day,
                count(*) FILTER (WHERE phone=$1 AND created_at > now()-interval '60 seconds') AS cooldown
                FROM customer_otp_challenges`,[phone])).rows[0];
            const budget = Number(process.env.OTP_DAILY_LIMIT || 100);
            if (!Number.isSafeInteger(budget) || budget < 1 || Number(stats.daily) >= budget || Number(stats.phone_hour)>=5 || Number(stats.phone_day)>=10 || Number(stats.cooldown)>0) {
                throw otpError(429,'Too many OTP requests. Please wait before trying again.');
            }
            const customer = purpose === 'reset' ? await findCustomer(client, phone) : null;
            // For signup of an existing number or reset of an unknown number return an indistinguishable challenge, without sending SMS.
            const shouldSend = purpose === 'signup' ? !(await anyCustomer(client,phone)) : Boolean(customer);
            await client.query(`UPDATE customer_otp_challenges SET consumed_at=now()
                WHERE browser_key=$1 AND purpose=$2 AND consumed_at IS NULL`,[browser,purpose]);
            await client.query(`INSERT INTO customer_otp_challenges(id,browser_key,purpose,phone,customer_id,customer_version)
                VALUES($1,$2,$3,$4,$5,$6)`,[id,browser,purpose,phone,customer?.id ?? null,customer?.auth_version ?? null]);
            return {id,shouldSend};
        });
    }
    async function consume(client, req, purpose, phone) {
        if (!enabledFor(purpose) || !validId(req.body?.challenge_id)) throw invalidProof();
        const result = await client.query(`UPDATE customer_otp_challenges SET consumed_at=now()
            WHERE id=$1 AND browser_key=$2 AND purpose=$3 AND phone=$4 AND verified_at IS NOT NULL
            AND consumed_at IS NULL AND expires_at>now() RETURNING customer_id,customer_version`,
            [req.body.challenge_id,keyFor(req),purpose,phone]);
        if (!result.rowCount) throw invalidProof();
        return result.rows[0];
    }
    function registerRoutes(app) {
        app.get('/api/auth/otp/config', (req,res) => {
            res.set('Cache-Control','no-store');
            res.json({signup:signupEnabled(),reset:configured()});
        });
        app.post('/api/auth/otp/send',limit(60*60*1000,20),async (req,res)=>{
            const purpose=req.body?.purpose, phone=indianPhone(req.body?.phone);
            if (!enabledFor(purpose)) return res.status(503).json({error:'Mobile verification is not available yet.'});
            if (!phone) return res.status(400).json({error:'Enter a valid Indian mobile number.'});
            try {
                const {id,shouldSend}=await reserve(req,phone,purpose);
                // Persist the anonymous session before returning the challenge; never send its secret to the browser.
                req.session.otpStarted=true;
                await new Promise((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
                if (shouldSend) {
                    const requestId=await provider.send(phone);
                    await pool.query('UPDATE customer_otp_challenges SET provider_request_id=$1 WHERE id=$2 AND consumed_at IS NULL',[requestId,id]);
                }
                res.json({challenge_id:id,expires_in:300,retry_after:60,message:'If this number is eligible, an OTP has been sent.'});
            } catch(e) { respondError(res,e); }
        });
        app.post('/api/auth/otp/verify',limit(15*60*1000,60),async(req,res)=>{
            const purpose=req.body?.purpose, phone=indianPhone(req.body?.phone), otp=req.body?.otp, id=req.body?.challenge_id;
            if (!enabledFor(purpose)) return res.status(503).json({error:'Mobile verification is not available yet.'});
            if (!phone || !validId(id) || typeof otp!=='string' || !/^\d{6}$/.test(otp)) return res.status(400).json({error:'Enter the six-digit OTP.'});
            try {
                const claimed=await pool.query(`UPDATE customer_otp_challenges SET attempts=attempts+1
                    WHERE id=$1 AND browser_key=$2 AND purpose=$3 AND phone=$4 AND attempts<5
                    AND expires_at>now() AND consumed_at IS NULL AND verified_at IS NULL RETURNING provider_request_id`,[id,keyFor(req),purpose,phone]);
                if (!claimed.rows[0]?.provider_request_id) throw otpError(400,'Incorrect or expired OTP. Request a new OTP if needed.');
                await provider.verify(claimed.rows[0].provider_request_id,otp,phone);
                const saved=await pool.query(`UPDATE customer_otp_challenges SET verified_at=now(), expires_at=now()+interval '5 minutes',provider_request_id=NULL
                    WHERE id=$1 AND consumed_at IS NULL AND expires_at>now() AND verified_at IS NULL RETURNING id`,[id]);
                if (!saved.rowCount) throw invalidProof();
                res.json({verified:true,message:'Mobile number verified.'});
            } catch(e) { respondError(res,e); }
        });
        app.post('/api/auth/password/reset',limit(15*60*1000,10),async(req,res)=>{
            if (!configured()) return res.status(503).json({error:'Password recovery is not available yet.'});
            const phone=indianPhone(req.body?.phone), password=req.body?.password;
            if (!phone || !validPassword(password) || password!==req.body?.confirm_password) return res.status(400).json({error:'Enter matching passwords of at least 8 characters and at most 72 UTF-8 bytes.'});
            try {
                // Hash only after validating proof in the transaction. Reset is atomic with proof consumption.
                await transaction(async client=>{
                    const proof=await consume(client,req,'reset',phone);
                    if (!proof.customer_id) throw invalidProof();
                    const hash=await bcrypt.hash(password,12);
                    const updated=await client.query(`UPDATE customers SET password_hash=$1,auth_version=auth_version+1,phone_verified_at=now()
                        WHERE id=$2 AND auth_version=$3 AND regexp_replace(phone,'[^0-9]','','g') IN ($4,$5) RETURNING id`,[hash,proof.customer_id,proof.customer_version,phone,`91${phone}`]);
                    if (!updated.rowCount) throw invalidProof();
                    await client.query(`DELETE FROM user_sessions WHERE sess->>'role'='customer' AND sess->>'customerId'=$1`,[String(proof.customer_id)]);
                });
                res.json({message:'Password reset successfully. Please log in again.'});
            } catch(e) { respondError(res,e); }
        });
    }
    return {registerRoutes,signupEnabled,configured,consume,transaction,anyCustomer,respondError};
}
module.exports={indianPhone,validPassword,createProvider,createCustomerOtp};
