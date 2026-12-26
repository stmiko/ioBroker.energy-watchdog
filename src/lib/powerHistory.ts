/** Time and power in W */
export type PowerPoint = [ts: number, power: number];

/** Length of the recorded period */
export const HISTORY_DURATION = 24 * 3_600_000;
/** Not more than two points are kept in each interval */
const INTERVAL = 60_000;

/**
 * Records the power of a device for the curve in the overview.
 * A value is valid until the next one, so equal values are not stored again.
 */
export class PowerHistory {
	private points: PowerPoint[] = [];

	/**
	 * @param stored - Points that were saved before, invalid entries are ignored
	 */
	public constructor(stored?: unknown) {
		if (Array.isArray(stored)) {
			for (const point of stored) {
				if (Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])) {
					this.add(point[0], point[1]);
				}
			}
		}
	}

	/**
	 * Adds a value. Each interval keeps its peak and its last value.
	 *
	 * @param ts - Time of the value
	 * @param power - Power in W
	 */
	public add(ts: number, power: number): void {
		const last = this.points.at(-1);
		if (last && (ts <= last[0] || power === last[1])) {
			return;
		}
		const peak = this.points.at(-2);
		const interval = Math.floor(ts / INTERVAL);
		if (last && peak && Math.floor(peak[0] / INTERVAL) === interval) {
			if (last[1] > peak[1]) {
				this.points.splice(-2, 1);
			} else {
				this.points.pop();
			}
		}
		this.points.push([ts, power]);
	}

	/**
	 * Returns the recorded period. The first point can be older, it is the value at the beginning of the period.
	 *
	 * @param now - Current time
	 */
	public get(now: number): PowerPoint[] {
		const start = now - HISTORY_DURATION;
		const first = this.points.findIndex(point => point[0] > start);
		// Without a point in the period only the last value is still valid
		this.points = this.points.slice(first === -1 ? -1 : Math.max(0, first - 1));
		return this.points;
	}
}
