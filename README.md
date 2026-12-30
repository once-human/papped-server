# Papped server

Signs people in, carries photos and issues between friends, and runs events. Node only, nothing to install.

    npm run dev    # test mode: sign-in codes are shown in the app
    npm start      # real mode: refuses to sign anyone in until texts can be sent
    npm test

It listens on port 4870. The desk, for checking photos and adding events, is at `/admin`. Its key is in `data/desk.key`.

**Never run test mode where strangers can reach it.** Anyone could sign in as any number.

## What it keeps

- Phone numbers and sign-in tokens only as scrambled values.
- Letters until they are collected, then nothing. They are not end-to-end encrypted, so whoever runs the server could read one in transit.
- Event photos until their owner removes them. The place is checked when a photo arrives and never stored.

## Before it goes public

- A company to send the texts: pass `sms(phone, code)` to `papped()` in `src/main.js`.
- HTTPS in front of it, and a machine that stays on.
- Backups of `data/`.
- Apple's App Attest, to refuse anything that isn't the real app on a real iPhone.
