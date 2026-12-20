import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { publish } from "../publish.mjs";

function fakeApi(release) {
  const calls = [];
  return {
    calls,
    async request(method, path, body) {
      calls.push([method, path, body]);
      if (method === "GET" && path === `/releases/${release.id}`) {
        return { data: release };
      }
      if (method === "GET" && path === "/releases/latest") {
        return { data: undefined };
      }
      return { data: {} };
    },
    async paginate() {
      return [{ ...release, draft: false }];
    },
  };
}

describe("publish", () => {
  const release = {
    id: 7,
    tag_name: "v1.2.0",
    draft: true,
    html_url: "https://github.com/o/r/releases/tag/v1.2.0",
    upload_url: "https://uploads.github.com/repos/o/r/releases/7/assets{?name,label}",
    assets: [{ id: 70, name: "old.jar" }],
  };

  it("replaces every file of the draft, hidden ones too, then publishes it by ID", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "release-publish-"));
    writeFileSync(join(dir, "app.jar"), "jar");
    writeFileSync(join(dir, ".sig"), "sig");
    const uploads = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      uploads.push(url.searchParams.get("name"));
      return new Response("{}", { status: 201 });
    });
    const api = fakeApi(release);
    await publish({ api, token: "t", releaseId: 7, assetsDir: dir, log: () => {} });

    assert.deepEqual(uploads, [".sig", "app.jar"]);
    assert.deepEqual(api.calls[1], ["DELETE", "/releases/assets/70", undefined]);
    assert.ok(api.calls.some(([m, p, b]) => m === "PATCH" && p === "/releases/7" && b.draft === false));
  });

  it("leaves a published release alone", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 201 }));
    const api = fakeApi({ ...release, draft: false });
    const messages = [];
    await publish({ api, token: "t", releaseId: 7, assetsDir: "/nonexistent", log: (m) => messages.push(m) });
    assert.match(messages[0], /already published/);
    assert.equal(fetch.mock.callCount(), 0);
    assert.ok(!api.calls.some(([m, , b]) => m === "DELETE" || b?.draft !== undefined));
  });
});
