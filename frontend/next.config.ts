import type {NextConfig} from 'next';
import { codecovNextJSWebpackPlugin } from "@codecov/nextjs-webpack-plugin";
import os from 'os';
import { assertNoE2EFlagsInProduction } from './lib/e2e-mode';

// Production builds and servers must never bundle test doubles.
if (process.env.NODE_ENV === 'production') {
  assertNoE2EFlagsInProduction('next.config');
}

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  // HSTS only where production is served over HTTPS.
  ...(process.env.NODE_ENV === 'production'
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }]
    : []),
];


// Dynamically retrieve all IPv4 addresses of this machine to allow HMR from mobile devices on any network.
const getLocalDevOrigins = (): string[] => {
  const origins = ['localhost:3000', 'localhost', '127.0.0.1:3000', '127.0.0.1'];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4') {
        origins.push(net.address);
        origins.push(`${net.address}:3000`);
      }
    }
  }
  return origins;
};

const nextConfig: NextConfig = {
  reactStrictMode: true,
  allowedDevOrigins: getLocalDevOrigins(),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: '/settings',
        destination: '/investments/settings',
        permanent: false,
      },
    ];
  },
  // Use webpack-based build (Turbopack default in Next.js 16 is incompatible
  // with the custom webpack config needed for Codecov bundle analysis).
  turbopack: {
    root: __dirname,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  // Allow access to remote image placeholder.
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**', // This allows any path under the hostname
      },
    ],
  },
  // In Vercel environments, Vercel natively packages serverless functions and does not use standalone output.
  // Standalone mode is only needed for self-hosted Docker builds.
  output: process.env.VERCEL === '1' ? undefined : 'standalone',
  experimental: {
    serverActions: {
      bodySizeLimit: '5mb',
    },
  },
  transpilePackages: ['motion'],
  // Strip console logs from client-side production bundle
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error'], // Keep console.error for critical errors
    } : false,
  },
  webpack: (config, options) => {
    const { dev, isServer } = options;

    // 1. HMR config for local agent editing sandbox
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = { ignored: /.*/ };
    }

    // 2. Webpack caching & logging configurations
    if (config.cache && typeof config.cache === 'object') {
      (config.cache as Record<string, unknown>).maxMemoryGenerations = 0;
    }
    config.infrastructureLogging = { level: 'error' };

    // 3. Mock/stub node modules for browser build to satisfy Edge Runtime requirements
    if (!isServer) {
      config.resolve = config.resolve || {};
      config.resolve.fallback = {
        ...config.resolve.fallback,
        process: false,
      };
    }

    // Solusi: Statically polyfill process.version for Supabase compilation warnings in Vercel Edge Runtime
    config.plugins.push(
      new options.webpack.DefinePlugin({
        'process.version': JSON.stringify('v20.0.0'),
      })
    );

    // 4. Inject Codecov Bundle Analysis Webpack Plugin in production
    if (!dev && !isServer && process.env.CODECOV_TOKEN) {
      config.plugins.push(
        codecovNextJSWebpackPlugin({
          enableBundleAnalysis: true,
          bundleName: "fintrack-frontend",
          uploadToken: process.env.CODECOV_TOKEN,
          webpack: options.webpack,
          telemetry: false,
        })
      );
    }

    return config;
  },
};

export default nextConfig;
