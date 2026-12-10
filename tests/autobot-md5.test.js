import { test } from "node:test";
import assert from "node:assert/strict";
import { md5 } from "../src/lib/autobot/md5.js";

test("MD5 matches standard empty-string and ASCII test vectors", () => {
  assert.equal(md5(""), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(md5("abc"), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(md5("message digest"), "f96b697d7cb7938d525a2f31aaf161d0");
});

test("MD5 hashes UTF-8 text consistently", () => {
  assert.equal(md5("✓ God First Deals"), "d15d0eb60764a309abd21271d5042fcb");
});
