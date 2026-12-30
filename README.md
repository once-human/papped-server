# Papped server

Holds sealed photos until the person they're for collects them. Node only, nothing to install.

    npm start      # port 4870, this machine only
    npm test

## How it works

- **No accounts.** A phone signs each request with its secret key, and its id is made from the same key.
- **Doors.** Each pair of friends can work out the same secret. You register a scrambled copy, and only someone who knows the original can leave something in your box.
- **Sealed.** Parcels are locked on the sender's phone for one person. The server can't open them, and it isn't told who sent them.
- **Receipts.** Collecting a parcel deletes it. A signed receipt waits for the sender.

It can still see that a box exists, how many friends it has, how big parcels are, when they arrive, and the internet address of each request. Parcels are deleted after 30 days.

## Before it goes public

- The app doesn't talk to it yet.
- A machine that stays on, HTTPS in front, and `PAPPED_PROXIED=1` only if a proxy is there. The `Dockerfile` is a starting point and hasn't been built yet.
- Notifications need a paid Apple developer account.

Phone sign-in and events from the first version are in the history at `b6bd857`.
