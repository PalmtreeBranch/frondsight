# Content security policy

Some sites tell the browser which scripts it may run, and where a page may send something. That is their content security policy, or CSP. It stands in a header, or in a tag of the page. One that does not know FrondSight stops the script, and no visit arrives.

## How to tell

Open your site and look into the console of the browser. When a policy is in the way, it says so in one of these ways:

```text
Loading the script 'https://analytics.example.com/f.js' violates the following Content Security Policy directive: "script-src 'self'".
Refused to load the script 'https://analytics.example.com/f.js' because it violates the following Content Security Policy directive: "script-src 'self'".
Content-Security-Policy: The page's settings blocked a script (script-src-elem) at https://analytics.example.com/f.js from being executed because it violates the following directive: "script-src 'self'".
Refused to load https://analytics.example.com/f.js because it does not appear in the script-src directive of the Content Security Policy.
```

Chrome and Edge write the first one, and older versions of them the second. The third is from Firefox, and the last from Safari. If they name `/api/e` instead, the script runs, but it may not send anything.

## What to add

```text
script-src   'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' https://analytics.example.com
connect-src  https://analytics.example.com
```

- `script-src` says where scripts may come from, and `connect-src` where a page may send something. If your policy has no `connect-src`, but a `default-src`, write a `connect-src` that allows the same, and the address of FrondSight with it.
- The hash stands for the first line of the script, the one that is written into the page. It is the same on every site, as long as nobody changes a letter of that line. If your policy uses a nonce, give it to both script tags instead.
- Leave the hash out if `script-src` has `'unsafe-inline'`. Browsers ignore that as soon as a hash or a nonce stands beside it, and all other scripts that are written into your pages would stop.
- Without the hash and without the nonce visits still count. But a call such as `frondsight("identify", …)` fails when your code makes it before the script is there.
- If the script comes [from your own domain](own-domain.md), write that name instead, such as `https://stats.example.com`. `'self'` does not cover it, because it is another host than the page.

In FrondSight, **Settings → Tracking** has all of this with your own address in it, under "Nothing arriving?".

## Where it stands

Each of these allows your own site and FrondSight, and nothing else. If there is a policy already, keep whatever it allows, and add only the two things from above.

### Next.js

In the headers of the configuration. If `proxy.ts` makes a nonce for each page, give it to both script tags as well, with `nonce={nonce}`, and add only the address.

**next.config.ts**

```ts
const policy = "script-src 'self' 'unsafe-inline' https://analytics.example.com; connect-src 'self' https://analytics.example.com";

export default {
  async headers() {
    return [{ source: "/(.*)", headers: [{ key: "Content-Security-Policy", value: policy }] }];
  },
};
```

### Vercel

In the root of the project.

**vercel.json**

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Content-Security-Policy", "value": "script-src 'self' 'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' https://analytics.example.com; connect-src 'self' https://analytics.example.com" }
      ]
    }
  ]
}
```

### Netlify

In the folder that is published. Cloudflare Pages reads the same file.

**_headers**

```text
/*
  Content-Security-Policy: script-src 'self' 'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' https://analytics.example.com; connect-src 'self' https://analytics.example.com
```

### A tag in the page

In the head, above every script. If the server sends a policy too, both have to let the script in.

**index.html**

```html
<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' https://analytics.example.com; connect-src 'self' https://analytics.example.com">
```

### Nginx

In the server block of the site. A `location` with an `add_header` of its own needs the line as well.

**nginx.conf**

```nginx
add_header Content-Security-Policy "script-src 'self' 'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' https://analytics.example.com; connect-src 'self' https://analytics.example.com" always;
```

### Apache

In the root of the site, or in its virtual host. It needs `mod_headers`.

**.htaccess**

```apache
Header always set Content-Security-Policy "script-src 'self' 'sha256-zj/hyfp2r5daCIFkFYVLYm8DCMXH5+sMW8hCV/hFngA=' https://analytics.example.com; connect-src 'self' https://analytics.example.com"
```

### WordPress

If a security plugin sends the policy, add the address there. If your theme does, it stands in `functions.php`.

**functions.php**

```php
add_action('send_headers', function () {
  header("Content-Security-Policy: script-src 'self' 'unsafe-inline' https://analytics.example.com; connect-src 'self' https://analytics.example.com");
});
```

## When it still does not work

- A site can have several policies at once, for example one from the host and one in the page. All of them have to let the script in.
- A cache can go on sending the old header. Empty the one of your host and the one of your browser.
- Some hosts set the header in their dashboard and leave the file in your project aside. The network tab of the browser shows which one arrives.
