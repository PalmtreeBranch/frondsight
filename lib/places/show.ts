/** What may be named of a single visit. Until a file of places is there, only the country is known. */
export function placeOf(visit: { country: string | null; region?: string | null; city?: string | null }): { country: string | null; region?: string; city?: string; lat?: number; lon?: number } { return { country: visit.country }; }
