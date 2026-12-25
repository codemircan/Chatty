import { test } from "node:test";
import assert from "node:assert/strict";
import { proxy } from "./server.mjs";
test("only exchanges authorization codes and refreshes for the registered client", async (t) => {
  const seen = [];
  const server = proxy("local", "fake-secret", async (url, options) => {
    seen.push([url, Object.fromEntries(options.body)]);
    return Response.json({
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3600,
      other: "ignored",
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const post = (body) =>
    fetch("http://127.0.0.1:" + server.address().port + "/token", {
      method: "POST",
      body: new URLSearchParams({ client_id: "local", ...body }),
    });
  const valid = {
    grant_type: "authorization_code",
    redirect_uri: "http://localhost:47823/auth/callback",
    code: "demo",
    code_verifier: "a".repeat(64),
  };
  for (const bad of [
    { grant_type: "client_credentials" },
    { ...valid, client_id: "wrong" },
    { ...valid, redirect_uri: "https://example.org" },
    { ...valid, code_verifier: "" },
  ])
    assert.equal((await post(bad)).status, 400);
  const result = await post(valid);
  assert.deepEqual(await result.json(), {
    access_token: "access",
    refresh_token: "refresh",
    expires_in: 3600,
  });
  assert.equal(
    (await post({ grant_type: "refresh_token", refresh_token: "refresh" }))
      .status,
    200,
  );
  assert.equal(seen.length, 2);
  assert.equal(seen[0][1].client_secret, "fake-secret");
  assert.equal(seen[1][1].refresh_token, "refresh");
});
