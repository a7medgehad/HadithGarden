let current = null;

function stop() {
    if (!current) return;
    const { player, url } = current;
    player.pause();
    player.removeAttribute('src');
    player.load();
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    current = null;
}

async function play(message) {
    stop();
    const blob = message.file ? null : await audioFile(message.voice);
    if (!message.file && !blob) throw new Error('Recording is unavailable');
    const url = message.file ? chrome.runtime.getURL(message.file) : URL.createObjectURL(blob);
    const player = new Audio(url);
    player.volume = Math.min(1, Math.max(0, Number(message.volume ?? .8)));
    current = { player, url, prayer: message.prayer, voice: message.voice, playbackId: message.playbackId };
    player.addEventListener('ended', stop, { once: true });
    try {
        await player.play();
    } catch (error) {
        stop();
        throw error;
    }
    return { ok: true, voice: message.voice, volume: player.volume };
}

chrome.runtime.onMessage.addListener((message, _, send) => {
    if (message.target !== 'offscreen') return;
    if (message.action === 'stop') {
        stop();
        send({ ok: true });
    } else if (message.action === 'status') {
        send(current ? { playing: !current.player.paused, voice: current.voice, prayer: current.prayer,
            volume: current.player.volume, time: current.player.currentTime } : { playing: false });
    } else if (message.action === 'play') {
        play(message).then(send).catch(error => send({ ok: false, error: error.message }));
        return true;
    }
});
