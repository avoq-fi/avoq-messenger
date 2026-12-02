# Push notifications on Android (beta)

AVOQ has no Google services. New messages reach a closed app through **ntfy**, a free open-source app that keeps
one connection to AVOQ's own push server, `push.avoq.fi`.

## Set it up (about two minutes)

1. Install **ntfy** from F-Droid (`io.heckel.ntfy`) or from the ntfy website.
2. Open ntfy → menu (⋮) → **Settings** → **Default server** → enter `https://push.avoq.fi` → **Save**.
3. Open AVOQ (or sign out and in again if you were signed in before installing ntfy). AVOQ registers with ntfy on
   its own; in ntfy a line `push.avoq.fi/up…  com.avoq.messenger (UnifiedPush)` appears.
4. Optional, for reliable delivery: let ntfy run without battery optimisation when it asks.

AVOQ accepts only `https://push.avoq.fi` (https, default port). If ntfy is still on its default server
(`ntfy.sh`), AVOQ refuses the registration and stays without push; nothing is sent to that server. A registration
made by an earlier version on another server is withdrawn the next time AVOQ starts.

## What the push server sees

Only that something happened in a chat: the event and room identifiers, an unread count and a random per-device
secret. No message text, no sender, no chat name. The phone then fetches the end-to-end encrypted message from the
AVOQ server and decrypts it locally. Push messages are kept on `push.avoq.fi` for at most 12 hours.

## Without ntfy

AVOQ works as before: new messages appear when you open the app.

## Limits in the beta

- Web app and iPhone (PWA): no push while the tab or app is closed.
- Notifications show no sender, chat name or text by default ("Hide notification content" in Settings); on the
  lock screen, notification text is also hidden where Android is set to hide sensitive content.
