/**
 * Security headers middleware for Alba Finance.
 * Adds HSTS, anti-iframe (X-Frame-Options + CSP frame-ancestors), nosniff,
 * Permissions-Policy (camera allowed on self for KYC selfie), COOP, and CSP
 * calibrated to keep Firebase Auth (redirect/popup + /__/auth proxy) and
 * Firebase App Check (reCAPTCHA v3) working cleanly.
 */

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://apis.google.com https://accounts.google.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://*.googleusercontent.com https://*.gstatic.com https://www.google.com",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.firebaseapp.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firebaseappcheck.googleapis.com https://www.google.com https://www.gstatic.com https://www.recaptcha.net",
  "frame-src 'self' https://fifth-ability-d7cdj.firebaseapp.com https://accounts.google.com https://www.google.com https://www.recaptcha.net",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com https://fifth-ability-d7cdj.firebaseapp.com",
];

export const CONTENT_SECURITY_POLICY = CSP_DIRECTIVES.join('; ');

export function securityHeadersMiddleware(req, res, next) {
  // Always enforce HSTS and MIME sniffing protection
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // Do not override Firebase Auth reverse-proxy headers on /__/auth or /__/firebase
  // so Firebase Auth's own handler HTML/iframe works identically to Firebase Hosting.
  if (req.path.startsWith('/__/auth') || req.path.startsWith('/__/firebase')) {
    next();
    return;
  }

  // SAMEORIGIN allows Firebase Auth's same-origin /__/auth/iframe while blocking external framing
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);

  next();
}
