package com.svproteam.tv;

import android.app.ActivityManager;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.provider.Settings;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.*;
import java.util.*;

/** Local, read-only device checks plus the safe "boost" (kills background processes only). */
final class Sys {
  private Sys() {}

  /** Tailnet (Tailscale/Headscale) address of this TV, or null when the VPN is not up. */
  static String tailnetIp() {
    try {
      for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces()))
        for (InetAddress a : Collections.list(ni.getInetAddresses())) {
          if (!(a instanceof Inet4Address)) continue;
          byte[] b = a.getAddress();
          if ((b[0] & 255) == 100 && (b[1] & 255) >= 64 && (b[1] & 255) <= 127) return a.getHostAddress();
        }
    } catch (Exception ignored) {}
    return null;
  }

  static String getprop(String k) {
    try {
      Process p = Runtime.getRuntime().exec(new String[]{"getprop", k});
      BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()));
      String s = r.readLine(); r.close();
      return s == null ? "" : s.trim();
    } catch (Exception e) { return ""; }
  }

  static String adbState(Context c) {
    int on = 0;
    try { on = Settings.Global.getInt(c.getContentResolver(), Settings.Global.ADB_ENABLED, 0); } catch (Exception ignored) {}
    if (on == 0) return "Naka-off (buksan ang USB/ADB debugging sa Developer options)";
    String port = getprop("service.adb.tcp.port");
    if (port.isEmpty()) port = getprop("persist.adb.tcp.port");
    String wifi = ""; try { wifi = Settings.Global.getString(c.getContentResolver(), "adb_wifi_enabled"); } catch (Exception ignored) {}
    if ("5555".equals(port)) return "Naka-on (network, port 5555)";
    if ("1".equals(wifi)) return "Naka-on (Wireless debugging)";
    return "Naka-on (USB lang; kailangan ang network debugging)";
  }

  static String wifiLine(Context c) {
    try {
      ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
      NetworkInfo ni = cm.getActiveNetworkInfo();
      if (ni == null || !ni.isConnected()) return "Walang internet";
      if (ni.getType() == ConnectivityManager.TYPE_ETHERNET) return "LAN cable";
      if (ni.getType() == ConnectivityManager.TYPE_WIFI) return "Wi-Fi";
      return ni.getTypeName();
    } catch (Exception e) { return "?"; }
  }

  /** 0..4 bars, -1 = no wifi. */
  static int wifiBars(Context c) {
    try {
      WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
      WifiInfo wi = wm.getConnectionInfo();
      if (wi == null || wi.getNetworkId() == -1) return -1;
      return Math.max(0, Math.min(4, WifiManager.calculateSignalLevel(wi.getRssi(), 5)));
    } catch (Exception e) { return -1; }
  }

  static List<String[]> wifiDiag(Context c) {
    List<String[]> out = new ArrayList<>();
    String kind = wifiLine(c);
    out.add(new String[]{"Koneksyon", kind});
    if ("Wi-Fi".equals(kind)) {
      WifiInfo wi = ((WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE)).getConnectionInfo();
      int rssi = wi.getRssi();
      String q = rssi >= -60 ? "Maganda" : rssi >= -70 ? "Katamtaman" : "Mahina - ilapit sa router o gumamit ng LAN/5GHz";
      out.add(new String[]{"Lakas ng signal", rssi + " dBm - " + q});
      out.add(new String[]{"Link speed", wi.getLinkSpeed() + " Mbps"});
      int f = Build.VERSION.SDK_INT >= 21 ? wi.getFrequency() : 0;
      if (f > 0) out.add(new String[]{"Band", f > 4900 ? "5 GHz (mas mabilis)" : "2.4 GHz (mas mabagal, maraming sagabal)"});
    }
    long t0 = System.nanoTime(); String dns;
    try { InetAddress.getByName("speed.cloudflare.com"); dns = ((System.nanoTime() - t0) / 1000000) + " ms"; } catch (Exception e) { dns = "Nabigo - problema sa DNS"; }
    out.add(new String[]{"DNS", dns});
    long sum = 0; int ok = 0;
    for (int i = 0; i < 4; i++) {
      long s = System.nanoTime();
      try { Socket so = new Socket(); so.connect(new InetSocketAddress("1.1.1.1", 443), 3000); so.close(); sum += (System.nanoTime() - s) / 1000000; ok++; } catch (Exception ignored) {}
    }
    out.add(new String[]{"Latency", ok == 0 ? "Walang tugon sa internet" : (sum / ok) + " ms, " + (4 - ok) + " nawala sa 4"});
    return out;
  }

  /** Download test; returns Mbps or -1. */
  static double speedTest() {
    try {
      HttpURLConnection h = (HttpURLConnection) new URL("https://speed.cloudflare.com/__down?bytes=8000000").openConnection();
      h.setConnectTimeout(6000); h.setReadTimeout(8000);
      InputStream in = h.getInputStream();
      byte[] b = new byte[32768]; long n = 0, t0 = 0, end;
      int r = in.read(b); if (r > 0) { n = 0; t0 = System.nanoTime(); }
      long limit = System.nanoTime() + 9_000_000_000L;
      while ((r = in.read(b)) > 0) { n += r; if (System.nanoTime() > limit) break; }
      end = System.nanoTime(); in.close(); h.disconnect();
      double sec = Math.max(0.05, (end - t0) / 1e9);
      return n * 8 / 1e6 / sec;
    } catch (Exception e) { return -1; }
  }

  static long freeRamMb(Context c) {
    ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
    ((ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(mi);
    return mi.availMem / 1048576;
  }
  static long totalRamMb(Context c) {
    ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
    ((ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE)).getMemoryInfo(mi);
    return mi.totalMem / 1048576;
  }
  static String storage() {
    StatFs s = new StatFs(Environment.getDataDirectory().getPath());
    long free = s.getAvailableBlocksLong() * s.getBlockSizeLong() / 1048576, tot = s.getBlockCountLong() * s.getBlockSizeLong() / 1048576;
    return free + " MB libre / " + tot + " MB";
  }

  /** Stops background processes of user-installed apps. Nothing is uninstalled or cleared. */
  static int boost(Context c) {
    ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
    int n = 0;
    for (ApplicationInfo ai : c.getPackageManager().getInstalledApplications(0)) {
      if (ai.packageName.equals(c.getPackageName())) continue;
      if ((ai.flags & ApplicationInfo.FLAG_SYSTEM) != 0 && (ai.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) == 0) continue;
      try { am.killBackgroundProcesses(ai.packageName); n++; } catch (Exception ignored) {}
    }
    return n;
  }
}
