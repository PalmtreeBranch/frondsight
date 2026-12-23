/** The sorts of web addresses that take messages. Slack, Discord and Teams are told by their address. Everything else is a program of the customer's own. */
export const KIND_NAMES = { slack: "Slack", discord: "Discord", teams: "Microsoft Teams", own: "Your own program" } as const;
export type Kind = keyof typeof KIND_NAMES;
