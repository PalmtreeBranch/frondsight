# Next.js App Router with FrondSight and Frondback

This guide installs FrondSight (analytics) and [Frondback](https://github.com/PalmtreeBranch/frondback) (feedback widget) together in one Next.js App Router app, with one Content Security Policy and a tiny bridge so feedback events show up in FrondSight and bug reports carry the current visit id.

## 1. Environment variables

Add these to `.env.local` (or your host's environment):

```bash
NEXT_PUBLIC_FRONDSIGHT_URL=https://stats.example.com
NEXT_PUBLIC_FRONDSIGHT_SITE=your-site-id
FRONDSIGHT_WRITE_KEY=fs_write_...

NEXT_PUBLIC_FRONDBACK_URL=https://feedback.example.com
FRONDBACK_IDENTITY_KEY=fb_id_...
```

## 2. Shared Content Security Policy

When both tools run on subdomains of your site (`stats.example.com` and `feedback.example.com`), allow both origins in `script-src` and `connect-src`, and allow `data:` and `blob:` in `img-src` / `worker-src` so Frondback's optional screenshot capture works without `'unsafe-inline'` styles:

```text
default-src 'self';
script-src 'self' 'nonce-<request-nonce>' https://stats.example.com https://feedback.example.com;
style-src 'self';
img-src 'self' data: blob:;
worker-src 'self' blob:;
connect-src 'self' https://stats.example.com https://feedback.example.com;
```

If you pass FrondSight [through your own site](tracking.md#through-your-own-site) (`/stats/f.js` and `/stats/e`), you can drop `https://stats.example.com` from `script-src` and `connect-src`.

## 3. Root layout

Load both deferred scripts in `app/layout.tsx` and wrap `{children}` with the client bridge below. Copy [`sdk/frondsight.d.ts`](../sdk/frondsight.d.ts) into your project for `window.frondsight` types.

```tsx
import { headers } from "next/headers";
import { FrondBridge } from "./frond-bridge";

const QUEUE = "window.frondsight=window.frondsight||function(){(frondsight.q=frondsight.q||[]).push(arguments)};";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const stats = process.env.NEXT_PUBLIC_FRONDSIGHT_URL;
  const site = process.env.NEXT_PUBLIC_FRONDSIGHT_SITE;
  const feedback = process.env.NEXT_PUBLIC_FRONDBACK_URL;

  return (
    <html lang="en">
      <head>
        {stats && site && (
          <>
            <script nonce={nonce} dangerouslySetInnerHTML={{ __html: QUEUE }} />
            <script defer src={`${stats}/f.js`} data-site={site} />
          </>
        )}
        {feedback && <script defer src={`${feedback}/widget.js`} />}
      </head>
      <body>
        <FrondBridge />
        {children}
      </body>
    </html>
  );
}
```

## 4. Identity and event bridge

Create `app/frond-bridge.tsx` to connect signed-in user identity and bridge Frondback widget events into FrondSight. Because Frondback renders its form inside a Shadow DOM, FrondSight's `data-track="forms"` will not misfire on widget interactions.

```tsx
"use client";
import { useEffect } from "react";

interface SessionUser {
  accountId: string;
  userId: string;
}

export function FrondBridge({ user }: { user?: SessionUser | null }) {
  useEffect(() => {
    if (user) {
      window.frondsight?.("identify", { accountId: user.accountId, userId: user.userId });
    } else {
      window.frondsight?.("reset");
    }
  }, [user?.accountId, user?.userId]);

  useEffect(() => {
    const onOpened = () => window.frondsight?.("track", "feedback_opened");
    const onSent = (event: Event) => {
      const kind = (event as CustomEvent<{ kind?: string }>).detail?.kind;
      window.frondsight?.("track", "feedback_sent", kind ? { kind } : undefined);
    };
    document.addEventListener("frondback:opened", onOpened);
    document.addEventListener("frondback:sent", onSent);
    return () => {
      document.removeEventListener("frondback:opened", onOpened);
      document.removeEventListener("frondback:sent", onSent);
    };
  }, []);

  return null;
}
```

When sending a bug report or calling your server signup route, pass `window.frondsight?.visit` along so you can jump directly from a bug report or customer record to the exact visit timeline in FrondSight. See [Send events from your server](server.md) for the server-side SDK (`sdk/frondsight.mjs`).
