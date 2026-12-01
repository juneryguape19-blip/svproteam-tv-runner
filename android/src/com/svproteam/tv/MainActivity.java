package com.svproteam.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.*;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.*;
import android.graphics.drawable.Drawable;
import android.os.*;
import android.text.InputFilter;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.EditText;

import org.json.JSONObject;

import java.io.*;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * SVProTeam TV: a light secondary launcher. One custom View draws everything (no view hierarchy, no
 * animations beyond a focus ring) to keep RAM and CPU use low on old TVs. The original launcher stays
 * installed and is one click away.
 */
public class MainActivity extends Activity {
  static final int PURPLE = 0xFF8B5CF6;
  static final String[][] FAVS = {{"netflix", "com.netflix.ninja"}, {"youtube", "com.google.android.youtube.tv"}, {"stremio", "com.stremio.one"},
      {"nuvio", ""}, {"jellyfin", "org.jellyfin.androidtv"}, {"disney", "com.disney.disneyplus"}, {"prime video", "com.amazon.amazonvideo.livingroom"}};
  static final int[] INTERVALS = {5, 15, 30, 60};

  static final class App { String pkg, label; ComponentName cn; ResolveInfo ri; }
  static final class Row { String label, value; Runnable act; Row(String l, String v, Runnable a) { label = l; value = v; act = a; } }
  static final class Panel { String title; List<Row> rows = new ArrayList<>(); int sel, top; Runnable refresh; }

  PackageManager pm;
  SharedPreferences prefs;
  final Handler ui = new Handler(Looper.getMainLooper());
  final ExecutorService bg = Executors.newSingleThreadExecutor();
  List<App> apps = new ArrayList<>();
  List<App> home = new ArrayList<>();
  final LinkedHashMap<String, Bitmap> tiles = new LinkedHashMap<String, Bitmap>(64, .75f, true) {
    protected boolean removeEldestEntry(Map.Entry<String, Bitmap> e) { return size() > 56; }
  };
  final Set<String> loading = new HashSet<>();
  Bitmap wp;
  String wpName = "";
  LView v;
  int screen = 0; // 0 home, 1 all apps, 2 panel
  int hf = 0;     // home focus: -1 gear, 0..n tiles
  int af = 0, atop = 0; // all apps focus + first visible row
  final ArrayDeque<Panel> stack = new ArrayDeque<>();
  String msg = ""; long msgUntil;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    pm = getPackageManager();
    prefs = getSharedPreferences("svpt", MODE_PRIVATE);
    v = new LView(this);
    setContentView(v);
    loadApps();
  }

  @Override protected void onStart() {
    super.onStart();
    loadWallpaper(false);
    syncWallpapers();
    ui.postDelayed(tick, 30000);
    ui.postDelayed(rotate, intervalMs());
    loadApps(); v.invalidate();
  }

  @Override protected void onStop() {
    super.onStop();
    ui.removeCallbacks(tick); ui.removeCallbacks(rotate);
    wp = null; // give the 1.8 MB wallpaper back while another app is in front
  }

  @Override protected void onNewIntent(Intent i) {
    super.onNewIntent(i);
    if (Intent.ACTION_MAIN.equals(i.getAction())) { screen = 0; stack.clear(); hf = 0; v.invalidate(); }
  }

  final Runnable tick = new Runnable() { public void run() { v.invalidate(); ui.postDelayed(this, 30000); } };
  final Runnable rotate = new Runnable() { public void run() {
    if ("auto".equals(prefs.getString("wp", "auto"))) { loadWallpaper(true); v.invalidate(); }
    ui.postDelayed(this, intervalMs());
  } };
  long intervalMs() { return prefs.getInt("wp_min", 30) * 60000L; }

  // ---------- apps ----------
  void loadApps() {
    Map<String, App> m = new LinkedHashMap<>();
    for (String cat : new String[]{Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER}) {
      Intent i = new Intent(Intent.ACTION_MAIN).addCategory(cat);
      for (ResolveInfo ri : pm.queryIntentActivities(i, 0)) {
        String p = ri.activityInfo.packageName;
        if (p.equals(getPackageName()) || m.containsKey(p)) continue;
        App a = new App(); a.pkg = p; a.ri = ri; a.label = String.valueOf(ri.loadLabel(pm));
        a.cn = new ComponentName(p, ri.activityInfo.name); m.put(p, a);
      }
    }
    apps = new ArrayList<>(m.values());
    Collections.sort(apps, new Comparator<App>() { public int compare(App x, App y) { return x.label.compareToIgnoreCase(y.label); } });
    rebuildHome();
  }

  void rebuildHome() {
    home = new ArrayList<>();
    String saved = prefs.getString("pins", null);
    if (saved != null) {
      for (String p : saved.split(",")) for (App a : apps) if (a.pkg.equals(p) && home.size() < 7) home.add(a);
    } else {
      for (String[] f : FAVS) for (App a : apps)
        if (!home.contains(a) && (a.pkg.equals(f[1]) || a.label.toLowerCase(Locale.ROOT).contains(f[0]))) { home.add(a); break; }
      for (App a : apps) if (home.size() < 7 && !home.contains(a)) home.add(a);
    }
    if (hf > home.size()) hf = home.size();
  }

  void togglePin(App a) {
    List<String> l = new ArrayList<>(); for (App x : home) l.add(x.pkg);
    if (l.contains(a.pkg)) l.remove(a.pkg); else if (l.size() < 7) l.add(a.pkg); else { toast("Hanggang 7 apps lang sa Home"); return; }
    prefs.edit().putString("pins", join(l)).apply(); rebuildHome(); toast(l.contains(a.pkg) ? a.label + " ay nasa Home" : a.label + " ay inalis sa Home");
  }
  static String join(List<String> l) { StringBuilder s = new StringBuilder(); for (String x : l) { if (s.length() > 0) s.append(','); s.append(x); } return s.toString(); }

  void launch(App a) {
    try { startActivity(new Intent(Intent.ACTION_MAIN).setComponent(a.cn).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)); }
    catch (Exception e) { toast("Hindi mabuksan ang " + a.label); }
  }

  void openOriginal() {
    Intent h = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
    for (ResolveInfo ri : pm.queryIntentActivities(h, 0)) {
      if (ri.activityInfo.packageName.equals(getPackageName())) continue;
      try { startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setComponent(new ComponentName(ri.activityInfo.packageName, ri.activityInfo.name)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return; } catch (Exception ignored) {}
    }
    toast("Walang nakitang original launcher");
  }

  // ---------- tile bitmaps (built off the UI thread, cached) ----------
  static final int TW = 300, TH = 200;
  Bitmap tile(final App a) {
    Bitmap b = tiles.get(a.pkg);
    if (b != null) return b;
    if (loading.add(a.pkg)) bg.execute(new Runnable() { public void run() {
      final Bitmap nb = compose(a);
      ui.post(new Runnable() { public void run() { tiles.put(a.pkg, nb); loading.remove(a.pkg); v.invalidate(); } });
    } });
    return null;
  }

  Bitmap compose(App a) {
    Bitmap b = Bitmap.createBitmap(TW, TH, Bitmap.Config.ARGB_8888);
    Canvas c = new Canvas(b);
    Path clip = new Path(); clip.addRoundRect(new RectF(0, 0, TW, TH), 22, 22, Path.Direction.CW);
    c.clipPath(clip);
    Drawable banner = null;
    try { banner = a.ri.activityInfo.loadBanner(pm); if (banner == null) banner = a.ri.activityInfo.applicationInfo.loadBanner(pm); } catch (Throwable ignored) {}
    Paint p = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    if (banner != null && banner.getIntrinsicWidth() > 0) {
      float s = Math.max(TW / (float) banner.getIntrinsicWidth(), TH / (float) banner.getIntrinsicHeight());
      int w = (int) (banner.getIntrinsicWidth() * s), h = (int) (banner.getIntrinsicHeight() * s);
      banner.setBounds((TW - w) / 2, (TH - h) / 2, (TW + w) / 2, (TH + h) / 2); banner.draw(c);
    } else {
      p.setShader(new LinearGradient(0, 0, 0, TH, 0xFF20243A, 0xFF0C0E1A, Shader.TileMode.CLAMP)); c.drawRect(0, 0, TW, TH, p); p.setShader(null);
      Drawable ic = a.ri.loadIcon(pm);
      int s = 104; ic.setBounds((TW - s) / 2, 22, (TW + s) / 2, 22 + s); ic.draw(c);
      p.setColor(0xFFFFFFFF); p.setTextSize(30); p.setTextAlign(Paint.Align.CENTER); p.setTypeface(Typeface.DEFAULT_BOLD);
      String t = a.label; while (p.measureText(t) > TW - 24 && t.length() > 3) t = t.substring(0, t.length() - 2);
      if (!t.equals(a.label)) t += "..";
      c.drawText(t, TW / 2f, TH - 28, p);
    }
    return b;
  }

  // ---------- wallpapers ----------
  File wpDir() { File d = new File(getFilesDir(), "wp"); d.mkdirs(); return d; }

  List<File> wpFiles() {
    List<File> l = new ArrayList<>();
    File[] fs = wpDir().listFiles();
    if (fs != null) for (File f : fs) if (f.getName().endsWith(".jpg")) l.add(f);
    Collections.sort(l);
    return l;
  }

  void loadWallpaper(boolean next) {
    Bitmap old = wp; wp = null;
    String sel = prefs.getString("wp", "auto");
    List<File> fs = wpFiles(); File pick = null;
    if (!fs.isEmpty()) {
      if ("auto".equals(sel)) { int i = (prefs.getInt("wp_i", -1) + (next ? 1 : 0)) % fs.size(); if (i < 0) i = 0; if (next) prefs.edit().putInt("wp_i", i).apply(); pick = fs.get(i); }
      else for (File f : fs) if (f.getName().equals(sel + ".jpg")) pick = f;
      if (pick == null) pick = fs.get(0);
    }
    Bitmap nb = null;
    try {
      BitmapFactory.Options o = new BitmapFactory.Options(); o.inPreferredConfig = Bitmap.Config.RGB_565;
      if (pick != null) { wpName = pick.getName().replace(".jpg", ""); nb = BitmapFactory.decodeFile(pick.getPath(), o); }
      if (nb == null) { wpName = "default"; InputStream in = getAssets().open("default.jpg"); nb = BitmapFactory.decodeStream(in, null, o); in.close(); }
    } catch (Exception ignored) {}
    wp = nb;
  }

  /** Downloads the wallpaper set from R2 (through the n8n edge) once, and refreshes it when the manifest changes. */
  void syncWallpapers() {
    bg.execute(new Runnable() { public void run() {
      try {
        JSONObject m = new JSONObject(new String(Api.getBytes("svpt-tv-wallpaper?f=manifest.json"), "UTF-8"));
        org.json.JSONArray items = m.getJSONArray("items"); boolean changed = false;
        Set<String> keep = new HashSet<>();
        for (int i = 0; i < items.length(); i++) {
          JSONObject it = items.getJSONObject(i); String f = it.getString("file"); keep.add(f);
          if (!f.matches("[a-z0-9-]+\\.jpg")) continue;
          File out = new File(wpDir(), f);
          if (out.exists() && out.length() == it.getLong("bytes")) continue;
          byte[] d = Api.getBytes("svpt-tv-wallpaper?f=" + f);
          File tmp = new File(wpDir(), f + ".part"); FileOutputStream fo = new FileOutputStream(tmp); fo.write(d); fo.close(); tmp.renameTo(out); changed = true;
        }
        File[] all = wpDir().listFiles(); if (all != null) for (File f : all) if (f.getName().endsWith(".jpg") && !keep.contains(f.getName())) { f.delete(); changed = true; }
        if (changed) ui.post(new Runnable() { public void run() { loadWallpaper(false); v.invalidate(); } });
      } catch (Exception ignored) {}
    } });
  }

  String wpTitle(String id) { return id.replace('-', ' '); }

  // ---------- panels ----------
  void push(Panel p) { stack.push(p); screen = 2; v.invalidate(); }
  void pop() { if (!stack.isEmpty()) stack.pop(); screen = stack.isEmpty() ? 0 : 2; v.invalidate(); }
  void refreshTop() { Panel p = stack.peek(); if (p != null && p.refresh != null) { int s = p.sel; p.refresh.run(); p.sel = Math.min(s, Math.max(0, p.rows.size() - 1)); } v.invalidate(); }
  void toast(String s) { msg = s; msgUntil = SystemClock.uptimeMillis() + 3500; v.invalidate(); ui.postDelayed(new Runnable() { public void run() { v.invalidate(); } }, 3600); }

  void openSettings() {
    Panel p = new Panel(); p.title = "Settings";
    p.refresh = new Runnable() { public void run() {
      Panel p = stack.peek(); p.rows.clear();
      p.rows.add(new Row("Wallpaper", "Auto-rotate / pumili", new Runnable() { public void run() { openWallpaper(); } }));
      p.rows.add(new Row("Mga app sa Home", "I-pin o alisin", new Runnable() { public void run() { stack.clear(); screen = 1; af = 0; atop = 0; v.invalidate(); } }));
      p.rows.add(new Row("Manood: Mag-sign up sa Stremio", "Piliin ang mga serbisyong gusto mo sa iisang lugar", new Runnable() { public void run() { openWatch(); } }));
      p.rows.add(new Row("Tulong at Troubleshooting", "Speed test, Wi-Fi, optimization, remote support", new Runnable() { public void run() { openTools(); } }));
      p.rows.add(new Row("Gamitin ang Original UI", "Bumalik sa dating Home ng TV", new Runnable() { public void run() { openOriginal(); } }));
      p.rows.add(new Row("About", "SVProTeam TV 1.0.0", new Runnable() { public void run() { openAbout(); } }));
    } };
    stack.clear(); push(p); p.refresh.run();
  }

  void openAbout() {
    Panel p = new Panel(); p.title = "About";
    p.rows.add(new Row("Bersyon", "1.0.0", null));
    p.rows.add(new Row("Support ID", supportId().isEmpty() ? "Wala pa" : supportId(), null));
    p.rows.add(new Row("TV", Build.MANUFACTURER + " " + Build.MODEL + ", Android " + Build.VERSION.RELEASE, null));
    p.rows.add(new Row("RAM", Sys.freeRamMb(this) + " MB libre / " + Sys.totalRamMb(this) + " MB", null));
    push(p);
  }

  void openWallpaper() {
    Panel p = new Panel(); p.title = "Wallpaper";
    p.refresh = new Runnable() { public void run() {
      Panel p = stack.peek(); p.rows.clear();
      final boolean auto = "auto".equals(prefs.getString("wp", "auto"));
      p.rows.add(new Row("Auto-rotate", auto ? "Naka-on" : "Naka-off", new Runnable() { public void run() {
        prefs.edit().putString("wp", auto ? (wpName.isEmpty() ? "default" : wpName) : "auto").apply(); loadWallpaper(false); refreshTop(); } }));
      final int min = prefs.getInt("wp_min", 30);
      p.rows.add(new Row("Palit tuwing", min + " minuto", new Runnable() { public void run() {
        int i = 0; for (int k = 0; k < INTERVALS.length; k++) if (INTERVALS[k] == min) i = k;
        prefs.edit().putInt("wp_min", INTERVALS[(i + 1) % INTERVALS.length]).apply(); ui.removeCallbacks(rotate); ui.postDelayed(rotate, intervalMs()); refreshTop(); } }));
      for (final File f : wpFiles()) {
        final String id = f.getName().replace(".jpg", "");
        p.rows.add(new Row(wpTitle(id), (!auto && id.equals(prefs.getString("wp", ""))) ? "Napili" : "", new Runnable() { public void run() {
          prefs.edit().putString("wp", id).apply(); loadWallpaper(false); refreshTop(); } }));
      }
      p.rows.add(new Row("I-update ang mga wallpaper", "Kunin ang bago mula sa SVProTeam", new Runnable() { public void run() { syncWallpapers(); toast("Chine-check ang mga bagong wallpaper"); } }));
    } };
    push(p); p.refresh.run();
  }

  void openWatch() {
    try { startActivity(new Intent(Intent.ACTION_VIEW, android.net.Uri.parse("https://svproteam-production.up.railway.app/a/ju19")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
    catch (Exception e) { toast("Walang browser sa TV na ito. Buksan ang Stremio app o ang link sa cellphone: svproteam-production.up.railway.app/a/ju19"); }
  }

  void openTools() {
    Panel p = new Panel(); p.title = "Tulong at Troubleshooting";
    p.rows.add(new Row("Speed Test", "Sukatin ang bilis ng internet", new Runnable() { public void run() { runSpeed(); } }));
    p.rows.add(new Row("Wi-Fi Diagnostics", "Signal, band, latency, DNS", new Runnable() { public void run() { runWifi(); } }));
    p.rows.add(new Row("TV Optimization", "Linisin ang RAM, tingnan ang storage", new Runnable() { public void run() { openOptimize(); } }));
    p.rows.add(new Row("Remote Support", "Ipaayos sa SVProTeam technician", new Runnable() { public void run() { openSupport(); } }));
    push(p);
  }

  Panel resultPanel(String title) { Panel p = new Panel(); p.title = title; p.rows.add(new Row("Sinusuri...", "Maghintay sandali", null)); push(p); return p; }

  void runSpeed() {
    final Panel p = resultPanel("Speed Test");
    bg.execute(new Runnable() { public void run() {
      final double mbps = Sys.speedTest();
      ui.post(new Runnable() { public void run() {
        p.rows.clear();
        if (mbps < 0) { p.rows.add(new Row("Resulta", "Walang internet o hindi maabot ang test server", null)); }
        else {
          p.rows.add(new Row("Download", String.format(Locale.US, "%.1f Mbps", mbps), null));
          p.rows.add(new Row("Para sa streaming", mbps >= 25 ? "Kaya ang 4K" : mbps >= 8 ? "Maayos ang HD" : mbps >= 4 ? "SD/HD lang, maaaring mag-buffer" : "Masyadong mabagal - ilapit sa router o gumamit ng LAN", null));
        }
        p.rows.add(new Row("Ulitin", "", new Runnable() { public void run() { pop(); runSpeed(); } }));
        v.invalidate();
      } });
    } });
  }

  void runWifi() {
    final Panel p = resultPanel("Wi-Fi Diagnostics");
    bg.execute(new Runnable() { public void run() {
      final List<String[]> r = Sys.wifiDiag(MainActivity.this);
      ui.post(new Runnable() { public void run() {
        p.rows.clear(); for (String[] x : r) p.rows.add(new Row(x[0], x[1], null));
        p.rows.add(new Row("Ulitin", "", new Runnable() { public void run() { pop(); runWifi(); } }));
        v.invalidate();
      } });
    } });
  }

  void openOptimize() {
    Panel p = new Panel(); p.title = "TV Optimization";
    p.refresh = new Runnable() { public void run() {
      Panel p = stack.peek(); p.rows.clear(); long free = Sys.freeRamMb(MainActivity.this);
      p.rows.add(new Row("Libreng RAM", free + " MB / " + Sys.totalRamMb(MainActivity.this) + " MB" + (free < 250 ? " - mababa" : ""), null));
      p.rows.add(new Row("Storage", Sys.storage(), null));
      p.rows.add(new Row("I-boost ngayon", "Isara ang mga app na tumatakbo sa background", new Runnable() { public void run() { doBoost(); } }));
      p.rows.add(new Row("Humingi ng mas malalim na optimization", "Remote cache clean ng technician", new Runnable() { public void run() { openSupport(); } }));
    } };
    push(p); p.refresh.run();
  }

  void doBoost() {
    final long before = Sys.freeRamMb(this); toast("Binoboost...");
    bg.execute(new Runnable() { public void run() {
      final int n = Sys.boost(MainActivity.this);
      try { Thread.sleep(1500); } catch (Exception ignored) {}
      final long after = Sys.freeRamMb(MainActivity.this);
      ui.post(new Runnable() { public void run() { toast("Tapos: " + before + " -> " + after + " MB libre. Walang na-uninstall o nabura."); refreshTop(); } });
    } });
  }

  // ---------- remote support ----------
  String supportId() { return prefs.getString("sid", ""); }

  void openSupport() {
    Panel p = new Panel(); p.title = "Remote Support";
    p.refresh = new Runnable() { public void run() {
      Panel p = stack.peek(); p.rows.clear();
      String ip = Sys.tailnetIp(); long until = prefs.getLong("consent_until", 0);
      boolean on = until > System.currentTimeMillis();
      p.rows.add(new Row("Support ID", supportId().isEmpty() ? "Wala pa - pindutin para ilagay" : supportId(), new Runnable() { public void run() { askSupportId(); } }));
      p.rows.add(new Row("SVProTeam network", ip == null ? "Hindi nakakonekta (buksan ang Tailscale app)" : "Nakakonekta " + ip, null));
      p.rows.add(new Row("ADB", Sys.adbState(MainActivity.this), null));
      p.rows.add(new Row("Pahintulot", on ? (prefs.getString("consent_level", "").equals("fix") ? "Diagnose at ayusin" : "Diagnose lang") + " hanggang " + new SimpleDateFormat("h:mm a", Locale.US).format(new Date(until)) : "Wala", null));
      p.rows.add(new Row("Payagan: Diagnose lang", "Titingnan lang ang koneksyon at performance (30 min)", new Runnable() { public void run() { consent("diagnose"); } }));
      p.rows.add(new Row("Payagan: Diagnose at ayusin", "Maaaring maglinis ng cache at mag-disable ng bloatware, maibabalik (30 min)", new Runnable() { public void run() { consent("fix"); } }));
      p.rows.add(new Row("Bawiin ang pahintulot", "Agad na ititigil ang access", new Runnable() { public void run() { callDevice("revoke", null, "Binawi ang pahintulot"); } }));
      p.rows.add(new Row("Ibalik ang mga pagbabago", "I-undo ang ginawa ng technician", new Runnable() { public void run() { callDevice("rollback", null, "Naibalik ang mga pagbabago"); } }));
    } };
    push(p); p.refresh.run();
  }

  void askSupportId() {
    final EditText e = new EditText(this);
    e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
    e.setFilters(new InputFilter[]{new InputFilter.AllCaps(), new InputFilter.LengthFilter(14)});
    e.setText(supportId().isEmpty() ? "SVPT-" : supportId()); e.setSelection(e.getText().length());
    new AlertDialog.Builder(this).setTitle("Support ID").setMessage("Ilagay ang Support ID na ibinigay ng SVProTeam (SVPT-XXXX-XXXX)").setView(e)
        .setPositiveButton("I-save", new DialogInterface.OnClickListener() { public void onClick(DialogInterface d, int w) {
          String s = e.getText().toString().trim().toUpperCase(Locale.ROOT);
          if (!s.matches("SVPT-[A-Z0-9]{4}-[A-Z0-9]{4}")) { toast("Mali ang format ng Support ID"); return; }
          prefs.edit().putString("sid", s).remove("consent_until").apply(); refreshTop(); } })
        .setNegativeButton("Kanselahin", null).show();
  }

  void consent(final String level) {
    if (supportId().isEmpty()) { toast("Ilagay muna ang Support ID"); return; }
    if (Sys.tailnetIp() == null) { toast("Buksan muna ang Tailscale app at mag-login sa SVProTeam network"); return; }
    String what = level.equals("fix") ? "Titingnan ng technician ang koneksyon at performance, at puwede siyang maglinis ng cache at mag-disable ng mga hindi kailangang app. Lahat ng pagbabago ay maibabalik."
        : "Titingnan lang ng technician ang koneksyon at performance ng TV. Walang babaguhin.";
    new AlertDialog.Builder(this).setTitle("Payagan ang SVProTeam?").setMessage(what + "\n\nHindi magre-reset, hindi magbabago ng account o password, at hindi tatanggalin ang mga app mo. Awtomatikong matatapos sa loob ng 30 minuto, at puwede mong bawiin anumang oras.")
        .setPositiveButton("Oo, payagan", new DialogInterface.OnClickListener() { public void onClick(DialogInterface d, int w) {
          try { callDevice("register", new JSONObject().put("level", level).put("minutes", 30), "Pumayag ka. Sabihin sa technician ang Support ID mo"); } catch (Exception ignored) {} } })
        .setNegativeButton("Hindi muna", null).show();
  }

  void callDevice(final String op, final JSONObject extra, final String okMsg) {
    if (supportId().isEmpty()) { toast("Ilagay muna ang Support ID"); return; }
    toast("Kumokonekta sa SVProTeam...");
    bg.execute(new Runnable() { public void run() {
      String text; boolean ok = false;
      try {
        JSONObject j = extra == null ? new JSONObject() : extra;
        j.put("op", op).put("supportId", supportId()).put("tsIp", Sys.tailnetIp() == null ? "" : Sys.tailnetIp())
            .put("info", new JSONObject().put("model", Build.MODEL).put("sdk", Build.VERSION.SDK_INT));
        Api.Res r = Api.postJson("svpt-tv-device", j.toString());
        if (r.code == 200) {
          ok = true; text = okMsg;
          JSONObject o = new JSONObject(r.body);
          if (op.equals("register")) prefs.edit().putString("consent_level", o.optString("level")).putLong("consent_until", System.currentTimeMillis() + 30 * 60000L).apply();
          if (op.equals("revoke")) prefs.edit().remove("consent_until").apply();
        } else {
          String e = ""; try { e = new JSONObject(r.body).optString("error"); } catch (Exception ignored) {}
          text = r.code == -1 ? "Walang internet o hindi maabot ang SVProTeam" : (e.isEmpty() ? "Hindi natuloy (" + r.code + ")" : e);
        }
      } catch (Exception e) { text = "Hindi natuloy"; }
      final String t = text;
      ui.post(new Runnable() { public void run() { toast(t); refreshTop(); } });
    } });
  }

  // ---------- keys ----------
  @Override public boolean onKeyDown(int k, KeyEvent e) {
    if (k == KeyEvent.KEYCODE_MENU && screen != 2) { openSettings(); return true; }
    if (k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER) { e.startTracking(); return true; }
    boolean left = k == KeyEvent.KEYCODE_DPAD_LEFT, right = k == KeyEvent.KEYCODE_DPAD_RIGHT, up = k == KeyEvent.KEYCODE_DPAD_UP, down = k == KeyEvent.KEYCODE_DPAD_DOWN;
    if (k == KeyEvent.KEYCODE_BACK) {
      if (screen == 2) pop(); else if (screen == 1) { screen = 0; v.invalidate(); }
      return true;
    }
    if (!(left || right || up || down)) return super.onKeyDown(k, e);
    if (screen == 0) {
      int n = home.size() + 1;
      if (hf == -1) { if (down) hf = n - 1; else if (left) hf = n - 1; }
      else if (left) hf = Math.max(0, hf - 1);
      else if (right) hf = Math.min(n - 1, hf + 1);
      else if (up) hf = -1;
    } else if (screen == 1) {
      int cols = 6, n = apps.size();
      if (left) af = Math.max(0, af - 1); else if (right) af = Math.min(n - 1, af + 1);
      else if (up) af = Math.max(0, af - cols); else if (down) af = Math.min(n - 1, af + cols);
      int row = af / cols; if (row < atop) atop = row; if (row > atop + 2) atop = row - 2;
    } else {
      Panel p = stack.peek(); if (p == null) return true;
      int n = p.rows.size();
      if (up) p.sel = Math.max(0, p.sel - 1); else if (down) p.sel = Math.min(n - 1, p.sel + 1);
      if (p.sel < p.top) p.top = p.sel; if (p.sel > p.top + 5) p.top = p.sel - 5;
    }
    v.invalidate(); return true;
  }

  @Override public boolean onKeyLongPress(int k, KeyEvent e) {
    if ((k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER) && screen == 1 && af < apps.size()) { togglePin(apps.get(af)); longHandled = true; return true; }
    return super.onKeyLongPress(k, e);
  }
  boolean longHandled;

  @Override public boolean onKeyUp(int k, KeyEvent e) {
    if (k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER) {
      if (longHandled) { longHandled = false; return true; }
      if (e.isCanceled()) return true;
      select(); return true;
    }
    return super.onKeyUp(k, e);
  }

  void select() {
    if (screen == 0) {
      if (hf == -1) openSettings();
      else if (hf >= home.size()) { screen = 1; af = 0; atop = 0; v.invalidate(); }
      else launch(home.get(hf));
    } else if (screen == 1) { if (af < apps.size()) launch(apps.get(af)); }
    else { Panel p = stack.peek(); if (p != null && p.sel < p.rows.size() && p.rows.get(p.sel).act != null) p.rows.get(p.sel).act.run(); }
  }

  // ---------- drawing ----------
  final class LView extends View {
    final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    final Rect src = new Rect(); final RectF dst = new RectF();
    final SimpleDateFormat clock = new SimpleDateFormat("h:mm a", Locale.US);
    LView(Context c) { super(c); setFocusable(false); setBackgroundColor(0xFF03040A); }

    @Override protected void onDraw(Canvas c) {
      int W = getWidth(), H = getHeight(); float u = W / 1920f;
      if (wp != null) { src.set(0, 0, wp.getWidth(), wp.getHeight()); dst.set(0, 0, W, H); p.setFilterBitmap(true); c.drawBitmap(wp, src, dst, p); }
      p.setColor(0x44000000); c.drawRect(0, 0, W, H, p);
      p.setShader(new LinearGradient(0, H * .5f, 0, H, 0x00000000, 0xCC000000, Shader.TileMode.CLAMP)); c.drawRect(0, H * .5f, W, H, p); p.setShader(null);
      drawTop(c, W, H, u);
      if (screen == 0) drawHome(c, W, H, u); else if (screen == 1) drawAll(c, W, H, u); else drawPanel(c, W, H, u);
      if (SystemClock.uptimeMillis() < msgUntil && !msg.isEmpty()) {
        p.setTextSize(30 * u); p.setTypeface(Typeface.DEFAULT_BOLD); p.setTextAlign(Paint.Align.CENTER);
        float w = Math.min(W - 80 * u, p.measureText(msg) + 70 * u);
        p.setColor(0xEE141428); dst.set((W - w) / 2, H - 120 * u, (W + w) / 2, H - 52 * u); c.drawRoundRect(dst, 20 * u, 20 * u, p);
        p.setColor(0xFFFFFFFF); c.drawText(msg, W / 2f, H - 75 * u, p);
      }
    }

    void drawTop(Canvas c, int W, int H, float u) {
      // brand, small, upper-left
      p.setColor(PURPLE); dst.set(60 * u, 44 * u, 104 * u, 88 * u); c.drawRoundRect(dst, 10 * u, 10 * u, p);
      Path t = new Path(); t.moveTo(74 * u, 54 * u); t.lineTo(95 * u, 66 * u); t.lineTo(74 * u, 78 * u); t.close(); p.setColor(0xFFFFFFFF); c.drawPath(t, p);
      p.setTypeface(Typeface.DEFAULT_BOLD); p.setTextAlign(Paint.Align.LEFT); p.setTextSize(30 * u); c.drawText("SVProTeam TV", 118 * u, 77 * u, p);
      p.setColor(0x66FFFFFF); c.drawRect(352 * u, 52 * u, 354 * u, 82 * u, p);
      // wifi, clock, gear upper-right
      float gx = W - 90 * u, gy = 66 * u;
      p.setTypeface(Typeface.DEFAULT); p.setTextSize(32 * u); p.setTextAlign(Paint.Align.RIGHT); p.setColor(0xFFFFFFFF);
      c.drawText(clock.format(new Date()), gx - 56 * u, gy + 11 * u, p);
      drawWifi(c, gx - 56 * u - p.measureText(clock.format(new Date())) - 56 * u, gy + 12 * u, u);
      drawGear(c, gx, gy, u, screen == 0 && hf == -1);
    }

    void drawWifi(Canvas c, float x, float y, float u) {
      int bars = Sys.wifiBars(getContext()); String kind = Sys.wifiLine(getContext());
      p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(4 * u); p.setStrokeCap(Paint.Cap.ROUND);
      for (int i = 0; i < 3; i++) {
        p.setColor(bars < 0 && !kind.equals("LAN cable") ? 0x55FFFFFF : (bars >= i + 1 || bars < 0 || bars == 4 ? 0xFFFFFFFF : 0x66FFFFFF));
        float r = (12 + i * 11) * u; dst.set(x - r, y - r, x + r, y + r); c.drawArc(dst, 225, 90, false, p);
      }
      p.setStyle(Paint.Style.FILL); p.setColor(bars < 0 && !kind.equals("LAN cable") ? 0x55FFFFFF : 0xFFFFFFFF); c.drawCircle(x, y, 3.5f * u, p);
    }

    void drawGear(Canvas c, float x, float y, float u, boolean focus) {
      if (focus) { p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(3 * u); p.setColor(PURPLE); c.drawCircle(x, y, 30 * u, p); }
      p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(4 * u); p.setColor(0xFFFFFFFF); c.drawCircle(x, y, 9 * u, p);
      p.setStrokeWidth(6 * u); p.setStrokeCap(Paint.Cap.ROUND);
      for (int i = 0; i < 8; i++) { double a = i * Math.PI / 4; c.drawLine((float) (x + Math.cos(a) * 15 * u), (float) (y + Math.sin(a) * 15 * u), (float) (x + Math.cos(a) * 20 * u), (float) (y + Math.sin(a) * 20 * u), p); }
      p.setStyle(Paint.Style.FILL); p.setStrokeCap(Paint.Cap.BUTT);
    }

    void drawTile(Canvas c, App a, float x, float y, float w, float h, boolean focus, float u) {
      Bitmap b = tile(a);
      float s = focus ? 1.08f : 1f; float cx = x + w / 2, cy = y + h / 2;
      dst.set(cx - w * s / 2, cy - h * s / 2, cx + w * s / 2, cy + h * s / 2);
      if (b != null) { src.set(0, 0, TW, TH); p.setFilterBitmap(true); c.drawBitmap(b, src, dst, p); }
      else { p.setColor(0xFF15182B); c.drawRoundRect(dst, 14 * u, 14 * u, p); }
      p.setColor(0x14FFFFFF); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(1.5f * u); c.drawRoundRect(dst, 14 * u, 14 * u, p);
      if (focus) {
        p.setStrokeWidth(10 * u); p.setColor(0x338B5CF6); c.drawRoundRect(dst, 16 * u, 16 * u, p);
        p.setStrokeWidth(4 * u); p.setColor(0xFFC4B5FD); c.drawRoundRect(dst, 14 * u, 14 * u, p);
      }
      p.setStyle(Paint.Style.FILL);
    }

    void drawAllAppsTile(Canvas c, float x, float y, float w, float h, boolean focus, float u) {
      float s = focus ? 1.08f : 1f; float cx = x + w / 2, cy = y + h / 2;
      dst.set(cx - w * s / 2, cy - h * s / 2, cx + w * s / 2, cy + h * s / 2);
      p.setShader(new LinearGradient(0, dst.top, 0, dst.bottom, 0xFF2A2D40, 0xFF14162A, Shader.TileMode.CLAMP)); c.drawRoundRect(dst, 14 * u, 14 * u, p); p.setShader(null);
      p.setColor(0xFFFFFFFF); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(4 * u);
      for (int i = 0; i < 2; i++) for (int j = 0; j < 2; j++) { float gx = cx - 30 * u + j * 32 * u, gy = cy - 40 * u + i * 28 * u; dst.set(gx, gy, gx + 26 * u, gy + 22 * u); c.drawRoundRect(dst, 5 * u, 5 * u, p); }
      p.setStyle(Paint.Style.FILL); p.setTextAlign(Paint.Align.CENTER); p.setTypeface(Typeface.DEFAULT_BOLD); p.setTextSize(26 * u); c.drawText("Lahat ng Apps", cx, cy + 52 * u, p);
      if (focus) { dst.set(cx - w * s / 2, cy - h * s / 2, cx + w * s / 2, cy + h * s / 2); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(10 * u); p.setColor(0x338B5CF6); c.drawRoundRect(dst, 16 * u, 16 * u, p); p.setStrokeWidth(4 * u); p.setColor(0xFFC4B5FD); c.drawRoundRect(dst, 14 * u, 14 * u, p); p.setStyle(Paint.Style.FILL); }
    }

    void drawHome(Canvas c, int W, int H, float u) {
      int n = home.size() + 1; float tw = 200 * u, th = 134 * u, gap = 26 * u;
      float total = n * tw + (n - 1) * gap, x0 = (W - total) / 2, y = H * .70f;
      for (int i = 0; i < n; i++) {
        float x = x0 + i * (tw + gap);
        if (i < home.size()) drawTile(c, home.get(i), x, y, tw, th, hf == i, u); else drawAllAppsTile(c, x, y, tw, th, hf == i, u);
      }
      p.setColor(0x99FFFFFF); p.setTypeface(Typeface.DEFAULT); p.setTextAlign(Paint.Align.CENTER); p.setTextSize(22 * u);
      c.drawText("MENU para sa Settings", W / 2f, H - 30 * u, p);
    }

    void drawAll(Canvas c, int W, int H, float u) {
      p.setColor(0xFFFFFFFF); p.setTypeface(Typeface.DEFAULT_BOLD); p.setTextAlign(Paint.Align.LEFT); p.setTextSize(44 * u); c.drawText("Lahat ng Apps", 90 * u, 190 * u, p);
      int cols = 6; float tw = 250 * u, th = 167 * u, gap = 30 * u, x0 = (W - (cols * tw + (cols - 1) * gap)) / 2, y0 = 250 * u;
      for (int r = 0; r < 3; r++) for (int cc = 0; cc < cols; cc++) {
        int i = (atop + r) * cols + cc; if (i >= apps.size()) break;
        drawTile(c, apps.get(i), x0 + cc * (tw + gap), y0 + r * (th + gap + 20 * u), tw, th, af == i, u);
        if (home.contains(apps.get(i))) { p.setColor(PURPLE); c.drawCircle(x0 + cc * (tw + gap) + tw - 14 * u, y0 + r * (th + gap + 20 * u) + 14 * u, 8 * u, p); }
      }
      p.setColor(0x99FFFFFF); p.setTypeface(Typeface.DEFAULT); p.setTextAlign(Paint.Align.CENTER); p.setTextSize(24 * u);
      c.drawText("OK: buksan   |   Pindutin nang matagal ang OK: i-pin sa Home   |   BACK: bumalik", W / 2f, H - 40 * u, p);
    }

    void drawPanel(Canvas c, int W, int H, float u) {
      Panel pl = stack.peek(); if (pl == null) return;
      float pw = 1180 * u, rh = 100 * u, x = (W - pw) / 2, y = 150 * u;
      int vis = Math.min(6, pl.rows.size() - pl.top);
      float ph = 130 * u + Math.max(1, vis) * rh + 30 * u;
      p.setColor(0xE6080A18); dst.set(x, y, x + pw, y + ph); c.drawRoundRect(dst, 26 * u, 26 * u, p);
      p.setColor(0xFFFFFFFF); p.setTypeface(Typeface.DEFAULT_BOLD); p.setTextAlign(Paint.Align.LEFT); p.setTextSize(42 * u); c.drawText(pl.title, x + 50 * u, y + 78 * u, p);
      for (int i = 0; i < vis; i++) {
        Row r = pl.rows.get(pl.top + i); boolean f = pl.top + i == pl.sel; float ry = y + 110 * u + i * rh;
        if (f) { p.setColor(0x338B5CF6); dst.set(x + 24 * u, ry, x + pw - 24 * u, ry + rh - 8 * u); c.drawRoundRect(dst, 16 * u, 16 * u, p); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(3 * u); p.setColor(0xFFC4B5FD); c.drawRoundRect(dst, 16 * u, 16 * u, p); p.setStyle(Paint.Style.FILL); }
        boolean sub = r.value != null && r.value.length() > 26;
        p.setColor(r.act == null ? 0xFFB8BCD0 : 0xFFFFFFFF); p.setTypeface(Typeface.DEFAULT_BOLD); p.setTextSize(30 * u); p.setTextAlign(Paint.Align.LEFT);
        c.drawText(fit(r.label, 1000 * u, p), x + 52 * u, ry + (sub ? 40 : 54) * u, p);
        p.setTypeface(Typeface.DEFAULT); p.setColor(0xFFA5ABC8); p.setTextSize(24 * u);
        if (sub) { c.drawText(fit(r.value, 1070 * u - 52 * u, p), x + 52 * u, ry + 74 * u, p); }
        else { p.setTextAlign(Paint.Align.RIGHT); c.drawText(r.value == null ? "" : r.value, x + pw - 52 * u, ry + 54 * u, p); p.setTextAlign(Paint.Align.LEFT); }
      }
      if (pl.rows.size() > 6) { p.setColor(0x88FFFFFF); p.setTextSize(22 * u); p.setTextAlign(Paint.Align.CENTER); c.drawText((pl.sel + 1) + " / " + pl.rows.size(), x + pw / 2, y + ph - 12 * u, p); p.setTextAlign(Paint.Align.LEFT); }
    }

    String fit(String s, float max, Paint pt) { if (pt.measureText(s) <= max) return s; while (s.length() > 4 && pt.measureText(s + "..") > max) s = s.substring(0, s.length() - 1); return s + ".."; }
  }
}
