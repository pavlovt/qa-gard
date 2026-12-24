import type { DatabaseSync } from 'node:sqlite';

/**
 * Roles as sets of permissions, kept beside brace-auth's `users`, whose `role` column names
 * one. Nothing here knows qa-gard: the application says which permissions exist and which
 * roles are built in, and reads `permissionsOf(user.role)` where it guards a route. Written
 * so that it can move into brace-auth as it is.
 *
 * A built-in role is not stored and cannot be changed or deleted. A custom role is a row.
 * A role that no longer exists has no permissions, so an account left with one can only read.
 */
export type RoleInfo<P extends string = string> = {
	name: string;
	permissions: P[];
	builtIn: boolean;
	/** How many accounts have it. */
	users: number;
};

export type RolesOptions<P extends string> = {
	/** Every permission there is, in the order they are shown. */
	permissions: readonly P[];
	/** The roles that are always there. `'*'` is every permission, also one that is added later. */
	builtIn: Readonly<Record<string, readonly P[] | '*'>>;
};

export type RoleProblem =
	'role_name_invalid' | 'role_exists' | 'role_built_in' | 'role_not_found' | 'role_in_use' | 'permission_unknown';

/** Why a role could not be made, changed or deleted. */
export class RoleError extends Error {
	constructor(
		readonly code: RoleProblem,
		readonly params: Record<string, string> = {},
	) {
		super(code);
	}
}

/** A role's name: lower-case words with hyphens, so that it can stand in an address. */
export const roleName = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME = 40;

export type Roles<P extends string> = ReturnType<typeof createRoles<P>>;

export function createRoles<P extends string>(db: DatabaseSync, options: RolesOptions<P>) {
	db.exec(`create table if not exists roles (
		name text primary key,
		permissions text not null,
		created_at text not null
	)`);
	const known = new Set<string>(options.permissions);
	const builtIn = (name: string) => Object.hasOwn(options.builtIn, name);
	const fixed = (name: string): P[] => {
		const given = options.builtIn[name];
		return given === '*' ? [...options.permissions] : [...(given ?? [])];
	};
	/** In the order of the catalog, without what is not in it and without repeats. */
	const ordered = (permissions: readonly string[]) =>
		options.permissions.filter((permission) => permissions.includes(permission));
	const stored = (name: string): P[] | undefined => {
		const row = db.prepare('select permissions from roles where name = ?').get(name) as
			| { permissions: string }
			| undefined;
		if (!row) return undefined;
		try {
			return ordered(JSON.parse(row.permissions) as string[]);
		} catch {
			return [];
		}
	};
	const usersWith = (name: string) =>
		(db.prepare('select count(*) as n from users where role = ?').get(name) as { n: number }).n;
	const checked = (permissions: readonly string[]): P[] => {
		const unknown = permissions.find((permission) => !known.has(permission));
		if (unknown !== undefined) throw new RoleError('permission_unknown', { permission: unknown });
		return ordered(permissions);
	};

	return {
		/** Every permission there is. */
		permissions: options.permissions,

		has: (name: string) => builtIn(name) || stored(name) !== undefined,

		/** What an account with this role may do. Nothing, for a role that does not exist. */
		permissionsOf: (name: string): P[] => (builtIn(name) ? fixed(name) : (stored(name) ?? [])),

		/** The built-in roles first, then the custom ones by name. */
		list(): RoleInfo<P>[] {
			const rows = db.prepare('select name from roles order by name').all() as { name: string }[];
			return [
				...Object.keys(options.builtIn).map((name) => ({ name, permissions: fixed(name), builtIn: true })),
				...rows
					.filter((row) => !builtIn(row.name))
					.map((row) => ({ name: row.name, permissions: stored(row.name) ?? [], builtIn: false })),
			].map((role) => ({ ...role, users: usersWith(role.name) }));
		},

		create(name: string, permissions: readonly string[]): RoleInfo<P> {
			if (!roleName.test(name) || name.length > MAX_NAME) throw new RoleError('role_name_invalid', { role: name });
			if (builtIn(name) || stored(name) !== undefined) throw new RoleError('role_exists', { role: name });
			const kept = checked(permissions);
			db.prepare('insert into roles (name, permissions, created_at) values (?, ?, ?)').run(
				name,
				JSON.stringify(kept),
				new Date().toISOString(),
			);
			return { name, permissions: kept, builtIn: false, users: 0 };
		},

		/** Changes what a custom role may do. It holds at once for everyone who has the role. */
		update(name: string, permissions: readonly string[]): RoleInfo<P> {
			if (builtIn(name)) throw new RoleError('role_built_in', { role: name });
			if (stored(name) === undefined) throw new RoleError('role_not_found', { role: name });
			const kept = checked(permissions);
			db.prepare('update roles set permissions = ? where name = ?').run(JSON.stringify(kept), name);
			return { name, permissions: kept, builtIn: false, users: usersWith(name) };
		},

		/** Deletes a custom role that nobody has. `inUse`: what else may still name it, such as an open invite. */
		remove(name: string, inUse: (name: string) => boolean = () => false) {
			if (builtIn(name)) throw new RoleError('role_built_in', { role: name });
			if (stored(name) === undefined) throw new RoleError('role_not_found', { role: name });
			if (usersWith(name) > 0 || inUse(name)) throw new RoleError('role_in_use', { role: name });
			db.prepare('delete from roles where name = ?').run(name);
		},
	};
}
