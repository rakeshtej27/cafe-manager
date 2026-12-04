# Putting this on GitHub

1. Create an empty repository on github.com (no README, no .gitignore).
2. In a terminal, in this folder:

       git init -b main          (skip if the .git folder is already here)
       git add -A
       git commit -m "Cafe Manager"
       git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
       git push -u origin main

   The `.gitignore` keeps your database, certificates, keys, `config.json` and build output out of the repository. Check `git status` shows none of them.
3. Build the client programs and the Android app on GitHub (the big files never go in git):
   - **Actions > Build client > Run workflow** makes `CafeClient.exe` and `CafeClient.AppImage`.
   - **Actions > Build mobile app > Run workflow** makes `CafeManager.apk`.
   - Or push a version tag: `git tag v1.8.0 && git push --tags`. Each tag creates a Release with all three files attached.
4. Keep the repository **private** unless you want everyone to see your setup. Never commit `certs/`, `cafe.db`, `cluster.json`, or `client/config.json`.
