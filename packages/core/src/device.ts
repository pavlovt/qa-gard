import { z } from 'zod';

/**
 * The screen a run uses. `desktop` is a window with a mouse. `phone` imitates a mobile
 * browser: a narrow screen, touch in place of a mouse, and the name a phone's browser gives.
 */
export const devices = ['desktop', 'phone'] as const;
export const Device = z.enum(devices);
export type Device = z.infer<typeof Device>;

export type Screen = {
	width: number;
	height: number;
	/** A finger, not a mouse: nothing can be hovered over, and a page is told it is on a mobile device. */
	touch: boolean;
	/** What the browser says it is, when not what it is. */
	userAgent?: string;
};

/**
 * One pixel of a screenshot is one pixel of the page on every device, so that where the model
 * points in a picture is where the click lands.
 */
export const screens: Record<Device, Screen> = {
	desktop: { width: 1280, height: 800, touch: false },
	phone: {
		width: 390,
		height: 844,
		touch: true,
		userAgent:
			'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
	},
};

/**
 * A flow on a device, as one entry of a set of runs: the flow's id on a desktop, and
 * `<id>@phone` on a phone. An id has no `@`, so the two cannot be mistaken.
 */
export const entryOf = (flow: string, device: Device = 'desktop') =>
	device === 'desktop' ? flow : `${flow}@${device}`;

/** The flow and the device of an entry of a set of runs. What follows an `@` and is no device belongs to the id. */
export function splitEntry(entry: string): { flow: string; device: Device } {
	const at = entry.lastIndexOf('@');
	const device = Device.safeParse(entry.slice(at + 1));
	return at > 0 && device.success
		? { flow: entry.slice(0, at), device: device.data }
		: { flow: entry, device: 'desktop' };
}

/** Each flow on each device it is for, the devices in the order given: all flows on the first, then on the next. */
export function entriesOf(
	flows: readonly { id: string; devices?: readonly Device[] | undefined }[],
	on: readonly Device[],
) {
	return [...new Set(on)].flatMap((device) =>
		flows.filter((flow) => !flow.devices || flow.devices.includes(device)).map((flow) => entryOf(flow.id, device)),
	);
}
