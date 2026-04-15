// audioAnalyzer.js — Real audio signal analysis
// Processes raw Float32 amplitude data from the browser microphone

/**
 * Compute RMS (Root Mean Square) energy from amplitude samples
 * This is the actual volume/energy of the audio signal
 */
function computeRMS(samples) {
  if (!samples || samples.length === 0) return 0;
  const sumSq = samples.reduce((acc, v) => acc + v * v, 0);
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Compute Zero-Crossing Rate — how often the signal crosses zero
 * High ZCR + high energy → possible voice stress / screaming
 */
function computeZCR(samples) {
  if (!samples || samples.length < 2) return 0;
  let crossings = 0;
  for (let i = 1; i < samples.length; i++) {
    if ((samples[i] >= 0) !== (samples[i - 1] >= 0)) crossings++;
  }
  return crossings / (samples.length - 1);
}

/**
 * Compute signal variance (instability = stress indicator)
 */
function computeVariance(samples) {
  if (!samples || samples.length === 0) return 0;
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  const variance = samples.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / samples.length;
  return variance;
}

/**
 * Compute spectral flux — change in energy between consecutive frames
 * Sudden spikes indicate panic/distress vocalisation
 */
function computeSpectralFlux(currentSamples, previousSamples) {
  if (!previousSamples || previousSamples.length === 0) return 0;
  const len = Math.min(currentSamples.length, previousSamples.length);
  let flux = 0;
  for (let i = 0; i < len; i++) {
    const diff = Math.abs(currentSamples[i]) - Math.abs(previousSamples[i]);
    flux += diff > 0 ? diff : 0;
  }
  return flux / len;
}

/**
 * Main analysis function — takes raw amplitude array + previous frame
 * Returns normalized scores (0–100) for each detection dimension
 */
function analyzeAudioFrame({ samples, previousSamples, panicKeyword, transcript, repCount }) {
  const rms = computeRMS(samples);
  const zcr = computeZCR(samples);
  const variance = computeVariance(samples);
  const flux = computeSpectralFlux(samples, previousSamples || []);

  // ── Keyword Match Score ───────────────────────────────
  // Real: checks live speech-to-text transcript from browser
  let keywordScore = 0;
  if (transcript && panicKeyword) {
    const t = transcript.toUpperCase();
    const kw = panicKeyword.toUpperCase();
    if (t.includes(kw)) {
      keywordScore = 85 + Math.min(15, repCount * 5);
    } else {
      // Partial phonetic proximity (simple heuristic)
      const kwChars = new Set(kw.split(''));
      const overlap = [...kwChars].filter((c) => t.includes(c)).length;
      keywordScore = Math.floor((overlap / kwChars.size) * 30);
    }
  }

  // ── Voice Stress Score ────────────────────────────────
  // Based on RMS energy + ZCR combination
  // Normal speech: rms ~0.05-0.2, zcr ~0.1-0.3
  // Stress/panic:  rms >0.3,       zcr >0.4
  const normalizedRMS = Math.min(1, rms / 0.5);         // 0.5 = near clipping
  const normalizedZCR = Math.min(1, zcr / 0.5);
  const stressScore = Math.floor(
    (normalizedRMS * 0.6 + normalizedZCR * 0.4) * 100
  );

  // ── Tone Anomaly Score ────────────────────────────────
  // High variance + high spectral flux = irregular/erratic speech
  const normalizedVariance = Math.min(1, variance / 0.05);
  const normalizedFlux = Math.min(1, flux / 0.1);
  const toneAnomalyScore = Math.floor(
    (normalizedVariance * 0.5 + normalizedFlux * 0.5) * 100
  );

  // ── Repetition Index ─────────────────────────────────
  // Provided by caller (tracks how many times keyword heard in window)
  const repScore = Math.min(100, repCount * 33); // 3 reps = 99%

  // ── Overall Confidence / Threat Level ────────────────
  const confidence = Math.floor(
    keywordScore * 0.40 +
    stressScore * 0.25 +
    toneAnomalyScore * 0.20 +
    repScore * 0.15
  );

  // Danger Threshold
  // Rule 1: keyword detected + (rep >= 3 OR confidence > 75)
  // Rule 2: toneAnomaly >= 80 AND stress >= 60 — instant trigger, no keyword needed
  const isDanger =
    (keywordScore > 80 && (repCount >= 3 || confidence > 75)) ||
    (toneAnomalyScore >= 80 && stressScore >= 60);

  return {
    rms: parseFloat(rms.toFixed(4)),
    zcr: parseFloat(zcr.toFixed(4)),
    variance: parseFloat(variance.toFixed(6)),
    flux: parseFloat(flux.toFixed(6)),
    scores: {
      keyword: Math.min(100, keywordScore),
      stress:  Math.min(100, stressScore),
      toneAnomaly: Math.min(100, toneAnomalyScore),
      repetition:  Math.min(100, repScore),
    },
    confidence: Math.min(100, confidence),
    isDanger,
  };
}

/**
 * Compute waveform bars for visualization (downsample to N bars)
 * Returns array of 0-100 values
 */
function computeWaveformBars(samples, numBars = 40) {
  if (!samples || samples.length === 0) return new Array(numBars).fill(2);
  const chunkSize = Math.floor(samples.length / numBars);
  const bars = [];
  for (let i = 0; i < numBars; i++) {
    const chunk = samples.slice(i * chunkSize, (i + 1) * chunkSize);
    const rms = computeRMS(chunk);
    bars.push(Math.min(100, Math.floor(rms * 400))); // scale to visual range
  }
  return bars;
}

module.exports = { analyzeAudioFrame, computeWaveformBars, computeRMS };
