# DayMark

A Node.js calendar for notes, leave, and holidays you add yourself. Each person has an account. The calendar is stored on the server, so the same account opens from any device that can reach this site.

There are no built-in holidays. A full day of leave counts as 1, and a half day counts as 0.5. Holidays and notes are not subtracted from leave.

## Run

```bash
npm install
npm start
```

Open http://localhost:3000 and create an account.

`npm test` checks leave math, passwords, and that one account cannot see another account's days.

The database file is `data/daymark.db`. Copy that file if you want a backup. Session cookies last 14 days.

## Other devices

The server listens on all network interfaces. On the same Wi-Fi, open `http://<this-computer-ip>:3000` from a phone or another computer. Sign in with the same account.

To use it from anywhere, run this server on a host you can reach (a VPS or home server) and put HTTPS in front of it. Then set:

```
COOKIE_SECURE=true
TRUST_PROXY=true
SESSION_SECRET=a-long-random-string-at-least-32-characters
```

See `.env.example`.
