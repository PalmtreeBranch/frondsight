/** How far a site has come. Each part is a question with a yes or no, so the list on the overview ticks itself off. */
export interface SetupState { events: boolean; visit: boolean; account: boolean; server: boolean; money: boolean; /** A payment has come in. */ paid: boolean; /** There are subscriptions. */ recurring: boolean; /** The latest lead. */ lead: { at: string; kind: string } | null; funnel: boolean; alert: boolean; /** Domains that sent visits and are not on the list. */ refused: string[]; /** Why nothing is taken in right now, which only happens on a service. */ stopped?: string }
export const STEPS = ["visit", "account", "server", "money", "funnel", "alert"] as const;
export const stepsDone = (state: SetupState) => STEPS.filter(step => state[step]).length;
