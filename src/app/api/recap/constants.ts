export const RECAP_MIN_YEAR = 2027
export const RECAP_SCHEMA_VERSION = 1

export class RecapError extends Error {
	constructor(
		readonly status: number,
		readonly code: string
	) {
		super(code)
		this.name = 'RecapError'
	}
}
