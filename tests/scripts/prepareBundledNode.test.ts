import { describe, expect, it } from "vitest";
import { resolveDownloadUrl } from "../../scripts/prepare-bundled-node.mjs";

describe("prepare-bundled-node resolveDownloadUrl", () => {
  const darwinArm64 = { version: "24.22.3", platform: "darwin", arch: "arm64" };
  const winX64 = { version: "24.22.3", platform: "win32", arch: "x64" };

  it("defaults to official nodejs.org dist when no mirror env is set", () => {
    expect(resolveDownloadUrl(darwinArm64, {})).toEqual({
      distName: "node-v24.22.3-darwin-arm64",
      archiveExt: "tar.gz",
      url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz",
    });
    expect(resolveDownloadUrl(winX64, {})).toEqual({
      distName: "node-v24.22.3-win-x64",
      archiveExt: "zip",
      url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip",
    });
  });

  it("uses NODEJS_ORG_MIRROR and trims trailing slashes", () => {
    expect(
      resolveDownloadUrl(darwinArm64, {
        NODEJS_ORG_MIRROR: "https://registry.npmmirror.com/-/binary/node///",
      }).url,
    ).toBe("https://registry.npmmirror.com/-/binary/node/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz");
  });

  it("prefers BUNDLED_NODE_MIRROR over NODEJS_ORG_MIRROR and BUNDLED_NODE_URL over all", () => {
    expect(
      resolveDownloadUrl(darwinArm64, {
        NODEJS_ORG_MIRROR: "https://registry.npmmirror.com/-/binary/node",
        BUNDLED_NODE_MIRROR: "https://mirror.example.com/node/",
      }).url,
    ).toBe("https://mirror.example.com/node/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz");

    expect(
      resolveDownloadUrl(darwinArm64, {
        NODEJS_ORG_MIRROR: "https://registry.npmmirror.com/-/binary/node",
        BUNDLED_NODE_MIRROR: "https://mirror.example.com/node",
        BUNDLED_NODE_URL: "https://custom.example.com/node.tar.gz",
      }).url,
    ).toBe("https://custom.example.com/node.tar.gz");
  });
});
