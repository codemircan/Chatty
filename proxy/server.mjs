import http from "node:http";
import { pathToFileURL } from "node:url";

export function proxy(id, secret, request = fetch) {
  if (!id || !secret)
    throw Error("Missing KICK_CLIENT_ID or KICK_CLIENT_SECRET");
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    const end = (status, payload = {}) => {
      res.writeHead(status);
      res.end(JSON.stringify(payload));
    };
    if (req.method !== "POST" || req.url !== "/token") return end(404);
    if (
      req.headers.origin ||
      req.headers["content-type"]?.split(";")[0] !==
        "application/x-www-form-urlencoded"
    )
      return end(403);
    try {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 16384) return end(413);
      }
      const data = new URLSearchParams(body);
      if (data.get("client_id") !== id) return end(400);
      const grant = data.get("grant_type");
      const form = new URLSearchParams({
        client_id: id,
        client_secret: secret,
        grant_type: grant,
      });
      if (grant === "authorization_code") {
        const redirect = "http://localhost:47823/auth/callback";
        if (
          data.get("redirect_uri") !== redirect ||
          !data.get("code") ||
          !/^[-A-Za-z0-9._~]{43,128}$/.test(data.get("code_verifier") ?? "")
        )
          return end(400);
        for (const key of ["code", "code_verifier", "redirect_uri"])
          form.set(key, data.get(key));
      } else if (grant === "refresh_token" && data.get("refresh_token"))
        form.set("refresh_token", data.get("refresh_token"));
      else return end(400);
      const upstream = await request("https://id.kick.com/oauth/token", {
        method: "POST",
        body: form,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!upstream.ok) return end(upstream.status);
      const { access_token, refresh_token, expires_in } = await upstream.json();
      if (!access_token) return end(502);
      end(200, { access_token, refresh_token, expires_in });
    } catch {
      end(502);
    }
  });
  server.requestTimeout = 15000;
  return server;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  proxy(process.env.KICK_CLIENT_ID, process.env.KICK_CLIENT_SECRET).listen(
    Number(process.env.PORT || 47824),
    "127.0.0.1",
  );
}
