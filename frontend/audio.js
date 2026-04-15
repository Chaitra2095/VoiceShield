// audio.js — Real Microphone Capture + Web Speech API
// Streams actual audio data to the backend via Socket.io

class AudioEngine {
  constructor(socket) {
    this.socket     = socket;
    this.isRunning  = false;
    this.stream     = null;
    this.context    = null;
    this.analyser   = null;
    this.processor  = null;
    this.source     = null;
    this.recognition= null;
    this.liveTranscript = '';
    this.frameInterval  = null;

    // Callbacks set by app.js
    this.onWaveformData    = null;
    this.onTranscript      = null;
    this.onError           = null;
    this.onPermissionDenied= null;
  }

  // ── Start full audio engine ───────────────────────────
  async start() {
    if (this.isRunning) return;
    try {
      await this._startMicrophone();
      this._startSpeechRecognition();
      this._startFrameLoop();
      this.isRunning = true;
      console.log('[Audio] Engine started');
    } catch (err) {
      console.error('[Audio] Start error:', err);
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        if (this.onPermissionDenied) this.onPermissionDenied();
      } else {
        if (this.onError) this.onError(err.message);
      }
      throw err;
    }
  }

  stop() {
    this.isRunning = false;
    clearInterval(this.frameInterval);
    this.frameInterval = null;

    if (this.processor) { try { this.processor.disconnect(); } catch(e){} this.processor = null; }
    if (this.source)    { try { this.source.disconnect(); }    catch(e){} this.source = null; }
    if (this.stream)    { this.stream.getTracks().forEach(t => t.stop()); this.stream = null; }
    if (this.context)   { try { this.context.close(); }        catch(e){} this.context = null; }
    if (this.recognition) {
      try { this.recognition.stop(); } catch(e){}
      this.recognition = null;
    }
    this.analyser = null;
    this.liveTranscript = '';
    console.log('[Audio] Engine stopped');
  }

  // ── Microphone via Web Audio API ─────────────────────
  async _startMicrophone() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        sampleRate:       16000,
        channelCount:     1,
      },
    });

    this.context  = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    this.source   = this.context.createMediaStreamSource(this.stream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.6;

    // ScriptProcessorNode — captures raw PCM samples per frame
    // (2048 samples at 16kHz = ~128ms per frame — good for real-time)
    this.processor = this.context.createScriptProcessor(2048, 1, 1);
    this.processor.onaudioprocess = (e) => {
      if (!this.isRunning) return;
      const rawData = e.inputBuffer.getChannelData(0);
      const samples = Array.from(rawData); // real Float32 PCM values

      // Send to backend for real analysis
      this.socket.emit('audio:frame', {
        samples,
        transcript: this.liveTranscript,
      });

      // Also drive local waveform from analyser
      if (this.onWaveformData && this.analyser) {
        const freqData = new Uint8Array(this.analyser.frequencyBinCount);
        this.analyser.getByteTimeDomainData(freqData);
        if (this.onWaveformData) this.onWaveformData(freqData);
      }
    };

    this.source.connect(this.analyser);
    this.source.connect(this.processor);
    this.processor.connect(this.context.destination);
    console.log('[Audio] Microphone started — sample rate:', this.context.sampleRate);
  }

  // ── Web Speech API (browser native, free, real-time) ─
  _startSpeechRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      console.warn('[Audio] Web Speech API not supported in this browser');
      if (this.onTranscript) this.onTranscript('(Speech recognition not supported — use Chrome)', false);
      return;
    }

    this.recognition = new SR();
    this.recognition.continuous    = true;
    this.recognition.interimResults = true;
    this.recognition.lang           = 'en-US';
    this.recognition.maxAlternatives= 1;

    this.recognition.onresult = (event) => {
      let interim = '';
      let finalStr = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const text = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalStr += text + ' ';
        } else {
          interim += text;
        }
      }
      if (finalStr) {
        this.liveTranscript = finalStr.trim();
        this.socket.emit('speech:transcript', { transcript: finalStr.trim(), isFinal: true });
        if (this.onTranscript) this.onTranscript(finalStr.trim(), true);
        // Reset after 8 seconds so keyword window stays fresh
        setTimeout(() => { this.liveTranscript = ''; }, 8000);
      } else if (interim) {
        this.liveTranscript = interim;
        if (this.onTranscript) this.onTranscript(interim, false);
      }
    };

    this.recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      console.warn('[Speech] Error:', event.error);
    };

    this.recognition.onend = () => {
      // Auto-restart if engine still running (speech API stops after silence)
      if (this.isRunning) {
        setTimeout(() => {
          if (this.isRunning && this.recognition) {
            try { this.recognition.start(); } catch(e){}
          }
        }, 300);
      }
    };

    try { this.recognition.start(); }
    catch(e) { console.warn('[Speech] Could not start:', e); }
    console.log('[Audio] Web Speech API started');
  }

  // ── Frame loop for waveform when processor is quiet ──
  _startFrameLoop() {
    this.frameInterval = setInterval(() => {
      if (!this.analyser || !this.isRunning) return;
      const data = new Uint8Array(this.analyser.frequencyBinCount);
      this.analyser.getByteTimeDomainData(data);
      if (this.onWaveformData) this.onWaveformData(data);
    }, 50); // 20fps waveform
  }

  // ── Get current mic level 0-100 for UI ───────────────
  getMicLevel() {
    if (!this.analyser) return 0;
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      sum += Math.abs(data[i] - 128);
    }
    return Math.min(100, Math.floor((sum / data.length) * 3));
  }

  // ── Check browser support ─────────────────────────────
  static isSupported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  static hasSpeechAPI() {
    return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  }
}

window.AudioEngine = AudioEngine;
