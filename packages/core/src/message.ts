/**
 * Everything qa-gard itself says to people is a code with parameters, never a sentence:
 * the dashboard turns it into words in the reader's language. Each code has a message
 * named `msg_<code>` in the dashboard, and a test there fails when one is missing.
 */
export const messageCodes = [
	// how a run ended
	'step_not_done',
	'app_unreachable',
	'server_restarted',
	'unexpected',
	// starting the tested app, for a config with `start`
	'app_starting',
	'app_ready',
	'app_exited',
	'app_not_answering',
	'app_left_running',
	'app_address_taken',
	'setup_failed',
	'setup_timeout',
	'schedule_needs_limit',
	'reset_running',
	'reset_failed',
	'reset_timeout',
	'reset_not_test_environment',
	// the test inbox, for a config with `login.inbox`
	'inbox_port_in_use',
	'inbox_not_listening',
	// what an executor reports in place of the model
	'step_gave_up',
	'check_gave_up',
	'demo_step',
	'demo_check',
	// what a scan or an exploration reports as it goes
	'scan_listed',
	'scan_read',
	'scan_searched',
	'scan_refused',
	'scan_saved',
	'scan_gave_up',
	'explore_fact',
	'explore_flow',
	'explore_gave_up',
	'explore_no_account',
	'explore_needs_test_environment',
	'explore_login_failed',
	'explore_walk_failed',
	'model_said',
	'propose_goals',
	'propose_flagged',
	'propose_gave_up',
	'draft_gave_up',
	// logging in before a run
	'login_done',
	'login_failed',
	// the generic oracles, and what a break job reports
	'oracle_ok',
	'oracle_server_error',
	'oracle_page_error',
	'oracle_blank_page',
	'oracle_endless_spinner',
	'oracle_sideways_scroll',
	'breaks_variant',
	'breaks_skipped',
	'breaks_saved',
	'breaks_gave_up',
	'hunt_finding',
	'hunt_done',
	'hunt_drafts',
	// a try of a draft waits for a failed step to be reworded
	'step_waiting',
	'step_reworded',
	// the spending limit of a set of runs
	'limit_reached',
	'limit_price_unknown',
	'limit_not_run',
	// git projects, and preparing the checkout of a flow group
	'git_url_invalid',
	'git_failed',
	'branch_not_found',
	'prepare_fetched',
	'prepare_checkout',
	'prepare_reset',
	'prepare_setup',
	'prepare_setup_done',
	'prepare_failed',
	// what the server answers to a request it refuses
	'groups_need_data',
	'group_exists',
	'group_not_ready',
	'group_busy',
	'group_start_missing',
	'group_setup_due',
	'group_delete_failed',
	'project_has_groups',
	'not_a_group',
	'not_a_git_project',
	'env_invalid',
	'project_not_found',
	'not_a_folder',
	'project_exists',
	'config_missing',
	'config_invalid',
	'flow_not_found',
	'job_not_found',
	'job_not_running',
	'screenshot_not_found',
	'question_not_found',
	'draft_not_found',
	'flow_invalid',
	'checks_unconfirmed',
	'step_not_waiting',
	'variant_not_found',
	'suite_not_found',
	'suite_running',
	'suite_not_running',
	'path_not_absolute',
	'flow_file_invalid',
	'host_not_allowed',
	'app_model_invalid',
	'model_key_refused',
	'model_rate_limited',
	'model_overloaded',
	'model_prompt_too_long',
	'stopped_not_run',
	'sign_in_off',
	'schedule_not_for_git',
	'account_missing',
	'account_no_password',
	'role_not_declared',
	'account_invalid',
	'account_from_environment',
	'not_test_environment',
	'not_a_git_repository',
	'flow_exists',
	'draft_exists',
	'job_running',
	'no_api_key',
	// the people who sign in to qa-gard
	'user_not_found',
	'notify_no_address',
	'too_many_starts',
	'session_not_found',
	'user_exists',
	'invite_not_found',
	'cannot_remove_yourself',
	// the roles of those people
	'role_not_found',
	'role_exists',
	'role_in_use',
	'role_built_in',
	'role_name_invalid',
	'role_last_admin',
	'role_beyond_yours',
	'permission_unknown',
	// what signing in refuses: the codes of brace-auth
	'invalid',
	'invalid_credentials',
	'invalid_code',
	'login_expired',
	'too_many_attempts',
	'setup_done',
	'email_taken',
	'not_found',
	'unauthorized',
	'already_enabled',
	'not_enabled',
	'no_setup',
	'sign_in_again',
	'cross_site',
] as const;

export type MessageCode = (typeof messageCodes)[number];
export type MessageParams = Record<string, string | number>;
export type Message = { code: MessageCode; params?: MessageParams };

/**
 * Words for people. A string was written by the model or comes from the tested app, and
 * is shown as it is; a `Message` is qa-gard's own, and is translated.
 */
export type Text = string | Message;

export const message = (code: MessageCode, params?: MessageParams): Message => (params ? { code, params } : { code });

/** An error that knows its message, for an executor to end a run with. */
export class CodedError extends Error {
	constructor(
		readonly code: MessageCode,
		readonly params?: MessageParams,
	) {
		super(`${code}${params ? ` ${JSON.stringify(params)}` : ''}`);
	}

	get asMessage() {
		return message(this.code, this.params);
	}
}
