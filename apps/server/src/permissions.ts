import { Roles } from 'hinojs';

/**
 * What a signed-in person may do beyond reading. Reading is everyone's: a project, its flows,
 * its runs and their results are open to whoever signs in. Each of these is checked where a
 * route says `@Can(...)`.
 */
export const permissions = [
	/** Inviting and removing people, giving them a role, and making the roles. */
	'people.manage',
	/** Registering a folder of this machine as a project: its `config.yml` says which commands run. */
	'projects.add',
	/** Forgetting a project that is a folder: nothing on disk is lost with it. */
	'projects.remove',
	/** Git projects and their flow groups: adding, updating, deleting, their config and their app's environment. */
	'git.manage',
	/** The test accounts of a tested app. */
	'accounts.manage',
	/** What qa-gard keeps about a project: description, spending limit, schedule, notification. */
	'settings.manage',
	/** Flows, drafts, break attempts and the answers to the scan's questions. */
	'flows.edit',
	/** Everything that starts a job, and so spends: runs, sets, scans, exploring, hunts, drafting. */
	'runs.start',
] as const;
export type Permission = (typeof permissions)[number];

/** The role that may do everything. The first account has it, and one account always does. */
export const ADMIN = 'admin';
/** The role of an invite that names none. */
export const MEMBER = 'member';

/**
 * The roles that are always there. `member` works with the flows and runs them; `viewer`
 * reads. Anything between or beside them is a custom role.
 */
export const builtInRoles: Record<string, readonly Permission[] | '*'> = {
	[ADMIN]: '*',
	[MEMBER]: ['projects.remove', 'flows.edit', 'runs.start'],
	viewer: [],
};

/** The route is for those whose role has this permission. */
export const Can = (permission: Permission) => Roles(permission);
