import type { Group, GroupState } from '@qa-gard/core';
import { api } from '#lib/api.js';
import { m } from '#lib/paraglide/messages.js';

export const stateNames: Record<GroupState, () => string> = {
	not_ready: m.state_not_ready,
	idle: m.state_idle,
	preparing: m.state_preparing,
	running: m.status_running,
	paused: m.status_paused,
};

/** Asks, saying how much is lost with it, and deletes the group. False when the answer was no. */
export async function removeGroup(id: string, name: string): Promise<boolean> {
	const { files } = await api().projects.get(id);
	const lost = { name, flows: files.flows.length, drafts: files.drafts.length };
	if (!confirm(m.flow_group_remove_confirm(lost))) return false;
	await api().groups.remove(id);
	return true;
}

/** A group, and how many runs of its last set passed: null until that set has ended. */
export type GroupRow = Group & { passed: number | null };

// a set that has ended does not change, so its runs are counted once
const counted = new Map<string, number>();

/** The groups of all projects, for the table that lists them. `fetcher` as for `api`. */
export async function groupRows(fetcher: typeof fetch = fetch): Promise<GroupRow[]> {
	const client = api(fetcher);
	const groups = await client.groups.list();
	return Promise.all(
		groups.map(async (group) => {
			const { suite } = group;
			if (!suite?.finished) return { ...group, passed: null };
			const ran = new Set(Object.values(suite.jobs));
			let passed = ran.size ? counted.get(suite.id) : 0;
			if (passed === undefined) {
				// the list has the set but not how its runs ended; the group's page has its jobs
				const details = await client.projects.get(group.id).catch(() => null);
				if (details?.suite?.id !== suite.id) return { ...group, passed: null };
				passed = details.jobs.filter((job) => ran.has(job.id) && job.status === 'passed').length;
				counted.set(suite.id, passed);
			}
			return { ...group, passed };
		}),
	);
}
