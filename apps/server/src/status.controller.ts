import { Controller, Get, inject } from 'hinojs';
import { Executors } from './executors.js';

@Controller('status')
export class StatusController {
	private executors = inject(Executors);

	/** What the dashboard says about the server itself. */
	@Get('')
	get() {
		return { executor: this.executors.kind };
	}
}
