import { braceml } from '@braceml/svelte';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// a host that serves the site from a folder (GitHub Pages: /qa-gard) sets BASE_PATH
const base = (process.env.BASE_PATH ?? '') as '' | `/${string}`;
const origin = ':protocol://:domain(.*)::port?';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			// braceml() must run before vitePreprocess so <script lang="ts"> keeps working
			preprocess: [braceml(), vitePreprocess()],
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true),
			},
			adapter: adapter({ fallback: '404.html' }),
			// absolute paths, because localizeHref() cannot localize the relative ones resolve() returns
			paths: { base, relative: false },
		}),
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			emitTsDeclarations: true,
			// a static site can only take the language from the URL
			strategy: ['url', 'baseLocale'],
			trailingSlash: 'always',
			// English has no prefix. A new language gets a line here, with its tag after the base path:
			//   ['es', `${origin}${base}/es/:path(.*)?`],
			urlPatterns: [
				{
					pattern: `${origin}${base}/:path(.*)?`,
					localized: [
						['en', `${origin}${base}/:path(.*)?`],
					],
				},
			],
		}),
	],
	// the guides, the changelog and the measurements are read from the repository root
	server: { fs: { allow: ['../..'] } },
});
