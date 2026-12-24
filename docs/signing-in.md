# Signing in

There are three ways in: a mail with a link and six digits, your Google account, and a password. Each of them is enough by itself. Under **Your account** stands which ones you have.

The mail needs an install that can send mail, and Google one that has set it up. The page to sign in on shows only what works. Beside the way that was used last in this browser stands "Last used".

## A link or six digits by mail

Enter your address and press "Email me a link instead". The mail holds both, and both work once and for 15 minutes.

- **The link** works in any browser, so you can ask for it on a computer and open it on a phone. Opening it does nothing yet, because some mail programs open every link by themselves. The button behind it signs you in.
- **The six digits** work only in the browser that asked for them. They help where a link would open in another place, such as the app on the Home Screen of a phone. You have five tries.

The page says the same for every address, also for one without an account, so nobody can find out who has one. When no mail comes within two minutes, look among spam, or try another address.

A new mail makes the one before it useless, if you asked for both in the same browser.

## With Google

"Continue with Google" takes the account that you are signed in with there. We keep the number that Google has for it, and nothing else: no name, no picture and no key to anything at Google. Google learns that you sign in here, and when.

- **The first time, when your address has an account here already**, you show once that it is yours: with its password, or with six digits by mail. From then on Google signs you in.
- **Google vouches only for some addresses**: those that end with `@gmail.com`, and those of companies that have their mail at Google. For any other one we send a mail of our own first.
- **When you are new**, you go on to name your company, and choose no password. On an install of your own nobody new comes in this way. An admin adds them first, and then they join their Google account.

You can also join a Google account with another address, under **Your account**. It keeps signing you in when the address at Google changes. When you change the address of your account here, it stops, and you join it again.

## A password

It has at least 10 characters. Set one, change it or take it away under **Your account**. When it is lost, come in with a link by mail, and choose a new one there with six digits in place of the old one. On a service, "Lost your password?" on the page to sign in on sends a mail that does the same. On an install that sends no mail, an admin gives you another first password.

On an install of your own, taking the password away needs six digits by mail, unless Google signs you in there. They show that a mail reaches you, because after that it is your only way in.

A new password signs out every other browser, phone and connected app. Keys of your servers go on.

## Who is asked again

You stay signed in for 30 days after you last opened a page, on each device by itself.

A few steps ask who you are, also when you are signed in: another address, another way to sign in, deleting your account, and deleting a workspace or handing it over. Give your password, or have six digits sent to you by mail. These count for this one step only.

**Sign out everywhere**, under **Your account**, ends all browsers, phones and connected apps at once. Use it when a device is lost.

## A second factor

FrondSight has none of its own. If you want one, sign in with Google, turn it on there, and take your password here away. The link by mail always works, so protect that mailbox in the same way.

## For whoever runs FrondSight: signing in with Google

It needs a client at Google, which costs nothing. `PUBLIC_URL` has to be set, with https and a real name.

1. In Google Cloud, make a project for this. If you have one for [Search Console](search-console.md#for-whoever-runs-frondsight-signing-in-with-google), take another one here, so that a review of the one at Google never closes the door of the other.
2. Open **Google Auth Platform** there. Fill in the name and an address for questions, and choose **External**, unless everybody has an account in the same organisation at Google.
3. Under **Clients**, make one of the type **Web application**. As an authorized redirect URI, enter `https://<your address>/api/google/signin/callback`, letter for letter.
4. Copy the client ID and the client secret at once. Google shows the secret only this one time.
5. On a server that was set up with `service.sh`, run `./service.sh setup google`. It asks for both and tries them. Anywhere else, put them into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and start FrondSight again.
6. Sign in with a Google account of your own.

If Google says `redirect_uri_mismatch`, the address of step 3 is not there exactly as it should be, or it is new. Google writes that a change can take from five minutes to a few hours.

FrondSight asks Google only for the address and the number of an account. For that Google wants no review, shows no warning, and lets everybody in, also while the app is in testing. Until Google has checked your name and logo, people see the domain in their place. Under **Branding** you can ask for that check. It wants a front page and a privacy page on a domain that you have confirmed in Search Console.

It was built from what Google writes about it, and tried against a made-up Google. Nobody has signed in with a real account yet.
