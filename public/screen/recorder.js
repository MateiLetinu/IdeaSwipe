// iPad microphone
// off -> starting -> listening <-> paused; error
const PAUSE_SILENCE_CHUNKS = 40; // 40 x 50 ms

class Recorder {
  constructor({ socket, onState, onLevel }) {
    this.socket = socket;
    this.onState = onState || (() => {});
    this.onLevel = onLevel || (() => {});
    this.state = 'off';
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.want = 'off'; // 'listening' | 'paused' | 'off'
    this.linked = false; // server is ready
    this.silence = 0; // silent chunks left
    socket.on('disconnect', () => {
      this.linked = false;
      if (this.want === 'listening') this.set('starting');
    });
  }

  set(state, detail) {
    this.state = state;
    this.onState(state, detail);
  }

  // Needs a tap first
  async start() {
    this.want = 'listening';
    if (this.state === 'listening' || this.state === 'starting') return;
    this.set('starting');
    try {
      if (!this.ctx) await this.openMic();
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      await this.link();
    } catch (e) {
      this.fail(e);
    }
  }

  async openMic() {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      throw new RecorderError('insecure', 'The microphone needs a secure (https) address. Open the app through the https link.');
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
        throw new RecorderError('denied', 'Microphone access is blocked. Allow it for this site in the browser settings, then try again.');
      }
      if (e.name === 'NotFoundError') throw new RecorderError('nomic', 'No microphone was found.');
      throw e;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    await this.ctx.audioWorklet.addModule('/screen/pcm-worklet.js');
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-worklet');
    this.node.port.onmessage = (e) => this.onAudio(e.data);
    src.connect(this.node);
    // Silent output keeps it running
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute).connect(this.ctx.destination);
    // Mic unplugged / revoked.
    this.stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      this.fail(new RecorderError('nomic', 'The microphone stopped.'));
    });
  }

  // Is the server ready?
  link() {
    return new Promise((resolve, reject) => {
      this.socket.timeout(15000).emit('audio:start', null, (err, r) => {
        if (err) return reject(new RecorderError('server', 'Could not reach the server.'));
        if (!r?.ok) return reject(new RecorderError('server', r?.error || 'Speech recognition is not available.'));
        if (this.want === 'off') return resolve();
        this.linked = true;
        this.set(this.want === 'paused' ? 'paused' : 'listening');
        resolve();
      });
    });
  }

  // Continue after a reconnect
  relink() {
    if (this.want === 'off' || !this.ctx) return;
    this.link().catch((e) => this.fail(e));
  }

  onAudio({ pcm, level }) {
    if (this.want === 'off' || !this.linked || !this.socket.connected) return;
    if (this.want === 'paused') {
      // Silence ends the sentence
      if (this.silence > 0) {
        this.silence--;
        this.socket.volatile.emit('audio:chunk', new ArrayBuffer(pcm.byteLength));
      }
      return;
    }
    this.onLevel(level);
    this.socket.volatile.emit('audio:chunk', pcm);
  }

  // Stop sending room audio (for a vote).
  pause() {
    if (this.want === 'off') return;
    this.want = 'paused';
    this.silence = PAUSE_SILENCE_CHUNKS;
    this.onLevel(0);
    this.set('paused');
  }

  async resume() {
    if (this.want === 'off' || !this.ctx) return this.start();
    this.want = 'listening';
    this.silence = 0;
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    if (this.linked) return this.set('listening');
    this.set('starting');
    if (this.socket.connected) this.link().catch((e) => this.fail(e));
  }

  // Close everything, including the mic.
  stop() {
    if (this.want !== 'off' && this.linked && this.socket.connected) this.socket.emit('audio:stop');
    this.want = 'off';
    this.linked = false;
    this.closeMic();
    this.onLevel(0);
    this.set('off');
  }

  closeMic() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.stream = this.ctx = this.node = null;
  }

  fail(e) {
    console.error(e);
    const keepMic = !(e instanceof RecorderError) || e.code === 'server';
    this.want = 'off';
    this.linked = false;
    if (!keepMic) this.closeMic();
    this.onLevel(0);
    this.set('error', e instanceof RecorderError ? e.message : 'Could not start listening. Try again.');
  }
}

class RecorderError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
