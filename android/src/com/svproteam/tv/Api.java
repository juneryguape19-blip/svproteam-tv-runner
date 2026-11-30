package com.svproteam.tv;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;

/** Minimal HTTP client for the SVProTeam n8n edge (device registration + wallpapers). */
final class Api {
  static final class Res { int code; String body = ""; }
  private Api() {}

  private static HttpURLConnection open(String path, String method) throws IOException {
    HttpURLConnection c = (HttpURLConnection) new URL(Cfg.BASE + path).openConnection();
    c.setRequestMethod(method);
    c.setConnectTimeout(8000);
    c.setReadTimeout(20000);
    c.setRequestProperty("X-SVPT-Device", Cfg.DEVKEY);
    c.setRequestProperty("Accept", "application/json");
    return c;
  }

  static Res postJson(String path, String json) {
    Res r = new Res();
    try {
      HttpURLConnection c = open(path, "POST");
      c.setDoOutput(true);
      c.setRequestProperty("Content-Type", "application/json");
      OutputStream o = c.getOutputStream();
      o.write(json.getBytes("UTF-8"));
      o.close();
      r.code = c.getResponseCode();
      InputStream in = r.code >= 400 ? c.getErrorStream() : c.getInputStream();
      if (in != null) r.body = readAll(in);
      c.disconnect();
    } catch (Exception e) { r.code = -1; r.body = String.valueOf(e.getMessage()); }
    return r;
  }

  static byte[] getBytes(String path) throws IOException {
    HttpURLConnection c = open(path, "GET");
    if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
    InputStream in = c.getInputStream();
    ByteArrayOutputStream bo = new ByteArrayOutputStream(64 * 1024);
    byte[] b = new byte[8192]; int n;
    while ((n = in.read(b)) > 0) bo.write(b, 0, n);
    in.close(); c.disconnect();
    return bo.toByteArray();
  }

  static String readAll(InputStream in) throws IOException {
    ByteArrayOutputStream bo = new ByteArrayOutputStream();
    byte[] b = new byte[4096]; int n;
    while ((n = in.read(b)) > 0) bo.write(b, 0, n);
    in.close();
    return bo.toString("UTF-8");
  }
}
