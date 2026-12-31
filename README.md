# Hisab

An Android app that tracks your spending with no manual entry. Your bank already emails you about each transaction; Hisab reads those alerts from Gmail and shows spending by month, category, account and merchant, with monthly limits. AED and INR are never added together.

There are two parts:

- `android/`: the app, in Kotlin and Jetpack Compose. Android 8 or newer.
- `server/`: reads Gmail around the clock, keeps each person's encrypted data, and answers chatbots. In TypeScript, on Node 22.18 or newer.

## Try it with made-up data

No Google account needed.

    npm install
    npm run demo

Then install the app (see below) and enter the server's address:

- Android emulator on the same computer: `http://10.0.2.2:8787`
- A phone on the same Wi-Fi: `http://` and the computer's own address, such as `http://192.168.1.20:8787`

To try a chatbot too, start the demo with an address that both the chatbot and your browser can reach: `PUBLIC_URL=https://demo.example.com npm run demo`. A chatbot that runs on the internet needs a public HTTPS address.

## The app

Open `android/` in Android Studio, or build it from a terminal with the Android SDK and Java 21 installed:

    cd android
    ./gradlew assembleDebug     # app/build/outputs/apk/debug/app-debug.apk

Test builds accept `http://` servers. Release builds accept only `https://`. To publish, set `hisab.server` in `android/gradle.properties` so that people need not type an address, and sign the release build with a key of your own.

The phone keeps only the server address, the sign-in (encrypted by a key in the phone's key store) and the last currency looked at. Transactions are fetched each time and never saved on it.

## What it reads

| Bank | Recorded | Skipped |
| --- | --- | --- |
| Emirates NBD savings | Transfers, bills, cash withdrawals, debit card | Money coming in |
| Emirates NBD credit card | Purchases, refunds, bill payments | |
| HDFC Bank, ICICI Bank, SBI Card credit cards | Purchases; refunds for ICICI Bank | Declined payments, codes, bill payments |

You can have several accounts or cards at one bank. Some Emirates NBD emails show only the last two or three digits of an account; if those fit more than one, the spending is counted but marked "account not clear".

Not yet checked against a real email: **Emirates NBD card purchases** (debit and credit), whose wording comes from public examples. **HDFC Bank and SBI Card refunds** are not recognised yet. Mail that looks like spending but cannot be read is never guessed at: the newest 50 are listed in Settings. An alert whose wording does not even look like spending to Hisab is skipped without a note, so compare with your bank statement now and then.

If Emirates NBD does not email you about card purchases, turn on "Count card bill payments as spending" in Settings.

## Privacy

- Each user has their own SQLCipher-encrypted database, under a random key of its own. Those keys are wrapped with `MASTER_KEY`, which is kept outside the data directory.
- Emails are parsed in memory and dropped. What is kept: the date, merchant, amount, currency and account; each email's Gmail ID, time and bank, and whether it could be used; and, for Emirates NBD refunds, the available limit named in the alert, which tells a repeated alert from a second refund.
- The Gmail addresses you connect and Google's tokens for reading them are kept in the encrypted database. The address you sign in with is outside it.
- An alert counts only if Gmail confirmed that the bank's domain sent it.
- Logs hold event names, routes and timings: no tokens, email text, addresses or search text.
- Deleting an account removes its database and key, and gives up Gmail access at Google. If Google does not confirm that, the data is still deleted and the app asks you to remove Hisab at [your Google account's connections](https://myaccount.google.com/connections). Your own backups of the data directory are yours to clear.
- Whoever runs the server holds `MASTER_KEY`, so they could decrypt the data. Encryption protects stolen disks and backups, not against the operator.

## Running it for real

1. In Google Cloud, create a project and enable the **Gmail API**.
2. Set up the OAuth consent screen with the scopes `openid`, `email` and `https://www.googleapis.com/auth/gmail.readonly`. Add yourself and your friends as test users.
3. Create an OAuth client of type **Web application** with the redirect address `PUBLIC_URL/auth/callback`, for example `https://hisab.example.com/auth/callback`. Google accepts `http://` only for `localhost`, so a real phone needs HTTPS.
4. Copy `.env.example` to `.env`, set `PUBLIC_URL` to the address from step 3 without `/auth/callback`, put the output of `npm run key` in `MASTER_KEY`, and fill in the client ID and secret.
5. Run `npm install` if you have not yet, then `npm run dev`. For phones other than your own, put it on a server with HTTPS. With Docker, in the main folder of the repository:

       docker build -t hisab .
       docker run --env-file .env -v hisab-data:/data -p 127.0.0.1:8787:8787 hisab

   Put a reverse proxy that handles HTTPS in front, and set `TRUST_PROXY=1`.

Back up `MASTER_KEY` separately from the data. Without it, the data cannot be read. Run one copy of the server per data directory.

**Google's limits.** `gmail.readonly` is a restricted scope. While the Google project is in "Testing", expect a cap of about 100 test users and to reconnect Gmail every 7 days. Opening it to anyone needs Google's verification, which for this scope is reported to include a paid yearly security assessment. Check [Google's current rules](https://support.google.com/cloud/answer/13464325) before planning a public launch.

## Chatbots

The server speaks MCP at `PUBLIC_URL/mcp`. Add that address to a chatbot that supports remote MCP servers, sign in, and approve. It can list transactions, totals, categories, category totals and limits. It has no write tools, and its database connection is read-only.

## Adding a bank

1. Add a parser in `server/banks/`. It gets one email as plain text and returns a transaction, `skip` or `unread`.
2. List it in `server/banks/index.ts` and add its sender addresses.
3. Add samples to `server/samples.ts` and tests to `test/banks.test.ts`. **Use the bank's wording with invented amounts, names and digits.**
4. Raise `PARSER_VERSION` when you improve a parser, so that mail it could not read is tried again.

Merchant rules are in `server/merchants.ts`.

## Tests

    npm test && npm run typecheck                 # server
    cd android && ./gradlew testDebugUnitTest     # app

One app test drives the whole app against a real server. It is skipped unless you start a fresh `npm run demo` and set `HISAB_DEMO=http://localhost:8787`.
