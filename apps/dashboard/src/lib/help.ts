/**
 * The short explanations the dashboard shows in an info tip, one per term. A term has the
 * same wording here and in its guide, so that the two never disagree.
 */
export const help = {
	flows: {
		label: 'About flows',
		text: 'A flow is one user journey through the tested app: a goal, steps in plain words, and checks. The checks alone decide whether a run passes. Each flow is a file in the .qa-gard/flows folder of the repository.',
	},
	steps: {
		label: 'About steps',
		text: 'A step is one action in plain words. The model works out what to click and type, and does it in a real browser. A step that cannot be done ends the run as failed, before any check.',
	},
	checks: {
		label: 'About checks',
		text: 'A check is one thing that must be true when the steps are done. The model looks at the page, decides, and says what it saw. The checks alone decide the verdict, and a check the model could not decide has not passed.',
	},
} as const satisfies Record<string, { label: string; text: string }>;

export type HelpTopic = keyof typeof help;
