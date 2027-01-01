<script lang="ts">
	// A documentation page with the layout that the documentation of every project has: the header of
	// pavlovt.github.io, the navigation with the search on the left, the page beside it. The styles and
	// the search are the site's own (style.css, docs.css, search.js), so the projects look the same.
	import { onMount, type Snippet } from 'svelte';

	type Link = { href: string; label: string; current?: boolean; sub?: boolean };
	type Group = { title: string; links: Link[]; search?: boolean; turns?: boolean };
	type Language = { code: string; name: string; href: string; current: boolean };

	let {
		project,
		name,
		groups,
		languages = [],
		themeLabel = 'Switch the theme',
		menuLabel = 'Documentation pages',
		onToggle,
		children,
	}: {
		/** The folder of the project under projects/ on the site. */
		project: string;
		name: string;
		groups: Group[];
		languages?: Language[];
		themeLabel?: string;
		menuLabel?: string;
		onToggle: () => void;
		children: Snippet;
	} = $props();

	const site = 'https://pavlovt.github.io';
	const projects = [
		['CCDV-F Handbook', 'ccdv-f-handbook'],
		['Compiled Books', 'compiled-books'],
		['BraceML', 'braceml'],
		['brace-cms', 'brace-cms'],
		['brace-auth', 'brace-auth'],
		['Kvesto', 'kvesto'],
		['re-runes', 're-runes'],
		['novel-review', 'novel-review'],
		['Hino', 'hino'],
		['qa-gard', 'qa-gard'],
		['torioki', 'torioki'],
		['claude-plugins', 'claude-plugins'],
	];

	// the previous and the next page, among the groups that are pages to read in order
	let pages = $derived(groups.filter((group) => group.turns).flatMap((group) => group.links));
	let at = $derived(pages.findIndex((link) => link.current));
	let previous = $derived(at > 0 ? pages[at - 1] : undefined);
	let next = $derived(at >= 0 ? pages[at + 1] : undefined);

	// the search is added once the page is taken over, so that the framework does not meet nodes it did not make
	onMount(() => {
		if (document.querySelector('script[data-docs-search]')) return;
		const script = document.createElement('script');
		script.src = `${site}/search.js`;
		script.dataset.docsSearch = '';
		document.head.append(script);
	});
</script>

<template lang="braceml">
	svelte:head {
		link rel=stylesheet href="{site}/style.css?v=8"
		link rel=stylesheet href="{site}/docs.css?v=1"
	}

	snippet menu() {
		each groups as group (group.title) {
			p '{group.title}'
			ul data-search={group.search === false ? 'off' : undefined} {
				each group.links as link (link.href) {
					li class={[link.sub && 'sub']} {
						a href={link.href} aria-current={link.current ? 'page' : undefined} '{link.label}'
					}
				}
			}
		}
	}

	header class=site-header {
		div class=wrap {
			a class=brand href="{site}/" 'pavlovt'
			nav {
				a href="{site}/" 'Home'
				each projects as [label, folder] (folder) {
					a href="{site}/projects/{folder}/" aria-current={folder === project ? 'page' : undefined} '{label}'
				}
				a href=https://github.com/pavlovt 'GitHub'
			}
			div class=header-tools {
				if languages.length {
					div class=languages {
						each languages as language (language.code) {
							a href={language.href} hreflang={language.code} lang={language.code} aria-current={language.current} data-sveltekit-reload '{language.name}'
						}
					}
				}
				button type=button class=theme-toggle onclick={onToggle} aria-label={themeLabel} {
					span class=to-dark {
						svg viewBox="0 0 24 24" aria-hidden=true { path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" }
					}
					span class=to-light {
						svg viewBox="0 0 24 24" aria-hidden=true {
							circle cx=12 cy=12 r=4
							path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
						}
					}
				}
			}
		}
	}

	div class="wrap docs" data-app {
		div class=docs-search-narrow
		details class=docs-menu {
			summary '{menuLabel}'
			@render menu()
		}
		nav class=docs-side aria-label="Documentation" {
			div class=docs-search-slot
			@render menu()
		}
		main {
			@render children()
			if previous || next {
				nav class=turns {
					if previous { a href={previous.href} '← {previous.label}' } else { span }
					if next { a href={next.href} 'Next: {next.label}' }
				}
			}
		}
	}

	footer class=site-footer {
		div class=wrap {
			a href="{site}/projects/{project}/" '← {name}'
		}
	}
</template>
