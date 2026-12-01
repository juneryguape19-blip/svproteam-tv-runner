# SVProTeam AI Support: Meta App Review pack

Status key: DONE = built and verified; USER = only the account owner can do it in Meta.

## URLs to paste into Meta
| Field | Value |
|---|---|
| Privacy Policy URL | https://n8n-production-48a2b784.up.railway.app/webhook/svpt-privacy |
| Terms of Service URL | https://n8n-production-48a2b784.up.railway.app/webhook/svpt-terms |
| User data deletion (instructions URL) | https://n8n-production-48a2b784.up.railway.app/webhook/svpt-data-deletion |
| App domain | n8n-production-48a2b784.up.railway.app |
| Messenger webhook callback URL | https://n8n-production-48a2b784.up.railway.app/webhook/svpt-fb |
| Webhook verify token | in Railway: svpt-tv-runner, variable META_VERIFY_TOKEN (given to the owner in chat) |
| Webhook fields | `messages`, `messaging_postbacks` |
| App icon | docs/meta/app-icon-1024.jpg (1024x1024) |
| Category | Business and Pages (or Messaging) |
| Customer portal shown in the demo | https://n8n-production-48a2b784.up.railway.app/webhook/svpt-portal |

## Permissions to request (and the ones NOT to request)
Request: `pages_messaging`, `pages_manage_metadata`, `pages_show_list`.
Do not request `pages_read_engagement`: the bot never reads posts, comments, followers or Page content. Do not request anything else.

### pages_messaging
SVProTeam sells Android TV setup and remote technical support. Customers message our Facebook Page. The app replies inside that same 24-hour conversation: it answers questions, assesses a TV problem, gives a link button to our support portal, and hands the conversation to a human when asked or when the AI is unsure. We send only replies to people who messaged first (messaging_type RESPONSE); no promotions, no broadcasts. Without this permission the Page cannot answer customers automatically.

### pages_manage_metadata
Needed to subscribe the app to the Page's `messages` and `messaging_postbacks` webhook fields and to configure the Messenger profile (Get Started button, greeting, and persistent menu with "Humingi ng tulong sa TV", "Kausapin ang staff" and "Burahin ang data ko"). We do not edit Page info, posts or settings.

### pages_show_list
Used once during setup so the Page admin can select the SVProTeam Page that the app connects to. No other use.

## What the app does with data (matches the Privacy Policy)
- Stores per Messenger ID: the last 12 messages (6 turns) for at most 24 h, a duplicate-message ID list, a 1 h anti-spam counter, and an 8 h human-handoff pause. All pruned automatically. Execution logs are not saved.
- Sends message text to OpenAI (gpt-4o-mini) to draft the reply. Not used for training or ads.
- Escalations email the message text and a one-line summary to staff.
- Deletion of portal and runner records: the portal link has "Burahin ang data ko" (token holder = verified), which calls POST /customers/erase on the runner: registry record, device connection and enrollment key are removed. Requests by message or email to svpro_team@proton.me are verified by staff (Support ID plus the name and TV model from the request) and done within 30 days.
- Deletion: menu item "Burahin ang data ko" or text "delete my data" erases the memory and pause immediately and notifies staff to remove portal/runner records for a Support ID within 30 days.
- Secrets: Page token, App Secret and verify token live only in Railway variables of the svpt-tv-runner service (sealed), never in code, n8n nodes or logs.
- Every POST to the webhook is verified with `X-Hub-Signature-256` (HMAC SHA-256 with the App Secret) before processing; it fails closed if the secret is missing. GET verification checks the verify token.

## Reviewer instructions (paste into "Testing instructions")
1. Open the SVProTeam Facebook Page (link provided in the submission) and send the message: `My TV keeps buffering on Netflix`.
2. Within a few seconds the assistant replies in Filipino or English with one likely cause and one tip, and a button "Humingi ng tulong sa TV". Tap it to open the support portal.
3. In the portal, choose "Request help", enter a name, TV brand and model, and describe the problem. The portal shows an assessment, an install link and a Support ID.
4. Back in Messenger, send `I want a refund`. The assistant says staff were notified and stops auto-replying for 8 hours.
5. Open the persistent menu: "Kausapin ang staff" notifies a human; "Burahin ang data ko" deletes the stored conversation data and confirms in chat.
6. Policy pages are linked above. Test user: add the reviewer as a Tester/Admin in App roles before submitting (USER), or use the test user Meta provides. No login credentials for our systems are needed.

## Screencast checklist (record, 1-3 minutes, English subtitles)
1. Meta app dashboard: Messenger > webhook configured with `messages` and `messaging_postbacks`.
2. Page conversation: send a TV problem message, show the AI reply and the portal button.
3. Open the portal from the button; show Support ID and consent step.
4. Send "I want a refund"; show the handoff.
5. Use the menu "Burahin ang data ko"; show confirmation.
6. Show the Privacy Policy and Data Deletion pages.
Hide tokens and secrets; never show the App Secret.

## Runner endpoints (internal, Bearer RUNNER_TOKEN, called only from n8n)
`GET /meta/status`, `GET /meta/validate` (Page token belongs to META_PAGE_ID and the subscribed fields), `POST /meta/subscribe`, `POST /customers/erase`, `/meta/setup`, `/meta/challenge`, `/meta/verify`, `/meta/send`, `/meta/typing`.

## What still needs the account owner (USER)
Business Verification, identity checks, OTP; app icon, privacy/terms/deletion URLs and category entered in Meta; add Page and testers; submit the permissions with the screencast. Legal business name (not invented here). Contact email on all pages and in the Meta app: svpro_team@proton.me.

## Verified state (2026-12-01)
- App "SVProTeam AI Support" (id 4883908755222525) has the webhook callback https://n8n-production-48a2b784.up.railway.app/webhook/svpt-fb active for `messages` and `messaging_postbacks`; the Page is subscribed to both.
- Messenger profile is set: Get Started, greeting, menu "Humingi ng tulong sa TV", "Kausapin ang staff", "Burahin ang data ko".
- Page token scopes: pages_show_list, business_management, pages_messaging, pages_manage_metadata, public_profile. `pages_read_engagement` is not granted and not needed.
- App settings cannot be changed by API for this app (Meta error #10); paste the URLs above in the dashboard (App settings, Basic).

## Token expiry (action needed)
The current Page token expires at 17:00 UTC on 2026-12-01. Create a System User token that never expires and add it as `META_SYSTEM_USER_TOKEN` on svpt-tv-runner (this branch derives the Page token from it). Steps: Business Settings, Users, System users, Add (Admin); Add assets: the SVProTeam Page (full control) and the app; Generate token for "SVProTeam AI Support", expiration Never, permissions pages_messaging, pages_manage_metadata, pages_show_list.

## Token self-renewal (verified 2026-12-01)
If `META_PAGE_ACCESS_TOKEN` is a short-lived USER token, the runner exchanges it once (official `fb_exchange_token`), reads the never-expiring Page token from `/me/accounts` for `META_PAGE_ID`, and stores it in `/data/meta-page-token.json`. Verified: debug_token type PAGE, expires_at 0, subscribed to messages and messaging_postbacks. The user token must still be valid (about 1 to 2 hours) when the runner first uses it.
