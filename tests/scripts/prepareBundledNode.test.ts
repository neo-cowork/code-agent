import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error —— 纯 JS 构建脚本，无类型声明（单行 import 才能被 ts-expect-error 压住 TS7016）
import { parseShasums256, resolveDownloadUrl, verifyArchiveSha256 } from "../../scripts/prepare-bundled-node.mjs";

describe("prepare-bundled-node mirror & SHA-256 verification", () => {
  const darwinArm64 = { version: "24.22.3", platform: "darwin", arch: "arm64" };
  const winX64 = { version: "24.22.3", platform: "win32", arch: "x64" };

  it("defaults to official nodejs.org dist when no mirror env is set", () => {
    expect(resolveDownloadUrl(darwinArm64, {})).toEqual({
      distName: "node-v24.22.3-darwin-arm64",
      archiveExt: "tar.gz",
      archiveName: "node-v24.22.3-darwin-arm64.tar.gz",
      url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz",
      shasumsUrl: "https://nodejs.org/dist/v24.22.3/SHASUMS256.txt",
      fromMirror: false,
    });
    expect(resolveDownloadUrl(winX64, {})).toEqual({
      distName: "node-v24.22.3-win-x64",
      archiveExt: "zip",
      archiveName: "node-v24.22.3-win-x64.zip",
      url: "https://nodejs.org/dist/v24.22.3/node-v24.22.3-win-x64.zip",
      shasumsUrl: "https://nodejs.org/dist/v24.22.3/SHASUMS256.txt",
      fromMirror: false,
    });
  });

  it("uses NODEJS_ORG_MIRROR, trims trailing slashes, and keeps official SHASUMS256 URL", () => {
    const resolved = resolveDownloadUrl(darwinArm64, {
      NODEJS_ORG_MIRROR: "  https://registry.npmmirror.com/-/binary/node///  ",
    });
    expect(resolved.url).toBe("https://registry.npmmirror.com/-/binary/node/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz");
    expect(resolved.shasumsUrl).toBe("https://nodejs.org/dist/v24.22.3/SHASUMS256.txt");
    expect(resolved.fromMirror).toBe(true);
  });

  it("prefers BUNDLED_NODE_MIRROR over NODEJS_ORG_MIRROR and trimmed BUNDLED_NODE_URL over all", () => {
    expect(
      resolveDownloadUrl(darwinArm64, {
        BUNDLED_NODE_URL: "   ",
        NODEJS_ORG_MIRROR: "https://registry.npmmirror.com/-/binary/node",
        BUNDLED_NODE_MIRROR: "https://mirror.example.com/node/",
      }).url,
    ).toBe("https://mirror.example.com/node/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz");

    expect(
      resolveDownloadUrl(darwinArm64, {
        NODEJS_ORG_MIRROR: "https://registry.npmmirror.com/-/binary/node",
        BUNDLED_NODE_MIRROR: "https://mirror.example.com/node",
        BUNDLED_NODE_URL: "  https://custom.example.com/node.tar.gz  ",
      }).url,
    ).toBe("https://custom.example.com/node.tar.gz");
  });

  it("rejects non-https, malformed, or query/fragment mirror URLs", () => {
    expect(() => resolveDownloadUrl(darwinArm64, { NODEJS_ORG_MIRROR: "http://mirror.example.com/node" })).toThrow(/https:/);
    expect(() => resolveDownloadUrl(darwinArm64, { NODEJS_ORG_MIRROR: "///" })).toThrow(/Invalid/);
    expect(() => resolveDownloadUrl(darwinArm64, { NODEJS_ORG_MIRROR: "https://mirror.example.com/node?foo=1" })).toThrow(/query or fragment/);
    expect(() => resolveDownloadUrl(darwinArm64, { BUNDLED_NODE_URL: "http://custom.example.com/node.tar.gz" })).toThrow(/https:/);
  });

  it("parses SHASUMS256.txt and rejects tampered archives", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pbn-sha-test-"));
    try {
      const archive = path.join(dir, "node-v24.22.3-darwin-arm64.tar.gz");
      const content = Buffer.from("official-node-archive-bytes");
      writeFileSync(archive, content);
      const expectedSha = createHash("sha256").update(content).digest("hex");
      const shasums = [
        `${"0".repeat(64)}  node-v24.22.3-win-x64.zip`,
        `${expectedSha}  node-v24.22.3-darwin-arm64.tar.gz`,
      ].join("\n");

      expect(parseShasums256(shasums, "node-v24.22.3-darwin-arm64.tar.gz")).toBe(expectedSha);
      expect(() => parseShasums256(shasums, "missing.tar.gz")).toThrow(/not found/);
      await expect(verifyArchiveSha256(archive, expectedSha)).resolves.toBe(expectedSha);
      await expect(verifyArchiveSha256(archive, "f".repeat(64))).rejects.toThrow(/SHA-256 mismatch/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
