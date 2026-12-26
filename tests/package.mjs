import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const { productName, version } = await json("src-tauri/tauri.conf.json");
assert.equal((await json("package.json")).version, version);
const manifest = await readFile("src-tauri/Cargo.toml", "utf8");
assert.equal(manifest.match(/^version\s*=\s*"([^"]+)"/m)?.[1], version);

const root = "src-tauri/target/release/";
const output = root + "windows-" + version + "/";
await mkdir(output, { recursive: true });
const hashes = [];
for (const path of [
  "chatty.exe",
  "bundle/nsis/" + productName + "_" + version + "_x64-setup.exe",
]) {
  const bytes = await readFile(root + path);
  assert.equal(bytes.toString("ascii", 0, 2), "MZ");
  const offset = bytes.readUInt32LE(60);
  assert.equal(bytes.readUInt32LE(offset), 0x4550);
  // NSIS can use a 32-bit bootstrapper for an x64 payload.
  if (path === "chatty.exe")
    assert.equal(bytes.readUInt16LE(offset + 4), 0x8664);
  const filename = path.split("/").pop();
  await writeFile(output + filename, bytes);
  hashes.push(
    createHash("sha256").update(bytes).digest("hex") + "  " + filename,
  );
}
await writeFile(output + "SHA256SUMS.txt", hashes.join("\n") + "\n");
console.log(output);
console.log(hashes.join("\n"));
