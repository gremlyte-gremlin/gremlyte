import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // The app does not use next/image; disabling the optimizer removes that attack surface.
  images: { unoptimized: true },
  async redirects() { // System became Infra
    return [{ source: '/system', destination: '/infra', permanent: false }];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        // 'unsafe-inline' on script/style: Next's inline bootstrap scripts, no nonces in place.
        { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        // Not no-referrer: that makes browsers send `Origin: null` on form POSTs, which the CSRF check rejects (broke login).
        { key: 'Referrer-Policy', value: 'same-origin' },
      ],
    }];
  },
};

export default nextConfig;
