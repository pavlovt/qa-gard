import { Controller, Delete, Get, HttpCode, type Input, inject, Patch, Post, Public, Put } from 'hinojs';
import { Auth } from 'hinojs/auth';
import type { Context } from 'hono';
import { z } from 'zod';
import { AuditLog } from './audit.js';
import { Accounts, CurrentUser } from './auth.js';
import { Env } from './env.js';
import { PeopleService } from './people.service.js';
import { Can, MEMBER } from './permissions.js';
import { roleName } from './roles.js';

const byId = { params: z.object({ id: z.uuid() }) };
const role = z.string().regex(roleName).max(40);
const invite = {
	body: z.object({
		email: z.email().trim().toLowerCase().max(254),
		role: role.default(MEMBER),
	}),
};
const setRole = { ...byId, body: z.object({ role }) };
const sessionId = z.string().regex(/^[0-9a-f]{16}$/);
const ownSession = { params: z.object({ sessionId }) };
const session = { params: z.object({ id: z.uuid(), sessionId }) };
const permissions = z.array(z.string().min(1).max(100)).max(100);
const newRole = { body: z.object({ name: z.string().trim().toLowerCase().min(1).max(40), permissions }) };
const byName = { params: z.object({ name: role }) };
const latest = { query: z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }) };
const changeRole = { ...byName, body: z.object({ permissions }) };

/** What the dashboard asks first: whether it has to sign in, and who is signed in. */
@Controller('session')
export class SessionController {
	private auth = inject(Auth);
	private people = inject(PeopleService);
	private required = inject(Env).QA_GARD_AUTH === 'on';

	@Public()
	@Get('')
	async get(_input: Input, c: Context) {
		return {
			/** False when sign-in is turned off: there is no login page to show. */
			required: this.required,
			/** No account exists yet: the first person makes the admin's. */
			setupRequired: this.required && this.people.empty,
			/** With `permissions`: what this person's role lets them do. */
			user: (await this.auth.find(c, CurrentUser)) ?? null,
		};
	}
}

/** Where the caller is signed in: every browser, and every token of `pnpm mcp-token`. Anyone may end their own. */
@Controller('sessions')
export class OwnSessionController {
	private people = inject(PeopleService);
	private accounts = inject(Accounts);

	@Get('')
	list(_input: Input, c: Context) {
		return this.people.sessions(CurrentUser.get(c).id, this.accounts.tokenOf(c));
	}

	@Delete(':sessionId', ownSession)
	@HttpCode(204)
	async end({ params }: Input<typeof ownSession>, c: Context) {
		const me = CurrentUser.get(c);
		await this.people.endSessions(me.id, me, params.sessionId);
	}
}

/** The people who sign in to qa-gard. Everyone sees who they are; who manages people invites, removes and gives roles. */
@Controller('users')
export class UserController {
	private people = inject(PeopleService);

	@Get('')
	list() {
		return this.people.list();
	}

	@Can('people.manage')
	@Patch(':id', setRole)
	setRole({ params, body }: Input<typeof setRole>, c: Context) {
		return this.people.setRole(params.id, body.role, CurrentUser.get(c));
	}

	@Can('people.manage')
	@Delete(':id', byId)
	@HttpCode(204)
	async remove({ params }: Input<typeof byId>, c: Context) {
		await this.people.remove(params.id, CurrentUser.get(c));
	}

	/** Where someone is signed in: browsers and tokens. */
	@Can('people.manage')
	@Get(':id/sessions', byId)
	sessions({ params }: Input<typeof byId>, c: Context) {
		return this.people.sessionsOf(params.id, CurrentUser.get(c));
	}

	/** Signs someone out everywhere: every browser and every token. */
	@Can('people.manage')
	@Delete(':id/sessions', byId)
	@HttpCode(204)
	async endSessions({ params }: Input<typeof byId>, c: Context) {
		await this.people.endSessions(params.id, CurrentUser.get(c));
	}

	@Can('people.manage')
	@Delete(':id/sessions/:sessionId', session)
	@HttpCode(204)
	async endSession({ params }: Input<typeof session>, c: Context) {
		await this.people.endSessions(params.id, CurrentUser.get(c), params.sessionId);
	}

	/** A link that lets someone set a new password. */
	@Can('people.manage')
	@Post(':id/reset', byId)
	reset({ params }: Input<typeof byId>, c: Context) {
		return this.people.reset(params.id, CurrentUser.get(c));
	}
}

@Controller('invites')
@Can('people.manage')
export class InviteController {
	private people = inject(PeopleService);

	@Get('')
	list() {
		return this.people.openInvites();
	}

	@Post('', invite)
	create({ body }: Input<typeof invite>, c: Context) {
		return this.people.invite(body.email, body.role, CurrentUser.get(c));
	}

	@Delete(':id', byId)
	@HttpCode(204)
	async revoke({ params }: Input<typeof byId>, c: Context) {
		await this.people.revoke(params.id, CurrentUser.get(c));
	}
}

/** The roles: what each lets someone do. Everyone may read them; who manages people makes and changes the custom ones. */
@Controller('roles')
export class RoleController {
	private people = inject(PeopleService);

	@Get('')
	list() {
		return this.people.roles();
	}

	@Can('people.manage')
	@Post('', newRole)
	create({ body }: Input<typeof newRole>, c: Context) {
		return this.people.createRole(body.name, body.permissions, CurrentUser.get(c));
	}

	@Can('people.manage')
	@Put(':name', changeRole)
	change({ params, body }: Input<typeof changeRole>, c: Context) {
		return this.people.updateRole(params.name, body.permissions, CurrentUser.get(c));
	}

	@Can('people.manage')
	@Delete(':name', byName)
	@HttpCode(204)
	async remove({ params }: Input<typeof byName>, c: Context) {
		await this.people.removeRole(params.name, CurrentUser.get(c));
	}
}

/** Who signed in and who changed what, the newest first: for who manages people. */
@Controller('audit')
export class AuditController {
	private log = inject(AuditLog);

	@Can('people.manage')
	@Get('', latest)
	list({ query }: Input<typeof latest>) {
		return { entries: this.log.latest(query.limit) };
	}
}
