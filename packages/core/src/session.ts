import type { Device } from './device.js';

/**
 * A login kept from one run for the next: what the browser held (its cookies and the pages'
 * local storage) once it was logged in. `state` is null until a run has logged in.
 */
export type KeptSession = { readonly state: unknown; keep(state: unknown): void };

/**
 * The logins a set of runs keeps, one for each role on each screen, for as long as the set
 * runs: in memory only, and gone with the set.
 */
export class KeptSessions {
	#states = new Map<string, unknown>();

	of(role: string, device: Device = 'desktop'): KeptSession {
		const key = `${role}@${device}`;
		const states = this.#states;
		return {
			get state() {
				return states.get(key) ?? null;
			},
			keep: (state) => void states.set(key, state),
		};
	}
}
