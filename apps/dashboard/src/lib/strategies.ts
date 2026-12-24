import type { StrategyGroup, StrategyId } from '@qa-gard/core/breaks';
import { m } from '#lib/paraglide/messages.js';

/** The name of each break strategy, in the reader's language. */
const names: Record<StrategyId, () => string> = {
	'input-empty': m.strategy_input_empty,
	'input-boundary': m.strategy_input_boundary,
	'input-too-long': m.strategy_input_too_long,
	'input-wrong-type': m.strategy_input_wrong_type,
	'input-script': m.strategy_input_script,
	'sequence-skip': m.strategy_sequence_skip,
	'sequence-double-submit': m.strategy_sequence_double_submit,
	'sequence-back': m.strategy_sequence_back,
	'sequence-refresh': m.strategy_sequence_refresh,
	'sequence-deep-link': m.strategy_sequence_deep_link,
	'state-missing-need': m.strategy_state_missing_need,
	'state-stale': m.strategy_state_stale,
	'state-other-tab': m.strategy_state_other_tab,
	'state-expired-session': m.strategy_state_expired_session,
	'role-visitor': m.strategy_role_visitor,
	'role-wrong': m.strategy_role_wrong,
	'environment-slow': m.strategy_environment_slow,
	'environment-failed-request': m.strategy_environment_failed_request,
	'environment-offline': m.strategy_environment_offline,
};
const groups: Record<StrategyGroup, () => string> = {
	input: m.group_input,
	sequence: m.group_sequence,
	state: m.group_state,
	role: m.group_role,
	environment: m.group_environment,
};

export const strategyName = (id: StrategyId) => names[id]();
export const groupName = (group: StrategyGroup) => groups[group]();
