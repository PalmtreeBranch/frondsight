import { sql, type Row } from "../core/db.ts";

/** A question of a report. Stub: load lets only so many through at once for one workspace, so a page view always finds a connection. */
export const ask = <T = Row>(_siteId: string, text: string, values: unknown[] = []): Promise<T[]> => sql<T>(text, values);
