import { Controller, Delete, Get, HttpCode, type Input, inject, Post, Public, Roles } from 'hinojs';
import { Auth } from 'hinojs/auth';
import type { Context } from 'hono';
import { z } from 'zod';
import { CurrentUser } from './auth.js';
import { Env } from './env.js';
import { PeopleService } from './people.service.js';

const byId = { params: z.object({ id: z.uuid() }) };
const invite = {
	body: z.object({
		email: z.email().trim().toLowerCase().max(254),
		role: z.enum(['owner', 'member']).default('member'),
	}),
};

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
			/** No account exists yet: the first person makes the owner's. */
			setupRequired: this.required && this.people.empty,
			user: (await this.auth.find(c, CurrentUser)) ?? null,
		};
	}
}

/** The people who sign in to qa-gard. Everyone sees who they are; an owner invites and removes. */
@Controller('users')
export class UserController {
	private people = inject(PeopleService);

	@Get('')
	list() {
		return this.people.list();
	}

	@Roles('owner')
	@Delete(':id', byId)
	@HttpCode(204)
	remove({ params }: Input<typeof byId>, c: Context) {
		this.people.remove(params.id, CurrentUser.get(c));
	}

	/** A link that lets someone set a new password. */
	@Roles('owner')
	@Post(':id/reset', byId)
	reset({ params }: Input<typeof byId>, c: Context) {
		return this.people.reset(params.id, CurrentUser.get(c));
	}
}

@Controller('invites')
@Roles('owner')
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
	revoke({ params }: Input<typeof byId>) {
		this.people.revoke(params.id);
	}
}
