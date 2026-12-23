import { braceml } from '@braceml/svelte';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// in development the dashboard and the server run on different ports; /api goes to the server
	server: { proxy: { '/api': process.env.QA_GARD_API_URL ?? 'http://127.0.0.1:4310' } },
	plugins: [
		tailwindcss(),
		sveltekit({
			// braceml() must run before vitePreprocess so <script lang="ts"> keeps working
			preprocess: [braceml(), vitePreprocess()],
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true),
			},
			// a single-page app: every page is drawn in the browser from /api
			adapter: adapter({ fallback: 'index.html' }),
		}),
		// the reader's language: their own choice, then the browser's, then English
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			emitTsDeclarations: true,
			strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
		}),
	],
});
