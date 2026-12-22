# Security headers for the static app. Proxied /api and /mcp responses keep
# the server's own (apps/server/src/middleware/securityHeaders.ts), so they are
# not set twice. The mic stays allowed for voice ordering.
add_header X-Content-Type-Options "nosniff" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header X-Frame-Options "DENY" always;
add_header Permissions-Policy "microphone=(self), camera=(), geolocation=()" always;
