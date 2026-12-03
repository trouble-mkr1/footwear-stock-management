"use strict";
const resetForm=document.getElementById("reset-form"), resetButton=document.getElementById("reset-button"), resetError=document.getElementById("reset-error"), passwords=document.getElementById("reset-passwords"), password=document.getElementById("reset-password"), confirm=document.getElementById("reset-confirm");
const resetOtp=HawaOtp.setup({phone:document.getElementById("reset-phone"),container:document.getElementById("otp-controls"),purpose:"reset",onChange:verified=>{passwords.hidden=!verified;password.disabled=confirm.disabled=resetButton.disabled=!verified;if(!verified){password.value=confirm.value="";}}});
resetForm.addEventListener("submit",async e=>{
    e.preventDefault();resetError.textContent="";
    if(!resetOtp.proof()){resetError.textContent="Verify your phone number first.";return;}
    if(password.value!==confirm.value || new TextEncoder().encode(password.value).length>72){resetError.textContent="Enter matching passwords, at most 72 UTF-8 bytes.";return;}
    resetButton.disabled=true;
    try{await HawaOtp.post("/api/auth/password/reset",{phone:resetOtp.phone(),challenge_id:resetOtp.proof(),password:password.value,confirm_password:confirm.value});window.location.replace("/?reset=success");}
    catch(e){resetError.textContent=e.message;resetButton.disabled=!resetOtp.proof();}
});
