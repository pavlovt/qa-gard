import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, http } from './api.js';
import { m } from './paraglide/messages.js';
import { ApiError, explain } from './say.js';

// The dashboard runs only in a browser, and the client looks for one where it is made: in the import above.
vi.hoisted(() => {
	Object.assign(globalThis, { window: globalThis, document: {} });
});

/** A server that answers each path with what it is given, and counts what it is asked. */
function server(answers: Record<string, () => Response>) {
	const asked: string[] = [];
	const fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input, init);
		const path = new URL(request.url).pathname;
		asked.push(`${request.method} ${path}`);
		return answers[path]?.() ?? new Response(null, { status: 404 });
	};
	return { asked, fetch: fetch as typeof globalThis.fetch };
}

const assign = vi.fn();

beforeEach(async () => {
	vi.stubGlobal('location', { origin: 'http://dashboard.test', href: 'http://dashboard.test/', pathname: '/', assign });
	await http.invalidate();
});

afterEach(() => {
	vi.unstubAllGlobals();
	assign.mockClear();
});

describe('the calls of the dashboard', () => {
	it('give the data, and nothing of an empty answer', async () => {
		const { fetch } = server({
			'/api/projects': () => Response.json([{ id: 'a' }]),
			'/api/projects/a': () => new Response(null, { status: 204 }),
		});
		await expect(api(fetch).projects.list()).resolves.toEqual([{ id: 'a' }]);
		await expect(api(fetch).projects.remove('a')).resolves.toBeUndefined();
	});

	it('throw a refusal of the server with its status and its code', async () => {
		const { fetch } = server({ '/api/projects/a': () => Response.json({ code: 'flow_not_found' }, { status: 404 }) });
		const refused = await api(fetch)
			.projects.get('a')
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ApiError);
		expect(refused).toMatchObject({ status: 404, code: 'flow_not_found' });
		expect(assign).not.toHaveBeenCalled();
	});

	it('go to the login when the session has ended, but not from a call of signing in', async () => {
		const gone = () => Response.json({}, { status: 401 });
		const { asked, fetch } = server({ '/api/projects': gone, '/api/auth/login': gone });
		await expect(api(fetch).auth.login('a@b.c', 'wrong')).rejects.toMatchObject({ status: 401 });
		expect(assign).not.toHaveBeenCalled();
		await expect(api(fetch).projects.list()).rejects.toMatchObject({ status: 401 });
		expect(assign).toHaveBeenCalledWith('/login');
		// not sent again: there is no new session to send it with
		expect(asked).toEqual(['POST /api/auth/login', 'GET /api/projects']);
	});

	it('say the same of a refusal that a query meets', async () => {
		const { fetch } = server({ '/api/projects': () => Response.json({ code: 'flow_not_found' }, { status: 404 }) });
		// a query calls the client itself, not `call()`
		const met = await http('/projects', { fetch }).catch((error: unknown) => error);
		expect(met).toBeInstanceOf(ApiError);
		expect(met).toMatchObject({ status: 404, code: 'flow_not_found' });
	});

	it('say in the dashboard’s words that the server does not answer', async () => {
		const { fetch } = server({
			'/api/projects': () => {
				throw new TypeError('offline');
			},
		});
		const met = await api(fetch)
			.projects.list()
			.catch((error: unknown) => error);
		expect(explain(met)).toBe(m.server_down());
		expect(explain(new ApiError(409, { detail: 'taken' }))).toBe('taken');
	});

	it('keep nothing that a write made old, whatever its path', async () => {
		const { fetch } = server({
			'/api/projects': () => Response.json([]),
			'/api/groups/g/update': () => Response.json({}),
		});
		await api(fetch).projects.list();
		expect(await http.peek('/projects', { fetch })).toBeDefined();
		await api(fetch).groups.update('g');
		expect(await http.peek('/projects', { fetch })).toBeUndefined();
	});
});
