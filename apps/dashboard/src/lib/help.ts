import { m } from '#lib/paraglide/messages.js';

/**
 * The short explanations the dashboard shows in an info tip, one per term. The words are
 * in the message files (`help_<term>_label` and `help_<term>_text`); a term has the same
 * wording there and in its guide, so that the two never disagree.
 */
export const help = {
	flows: { label: m.help_flows_label, text: m.help_flows_text },
	steps: { label: m.help_steps_label, text: m.help_steps_text },
	checks: { label: m.help_checks_label, text: m.help_checks_text },
	model: { label: m.help_model_label, text: m.help_model_text },
	questions: { label: m.help_questions_label, text: m.help_questions_text },
	drafts: { label: m.help_drafts_label, text: m.help_drafts_text },
	never: { label: m.help_never_label, text: m.help_never_text },
	breaks: { label: m.help_breaks_label, text: m.help_breaks_text },
	accounts: { label: m.help_accounts_label, text: m.help_accounts_text },
	hunt: { label: m.help_hunt_label, text: m.help_hunt_text },
	coverage: { label: m.help_coverage_label, text: m.help_coverage_text },
	goals: { label: m.help_goals_label, text: m.help_goals_text },
	cost: { label: m.help_cost_label, text: m.help_cost_text },
} as const satisfies Record<string, { label: () => string; text: () => string }>;

export type HelpTopic = keyof typeof help;
