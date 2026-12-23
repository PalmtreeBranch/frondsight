/** What a subscription tells by itself, as events. These are about money and not about people at work, so they never count as activity. */
export const LIFECYCLE = ["trial_started", "subscription_started", "subscription_resumed", "subscription_upgraded", "subscription_downgraded", "subscription_canceled", "subscription_ended", "subscription_kept"] as const;
