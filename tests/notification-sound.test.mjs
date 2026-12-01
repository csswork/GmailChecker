import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { playNotificationSound } from "../extension-web/notification-sound.js";

test("the notification document remains open until playback replies, including on failure", async t => {
  const calls = [];
  let finish;
  const playback = new Promise((resolve, reject) => { finish = reject; });
  const started = Promise.withResolvers();
  globalThis.chrome = {
    runtime: {
      getContexts: async () => [],
      async sendMessage({ action }) {
        calls.push(action);
        started.resolve();
        return playback;
      }
    },
    offscreen: {
      async createDocument({ url, reasons }) { calls.push([url, reasons]); },
      async closeDocument() { calls.push("close"); }
    }
  };
  t.after(() => { delete globalThis.chrome; });
  const complete = playNotificationSound();
  await started.promise;
  assert.deepEqual(calls, [["feed.html", ["AUDIO_PLAYBACK"]], "play-notification-sound"]);
  finish(new Error("Audio unavailable"));
  await assert.rejects(complete, /Audio unavailable/);
  assert.equal(calls.at(-1), "close");
});

test("the bundled chime is a short, audible PCM file", () => {
  const wav = readFileSync(new URL("../extension-web/notification.wav", import.meta.url));
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt16LE(20), 1);
  const seconds = wav.readUInt32LE(40) / wav.readUInt32LE(28);
  assert.ok(seconds > 0.1 && seconds < 1);
  assert.ok(wav.subarray(44).some(byte => byte > 0));
});
