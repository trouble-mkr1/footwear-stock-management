"use strict";
// Shared registration / password-recovery UI. Server owns verification state.
window.HawaOtp = (() => {
    async function post(route, body) {
        const response = await fetch(route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
        const data=await response.json().catch(()=>({}));
        if (!response.ok) throw new Error(data.error || "Unable to complete request. Please try again.");
        return data;
    }
    function phoneNumber(raw) {
        if (!/^[+0-9()\s-]+$/.test(raw.trim())) return null;
        let n=raw.replace(/\D/g,"");
        if(n.length===12 && n.startsWith("91")) n=n.slice(2);
        return /^[6-9]\d{9}$/.test(n)?n:null;
    }
    function setup({phone,container,purpose,onChange}) {
        container.classList.add("otp-controls");
        container.innerHTML=`<button type="button" class="outline-btn" data-send>Send OTP</button>
          <div class="otp-stage" data-stage hidden>
            <label for="customer-otp-code">Enter six-digit OTP</label>
            <input id="customer-otp-code" class="otp-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}">
            <button type="button" class="outline-btn" data-verify>Verify OTP</button>
          </div><p class="form-error" data-error role="alert"></p><p class="form-success" data-status role="status"></p>`;
        const send=container.querySelector("[data-send]"), verify=container.querySelector("[data-verify]"), code=container.querySelector("input"), stage=container.querySelector("[data-stage]"), error=container.querySelector("[data-error]"), status=container.querySelector("[data-status]");
        let challenge=null, verified=false, cooldown=0, expiry=0, busy=false, timer=null;
        function notify(){onChange(verified);}
        function update(){
            const left=Math.max(0,Math.ceil((cooldown-Date.now())/1000));
            send.disabled=busy || verified || left>0;
            send.textContent=verified?"Mobile verified":left>0?`Resend OTP in ${left}s`:challenge?"Resend OTP":"Send OTP";
            verify.disabled=busy || !challenge || verified;
            stage.hidden=!challenge || verified;
            if (!busy && expiry && Date.now()>=expiry) {challenge=null;verified=false;expiry=0;stage.hidden=true;send.disabled=busy||left>0;send.textContent=left>0?`Resend OTP in ${left}s`:"Send OTP";status.textContent="Verification expired. Please request a new OTP.";notify();}
        }
        function reset(){challenge=null;verified=false;expiry=0;code.value="";status.textContent="";error.textContent="";notify();update();}
        phone.addEventListener("input",reset);
        send.addEventListener("click",async()=>{
            const n=phoneNumber(phone.value);
            if(!n){error.textContent="Enter a valid Indian mobile number.";return;}
            busy=true;phone.readOnly=true;reset();update();
            try {
                const r=await post("/api/auth/otp/send",{phone:n,purpose});
                challenge=r.challenge_id;expiry=Date.now()+r.expires_in*1000;cooldown=Date.now()+r.retry_after*1000;
                status.textContent=r.message;update();code.focus();
            }catch(e){error.textContent=e.message;}
            finally{busy=false;phone.readOnly=false;update();}
        });
        verify.addEventListener("click",async()=>{
            error.textContent="";
            if(!/^\d{6}$/.test(code.value.trim())){error.textContent="Enter the six-digit OTP.";return;}
            busy=true;phone.readOnly=true;update();
            try{await post("/api/auth/otp/verify",{phone:phoneNumber(phone.value),purpose,challenge_id:challenge,otp:code.value.trim()});verified=true;expiry=Date.now()+300000;code.value="";status.textContent="Mobile number verified.";notify();}
            catch(e){error.textContent=e.message;}
            finally{busy=false;phone.readOnly=false;update();}
        });
        code.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();if(!verify.disabled)verify.click();}});
        timer=setInterval(update,1000);
        window.addEventListener("pagehide",()=>clearInterval(timer),{once:true});
        notify();update();
        return {proof:()=>verified && expiry>Date.now()?challenge:null,phone:()=>phoneNumber(phone.value)};
    }
    return {setup,post};
})();
