"use strict";
const signupForm = document.getElementById("signup-form");
const signupError = document.getElementById("signup-error");
const signupSuccess = document.getElementById("signup-success");
const signupButton = document.getElementById("signup-button");
const signupOtp = HawaOtp.setup({phone:document.getElementById("signup-phone"),container:document.getElementById("otp-controls"),purpose:"signup",onChange:verified=>{signupButton.disabled=!verified;}});
signupForm.addEventListener("submit", async event => {
    event.preventDefault();
    signupError.textContent = "";
    signupSuccess.textContent = "";
    if (!signupOtp.proof()) { signupError.textContent="Verify your mobile number first."; return; }
    const password = document.getElementById("signup-password").value;
    if (password !== document.getElementById("signup-confirm").value) {
        signupError.textContent = "Passwords do not match.";
        return;
    }
    if (new TextEncoder().encode(password).length > 72) { signupError.textContent="Password must not exceed 72 UTF-8 bytes."; return; }
    const gst = document.getElementById("signup-gst").value.trim().toUpperCase();
    if (gst && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gst)) {
        signupError.textContent = "Enter a valid 15-character GSTIN, or leave it blank.";
        return;
    }
    signupButton.disabled = true;
    signupButton.textContent = "Creating account...";
    try {
        const response = await fetch("/api/auth/signup", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                name: document.getElementById("signup-name").value.trim(),
                phone: signupOtp.phone(),
                challenge_id: signupOtp.proof(),
                confirm_password: document.getElementById("signup-confirm").value,
                shop_name: document.getElementById("signup-shop").value.trim(),
                address: document.getElementById("signup-address").value.trim(),
                gst_number: document.getElementById("signup-gst").value.trim().toUpperCase(),
                password
            })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Unable to sign up.");
        signupForm.reset();
        window.location.replace("/?signup=success");
    } catch (error) {
        signupError.textContent = error.message;
    } finally {
        signupButton.disabled = !signupOtp.proof();
        signupButton.textContent = "Create Account";
    }
});
