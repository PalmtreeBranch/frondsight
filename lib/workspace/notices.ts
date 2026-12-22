/**
 * Writes to every admin of a workspace, each by a mail of their own. With a `period` the message goes out once for what it is
 * about, and leaves its row in `notices`. False when nothing was sent. Stub: care writes the messages.
 */
export async function writeToAdmins(_workspaceId: string, _kind: string, _facts?: Record<string, string>, _period?: string): Promise<boolean> { return false; }
