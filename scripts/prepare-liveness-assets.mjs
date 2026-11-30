import { createHash } from "node:crypto";
import { cp, readFile } from "node:fs/promises";

const base = new URL("../", import.meta.url);
const vision = new URL("node_modules/@mediapipe/tasks-vision/", base);
const { version } = JSON.parse(await readFile(new URL("package.json", vision), "utf8"));
const { dependencies } = JSON.parse(await readFile(new URL("package.json", base), "utf8"));
if (version !== dependencies["@mediapipe/tasks-vision"]) {
  throw new Error("The MediaPipe WASM version must match the pinned dependency. Run npm ci.");
}

// Official Face Landmarker model: storage.googleapis.com/mediapipe-models/
// face_landmarker/face_landmarker/float16/1/face_landmarker.task
const model = await readFile(new URL("public/mediapipe/face-landmarker-1/face_landmarker.task", base));
const digest = createHash("sha256").update(model).digest("hex");
if (digest !== "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff") {
  throw new Error("Unexpected checksum for the local Face Landmarker model.");
}

await cp(new URL("wasm/", vision), new URL(`public/mediapipe/vision-${version}/`, base), { recursive: true });
