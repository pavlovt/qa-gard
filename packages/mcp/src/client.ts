import type {
	Device,
	FlowHistory,
	AccountInfo,
	AttemptOutcome,
	Breaks,
	Cell,
	Flow,
	Group,
	Job,
	JobEvent,
	JobStatus,
	Project,
	ProjectFiles,
	SuiteRun,
} from '@qa-gard/core';

/** The screen of a run, as the end of its address. */
const on = (device?: Device) => (device && device !== 'desktop' ? `?device=${device}` : '');

/**
 * A path of the API with every value in it made safe for a path: a name with a slash, a
 * question mark in it stays one segment, and `..` is refused. A value that starts with `?` is a query
 * that was written here, and is left as it is.
 */
export const at = (parts: TemplateStringsArray, ...values: (string | number)[]) =>
	parts.reduce((path, part, index) => {
		const value = String(values[index - 1]);
		// however it is written, a URL takes a segment of dots for "the folder above": no id is one
		if (value === '.' || value === '..') throw new RangeError(`'${value}' is not an id`);
		return `${path}${value.startsWith('?') || value === '' ? value : encodeURIComponent(value)}${part}`;
	});

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type ClientOptions = {
	/** The server's address, without `/api`: `http://127.0.0.1:4310`. */
	url: string;
	/** A token of `pnpm mcp-token`. Not needed when the server runs with `QA_GARD_AUTH=off`. */
	token?: string;
	/** A test gives the app's own `fetch`. */
	fetch?: Fetch;
	/** How long a call may take, in ms. Every call of the API answers at once: a job is asked about, not waited for. */
	timeout?: number;
};

/** A refusal of the server, or no answer from it, in words a model can act on. */
export class ApiError extends Error {
	constructor(
		readonly status: number,
		/** The server's code for the refusal, such as `flow_not_found`; `unreachable` when nothing answered. */
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

export type ProjectDetails = {
	/** `limit`: what a set of its runs may spend, in US dollars; null when there is no limit. */
	project: Project & { limit: number | null };
	files: ProjectFiles;
	jobs: Job[];
	/** The set of runs that started last, or null. */
	suite: SuiteRun | null;
	history?: Record<string, FlowHistory>;
	/** Only for a flow group. */
	group?: Group;
};
export type JobDetails = { job: Job; events: JobEvent[] };
export type BreakTable = {
	flow: Flow;
	breaks: Breaks | null;
	cells: Cell[];
	/** The last run of each variant, by the variant's id. */
	last: Record<string, { jobId: string; status: JobStatus; outcome: AttemptOutcome | null }>;
};
export type Session = { required: boolean; setupRequired: boolean; user: { email: string; role: string } | null };

/** The calls to a running qa-gard server that the tools are made of. */
/** An address as an error may say it: what it says goes to the model, so a name and a password in it stay out. */
const shown = (url: string) => {
	try {
		const parsed = new URL(url);
		parsed.username = '';
		parsed.password = '';
		parsed.search = '';
		return parsed.href;
	} catch {
		return 'the address in QA_GARD_URL';
	}
};

export function createClient({ url, token, fetch: fetcher = fetch, timeout = 60_000 }: ClientOptions) {
	const base = `${url.replace(/\/+$/, '')}/api`;

	async function send(path: string, init: RequestInit = {}): Promise<Response> {
		let response: Response;
		try {
			response = await fetcher(`${base}${path}`, {
				...init,
				// a server that took the connection and says nothing must not hold a tool for ever
				signal: init.signal
					? AbortSignal.any([init.signal, AbortSignal.timeout(timeout)])
					: AbortSignal.timeout(timeout),
				headers: { ...init.headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
			});
		} catch (error) {
			throw new ApiError(
				0,
				'unreachable',
				`No qa-gard server answers at ${shown(url)} (${error instanceof Error ? error.message : String(error)}). Start it with \`pnpm start\` in the qa-gard folder, or set QA_GARD_URL.`,
			);
		}
		if (response.ok) return response;
		const problem = (await response.json().catch(() => null)) as Record<string, unknown> | null;
		const code = String(problem?.code ?? problem?.error ?? response.status);
		if (response.status === 401) {
			throw new ApiError(
				401,
				code,
				token
					? 'The qa-gard server does not accept QA_GARD_TOKEN: it is wrong or has expired. `pnpm mcp-token <email>` in the qa-gard folder prints a new one.'
					: 'The qa-gard server needs a sign-in. Set QA_GARD_TOKEN to what `pnpm mcp-token <email>` prints in the qa-gard folder.',
			);
		}
		const detail = problem?.detail ?? problem?.title ?? response.statusText;
		throw new ApiError(
			response.status,
			code,
			`${code}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`,
		);
	}

	async function call<T>(path: string, init?: RequestInit): Promise<T> {
		const response = await send(path, init);
		if (response.status === 204) return undefined as T;
		try {
			return (await response.json()) as T;
		} catch (error) {
			// a proxy or another program at the address answers with a page, or stops in the middle
			throw new ApiError(
				response.status,
				'bad_answer',
				`What answers at ${shown(url)} did not give the answer of a qa-gard server (${error instanceof Error ? error.message : String(error)}). Check QA_GARD_URL.`,
			);
		}
	}

	const post = (body?: unknown): RequestInit => ({
		method: 'POST',
		...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
	});

	return {
		url,
		status: () => call<{ executor: string }>('/status'),
		session: () => call<Session>('/session'),
		projects: {
			list: () => call<Project[]>('/projects'),
			add: (path: string) => call<Project>('/projects', post({ path })),
			get: (id: string) => call<ProjectDetails>(at`/projects/${id}`),
			scan: (id: string) => call<Job>(at`/projects/${id}/scan`, post()),
			explore: (id: string) => call<Job>(at`/projects/${id}/explore`, post()),
			propose: (id: string, changes: boolean) => call<Job>(at`/projects/${id}/propose`, post({ changes })),
			answer: (id: string, question: string, answer: string) =>
				call<void>(at`/projects/${id}/questions/${question}/answer`, post({ answer })),
			draft: (id: string, goal: string) =>
				call<{ flow: Flow; cost: number | null }>(at`/projects/${id}/draft`, post({ goal })),
			saveDraft: (id: string, flow: unknown, goal?: string) =>
				call<Flow>(at`/projects/${id}/drafts`, post({ flow, goal })),
			try: (id: string, flow: string, device?: Device) =>
				call<Job>(at`/projects/${id}/drafts/${flow}/try${on(device)}`, post()),
			accept: (id: string, flow: string) => call<Flow>(at`/projects/${id}/drafts/${flow}/accept`, post()),
			reject: (id: string, flow: string, reason?: string) =>
				call<void>(at`/projects/${id}/drafts/${flow}/reject`, post({ reason })),
			run: (id: string, flow: string, device?: Device) =>
				call<Job>(at`/projects/${id}/flows/${flow}/runs${on(device)}`, post()),
			repeat: (id: string, flow: string, times: number, device?: Device) =>
				call<SuiteRun>(at`/projects/${id}/flows/${flow}/repeats`, post({ times, ...(device ? { device } : {}) })),
			runSuite: (id: string, flows?: string[], devices?: Device[]) =>
				call<SuiteRun>(
					at`/projects/${id}/suites`,
					post({ ...(flows ? { flows } : {}), ...(devices ? { devices } : {}) }),
				),
			suite: (id: string, suite: string) => call<SuiteRun>(at`/projects/${id}/suites/${suite}`),
			pauseSuite: (id: string, suite: string) => call<void>(at`/projects/${id}/suites/${suite}/pause`, post()),
			resumeSuite: (id: string, suite: string) => call<void>(at`/projects/${id}/suites/${suite}/resume`, post()),
			stopSuite: (id: string, suite: string) => call<void>(at`/projects/${id}/suites/${suite}/stop`, post()),
			accounts: (id: string) => call<AccountInfo[]>(at`/projects/${id}/accounts`),
			spend: (id: string) =>
				call<{ total: number | null; today: number | null; days: { day: string; cost: number | null }[] }>(
					at`/projects/${id}/spend`,
				),
			breaks: (id: string, flow: string) => call<BreakTable>(at`/projects/${id}/flows/${flow}/breaks`),
			writeBreaks: (id: string, flow: string) => call<Job>(at`/projects/${id}/flows/${flow}/breaks`, post()),
			huntApp: (id: string, turns: number, role?: string) =>
				call<Job>(at`/projects/${id}/hunt`, post({ turns, ...(role ? { role } : {}) })),
			hunt: (id: string, flow: string, turns: number) =>
				call<Job>(at`/projects/${id}/flows/${flow}/breaks/hunt`, post({ turns })),
			runBreaks: (id: string, flow: string, device?: Device) =>
				call<{ started: number; first: Job | null; set: string | null }>(
					at`/projects/${id}/flows/${flow}/breaks/runs${on(device)}`,
					post(),
				),
			runVariant: (id: string, flow: string, variant: string, device?: Device) =>
				call<Job>(at`/projects/${id}/flows/${flow}/breaks/${variant}/runs${on(device)}`, post()),
		},
		/** The flow groups of all git projects. */
		groups: {
			list: () => call<Group[]>('/groups'),
			/** Brings the group's checkout to the tip of its branch. A job. */
			update: (id: string) => call<Job>(at`/groups/${id}/update`, post()),
		},
		jobs: {
			get: (id: string) => call<JobDetails>(at`/jobs/${id}`),
			reword: (id: string, step: string, text: string) => call<void>(at`/jobs/${id}/steps/${step}`, post({ do: text })),
			stop: (id: string) => call<void>(at`/jobs/${id}/stop`, post()),
			pause: (id: string) => call<void>(at`/jobs/${id}/pause`, post()),
			resume: (id: string) => call<void>(at`/jobs/${id}/resume`, post()),
			/** A screenshot a job kept, as base64, with the kind of picture the server says it is. */
			screenshot: async (id: string, file: string) => {
				const response = await send(at`/jobs/${id}/artifacts/${file}`);
				const said = response.headers.get('content-type')?.split(';')[0]?.trim();
				// A picture goes into the conversation whole. What answers may not be the server it is
				// taken for, and a file of many megabytes would fill the conversation or the memory.
				const most = 5 * 1024 * 1024;
				const tooLarge = () =>
					new ApiError(response.status, 'too_large', `The file ${file} is larger than 5 MB: it is not shown.`);
				if (Number(response.headers.get('content-length') ?? 0) > most) {
					await response.body?.cancel().catch(() => {});
					throw tooLarge();
				}
				const bytes = Buffer.from(await response.arrayBuffer());
				if (bytes.length > most) throw tooLarge();
				return {
					image: bytes.toString('base64'),
					mimeType: said?.startsWith('image/') ? said : 'image/jpeg',
				};
			},
		},
	};
}

export type Client = ReturnType<typeof createClient>;
