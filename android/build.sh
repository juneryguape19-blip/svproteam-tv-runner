#!/bin/sh
# Builds a signed APK without Gradle (low RAM). Needs: JDK 17, Android SDK at $ANDROID_HOME (build-tools 34, platform 33).
# Usage: SVPT_DEVKEY=... [SVPT_BASE=...] [KS=/path.jks KS_PASS_FILE=/path] ./build.sh
set -e
cd "$(dirname "$0")"
SDK=${ANDROID_HOME:-/opt/android}; BT=$SDK/build-tools/34.0.0; JAR=$SDK/platforms/android-33/android.jar
: "${SVPT_DEVKEY:?set SVPT_DEVKEY}"; BASE=${SVPT_BASE:-https://n8n-production-48a2b784.up.railway.app/webhook/}
KS=${KS:-/root/.svpt-release.jks}; KSP=${KS_PASS_FILE:-/root/.svpt_ks_pass}
export SVPT_KSP=$(cat "$KSP")
rm -rf build && mkdir -p build/gen build/classes build/dex
sed -e "s#@BASE@#$BASE#" -e "s#@DEVKEY@#$SVPT_DEVKEY#" src/com/svproteam/tv/Cfg.java.in > src/com/svproteam/tv/Cfg.java
$BT/aapt2 compile --dir res -o build/res.zip
$BT/aapt2 link -o build/base.apk -I "$JAR" --manifest AndroidManifest.xml --java build/gen -R build/res.zip -A assets --min-sdk-version 21 --target-sdk-version 28 --version-code "${VERSION_CODE:-1}" --version-name "${VERSION_NAME:-1.0.0}"
javac -source 8 -target 8 -Xlint:-options -encoding UTF-8 -classpath "$JAR" -d build/classes build/gen/com/svproteam/tv/R.java src/com/svproteam/tv/*.java
$BT/d8 --release --min-api 21 --lib "$JAR" --output build/dex $(find build/classes -name '*.class')
python3 - <<'PY'
import zipfile,shutil
shutil.copy('build/base.apk','build/unsigned.apk')
z=zipfile.ZipFile('build/unsigned.apk','a',zipfile.ZIP_DEFLATED); z.write('build/dex/classes.dex','classes.dex'); z.close()
PY
$BT/zipalign -f 4 build/unsigned.apk build/aligned.apk
$BT/apksigner sign --ks "$KS" --ks-pass env:SVPT_KSP --key-pass env:SVPT_KSP --out build/svproteam-tv.apk build/aligned.apk
$BT/apksigner verify build/svproteam-tv.apk && ls -l build/svproteam-tv.apk
