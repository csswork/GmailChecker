async function play() {
  const audio = new Audio("notification.wav");
  let timeout;
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        audio.addEventListener("ended", resolve, { once: true });
        audio.addEventListener("error", reject, { once: true });
        audio.play().catch(reject);
      }),
      new Promise(resolve => { timeout = setTimeout(resolve, 2000); })
    ]);
  } finally {
    clearTimeout(timeout);
    audio.pause();
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action !== "play-notification-sound" || sender.id !== chrome.runtime.id || sender.tab) return;
  play().then(() => reply({ played: true }), () => reply({ played: false }));
  return true;
});
