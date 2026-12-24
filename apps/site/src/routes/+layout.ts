import { dev } from '$app/env';

// A static site: every page is written out at build time. Not in development: there
// SvelteKit 3.7 makes a prerendered page wait for /_app/env.js, which the development
// server does not serve, so the page would never become interactive.
export const prerender = !dev;
// every page becomes <path>/index.html, which a static host serves for <path>/
export const trailingSlash = 'always';
