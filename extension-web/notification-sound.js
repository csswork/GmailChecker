export async function playNotificationSound() {
  // The worker awaits playback inside its serialized check, after feed parsing
  // has closed its document. Both operations use the same offscreen page so
  // it can still handle either message if Chrome has restarted the worker.
  const documents = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (!documents.length) {
    await chrome.offscreen.createDocument({
      url: "feed.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification: "播放新邮件通知提示音"
    });
  }
  try {
    await chrome.runtime.sendMessage({ action: "play-notification-sound" });
  } finally {
    await chrome.offscreen.closeDocument();
  }
}
