# Put the script on your site

FrondSight counts a website with two lines in the head of every page:

```html
<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
<script async src="https://analytics.example.com/f.js" data-site="your-site-id"></script>
```

The first line keeps what your own code reports until the script is there. The second one loads the script. It is under 4 KB and comes beside the page, so it [holds up nothing on your site](tracking.md), not even when FrondSight does not answer. It sets no cookies. It stores nothing on the device either, unless your page [asks for consent](tracking.md#returning-visitors) and gets it.

Where the lines go depends on what your site is made with. In FrondSight, **Settings → Tracking** has them with your address and your site in them, and a prompt for coding assistants that does the whole setup.

## See whether it works

Open your site in a new tab. The visit is on the page **Live** within seconds. If it is not, [this is what usually keeps it away](tracking.md#when-nothing-arrives).

## What your site is made with

WordPress, Shopify, Next.js and many others have a page of their own in FrondSight. It says where the lines go there, and has them ready to copy.
