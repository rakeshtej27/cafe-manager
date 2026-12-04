# Cafe Manager on Android and iPhone

The manager console is a web page served by your cafe server, so there are two ways to get it on a phone.
**Option A works today with no building. Option B gives a real installable Android app.**

Your phone must be able to reach the server: be on the cafe Wi-Fi, or use a VPN/Tailscale to the cafe network.
If you use "Who may use the console" (Setup > Network), add the phone's network to the staff list.

## Option A: install it from the browser (Android and iOS, 2 minutes)

1. Open the console address (for example `https://192.168.1.10:3000`) in **Chrome (Android)** or **Safari (iPhone/iPad)**.
2. Android Chrome: menu (three dots) > **Add to Home screen** / **Install app**.
   iPhone Safari: Share button > **Add to Home Screen**.
3. Open "Cafe" from the home screen. It opens full-screen like an app, with the top menu you can swipe.

If you use https with the server's own certificate, the phone must trust it first (section "Certificate on the phone" below), otherwise the browser shows a warning and Android will only add a shortcut instead of installing the app.
Plain `http://` also works for a shortcut on a trusted LAN.

## Option B: Android app (APK)

An APK is built for you by GitHub (nothing to install on your PC):

1. Put the project on GitHub (see GITHUB.md).
2. On GitHub open **Actions > Build mobile app > Run workflow**.
3. When it finishes, open the run and download **CafeManager-android** (it contains `CafeManager.apk`).
4. Copy `CafeManager.apk` to the phone and open it. Android asks to allow installs from that source; allow it once.
5. Open Cafe Manager, type the server address (for example `https://192.168.1.10:3000`), press Connect, and sign in. The address is remembered.
   To change the address later, clear the app's data in Android settings or reinstall.

You can also build it yourself: install Node 22, JDK 17 and the Android SDK, then in the `mobile` folder run
`npm install`, `npm run android`, and open `mobile/android` in Android Studio (Build > Build APK).

## Option C: iPhone app (Mac required)

Apple does not allow building iOS apps without a Mac and Xcode.

1. On a Mac with Xcode: in the `mobile` folder run `npm install` and `npm run ios`, then `npx cap open ios`.
2. In Xcode choose your Apple ID under Signing & Capabilities, pick your iPhone, and press Run.
   A free Apple ID installs the app for 7 days at a time; a paid Apple Developer account ($99/year) gives TestFlight or App Store distribution.

If you do not have a Mac, use Option A on the iPhone: it behaves like an app.

## Certificate on the phone (only if you use https from `npm run cert`)

- **Android:** copy `certs/server.crt` to the phone. Settings > Security > Encryption & credentials > Install a certificate > **CA certificate** > choose the file.
- **iPhone:** AirDrop or e-mail `certs/server.crt` to the phone, open it, Settings > **Profile Downloaded** > Install. Then Settings > General > About > **Certificate Trust Settings** > turn on full trust for it.
- Make the certificate match the address you type: create it with `npm run cert -- 192.168.1.10 cafe-server`.

## What is not in the mobile app

The phone app is the same console (computers, users, sales, register, reports, setup, files). Watching a PC's screen and file browsing work if the phone can load them, but large uploads (Setup > Apps > Files) are better done from a computer.
