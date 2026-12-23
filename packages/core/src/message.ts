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
	// what an executor reports in place of the model
	'step_gave_up',
	'check_gave_up',
	'demo_step',
	'demo_check',
	// what the server answers to a request it refuses
	'project_not_found',
	'not_a_folder',
	'project_exists',
	'config_missing',
	'config_invalid',
	'flow_not_found',
	'job_not_found',
	'job_not_running',
	'screenshot_not_found',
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
