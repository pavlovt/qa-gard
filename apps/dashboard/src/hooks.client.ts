import type { HandleClientError } from '@sveltejs/kit';
import { ApiError } from '#lib/say.js';

/**
 * What the error page is given when a page could not load. A refusal of the server keeps its
 * words and its status, so that a project that was deleted reads as "not there" and not as a fault.
 */
export const handleError: HandleClientError = ({ error, message }) =>
	error instanceof ApiError ? { message: error.message, status: error.status, said: true } : { message };
