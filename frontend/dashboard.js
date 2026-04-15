// dashboard.js — Real-time Waveform + Detection Score Renderer

class Dashboard {
  constructor() {
    this.waveformEl   = document.getElementById('waveform');
    this.bars         = [];
    this.NUM_BARS     = 40;
    this.isDanger     = false;
    this._buildWaveform();
  }

  _buildWaveform() {
    if (!this.waveformEl) return;
    this.waveformEl.innerHTML = '';
    this.bars = [];
    for (let i = 0; i < this.NUM_BARS; i++) {
      const bar = document.createElement('div');
      bar.className = 'wv-bar';
      this.waveformEl.appendChild(bar);
      this.bars.push(bar);
    }
  }

  // Called with Uint8Array from Web Audio analyser (0–255 time domain)
  updateFromTimeDomain(uint8Array) {
    if (!this.bars.length) return;
    const step  = Math.floor(uint8Array.length / this.NUM_BARS);
    const isDgr = this.isDanger;
    for (let i = 0; i < this.NUM_BARS; i++) {
      const val     = uint8Array[i * step] || 128;
      const height  = Math.max(3, Math.abs(val - 128) * 0.85); // 0–54px
      const bar     = this.bars[i];
      bar.style.height = height + 'px';
      if (isDgr) bar.classList.add('danger');
      else       bar.classList.remove('danger');
    }
  }

  // Called with server-computed bars array (0–100)
  updateFromServer(barsArray) {
    if (!this.bars.length || !barsArray) return;
    const isDgr = this.isDanger;
    for (let i = 0; i < Math.min(this.NUM_BARS, barsArray.length); i++) {
      const height = Math.max(3, Math.floor(barsArray[i] * 0.55)); // scale
      this.bars[i].style.height = height + 'px';
      if (isDgr) this.bars[i].classList.add('danger');
      else       this.bars[i].classList.remove('danger');
    }
  }

  // Idle flatline with tiny noise
  idleWave() {
    this.bars.forEach((b, i) => {
      const h = 2 + Math.sin(Date.now() / 500 + i * 0.4) * 1.5;
      b.style.height = h + 'px';
      b.classList.remove('danger');
    });
  }

  setDanger(isDanger) {
    this.isDanger = isDanger;
  }

  // Update detection score bars (dashboard page + home page mirror)
  updateScores({ keyword = 0, stress = 0, toneAnomaly = 0, repetition = 0 } = {}) {
    // Dashboard page
    this._setBar('db-keyword', 'dp-keyword', keyword);
    this._setBar('db-stress',  'dp-stress',  stress);
    this._setBar('db-tone',    'dp-tone',    toneAnomaly);
    this._setBar('db-rep',     'dp-rep',     repetition);
    // Home page mirrors (different IDs in the home card)
    this._setBar('db-stress-h', 'dp-stress-h', stress);
    this._setBar('db-tone-h',   'dp-tone-h',   toneAnomaly);
    // Home page keyword bar shares the same id="db-keyword" — already updated above
  }

  _setBar(barId, pctId, val) {
    const barEl = document.getElementById(barId);
    const pctEl = document.getElementById(pctId);
    if (!barEl || !pctEl) return;
    barEl.style.width = Math.min(100, val) + '%';
    pctEl.textContent = Math.min(100, Math.round(val)) + '%';
    // Color by severity
    if (val > 70)      { barEl.style.background = 'var(--danger)'; barEl.style.boxShadow = '0 0 5px var(--danger)'; }
    else if (val > 40) { barEl.style.background = 'var(--amber)';  barEl.style.boxShadow = '0 0 5px var(--amber)'; }
    else               { barEl.style.background = 'var(--neon)';   barEl.style.boxShadow = '0 0 4px var(--neon)'; }
  }

  resetScores() {
    ['keyword','stress','tone','rep'].forEach(k => {
      this._setBar(`db-${k}`, `dp-${k}`, 0);
    });
    // Reset home page mirrors too
    this._setBar('db-stress-h', 'dp-stress-h', 0);
    this._setBar('db-tone-h',   'dp-tone-h',   0);
  }

  // Update system state orb
  setSystemState(state) {
    // state: 'idle' | 'listening' | 'danger'
    const orb  = document.getElementById('stateOrb');
    const lbl  = document.getElementById('stateLbl');
    const rings= document.querySelectorAll('.state-ring');
    if (!orb || !lbl) return;

    orb.className = `state-orb ${state}`;
    if (state === 'idle') {
      orb.textContent = '🎙️';
      lbl.textContent = 'IDLE — Not Monitoring';
      lbl.className = 'state-lbl';
      rings.forEach(r => r.style.borderColor = 'rgba(110,140,190,.3)');
    } else if (state === 'listening') {
      orb.textContent = '🎙️';
      lbl.textContent = 'LISTENING — Monitoring Active';
      lbl.className = 'state-lbl active-lbl';
      rings.forEach(r => r.style.borderColor = 'rgba(0,212,255,.3)');
    } else if (state === 'danger') {
      orb.textContent = '🚨';
      lbl.textContent = 'DANGER DETECTED';
      lbl.className = 'state-lbl danger-lbl';
      rings.forEach(r => r.style.borderColor = 'rgba(255,23,68,.4)');
    }
    this.setDanger(state === 'danger');
  }

  // Animate idle wave on requestAnimationFrame
  startIdleAnimation() {
    if (this._idleRAF) return;
    const tick = () => {
      this.idleWave();
      this._idleRAF = requestAnimationFrame(tick);
    };
    this._idleRAF = requestAnimationFrame(tick);
  }

  stopIdleAnimation() {
    if (this._idleRAF) { cancelAnimationFrame(this._idleRAF); this._idleRAF = null; }
  }
}

window.Dashboard = Dashboard;
