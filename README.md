# Dayframe

A private photo-a-day log for small groups (up to 8 people per circle).
Live at **https://ayank.org/dayframe/**

- Plain HTML/JS, hosted with the rest of ayank.org on GitHub Pages. No build step.
- **Firebase Authentication** (Google sign-in) and **Cloud Firestore** on the free Spark plan. No card needed.
- Photos are resized in the browser (max 1440px, under ~700 KB) and stored in Firestore.
- `firestore.rules` makes sure only members of a circle can see its photos.

## One-time setup (about 10 minutes)

Use a **new** Firebase project. Don't reuse the OnlyUs one, so your private app stays separate.

1. Go to **console.firebase.google.com → Add project**. Name it `dayframe`. You can turn Google Analytics off.
2. **Build → Authentication → Get started → Sign-in method → Google → Enable.** Pick a support email, then Save.
3. **Authentication → Settings → Authorized domains → Add domain**, then add `ayank.org`.
4. **Build → Firestore Database → Create database.** Choose a location near your users (for example `nam5 (United States)`) and **Start in production mode**.
5. **Firestore → Rules.** Replace everything with the contents of `firestore.rules` from this folder, then click **Publish**.
6. **Project settings (gear icon) → General → Your apps → Web (`</>`)**. Register an app called `Dayframe` (leave Hosting unchecked) and copy the `firebaseConfig` values.
7. Paste those values into `dayframe/firebase-config.js`, then commit and push. They're safe to make public, because the rules protect the data.

## Free plan limits (roughly)

- 1 GiB of storage, about 3,000–5,000 photos.
- 50,000 document reads and 20,000 writes per day.

If Dayframe outgrows that, move photos to Cloud Storage. That needs the pay-as-you-go plan, which costs very little at small scale.
