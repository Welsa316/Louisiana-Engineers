# Sign-up, sign-in and sign-out walkthrough

Walked end to end on 2026-12-09 against the current `network-build` code (fresh database, test mode): a student (mentee) and a professional (mentor) each joined, set a password, onboarded, signed out and signed back in, on desktop (1440 and 1280 wide), tablet and phone (375 wide). The mentor was approved through the admin queue. A Codex read of the same code added items 6, 7 and 18; each was checked against the code, and 7 was also reproduced in the browser.

## Why people cannot find Sign out

Sign out exists in exactly one place: the app shell (the left rail on desktop, the Menu tab on phones). Three things take people out of it or hide it.

### 1. Half the signed-in pages use the public layout, which has no Sign out (P0)

`/network`, `/directory`, `/directory/:id`, `/mentorship`, `/guidelines`, `/privacy`, the 404 page and all of onboarding render in `PublicShell` (`src/network/app/shells.tsx:101-213`). Its header and phone menu offer only "My dashboard". Measured on every page at 1440 and 375: none of these has a Sign out control while signed in.

Signed-in links that drop you there:

- "Directory" in the rail and the **second phone tab**. On a phone the whole tab bar disappears after one tap (`src/network/app/nav.ts:72`).
- Home's "See your profile" and "Browse the directory" (`src/network/features/me/Home.tsx:65`, `174`, `326`).
- Settings' "View your profile", Saved's empty state, the rail logo and the in-app 404's "Network home".

The fix is either to keep the directory and profiles inside the app shell for signed-in members, or to give `PublicShell` an account control (name and Sign out) in its header and phone sheet whenever `user` is set. The second option also fixes item 3.

### 2. On short laptop screens Sign out is below the bottom of the rail and cannot be reached (P0)

`.pn-rail` is sticky at `100svh` with no overflow (`src/network/ui/network.css:102-111`), and Sign out is pinned to its foot. When the rail's content is taller than the window, the button renders off-screen and scrolling the page does not move it.

- At 1280x620, the student's Sign out sat at 659-699px even with the page scrolled to the end.
- A student needs a window at least ~700px tall. A mentor or admin needs ~740px.
- A 1366x768 laptop in Chrome gives about 650px.

The fix is `overflow-y: auto` on the rail, or moving Sign out up beside the name block.

### 3. No way to sign out during onboarding (P0)

Onboarding uses the public layout, so a person halfway through sign-up cannot sign out or switch accounts on desktop or phone. This is a special case of item 1, but it is the first thing every new member sees.

## Sign-in and sign-out

4. **Signing out lands on "Welcome back. Sign in" with no confirmation (P1).** The intent is to go to the network home (`shells.tsx:57-59`). But `RequireMember` (`src/network/app/guards.tsx:29`) re-renders first and redirects to `/signin`. This was observed every time, on desktop and phone. Show "You are signed out" on whatever page they land on.
5. **Sign-in forgets where you were (P1).** "Sign in to request mentorship" on a profile passes `state.from` (`src/network/features/public/ProfileActions.tsx:115`), but `useFinishSignIn` always follows the server's landing path (`src/network/features/auth/forms.tsx:63-76`). Reproduced: the student signed in from Yusuf's profile and landed on Home. Prefer a validated internal `from`.
6. **The main site does not know you are signed in, and has no Sign in link (P1).** `src/components/Header.tsx:107`, `161`: a returning member sees only "Join the network". The only route to sign-in from the main site is Join › "Already a member? Sign in".
7. **Tablet widths (768-1023px): Sign out is a bare icon (P1).** `network.css:1957` hides its label. It has no `title` (rail links have one) and no `aria-label`, so screen readers announce an unnamed button.

## Becoming a mentor

8. **The word "mentor" never appears in the path choice (P1).** Join offers "student" or "working professional", and mentoring is "offer mentorship if you like" (`src/network/features/auth/Join.tsx:22-34`).
9. **Mentoring is one unticked, optional checkbox on step 4 of 7 (P1).** It sits among six "Taking part" options in a section marked "(optional)" (`src/network/features/onboarding/ProfessionalSteps.tsx:197-231`). Someone who joined to mentor can click Continue and finish as a non-mentor with no warning. Ticking it does add a Mentorship step (7 becomes 8), which is good.
10. **"You can … mentor without being listed" is not true (P1).** `ProfessionalSteps.tsx:211` says so. But request creation requires `mentor_listed`, which requires `profile_in_directory` (`server/migrations/0005_requests.sql:391-398`, `141`). A mentor who leaves "Professional directory" unticked can never receive a request. Fix the copy, and block or warn on that combination.
11. **Before approval the mentor UI suggests requests can arrive (P2).** While pending, Home shows "Requests waiting for you · 0 of 3 active mentees" and the rail shows the Mentoring inbox, but nobody can find the profile yet.
12. **"My requests" and "Mentoring" sit next to each other in the mentor's rail (P2).** One is requests they sent and the other is requests they received. "Requests I sent" and "Mentoring inbox" would say what they are.

## Smaller things

13. The mission statement is confirmed twice: on Join, then unticked again on onboarding step 1. `form.ts:92` defaults `acceptMission: false` and ignores the saved join intent.
14. The rail and phone header say "Student · Signed in" or "Professional · Approved", never the person's name, so there is no "who am I signed in as".
15. Settings › Account has no Sign out, no change-password and no change-email. Changing a password means signing out and using "Forgot your password?".
16. The phone Menu sheet has no `env(safe-area-inset-bottom)` padding, and Sign out, the last item, ends exactly at the screen edge (667 of 667 on an iPhone SE size). On iPhones with a home bar that is the swipe-home zone. This is inferred from the CSS and not tried on a device.
17. Visitors see "Join the network" and a "Join" button side by side in the network header. The check-email page after Join says "Back to sign in".
18. Sign-out clears every account's onboarding draft on the device (`src/network/lib/onboarding-draft.ts:43`), and an abandoned Join leaves its path choice for the next person on a shared device.

## What worked well

- The set-password link, password rules ("Use at least 10 characters.") and the wrong-password message are all clear.
- Onboarding errors gather at the top with focus moved to them.
- The professional review step previews the profile as a visitor and as a member.
- Sign-out fully clears cached data, and nothing from the student leaked to the next sign-up on the same browser.
- The forgot-password flow and the admin approval and notification loop worked first time.

## Status after the fixes

Every finding above is fixed. The second half of 15, changing the sign-in address, is described in its own section below. The regression specs are in `e2e/sign-out.spec.ts`. Each of them failed against the code from before the fixes.

1. Signed-in members get Sign out in the public header, and in the Menu sheet on phones. The directory and profiles render inside the app shell for anyone who has finished onboarding, so the rail and tab bar stay put.
2. The rail's sections scroll inside the rail, so Sign out stays on screen. At 1280×620 it now ends at 600px; before the fix it ended at 739px.
3. Onboarding uses the public header, which now carries Sign out.
4. Sign out goes to the network home, which says "You are signed out." The router applies navigations in a transition, so the members-only page could render once more after the session cleared. Its guard now sends someone who has just signed out home rather than to sign in (`justSignedOut`). The "You are signed in" panels on Sign in and Join stay where they are.
5. Sign-in returns to a validated internal `from` when the server would land the member on Home. Onboarding, deletion and admin landings still take priority.
6. The main site header has a Sign in link, and shows "My dashboard" or "Finish signing up" when someone is signed in.
7. Every Sign out button carries `aria-label` and `title`.
8. Join's paths now read "I want a mentor" and "I want to mentor or be listed".
9. Step 4 tells someone who leaves Mentorship off that they will not be listed under Find mentors.
10. Ticking Mentorship ticks the directory too. Onboarding refuses mentoring without the directory, in the shared schema. The onboarding copy and the Profile settings copy now state the rule, and settings warn if the combination is left in place.
11. A pending or declined mentor sees a "Mentoring" card that says when requests start. Mentorship settings say the same.
12. A mentor's nav reads "Mentoring inbox" and "Requests I sent". On phones the third tab is "Inbox".
13. Onboarding carries the mission confirmation over from Join.
14. The session includes the first name. The rail, the phone header and the Menu sheets show it.
15. Account settings has a "Signing in" card with Sign out and "Email me a link to change my password". The link comes from `POST /api/auth/password-link` and goes to the account's own address.
16. The Menu sheet pads its bottom by `env(safe-area-inset-bottom)`.
17. The desktop header no longer repeats Join as a nav link. Check-email's second link reads "Already set a password? Sign in" after Join.
18. Sign-out also clears the join choice. The onboarding lead says that signing out clears saved answers. Clearing every account's drafts stays, as a deliberate choice for shared devices.

### Changing the sign-in address (the rest of 15)

Account settings now shows the address the member signs in with and lets them change it:

- The member enters the new address and their current password. A Google-only account has no password, so the form does not ask for one. Wrong passwords count against the same hourly failure limit as signing in with the account's address.
- A single-use link (60 minutes) goes to the new address, opening `/network/confirm-email`. The address changes only when the member presses "Use this address" there, so a mail scanner opening the link changes nothing. Only the newest request can be confirmed.
- An address another account already uses gets the same answer as a free one; that address's owner is emailed instead, so the form cannot be used to find out who has an account.
- Confirming spends any set-password link still out for the old address, ends every other session, keeps the confirming browser signed in when it is the member's, and tells the old address that the change happened. Neither notice names the other address.
- Migration `0029_email_change.sql` adds `auth_tokens.user_id` and `replaced_email`, so the links also record every address the account used or asked for. The deletion sweep only knew the current address; a trigger now clears the emails, tokens and sign-in attempts of the earlier and unconfirmed ones too, unless another account holds that address now.

Tests: `server/test/auth/email-change.test.ts` (each safeguard was removed in turn and its test failed) and `e2e/email-change.spec.ts`.
