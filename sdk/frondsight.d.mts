// SPDX-License-Identifier: MIT
export type Props = Record<string, string | number | boolean | null | undefined>;
export interface TrackOptions { accountId?: string; userId?: string; props?: Props; revenue?: number; currency?: string; /** window.frondsight.visit from the page, so the visit behind a signup or a payment is credited. */ visit?: string; timestamp?: Date | string | number; id?: string }
export interface Attribution { utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; utm_term?: string; referrer?: string; landing_path?: string; channel?: string }
export interface IdentifyOptions {
  accountId?: string; userId?: string; accountProps?: Props; userProps?: Props; accountCreatedAt?: Date | string;
  /** window.frondsight.visit from the page where the person signed up. */ visit?: string;
  attribution?: Attribution;
}
export interface LeadOptions {
  /** Your own id of the request. Sending the same one again tells more about the same lead. */ id?: string | number;
  /** The same words as in data-frondsight-lead on the page, such as "Demo request". */ kind?: string;
  /** What the hidden field frondsight_visit in the form held, or window.frondsight.visit. */ visit?: string;
  /** The account the lead became. */ accountId?: string; userId?: string;
  /** Your own word for how far it got, such as "called" or "won". */ status?: string;
  props?: Props; timestamp?: Date | string | number; path?: string;
  /** For a lead without a visit, such as a phone call. */ attribution?: Attribution;
}
export interface FrondSight { track(event: string, options?: TrackOptions): void; identify(options: IdentifyOptions): Promise<unknown>; lead(options: LeadOptions): Promise<unknown>; flush(): Promise<unknown> }
export function createFrondSight(options: { url?: string; key?: string; flushAt?: number; flushAfterMs?: number; /** Events kept while FrondSight does not answer. 10,000 unless you say otherwise. */ maxWaiting?: number; onError?: (error: Error) => void; fetch?: typeof fetch }): FrondSight;
