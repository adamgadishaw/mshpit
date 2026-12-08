import assert from "node:assert/strict";
import test from "node:test";
import {
  clientErrorSurface,
  clientErrorSurfaceFromScreen,
  clientCrashDiagnostic,
  clientCrashRequestId,
  normalizeClientCrashLocation,
  normalizeClientCrashReport,
} from "./clientCrashReport.mjs";

test("client crash reports derive stable codes and keep only a redacted message", () => {
  assert.deepEqual(normalizeClientCrashReport({
    kind: "render",
    platform: "ios",
    surface: "artist",
    message: `Cannot read 'photos' of "Jane's private note" for jane@example.com`,
    stack: "/private/path",
  }), {
    kind: "render",
    code: "PIT-APP-001",
    platform: "ios",
    surface: "artist",
    message: `Cannot read 'photos' of "<text>" for <email>`,
  });
  assert.equal(normalizeClientCrashReport({ kind: "made-up" }), null);
  assert.equal(normalizeClientCrashReport({ kind: "render", message: 42 }).message, undefined);
});

test("unexpected client fields collapse to safe finite values", () => {
  assert.deepEqual(normalizeClientCrashReport({
    kind: "runtime",
    platform: "Safari on Adam's phone",
    surface: "search?q=private",
  }), {
    kind: "runtime",
    code: "PIT-APP-002",
    platform: "unknown",
    surface: "app",
  });
});

test("surface projection never exposes an entity id or query", () => {
  assert.equal(clientErrorSurface("/artists/secret-artist?token=private"), "artist");
  assert.equal(clientErrorSurface("/venues/history#fan-photo"), "venue");
  assert.equal(clientErrorSurface("/shows/tm-123"), "show");
  assert.equal(clientErrorSurface("/search?q=private"), "search");
  assert.equal(clientErrorSurface("/unknown/private/value"), "app");
});

test("SPA screen projection distinguishes tab and overlay crashes without retaining navigation data", () => {
  assert.equal(clientErrorSurfaceFromScreen("tab_you"), "you");
  assert.equal(clientErrorSurfaceFromScreen("tab_feed"), "feed");
  assert.equal(clientErrorSurfaceFromScreen("artist_gallery"), "artist");
  assert.equal(clientErrorSurfaceFromScreen("venue_review"), "venue");
  assert.equal(clientErrorSurfaceFromScreen("media_viewer"), "post");
  assert.equal(clientErrorSurfaceFromScreen("post_create"), "post");
  assert.equal(clientErrorSurfaceFromScreen("post_edit"), "post");
  assert.equal(clientErrorSurfaceFromScreen("show"), "show");
  assert.equal(clientErrorSurfaceFromScreen("account_delete"), "settings");
  for (const privateValue of ["artist_private-id", "profile:@private", "search?q=private", null, {}]) {
    assert.equal(clientErrorSurfaceFromScreen(privateValue), "app");
  }
});

const asset = "index-0123456789abcdef0123456789abcdef.js";
const origin = "https://app.example";

test("a browser error projects only allowlisted classification and an emitted-asset location", () => {
  const error = new ReferenceError("privateName is not defined");
  error.stack = `ReferenceError: privateName is not defined\n    at privateFunction (${origin}/_expo/static/js/web/${asset}:12:456)`;
  const diagnostic = clientCrashDiagnostic(error, { origin });
  assert.deepEqual(diagnostic, {
    errorType: "ReferenceError", diagnosis: "reference", location: { asset, line: 12, column: 456 },
    message: "privateName is not defined",
  });
  // The undefined name in the message is the diagnosis; the stack's function name and origin are never sent.
  assert.equal(JSON.stringify(diagnostic).includes("privateFunction"), false);
  assert.equal(JSON.stringify(diagnostic).includes(origin), false);
  error.stack = `privateFunction@${origin}/_expo/static/js/web/${asset}:3:10`;
  assert.deepEqual(clientCrashDiagnostic(error, { origin }).location, { asset, line: 3, column: 10 });
});

test("a Metro loader crash reports the following app chunk instead of Expo's generic runtime", () => {
  const runtime = "__expo-metro-runtime-" + "a".repeat(32) + ".js";
  const screen = "ShowScreen-" + "b".repeat(32) + ".js";
  const error = new Error('Requiring unknown module "624"');
  error.stack = [
    'Error: Requiring unknown module "624"',
    "    at metroRequire (" + origin + "/_expo/static/js/web/" + runtime + ":282:12)",
    "    at renderShow (" + origin + "/_expo/static/js/web/" + screen + ":19:7)",
  ].join("\n");

  assert.deepEqual(clientCrashDiagnostic(error, { origin }), {
    errorType: "Error",
    diagnosis: "unknown",
    message: "Requiring unknown module #624",
    location: { asset: screen, line: 19, column: 7 },
  });

  error.stack = "    at metroRequire (" + origin + "/_expo/static/js/web/" + runtime + ":282:12)";
  assert.deepEqual(clientCrashDiagnostic(error, { origin }).location, {
    asset: runtime, line: 282, column: 12,
  });
});

test("only known React invariant markers become diagnosis buckets", () => {
  for (const marker of [130, 185, 301, 310, 321]) {
    assert.deepEqual(clientCrashDiagnostic(new Error(`Minified React error #${marker}; args[]=private`)), {
      errorType: "Error", diagnosis: `react${marker}`, message: `Minified React error #${marker}; args[]=private`,
    });
  }
  for (const message of ["Minified React error #123456; private", "private React error #310;"]) {
    assert.equal(clientCrashDiagnostic(new Error(message)).diagnosis, "unknown");
  }
  assert.deepEqual(clientCrashDiagnostic({ name: "privateName", message: "private" }), {
    errorType: "Unknown", diagnosis: "unknown", message: "private",
  });
  assert.deepEqual(clientCrashDiagnostic({ get name() { throw Error("private"); } }), {
    errorType: "Unknown", diagnosis: "unknown",
  });
});

test("private, third-party, malformed and unbuilt stack locations are never projected", () => {
  for (const url of [
    `https://elsewhere.example/_expo/static/js/web/${asset}`,
    `${origin}/_expo/static/js/web/${asset}?token=private`,
    `${origin}/_expo/static/js/web/${asset}#private`,
    `${origin}/_expo/static/js/web/private.js`,
    `${origin}/_expo/static/js/web/nested/${asset}`,
    `${origin}/_expo/static/js/web/${asset}.map`,
    `${origin}/private/${asset}`,
    `file:///private/${asset}`,
    `https://private:secret@app.example/_expo/static/js/web/${asset}`,
  ]) {
    assert.equal(clientCrashDiagnostic({ name: "TypeError", stack: `    at private (${url}:1:23)` }, { origin }).location, undefined);
  }
  const messageOnly = { name: "Error", stack: `Error: private ${origin}/_expo/static/js/web/${asset}:1:2` };
  assert.equal(clientCrashDiagnostic(messageOnly, { origin }).location, undefined);
  assert.equal(clientCrashDiagnostic({ name: "Error", stack: `    at private (${origin}/_expo/static/js/web/${asset}:1:2)` }).location, undefined);
});

test("normalization strips extra values and rejects location path or coordinate tricks", () => {
  const value = { kind: "render", platform: "web", surface: "landing", errorType: "TypeError", diagnosis: "private", location: { asset, line: 1, column: 10, private: "secret" } };
  assert.deepEqual(normalizeClientCrashReport(value), {
    kind: "render", code: "PIT-APP-001", platform: "web", surface: "landing",
    errorType: "TypeError", diagnosis: "type", location: { asset, line: 1, column: 10 },
  });
  assert.equal(normalizeClientCrashReport({ ...value, errorType: "__proto__" }).errorType, undefined);
  assert.equal(normalizeClientCrashReport({ ...value, platform: "ios" }).location, undefined);
  for (const invalidAsset of [`../${asset}`, `${asset}?private`, `${asset}.map`, "private", `index-${"a".repeat(31)}.js`]) {
    assert.equal(normalizeClientCrashLocation({ asset: invalidAsset, line: 1, column: 2 }), null);
  }
  for (const coordinate of [0, -1, 0.1, NaN, Infinity, "1", 10_000_000, null]) {
    assert.equal(normalizeClientCrashLocation({ asset, line: coordinate, column: 2 }), null);
    assert.equal(normalizeClientCrashLocation({ asset, line: 1, column: coordinate }), null);
  }
});

test("support receipts accept only generated UUID-shaped request references", () => {
  const uuid = "123e4567-e89b-42d3-a456-426614174000";
  assert.equal(clientCrashRequestId(uuid), uuid);
  for (const value of ["private", ` ${uuid}`, uuid + "?private", null, {}]) assert.equal(clientCrashRequestId(value), null);
});

test("WebKit top-level frames and the boot script still produce a location", () => {
  const error = new TypeError("undefined is not an object (evaluating 'profile.photos')");
  for (const name of ["global code", "module code", "eval code"]) {
    error.stack = `${name}@${origin}/_expo/static/js/web/${asset}:7:21`;
    assert.deepEqual(clientCrashDiagnostic(error, { origin }).location, { asset, line: 7, column: 21 }, name);
  }
  // Only those literal names: other text with a space before "@" is message text, not a frame.
  error.stack = `Error: failed for user profile@${origin}/_expo/static/js/web/${asset}:1:2`;
  assert.equal(clientCrashDiagnostic(error, { origin }).location, undefined);

  error.stack = `TypeError: x\n    at installMshpitWebBoot (${origin}/mshpit-web-boot-v1.js:23:5)`;
  assert.deepEqual(clientCrashDiagnostic(error, { origin }).location, { asset: "mshpit-web-boot-v1.js", line: 23, column: 5 });
  error.stack = `TypeError: x\n    at private (${origin}/private/mshpit-web-boot-v1.js:23:5)`;
  assert.equal(clientCrashDiagnostic(error, { origin }).location, undefined);
  assert.deepEqual(
    normalizeClientCrashLocation({ asset: "mshpit-web-boot-v1.js", line: 1, column: 2 }),
    { asset: "mshpit-web-boot-v1.js", line: 1, column: 2 },
  );
  assert.equal(normalizeClientCrashLocation({ asset: "mshpit-web-boot-v1.js.map", line: 1, column: 2 }), null);
});

test("the diagnostic message is redacted before it can leave the device", () => {
  const error = new SyntaxError(`Unexpected token 'h', "hello it's jane" is not valid JSON at https://api.example/x?token=1`);
  assert.equal(clientCrashDiagnostic(error).message, `Unexpected token 'h', "<text>" is not valid JSON at https://api.example/x`);
  assert.equal(clientCrashDiagnostic({ name: "Error", message: "" }).message, undefined);
});


test("runtime parser reports without a stack use only validated first-party event coordinates", () => {
  const error = { name: "SyntaxError", message: "Unexpected end of input", stack: "SyntaxError: Unexpected end of input" };
  const filename = origin + "/_expo/static/js/web/" + asset;
  const runtimeEvent = { filename, lineno: 1, colno: 42 };
  assert.equal(clientCrashDiagnostic(error, { origin }).location, undefined);
  assert.deepEqual(clientCrashDiagnostic(error, { origin, runtimeEvent }).location, { asset, line: 1, column: 42 });
  assert.deepEqual(clientCrashDiagnostic(error, { origin, runtimeEvent: { ...runtimeEvent, filename: origin + "/mshpit-web-boot-v1.js" } }).location, {
    asset: "mshpit-web-boot-v1.js", line: 1, column: 42,
  });
  const stack = "    at primary (" + filename + ":3:7)";
  assert.deepEqual(clientCrashDiagnostic({ ...error, stack }, { origin, runtimeEvent }).location, { asset, line: 3, column: 7 });
  for (const bad of [
    "https://other.example/_expo/static/js/web/" + asset, filename + "?secret=1", filename + "#private",
    origin + "/private/" + asset, "chrome-extension://example/" + asset, filename + ".map",
    "/_expo/static/js/web/" + asset, origin + "/_expo/static/js/web/nested/" + asset,
  ]) {
    assert.equal(clientCrashDiagnostic(error, { origin, runtimeEvent: { ...runtimeEvent, filename: bad } }).location, undefined);
  }
  assert.equal(clientCrashDiagnostic(error, { origin, runtimeEvent: { ...runtimeEvent, colno: 0 } }).location, undefined);
  assert.equal(clientCrashDiagnostic(error, { runtimeEvent }).location, undefined);
  assert.equal(clientCrashDiagnostic(null, { origin, runtimeEvent }).location, undefined);
});
