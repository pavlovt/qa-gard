import { highlight } from '#lib/server/highlight.js';
// the flow the screenshots show, as it is in the repository
import flow from '../../../../../examples/sample/.qa-gard/flows/add-item.yml?raw';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({
	flow: highlight(flow, 'yaml', 'mt-5 overflow-x-auto rounded-lg border bg-muted p-4 text-sm'),
});
