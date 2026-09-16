const test = require("node:test");
const assert = require("node:assert/strict");
const { sniffImage, imageDimensions } = require("../../lib/uploads");

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000100000000806000000", "hex");
const GIF = Buffer.from("474946383961" + "0a00" + "0500" + "f70000000000", "hex");
const JPG = Buffer.from("ffd8ffe000104a46494600010100", "hex");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
const SVG = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>");

test("sniffImage detects real types, rejects svg/other", () => {
  assert.deepEqual(sniffImage(PNG), { mime: "image/png", ext: "png" });
  assert.deepEqual(sniffImage(GIF), { mime: "image/gif", ext: "gif" });
  assert.deepEqual(sniffImage(JPG), { mime: "image/jpeg", ext: "jpg" });
  assert.deepEqual(sniffImage(WEBP), { mime: "image/webp", ext: "webp" });
  assert.equal(sniffImage(SVG), null);
  assert.equal(sniffImage(Buffer.from("hello")), null);
});
test("imageDimensions reads png and gif", () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000001000000008008060000", "hex");
  assert.deepEqual(imageDimensions(png, "image/png"), { width: 256, height: 128 });
  const gif = Buffer.from("47494638396140010500", "hex");
  assert.deepEqual(imageDimensions(gif, "image/gif"), { width: 320, height: 5 });
});
