/* ==========================================================================
   Digital House Tax System v6 - Portal Configuration
   ==========================================================================
   - GOOGLE_CLIENT_ID: Add your OAuth 2.0 Web Client ID for live Google Sign-In
     on http://localhost or https://. Leave empty if disabled.
   - API_URL:
       * Local XAMPP (same server): "../backend/api.php"
       * Vercel + Render split deploy: "https://YOUR-RENDER-APP.onrender.com/api.php"
   - SANDBOX_TEST_OTP: Sandbox gateway verification code for demonstrations.
   ========================================================================== */

window.APP_CONFIG = {
  GOOGLE_CLIENT_ID: "",
  API_URL: "../backend/api.php",
  SANDBOX_TEST_OTP: "1234",
};
