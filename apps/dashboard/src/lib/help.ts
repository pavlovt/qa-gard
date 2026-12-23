/**
 * The short explanations the dashboard shows in an info tip, one per term. A term has the
 * same wording here and in its guide, so that the two never disagree.
 */
export const help = {
	flows: {
		label: 'About flows',
		text: 'A flow is one user journey through the tested app: a goal, steps in plain words, and checks. The checks alone decide whether a run passes. Each flow is a file in the .qa-gard/flows folder of the repository.',
	},
} as const satisfies Record<string, { label: string; text: string }>;

export type HelpTopic = keyof typeof help;
