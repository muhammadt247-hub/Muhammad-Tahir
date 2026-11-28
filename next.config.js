// Plain JavaScript on purpose: Hostinger wraps this file in its own config, and with a .ts file the Next 16 build fails there.

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // do not tell visitors which framework runs the site
  poweredByHeader: false,
  typescript: {
    // Type errors now STOP a deploy, so a broken build never goes live. (All old errors were fixed.)
    ignoreBuildErrors: false,
  },
  // Allow access to remote image placeholder.
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '**.ftcdn.net',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '**.adobe.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
  transpilePackages: ['motion'],
  async headers() {
    return [
      // Security headers for every response (pages, API and files)
      {
        source: '/:path*',
        headers: [
          // only HTTPS for a year once a browser has seen the site
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          // no other website may show this site inside a frame (stops clickjacking)
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; base-uri 'self'; form-action 'self'; object-src 'none'" },
          // the browser must not guess file types (stops disguised uploads running as scripts)
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          // other sites only see the domain we came from, not the full address
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // the site never uses camera, microphone, location, payments or USB
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        ],
      },
      {
        source: '/((?!_next/static|_next/image|favicon.ico).*)',
        headers: [
          { key: 'Cache-Control', value: 'private, no-cache, no-store, max-age=0, must-revalidate' },
          { key: 'Vary', value: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Url' },
        ],
      },
    ];
  },
  // Next 16 uses Turbopack by default; package.json runs dev and build with --webpack so this block still applies.
  webpack: (config, {isServer, dev}) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        fs: false,
        module: false,
        path: false,
        crypto: false,
        stream: false,
        constants: false,
      };
    }
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    return config;
  },
};

module.exports = nextConfig;
