// See https://svelte.dev/docs/kit/types#app.d.ts
declare global {
	namespace App {
		interface Error {
			message: string;
			/** The server's status for what a page could not load: a project that is gone is 404, not a fault. */
			status?: number;
			/** The message is the server's own, in the reader's language: worth showing as it is. */
			said?: boolean;
		}
	}
}
export {};
