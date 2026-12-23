# Put the script on your site

FrondSight counts a website with two lines in the head of every page:

```html
<script>window.frondsight = window.frondsight || function () { (frondsight.q = frondsight.q || []).push(arguments) }</script>
<script defer src="https://analytics.example.com/f.js" data-site="your-site-id"></script>
```

The first line keeps what your own code reports until the script is there. The second one loads the script. It is under 4 KB and sets no cookies. It stores nothing on the device either, unless your page [asks for consent](tracking.md#returning-visitors) and gets it.

Where the lines go depends on what your site is made with. In FrondSight, **Settings → Tracking** has them with your address and your site in them, and a prompt for coding assistants that does the whole setup.

## What your site is made with
