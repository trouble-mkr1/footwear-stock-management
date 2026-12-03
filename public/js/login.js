"use strict";
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const loginButton = document.getElementById("login-button");
if (new URLSearchParams(window.location.search).get("signup") === "success") {
    document.getElementById("login-success").textContent = "Account created! Please log in.";
}
loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    loginError.textContent = "";
    loginButton.disabled = true;
    loginButton.textContent = "Logging in...";
    try {
        const response = await fetch("/api/auth/login", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                username: document.getElementById("username").value.trim(),
                password: document.getElementById("password").value
            })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Login failed.");
        window.location.replace(data.redirect === "/customer" ? "/customer" : "/");
    } catch (error) {
        loginError.textContent = error.message;
        loginButton.disabled = false;
        loginButton.textContent = "Login";
    }
});

if (new URLSearchParams(window.location.search).get("reset") === "success") {
    document.getElementById("login-success").textContent = "Password reset! Please log in with your new password.";
}
fetch("/api/auth/otp/config", {cache:"no-store"}).then(r=>r.ok?r.json():{}).then(config=>{
    document.getElementById("signup-link").classList.toggle("hidden",config.signup!==true);
    document.getElementById("forgot-password-link").classList.toggle("hidden",config.reset!==true);
}).catch(()=>{});
