import type {
	AccountInfo,
	AttemptOutcome,
	Automation,
	Breaks,
	Cell,
	Flow,
	FlowHistory,
	Group,
	Job,
	JobEvent,
	JobStatus,
	Project,
	ProjectFiles,
	Spend,
	SuiteRun,
} from '@qa-gard/core';
import type { Device } from '@qa-gard/core/device';
import { type ClientOptions, createClient, ToriokiError } from 'torioki';
import { ApiError } from '#lib/say.js';
import { resolve } from '$app/paths';

type Fetch = typeof fetch;

/** The client of the dashboard: every call of the server goes through it. */
export const http = createClient({
	// a refusal is an `ApiError` to a call and to a query alike
	mapError: (error) => refused(error),
	baseURL: '/api',
	// A write changes more than its own path says: a job that starts shows in its project and in the groups.
	invalidates: ['/'],
	// the session ended while a page was open: back to the login, which is the only way on
	onUnauthorized: ({ request }) => {
		if (typeof location !== 'undefined' && !new URL(request.url).pathname.startsWith('/api/auth/')) {
			const login = resolve('/login');
			if (location.pathname !== login) location.assign(login);
		}
		return false;
	},
});

/**
 * What the dashboard says of a failed call: a refusal of the server as an `ApiError`, in the
 * reader's language. Anything else, such as no answer at all, is given as it is.
 */
const refused = (error: unknown) =>
	error instanceof ToriokiError && error.kind === 'http' && error.status !== undefined
		? new ApiError(error.status, error.data as ConstructorParameters<typeof ApiError>[1])
		: error;

/** Calls the server. An error answer is thrown as an `ApiError`. */
const call = <T>(fetcher: Fetch, path: string, init?: ClientOptions): Promise<T> =>
	http<T>(path, { ...init, fetch: fetcher });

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

const post = (body?: unknown): ClientOptions => ({
	method: 'POST',
	...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
});

/** A project with what a set of its runs may spend, in US dollars; null when there is no limit. */
export type LimitedProject = Project & { limit: number | null; automation: Automation };
export type ProjectDetails = {
	project: LimitedProject;
	files: ProjectFiles;
	jobs: Job[];
	/** The set of runs that started last, or null. */
	suite: SuiteRun | null;
	/** How the runs of each flow went lately, by the flow's id. */
	history: Record<string, FlowHistory>;
	/** Only for a flow group: what the list of all groups says about it. */
	group?: Group;
};
/** What a new flow group of a git project is made of. */
export type NewGroup = { projectId: string; name: string; branch: string; limit?: number; branchFlows: boolean };
/** Where the break attempts on a flow stand. */
export type BreakTable = {
	flow: Flow;
	breaks: Breaks | null;
	cells: Cell[];
	/** The last run of each variant, by the variant's id. */
	last: Record<string, { jobId: string; status: JobStatus; outcome: AttemptOutcome | null }>;
};
export type JobDetails = { job: Job; events: JobEvent[] };

/** What a role may let someone do beyond reading. The server's list: `apps/server/src/permissions.ts`. */
export type Permission =
	| 'people.manage'
	| 'projects.add'
	| 'projects.remove'
	| 'git.manage'
	| 'accounts.manage'
	| 'settings.manage'
	| 'flows.edit'
	| 'runs.start';
/** Someone who signs in to qa-gard itself. `role` is `admin`, `member`, `viewer` or a role made here. */
export type Person = { id: string; email: string; role: string };
/** One place an account is signed in. `current`: the one this request came with. */
export type SessionInfo = { id: string; expiresAt: string; current: boolean };
/** A line of the audit log. */
export type AuditEntry = { at: string; action: string; actor: string; subject?: string; address?: string };

/** A role: a name for a set of permissions. A built-in one cannot be changed. */
export type RoleInfo = { name: string; permissions: Permission[]; builtIn: boolean; users: number };
export type RoleList = { permissions: Permission[]; roles: RoleInfo[] };
export type PersonDetails = Person & { createdAt: string; twoFactor: boolean };
/** `required` is false when the server runs without sign-in; `user` is then the person at the machine. */
export type Session = {
	required: boolean;
	setupRequired: boolean;
	user: (Person & { permissions: Permission[] }) | null;
};
/** Whether the person of this session may do something. With sign-in off, everyone may do everything. */
export const can = (session: Session | null | undefined, permission: Permission) =>
	session?.user?.permissions.includes(permission) ?? false;
/** The end of a sign-in, or the step before it: a code from the authenticator app. */
export type SignedIn = { user: Person } | { twoFactor: true; ticket: string };
export type TwoFactorSetup = { secret: string; uri: string; qr: string | null };
export type TwoFactor = {
	enabled: boolean;
	enabledAt: string | null;
	backupCodes: number;
	setup: TwoFactorSetup | null;
};
export type OpenInvite = { id: string; email: string; role: string; reset: boolean; expiresAt: string };
/** A link for one person, shown once: only its maker can hand it over. */
export type InviteLink = { id: string; email: string; expiresAt: string; token: string };

/** `fetcher` is the `fetch` of a load function; elsewhere the default is right. */
export const api = (fetcher: Fetch = fetch) => ({
	status: () => call<{ executor: 'claude' | 'demo' }>(fetcher, '/status'),
	session: () => call<Session>(fetcher, '/session'),
	/** Signing in to qa-gard itself. The session is a cookie that scripts cannot read. */
	auth: {
		setup: (email: string, password: string) =>
			call<{ user: Person }>(fetcher, '/auth/setup', post({ email, password })),
		login: (email: string, password: string) => call<SignedIn>(fetcher, '/auth/login', post({ email, password })),
		code: (ticket: string, code: string) => call<{ user: Person }>(fetcher, '/auth/login/code', post({ ticket, code })),
		logout: () => call<void>(fetcher, '/auth/logout', post()),
		invite: (token: string) => call<{ email: string; reset: boolean }>(fetcher, at`/auth/invite/${token}`),
		accept: (token: string, password: string) => call<SignedIn>(fetcher, at`/auth/invite/${token}`, post({ password })),
		twoFactor: () => call<TwoFactor>(fetcher, '/auth/two-factor'),
		twoFactorSetup: () => call<TwoFactorSetup>(fetcher, '/auth/two-factor/setup', post()),
		twoFactorEnable: (code: string, password: string) =>
			call<{ backupCodes: string[] }>(fetcher, '/auth/two-factor/enable', post({ code, password })),
		twoFactorDisable: (code: string, password: string) =>
			call<void>(fetcher, '/auth/two-factor/disable', post({ code, password })),
	},
	people: {
		list: () => call<PersonDetails[]>(fetcher, '/users'),
		remove: (id: string) => call<void>(fetcher, at`/users/${id}`, { method: 'DELETE' }),
		reset: (id: string) => call<InviteLink>(fetcher, at`/users/${id}/reset`, post()),
		invites: () => call<OpenInvite[]>(fetcher, '/invites'),
		invite: (email: string, role: string) => call<InviteLink>(fetcher, '/invites', post({ email, role })),
		setRole: (id: string, role: string) =>
			call<PersonDetails>(fetcher, at`/users/${id}`, { ...post({ role }), method: 'PATCH' }),
		roles: () => call<RoleList>(fetcher, '/roles'),
		createRole: (name: string, permissions: Permission[]) =>
			call<RoleInfo>(fetcher, '/roles', post({ name, permissions })),
		updateRole: (name: string, permissions: Permission[]) =>
			call<RoleInfo>(fetcher, at`/roles/${name}`, { ...post({ permissions }), method: 'PUT' }),
		removeRole: (name: string) => call<void>(fetcher, at`/roles/${name}`, { method: 'DELETE' }),
		revoke: (id: string) => call<void>(fetcher, at`/invites/${id}`, { method: 'DELETE' }),
		/** Where the caller is signed in: browsers, and tokens of `pnpm mcp-token`. */
		sessions: () => call<SessionInfo[]>(fetcher, '/sessions'),
		endSession: (id: string) => call<void>(fetcher, at`/sessions/${id}`, { method: 'DELETE' }),
		/** Signs someone out everywhere. */
		signOut: (id: string) => call<void>(fetcher, at`/users/${id}/sessions`, { method: 'DELETE' }),
		/** What was changed lately, and by whom: the newest first. */
		audit: async (limit = 100) => (await call<{ entries: AuditEntry[] }>(fetcher, `/audit?limit=${limit}`)).entries,
	},
	projects: {
		list: () => call<Project[]>(fetcher, '/projects'),
		add: (path: string) => call<Project>(fetcher, '/projects', post({ path })),
		/** A git project: a repository qa-gard clones itself. Needs the permission for it. */
		addGit: (url: string, description: string) =>
			call<Project>(fetcher, '/projects/git', post({ url, ...(description ? { description } : {}) })),
		/** The names of the variables of a git project's app. The server never gives their values. */
		/** The branches a git project's repository has now. For who manages git projects. */
		branches: (id: string) => call<{ branches: string[] }>(fetcher, at`/projects/${id}/branches`),
		envNames: (id: string) => call<{ names: string[] }>(fetcher, at`/projects/${id}/env`),
		/** Replaces all variables; an empty text takes them away. */
		saveEnv: (id: string, text: string) =>
			call<{ names: string[] }>(fetcher, at`/projects/${id}/env`, { ...post({ text }), method: 'PUT' }),
		get: (id: string) => call<ProjectDetails>(fetcher, at`/projects/${id}`),
		spend: (id: string) => call<Spend>(fetcher, at`/projects/${id}/spend`),
		/** Sets what a set of runs may spend; null for no limit. Needs the permission for it. */
		setLimit: (id: string, limit: number | null) =>
			call<LimitedProject>(fetcher, at`/projects/${id}`, { ...post({ limit }), method: 'PATCH' }),
		/** Sets when the suite starts by itself (`schedule`) or where the end of a set is told (`notify`); null takes it away. */
		automate: (id: string, body: Record<string, unknown>) =>
			call<LimitedProject>(fetcher, at`/projects/${id}`, { ...post(body), method: 'PATCH' }),
		remove: (id: string) => call<void>(fetcher, at`/projects/${id}`, { method: 'DELETE' }),
		scan: (id: string) => call<Job>(fetcher, at`/projects/${id}/scan`, post()),
		explore: (id: string) => call<Job>(fetcher, at`/projects/${id}/explore`, post()),
		answer: (id: string, questionId: string, answer: string) =>
			call<void>(fetcher, at`/projects/${id}/questions/${questionId}/answer`, post({ answer })),
		/** Asks the model for a draft of a flow for a goal. Nothing is saved. */
		draft: (id: string, goal: string) =>
			call<{ flow: Flow; cost: number | null }>(fetcher, at`/projects/${id}/draft`, post({ goal })),
		propose: (id: string, changes: boolean) => call<Job>(fetcher, at`/projects/${id}/propose`, post({ changes })),
		saveDraft: (id: string, flow: unknown, goal?: string) =>
			call<Flow>(fetcher, at`/projects/${id}/drafts`, post({ flow, goal })),
		try: (id: string, flowId: string) => call<Job>(fetcher, at`/projects/${id}/drafts/${flowId}/try`, post()),
		accept: (id: string, flowId: string) => call<Flow>(fetcher, at`/projects/${id}/drafts/${flowId}/accept`, post()),
		reject: (id: string, flowId: string, reason?: string) =>
			call<void>(fetcher, at`/projects/${id}/drafts/${flowId}/reject`, post({ reason })),
		/** Saves a flow of the suite; with `draft`, the draft of that id is accepted as edited. */
		saveFlow: (id: string, flow: unknown, draft?: string) =>
			call<Flow>(fetcher, at`/projects/${id}/flows`, post({ flow, draft })),
		deleteFlow: (id: string, flowId: string) =>
			call<void>(fetcher, at`/projects/${id}/flows/${flowId}`, { method: 'DELETE' }),
		reviewed: (id: string, flowId: string) => call<void>(fetcher, at`/projects/${id}/flows/${flowId}/reviewed`, post()),
		breaks: (id: string, flowId: string) => call<BreakTable>(fetcher, at`/projects/${id}/flows/${flowId}/breaks`),
		writeBreaks: (id: string, flowId: string) => call<Job>(fetcher, at`/projects/${id}/flows/${flowId}/breaks`, post()),
		accounts: (id: string) => call<AccountInfo[]>(fetcher, at`/projects/${id}/accounts`),
		saveAccount: (
			id: string,
			role: string,
			account: { username: string; password?: string; totp?: string; email?: string },
		) => call<AccountInfo[]>(fetcher, at`/projects/${id}/accounts/${role}`, { ...post(account), method: 'PUT' }),
		removeAccount: (id: string, role: string) =>
			call<void>(fetcher, at`/projects/${id}/accounts/${role}`, { method: 'DELETE' }),
		/** Looks for bugs in the whole app, as a visitor or as `role`. What it finds becomes drafts. */
		huntApp: (id: string, turns: number, role?: string) =>
			call<Job>(fetcher, at`/projects/${id}/hunt`, post({ turns, ...(role ? { role } : {}) })),
		hunt: (id: string, flowId: string, turns: number) =>
			call<Job>(fetcher, at`/projects/${id}/flows/${flowId}/breaks/hunt`, post({ turns })),
		runBreaks: (id: string, flowId: string) =>
			call<{ started: number; first: Job | null }>(fetcher, at`/projects/${id}/flows/${flowId}/breaks/runs`, post()),
		runVariant: (id: string, flowId: string, variantId: string) =>
			call<Job>(fetcher, at`/projects/${id}/flows/${flowId}/breaks/${variantId}/runs`, post()),
		deleteVariant: (id: string, flowId: string, variantId: string) =>
			call<void>(fetcher, at`/projects/${id}/flows/${flowId}/breaks/${variantId}`, { method: 'DELETE' }),
		/** `device`: the screen to run on, a desktop when left out. */
		run: (id: string, flowId: string, device?: Device) =>
			call<Job>(
				fetcher,
				at`/projects/${id}/flows/${flowId}/runs${device && device !== 'desktop' ? `?device=${device}` : ''}`,
				post(),
			),
		/** Runs one flow several times over, to see whether its verdict is the same each time. */
		repeat: (id: string, flowId: string, times: number, device: Device = 'desktop') =>
			call<SuiteRun>(fetcher, at`/projects/${id}/flows/${flowId}/repeats`, post({ times, device })),
		/** Runs every flow of the suite, one after the other, on each of the screens named. */
		runSuite: (id: string, devices?: Device[], flows?: string[]) =>
			call<SuiteRun>(
				fetcher,
				at`/projects/${id}/suites`,
				post({ ...(devices ? { devices } : {}), ...(flows ? { flows } : {}) }),
			),
		suite: (id: string, suiteId: string) => call<SuiteRun>(fetcher, at`/projects/${id}/suites/${suiteId}`),
		/** `pause`, `resume` or `stop` of a set of runs. */
		controlSuite: (id: string, suiteId: string, verb: 'pause' | 'resume' | 'stop') =>
			call<void>(fetcher, at`/projects/${id}/suites/${suiteId}/${verb}`, post()),
	},
	/** Flow groups. What one does with its flows is asked for under `projects`, with its id. */
	groups: {
		list: () => call<Group[]>(fetcher, '/groups'),
		/** Adds a group and starts to prepare its checkout. */
		add: (group: NewGroup) => call<Group>(fetcher, '/groups', post(group)),
		remove: (id: string) => call<void>(fetcher, at`/groups/${id}`, { method: 'DELETE' }),
		/** Brings the checkout to the tip of the branch. */
		update: (id: string) => call<Job>(fetcher, at`/groups/${id}/update`, post()),
		config: (id: string) => call<{ text: string | null }>(fetcher, at`/groups/${id}/config`),
		saveConfig: (id: string, text: string) =>
			call<{ text: string }>(fetcher, at`/groups/${id}/config`, { ...post({ text }), method: 'PUT' }),
	},
	jobs: {
		get: (id: string) => call<JobDetails>(fetcher, at`/jobs/${id}`),
		pause: (id: string) => call<void>(fetcher, at`/jobs/${id}/pause`, post()),
		reword: (id: string, stepId: string, text: string) =>
			call<void>(fetcher, at`/jobs/${id}/steps/${stepId}`, post({ do: text })),
		resume: (id: string) => call<void>(fetcher, at`/jobs/${id}/resume`, post()),
		stop: (id: string) => call<void>(fetcher, at`/jobs/${id}/stop`, post()),
	},
});

/**
 * Follows a job: `onEvent` gets each event after `after`, and `onEnd` is called once the
 * job has ended. Returns a function that stops following.
 */
export function follow(jobId: string, after: number, onEvent: (event: JobEvent) => void, onEnd: () => void) {
	const source = new EventSource(`/api${at`/jobs/${jobId}/events`}?after=${after}`);
	// The browser connects again by itself after a break, and may then be sent an event a
	// second time: each is passed on once, in order.
	let last = after;
	source.onmessage = (message) => {
		let event: JobEvent;
		try {
			event = JSON.parse(message.data);
		} catch {
			return;
		}
		if (event.seq <= last) return;
		last = event.seq;
		onEvent(event);
	};
	source.addEventListener('end', () => {
		source.close();
		onEnd();
	});
	// the server refused, or is gone for good: the browser has given up, and so does the page
	source.onerror = () => {
		if (source.readyState === EventSource.CLOSED) onEnd();
	};
	return () => source.close();
}
