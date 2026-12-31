# Papped server

Accounts, usernames, and a place to leave sealed photos and chats until friends collect them. Node only, nothing to install.

    npm start      # port 4870, this machine only
    npm test

## How it works

- **One number, one account.** The app opens a text to our number. The text company tells us which number sent it (`POST /hooks/sms`). Only a scrambled copy of the number is kept.
- **If a number moves to another phone**, the old account is paused for a week. One text from the real owner takes it back.
- **Keys, not passwords.** A phone signs every request, and its id is made from the same key.
- **Doors.** Only a friend can leave something in your box.
- **Sealed.** Posts, comments and chats are locked on the phone. A photo is stored once.
- **30 days.** Chats stay, locked, for 30 days after delivery, so a new phone can catch up. Only what hasn't been collected can fill a box. If a box gets too big, the oldest collected chats go first.
- **Blocking.** Someone you block can't find you, see your picture or ask to be friends, and isn't told.
- **Two backups.** The newest, and an older one that is replaced at most once a day and kept for 30 days.
- **Reports.** A report can come with a photo's id and key. If the key opens a photo that person uploaded, and the reason is `sexual`, `consent` or `minor`, it's hidden from everyone until the desk looks. After 3 wrong reports, someone's word stops hiding things.

It can see usernames, names, the picture of anyone who lets strangers see it, how many people have papped someone, who sends a friend request to whom, when phones connect, how big things are, who blocks whom, and internet addresses. It can open a photo only when someone reports it and hands over its key.

## Newer requests

All signed, like the rest.

| Request | What it does |
| --- | --- |
| `PUT` or `DELETE /v1/blocks/ID` | Block or unblock someone. Any id gets the same yes. |
| `GET /v1/vault?before=1` | The backup before the newest one |
| `POST /v1/reports` | `about`, `reason` (`fake`, `consent`, `sexual`, `hate`, `minor`, `pretend`, `threat`), and if you have them `words`, `photo`, `kind` (`post`, `comment`, `chat`, `article`, `account`), `blob` and `key`. Says whether the photo is now `hidden`. |
| `GET /v1/taken?since=MS` | Photo ids to remove (`taken`), ids that were fine after all (`back`), and `now` to ask with next time |

## Settings

| Name | What it does |
| --- | --- |
| `PORT`, `HOST` | Where it listens |
| `PAPPED_DATA` | Folder for the database and photos. Back up `secret.key` with it: without it, no phone number matches again. |
| `PAPPED_ROOM_GB` | The most it will store |
| `PAPPED_NUMBER` | The number people text |
| `PAPPED_HOOK_KEY` | Password the text company sends in `x-hook-key` |
| `PAPPED_OPEN` | `1` lets everyone in. Otherwise new people wait in line. |
| `PAPPED_PROXIED` | `1` only when a proxy is in front |

## The desk

`node src/desk.js` lists reports, shows a reported photo, bans an account and lets a college in.

- `restore ID` puts a hidden photo back and closes its reports. `remove ID` deletes it for good. `ID` is the report's number.
- `photo ID` refuses if anyone said the photo shows someone under 18. Go to the police or a lawyer first. That report stays open, and what was sent is kept until 90 days after you close it.

## Before it goes public

- A machine that stays on, HTTPS in front, a number that receives texts, and backups. The `Dockerfile` hasn't been built yet.
- Check that the text company can't be fooled by a faked sender. Sign-up rests on that.
- Tested with 400 pretend phones on one Mac. That isn't proof for a city.
