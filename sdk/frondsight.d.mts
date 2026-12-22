export type Props = Record<string, string | number | boolean | null | undefined>;
export interface TrackOptions { accountId?: string; userId?: string; props?: Props; revenue?: number; currency?: string; timestamp?: Date | string; id?: string }
export interface IdentifyOptions {
  accountId?: string; userId?: string; accountProps?: Props; userProps?: Props; accountCreatedAt?: Date | string;
  attribution?: { utm_source?: string; utm_medium?: string; utm_campaign?: string; referrer?: string; landing_path?: string; channel?: string };
}
export interface FrondSight { track(event: string, options?: TrackOptions): void; identify(options: IdentifyOptions): Promise<unknown>; flush(): Promise<unknown> }
export function createFrondSight(options: { url?: string; key?: string; flushAt?: number; flushAfterMs?: number; onError?: (error: Error) => void; fetch?: typeof fetch }): FrondSight;
