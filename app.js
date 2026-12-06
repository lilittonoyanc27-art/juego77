import { ROUNDS, SPANISH_ALPHABET } from './data.js';

const OPTION_KEYS = ['A', 'B', 'C', 'D'];

const WHEEL_SECTORS = [
  { label: '100', points: 100, type: 'points', fill: '#F97316', text: '#FFFFFF' },
  { label: '350', points: 350, type: 'points', fill: '#FEF3C7', text: '#7C2D12' },
  { label: '200', points: 200, type: 'points', fill: '#EA580C', text: '#FFFFFF' },
  { label: '500', points: 500, type: 'points', fill: '#FACC15', text: '#7C2D12' },
  { label: '150', points: 150, type: 'points', fill: '#FB923C', text: '#FFFFFF' },
  { label: '×2', points: 0, type: 'double', fill: '#059669', text: '#FFFFFF' },
  { label: '250', points: 250, type: 'points', fill: '#FFEDD5', text: '#9A3412' },
  { label: '400', points: 400, type: 'points', fill: '#DC2626', text: '#FFFFFF' },
  { label: '300', points: 300, type: 'points', fill: '#F59E0B', text: '#FFFFFF' },
  { label: '600', points: 600, type: 'points', fill: '#FFFBEB', text: '#9A3412' },
  { label: '450', points: 450, type: 'points', fill: '#C2410C', text: '#FFFFFF' },
  { label: '+150', points: 150, type: 'bonus', fill: '#FDE047', text: '#7C2D12' },
];

let activeSpinTimeout = null;
let activeTickTimeouts = [];

function cancelActiveSpin() {
  if (activeSpinTimeout !== null) {
    clearTimeout(activeSpinTimeout);
    activeSpinTimeout = null;
  }
  activeTickTimeouts.forEach((id) => clearTimeout(id));
  activeTickTimeouts = [];
}

// Web Audio synthesized game-show chimes (zero external audio dependencies)
const SoundFX = (() => {
  let ctx = null;
  let enabled = true;

  function ensureContext() {
    if (!enabled) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function tone(freq, duration, startOffset = 0, type = 'sine', gainValue = 0.09) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime + startOffset;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainValue, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  return {
    isEnabled() {
      return enabled;
    },
    toggle() {
      enabled = !enabled;
      if (enabled) tone(523.25, 0.1, 0, 'sine', 0.06);
      return enabled;
    },
    correctAnswer() {
      tone(523.25, 0.14, 0, 'triangle', 0.08);
      tone(659.25, 0.16, 0.08, 'triangle', 0.08);
      tone(783.99, 0.22, 0.16, 'triangle', 0.09);
    },
    wrongAnswer() {
      tone(220, 0.16, 0, 'sine', 0.08);
      tone(185, 0.24, 0.11, 'sine', 0.08);
    },
    letterHit() {
      tone(659.25, 0.14, 0, 'triangle', 0.09);
      tone(880, 0.18, 0.08, 'triangle', 0.1);
      tone(1046.5, 0.28, 0.16, 'sine', 0.1);
    },
    letterMiss() {
      tone(293.66, 0.12, 0, 'sine', 0.06);
      tone(246.94, 0.18, 0.09, 'sine', 0.06);
    },
    wheelTick() {
      tone(720, 0.035, 0, 'triangle', 0.05);
    },
    wheelLand() {
      tone(587.33, 0.12, 0, 'triangle', 0.08);
      tone(880, 0.2, 0.08, 'triangle', 0.09);
    },
    victory() {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((n, idx) => tone(n, 0.28, idx * 0.1, 'triangle', 0.1));
    },
    click() {
      tone(440, 0.045, 0, 'sine', 0.03);
    },
  };
})();

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createInitialRoundState(round) {
  return {
    roundId: round.id,
    queue: round.questions.map((_, i) => i),
    queuePos: 0,
    isBonusLoop: false,
    missedIndices: [],
    answeredCorrect: 0,
    answeredWrong: 0,
    score: 0,
    wheelRotation: 0,
    isSpinning: false,
    turnSector: null, // sector landed on for current turn
    pickedLetters: [],
    justRevealedLetter: null,
    phase: 'ANSWERING', // 'ANSWERING' | 'SPIN_WHEEL' | 'PICK_LETTER' | 'POST_PICK' | 'WRONG_ANSWER'
    selectedOption: null,
    lastPickResult: null, // { letter: string, hit: boolean, count: number, pointsAdded: number }
    wordSolved: false,
    showVictoryModal: false,
    practiceAfterSolve: false,
    practiceFinished: false,
    translations: {
      title: false,
      instruction: false,
      section: false,
      prompt: false,
      reply: false,
    },
  };
}

const state = {
  activeRoundIndex: 0,
  rounds: ROUNDS.map((round) => createInitialRoundState(round)),
};

function getCurrentRound() {
  return ROUNDS[state.activeRoundIndex];
}

function getCurrentRoundState() {
  return state.rounds[state.activeRoundIndex];
}

function getCurrentQuestion() {
  const round = getCurrentRound();
  const rs = getCurrentRoundState();
  const qIndex = rs.queue[rs.queuePos] ?? 0;
  return round.questions[qIndex];
}

function isLetterRevealed(roundState, letter) {
  return roundState.pickedLetters.includes(letter);
}

function countRevealedPositions(round, roundState) {
  let count = 0;
  for (const ch of round.secretWord) {
    if (roundState.pickedLetters.includes(ch)) count += 1;
  }
  return count;
}

function isAllLettersSolved(round, roundState) {
  for (const ch of round.secretWord) {
    if (!roundState.pickedLetters.includes(ch)) return false;
  }
  return true;
}

function formatReplyWithAnswer(replyEs, selectedText, showBlank) {
  if (showBlank || !selectedText) {
    return escapeHtml(replyEs).replace(
      '______',
      '<span class="inline-block min-w-[6.5rem] border-b-2 border-[#EA580C]/50 text-center text-[#9A3412]/70 font-semibold px-1.5 mx-0.5">______</span>'
    );
  }
  return escapeHtml(replyEs).replace(
    '______',
    `<span class="inline-block border-b-2 border-[#059669] text-[#065F46] font-bold px-2 mx-0.5 bg-[#ECFDF5] rounded-md">${escapeHtml(selectedText)}</span>`
  );
}

function canSpinWheel(rs) {
  if (rs.isSpinning) return false;
  if (rs.phase === 'SPIN_WHEEL') return true;
  if (rs.phase === 'ANSWERING' && !rs.turnSector) return true;
  if (rs.wordSolved) return true;
  return false;
}

function scheduleSpinTicks() {
  // Decelerating wooden peg click schedule matching the 3.2s cubic-bezier spin
  const tickTimesMs = [
    70, 145, 225, 315, 415, 525, 650, 790, 950,
    1130, 1340, 1580, 1860, 2190, 2580, 2980,
  ];
  tickTimesMs.forEach((ms) => {
    const id = setTimeout(() => SoundFX.wheelTick(), ms);
    activeTickTimeouts.push(id);
  });
}

function handleSpinWheel() {
  const rs = getCurrentRoundState();
  if (!canSpinWheel(rs)) return;

  cancelActiveSpin();
  rs.isSpinning = true;
  rs.justRevealedLetter = null;

  const targetIndex = Math.floor(Math.random() * WHEEL_SECTORS.length);
  const sectorAngle = 360 / WHEEL_SECTORS.length;
  const targetCenter = targetIndex * sectorAngle + sectorAngle / 2;
  const jitter = (Math.random() - 0.5) * (sectorAngle * 0.52);
  const desiredMod = (360 - targetCenter + jitter + 360) % 360;
  const currentMod = ((rs.wheelRotation % 360) + 360) % 360;
  let delta = desiredMod - currentMod;
  if (delta < 0) delta += 360;
  const extraSpins = (4 + Math.floor(Math.random() * 2)) * 360;
  const nextRotation = rs.wheelRotation + extraSpins + delta;

  // Render first with the current wheelRotation so #wheel-rotor starts from its exact angle
  render();
  scheduleSpinTicks();

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      rs.wheelRotation = nextRotation;
      const rotor = document.getElementById('wheel-rotor');
      if (rotor) {
        rotor.style.transform = `rotate(${nextRotation}deg)`;
      }
    });
  });

  const targetRoundIdx = state.activeRoundIndex;
  activeSpinTimeout = setTimeout(() => {
    activeSpinTimeout = null;
    const activeState = state.rounds[targetRoundIdx];
    activeState.isSpinning = false;
    activeState.turnSector = WHEEL_SECTORS[targetIndex];
    SoundFX.wheelLand();

    if (activeState.phase === 'SPIN_WHEEL' && !activeState.wordSolved) {
      activeState.phase = 'PICK_LETTER';
    }

    if (state.activeRoundIndex === targetRoundIdx) {
      render();
    }
  }, 3250);
}

function handleSelectOption(optionIndex) {
  const rs = getCurrentRoundState();
  if (rs.phase !== 'ANSWERING' || rs.isSpinning) return;

  const question = getCurrentQuestion();
  rs.selectedOption = optionIndex;
  rs.justRevealedLetter = null;

  if (optionIndex === question.correctIndex) {
    rs.answeredCorrect += 1;
    SoundFX.correctAnswer();

    if (rs.wordSolved) {
      rs.phase = 'POST_PICK';
      rs.lastPickResult = null;
    } else if (rs.turnSector) {
      // Player already spun the drum for this turn -> unlock alphabet right away
      rs.phase = 'PICK_LETTER';
      rs.lastPickResult = null;
    } else {
      // Prompt player to spin the drum first, then pick a letter
      rs.phase = 'SPIN_WHEEL';
      rs.lastPickResult = null;
    }
  } else {
    rs.answeredWrong += 1;
    const currentQIndex = rs.queue[rs.queuePos];
    if (!rs.missedIndices.includes(currentQIndex)) {
      rs.missedIndices.push(currentQIndex);
    }
    rs.phase = 'WRONG_ANSWER';
    rs.lastPickResult = null;
    SoundFX.wrongAnswer();
  }

  render();
}

function handlePickLetter(letter) {
  const round = getCurrentRound();
  const rs = getCurrentRoundState();
  if (rs.phase !== 'PICK_LETTER' || rs.isSpinning) return;
  if (rs.pickedLetters.includes(letter)) return;

  rs.pickedLetters.push(letter);

  let count = 0;
  for (const ch of round.secretWord) {
    if (ch === letter) count += 1;
  }

  const hit = count > 0;
  let pointsAdded = 0;

  if (hit && rs.turnSector) {
    if (rs.turnSector.type === 'double') {
      pointsAdded = rs.score > 0 ? rs.score : 200;
      rs.score += pointsAdded;
    } else {
      pointsAdded = rs.turnSector.points * count;
      rs.score += pointsAdded;
    }
  } else if (hit) {
    pointsAdded = 100 * count;
    rs.score += pointsAdded;
  }

  rs.lastPickResult = { letter, hit, count, pointsAdded };
  rs.justRevealedLetter = hit ? letter : null;
  rs.phase = 'POST_PICK';

  if (isAllLettersSolved(round, rs)) {
    rs.wordSolved = true;
    rs.showVictoryModal = true;
    SoundFX.victory();
  } else if (hit) {
    SoundFX.letterHit();
  } else {
    SoundFX.letterMiss();
  }

  render();
}

function handleNextQuestion() {
  const round = getCurrentRound();
  const rs = getCurrentRoundState();
  if (rs.isSpinning) return;
  if (rs.phase !== 'POST_PICK' && rs.phase !== 'WRONG_ANSWER') return;

  SoundFX.click();
  rs.selectedOption = null;
  rs.lastPickResult = null;
  rs.justRevealedLetter = null;
  rs.turnSector = null;
  rs.translations.prompt = false;
  rs.translations.reply = false;

  if (rs.queuePos + 1 < rs.queue.length) {
    rs.queuePos += 1;
    rs.phase = 'ANSWERING';
  } else if (!rs.wordSolved) {
    rs.isBonusLoop = true;
    if (rs.missedIndices.length > 0) {
      rs.queue = [...rs.missedIndices];
      rs.missedIndices = [];
    } else {
      rs.queue = round.questions.map((_, i) => i);
    }
    rs.queuePos = 0;
    rs.phase = 'ANSWERING';
  } else {
    rs.practiceFinished = true;
    rs.showVictoryModal = true;
  }

  render();
}

function handleSwitchRound(index) {
  if (index < 0 || index >= ROUNDS.length) return;
  cancelActiveSpin();
  const current = getCurrentRoundState();
  current.isSpinning = false;
  SoundFX.click();
  state.activeRoundIndex = index;
  render();
}

function handleResetCurrentRound() {
  cancelActiveSpin();
  SoundFX.click();
  const round = getCurrentRound();
  state.rounds[state.activeRoundIndex] = createInitialRoundState(round);
  render();
}

function handleResetAllRounds() {
  cancelActiveSpin();
  SoundFX.click();
  state.rounds = ROUNDS.map((round) => createInitialRoundState(round));
  state.activeRoundIndex = 0;
  render();
}

function handleToggleTranslation(key) {
  const rs = getCurrentRoundState();
  if (rs.isSpinning) return;
  if (!(key in rs.translations)) return;
  SoundFX.click();
  rs.justRevealedLetter = null;
  rs.translations[key] = !rs.translations[key];
  render();
}

function handleToggleDialogueTranslations() {
  const rs = getCurrentRoundState();
  if (rs.isSpinning) return;
  SoundFX.click();
  rs.justRevealedLetter = null;
  const bothOpen = rs.translations.prompt && rs.translations.reply;
  rs.translations.prompt = !bothOpen;
  rs.translations.reply = !bothOpen;
  render();
}

function handleContinuePractice() {
  const rs = getCurrentRoundState();
  SoundFX.click();
  rs.showVictoryModal = false;
  rs.practiceAfterSolve = true;
  if (rs.queuePos + 1 < rs.queue.length) {
    handleNextQuestion();
  } else {
    render();
  }
}

function handleGoNextRound() {
  const rs = getCurrentRoundState();
  rs.showVictoryModal = false;
  if (state.activeRoundIndex + 1 < ROUNDS.length) {
    handleSwitchRound(state.activeRoundIndex + 1);
  } else {
    render();
  }
}

function renderCheckIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>`;
}

function renderCrossIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/></svg>`;
}

function renderTranslateIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8l6 6"/><path d="M4 14l6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="M22 22l-5-10-5 10"/><path d="M14 18h6"/></svg>`;
}

function renderSoundIcon(enabled) {
  if (enabled) {
    return `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
  }
  return `<svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
}

function renderArrowRightIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h12"/><path d="M11 5l5 5-5 5"/></svg>`;
}

function renderLockIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
}

function renderUnlockIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>`;
}

function renderSpinIcon(cls = 'w-5 h-5') {
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;
}

function renderSpinningWheel(rs) {
  const count = WHEEL_SECTORS.length;
  const sectorAngle = 360 / count;
  const cx = 120;
  const cy = 120;
  const r = 108;

  const wedgesSvg = WHEEL_SECTORS.map((sec, idx) => {
    const startRad = (idx * sectorAngle * Math.PI) / 180;
    const endRad = ((idx + 1) * sectorAngle * Math.PI) / 180;
    const midDeg = idx * sectorAngle + sectorAngle / 2;
    const midRad = (midDeg * Math.PI) / 180;

    const x1 = (cx + r * Math.sin(startRad)).toFixed(2);
    const y1 = (cy - r * Math.cos(startRad)).toFixed(2);
    const x2 = (cx + r * Math.sin(endRad)).toFixed(2);
    const y2 = (cy - r * Math.cos(endRad)).toFixed(2);

    const tx = (cx + r * 0.68 * Math.sin(midRad)).toFixed(2);
    const ty = (cy - r * 0.68 * Math.cos(midRad)).toFixed(2);

    const pegX = (cx + (r - 4) * Math.sin(startRad)).toFixed(2);
    const pegY = (cy - (r - 4) * Math.cos(startRad)).toFixed(2);

    return `
      <path d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 0 1 ${x2} ${y2} Z" fill="${sec.fill}" stroke="#7C2D12" stroke-width="1.4" />
      <text
        x="${tx}"
        y="${ty}"
        fill="${sec.text}"
        font-size="13"
        font-weight="800"
        text-anchor="middle"
        dominant-baseline="central"
        transform="rotate(${midDeg.toFixed(1)}, ${tx}, ${ty})"
      >${escapeHtml(sec.label)}</text>
      <circle cx="${pegX}" cy="${pegY}" r="3" fill="#FEF08A" stroke="#7C2D12" stroke-width="1" />
    `;
  }).join('');

  const spinAllowed = canSpinWheel(rs);
  const highlightRing = rs.phase === 'SPIN_WHEEL' && !rs.isSpinning;

  const btnLabel = rs.isSpinning
    ? 'Պտտվում է...'
    : rs.turnSector && !rs.wordSolved
      ? `Սեկտոր՝ ${rs.turnSector.label}`
      : 'Պտտել բարաբանը';

  return `
    <div class="flex flex-col items-center gap-3 shrink-0">
      <div class="relative w-52 h-52 sm:w-56 sm:h-56 select-none">
        <!-- Top Pointer Arrow -->
        <div class="absolute -top-2.5 left-1/2 -translate-x-1/2 z-20 drop-shadow-[0_3px_6px_rgba(67,20,7,0.6)]" aria-hidden="true">
          <svg width="30" height="28" viewBox="0 0 30 28" fill="none">
            <path d="M15 26L3 4H27L15 26Z" fill="#FEF08A" stroke="#7C2D12" stroke-width="2.5" stroke-linejoin="round"/>
          </svg>
        </div>

        <!-- Wheel Container -->
        <button
          type="button"
          data-action="spin-wheel"
          ${spinAllowed ? '' : 'disabled'}
          aria-label="Պտտել բարաբանը"
          class="relative w-full h-full rounded-full p-1.5 bg-[#7C2D12] border-4 border-[#FEF08A] transition-shadow duration-200 ${
            highlightRing ? 'wheel-ready-ring' : 'shadow-[0_12px_28px_rgba(124,45,18,0.45)]'
          } ${spinAllowed ? 'cursor-pointer hover:brightness-105' : 'cursor-default'}"
        >
          <svg viewBox="0 0 240 240" class="w-full h-full overflow-visible">
            <g id="wheel-rotor" class="wheel-rotor" style="transform: rotate(${rs.wheelRotation}deg);">
              ${wedgesSvg}
            </g>
            <!-- Center Hub -->
            <circle cx="120" cy="120" r="28" fill="#7C2D12" stroke="#FEF08A" stroke-width="3.5" />
            <text x="120" y="120" fill="#FEF08A" font-size="11.5" font-weight="800" text-anchor="middle" dominant-baseline="central">
              ${rs.isSpinning ? '•••' : 'ՊՏՏԵԼ'}
            </text>
          </svg>
        </button>
      </div>

      <button
        type="button"
        data-action="spin-wheel"
        ${spinAllowed ? '' : 'disabled'}
        class="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-base font-bold transition-all whitespace-nowrap ${
          spinAllowed
            ? 'bg-[#FEF08A] text-[#7C2D12] hover:bg-white shadow-md cursor-pointer active:scale-95'
            : 'bg-white/15 text-[#FFEDD5] cursor-default'
        }"
      >
        ${renderSpinIcon(`w-5 h-5 ${rs.isSpinning ? 'animate-spin' : ''}`)}
        <span>${escapeHtml(btnLabel)}</span>
      </button>
    </div>
  `;
}

function renderWordTableau(round, rs) {
  const letters = round.secretWord.split('');
  const revealedCount = countRevealedPositions(round, rs);

  const tilesHtml = letters
    .map((ch, idx) => {
      const flipped = isLetterRevealed(rs, ch);
      const justRevealed = flipped && rs.justRevealedLetter === ch;
      return `
        <div class="tile-scene w-16 h-20 sm:w-20 sm:h-24 md:w-24 md:h-28 shrink-0" aria-label="Տառ ${idx + 1}: ${flipped ? ch : 'փակ է'}">
          <div class="tile-card ${flipped ? 'is-flipped' : ''} ${justRevealed ? 'is-just-revealed' : ''}">
            <div class="tile-face tile-front">
              <span class="font-display text-xl sm:text-2xl font-bold text-[#FED7AA]/50 tabular-nums select-none">${idx + 1}</span>
            </div>
            <div class="tile-face tile-back">
              <span class="font-display text-4xl sm:text-5xl font-bold tracking-tight text-[#7C2D12] select-none">${escapeHtml(ch)}</span>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  let phaseMessage = '';
  if (rs.isSpinning) {
    phaseMessage = `
      <div class="inline-flex items-center gap-2 text-base sm:text-xl font-bold text-[#FEF08A]">
        ${renderSpinIcon('w-5 h-5 animate-spin shrink-0')}
        <span>Բարաբանը պտտվում է...</span>
      </div>
    `;
  } else if (rs.wordSolved) {
    phaseMessage = `
      <div class="inline-flex items-center gap-2 text-base sm:text-lg font-bold text-[#FEF08A]">
        ${renderCheckIcon('w-5 h-5 shrink-0')}
        <span>Գաղտնի բառը բացված է</span>
      </div>
    `;
  } else if (rs.phase === 'SPIN_WHEEL') {
    phaseMessage = `
      <div class="inline-flex items-center gap-2 text-base sm:text-xl font-bold text-[#FEF08A]">
        ${renderSpinIcon('w-5 h-5 shrink-0')}
        <span>Ճիշտ է։ Պտտեք բարաբանը՝ տառ ընտրելու համար</span>
      </div>
    `;
  } else if (rs.phase === 'PICK_LETTER') {
    const sectorNote = rs.turnSector ? ` (${rs.turnSector.label})` : '';
    phaseMessage = `
      <div class="inline-flex items-center gap-2 text-base sm:text-xl font-bold text-[#FEF08A]">
        ${renderUnlockIcon('w-5 h-5 shrink-0')}
        <span>Սեկտոր${escapeHtml(sectorNote)} · Ընտրեք 1 տառ իսպանական այբուբենից</span>
      </div>
    `;
  } else if (rs.phase === 'POST_PICK' && rs.lastPickResult) {
    if (rs.lastPickResult.hit) {
      const ptsText = rs.lastPickResult.pointsAdded > 0 ? ` · +${rs.lastPickResult.pointsAdded} միավոր` : '';
      phaseMessage = `
        <div class="inline-flex items-center gap-2 text-base sm:text-lg font-bold text-[#FEF08A]">
          ${renderCheckIcon('w-5 h-5 shrink-0')}
          <span>«${escapeHtml(rs.lastPickResult.letter)}» տառը կա բառում (${rs.lastPickResult.count})${escapeHtml(ptsText)}</span>
        </div>
      `;
    } else {
      phaseMessage = `
        <div class="inline-flex items-center gap-2 text-base sm:text-lg font-semibold text-[#FFEDD5]">
          ${renderCrossIcon('w-5 h-5 shrink-0')}
          <span>«${escapeHtml(rs.lastPickResult.letter)}» տառը բառում չկա</span>
        </div>
      `;
    }
  } else if (rs.phase === 'WRONG_ANSWER') {
    phaseMessage = `
      <div class="inline-flex items-center gap-2 text-base sm:text-lg font-semibold text-[#FFEDD5]">
        ${renderCrossIcon('w-5 h-5 shrink-0')}
        <span>Սխալ պատասխան · այս հարցի համար տառ չի բացվում</span>
      </div>
    `;
  } else if (rs.turnSector) {
    phaseMessage = `
      <div class="text-base sm:text-lg font-bold text-[#FEF08A]">
        Բարաբանը կանգ առավ «${escapeHtml(rs.turnSector.label)}» սեկտորի վրա · Պատասխանեք հարցին
      </div>
    `;
  } else {
    phaseMessage = `
      <div class="text-base sm:text-lg font-medium text-[#FFF7ED]">
        Պտտեք բարաբանը կամ պատասխանեք հարցին՝ տառ ընտրելու համար
      </div>
    `;
  }

  return `
    <section class="rounded-2xl bg-gradient-to-br from-[#EA580C] via-[#F97316] to-[#D97706] border border-[#FDBA74]/60 px-5 py-6 sm:px-8 sm:py-7 shadow-[0_18px_38px_rgba(194,65,12,0.28)]">
      <div class="flex flex-col lg:flex-row items-center justify-between gap-6 lg:gap-8">
        <!-- Word Tableau Zone -->
        <div class="flex-1 flex flex-col items-center text-center gap-5">
          <div class="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm sm:text-base text-[#FFEDD5] tabular-nums">
            <span class="font-bold text-white">${escapeHtml(round.partLabelHy)}</span>
            <span aria-hidden="true">·</span>
            <span>Գաղտնի բառ</span>
            <span aria-hidden="true">·</span>
            <span>${letters.length} տառ</span>
            <span aria-hidden="true">·</span>
            <span>Բացված՝ <strong class="text-white">${revealedCount} / ${letters.length}</strong></span>
            <span aria-hidden="true">·</span>
            <span>Միավորներ՝ <strong class="text-[#FEF08A]">${rs.score}</strong></span>
          </div>

          <div class="flex flex-wrap items-center justify-center gap-3 sm:gap-4" role="group" aria-label="Գաղտնի բառի տախտակ">
            ${tilesHtml}
          </div>

          <div class="min-h-[2rem] flex items-center justify-center">
            ${phaseMessage}
          </div>
        </div>

        <!-- Spinning Drum (Baraban) Zone -->
        <div class="lg:pl-8 lg:border-l lg:border-white/20">
          ${renderSpinningWheel(rs)}
        </div>
      </div>
    </section>
  `;
}

function renderDialogueCard(round, rs, question) {
  const isAnswered = rs.phase !== 'ANSWERING';
  const showFilledReply = rs.phase === 'SPIN_WHEEL' || rs.phase === 'PICK_LETTER' || rs.phase === 'POST_PICK';
  const correctText = question.options[question.correctIndex];
  const bothTranslationsOpen = rs.translations.prompt && rs.translations.reply;

  const progressText = rs.isBonusLoop
    ? `Լրացուցիչ հարց ${rs.queuePos + 1} / ${rs.queue.length}`
    : `Հարց ${question.num} / ${round.questions.length}`;

  const optionsHtml = question.options
    .map((opt, idx) => {
      const keyLabel = OPTION_KEYS[idx];
      const isSelected = rs.selectedOption === idx;
      const isCorrectOpt = idx === question.correctIndex;

      let btnClass =
        'bg-[#FFFBF7] border-[#FDBA74] text-[#1C1917] hover:border-[#EA580C] hover:bg-[#FFF7ED] cursor-pointer';
      let badgeClass = 'bg-[#FFEDD5] text-[#C2410C] border-[#FDBA74]';
      let stateIcon = '';

      if (isAnswered) {
        if (isCorrectOpt) {
          btnClass =
            'bg-[#ECFDF5] border-[#059669] text-[#064E3B] cursor-default';
          badgeClass = 'bg-[#059669] text-white border-[#059669]';
          stateIcon = `<span class="text-[#059669] shrink-0">${renderCheckIcon('w-6 h-6')}</span>`;
        } else if (isSelected && !isCorrectOpt) {
          btnClass =
            'bg-[#FEF2F2] border-[#DC2626] text-[#7F1D1D] animate-shake cursor-default';
          badgeClass = 'bg-[#DC2626] text-white border-[#DC2626]';
          stateIcon = `<span class="text-[#DC2626] shrink-0">${renderCrossIcon('w-6 h-6')}</span>`;
        } else {
          btnClass =
            'bg-[#FAFAF9] border-[#E7E5E4] text-[#A8A29E] opacity-75 cursor-default';
          badgeClass = 'bg-[#F5F5F4] text-[#A8A29E] border-[#E7E5E4]';
        }
      }

      return `
        <button
          type="button"
          data-action="select-option"
          data-option-index="${idx}"
          ${isAnswered || rs.isSpinning ? 'disabled' : ''}
          class="group flex items-center justify-between gap-3 w-full min-h-[62px] px-4 py-3.5 rounded-xl border-2 text-left transition-all duration-150 ${btnClass}"
        >
          <span class="flex items-center gap-3.5 min-w-0">
            <span class="w-9 h-9 rounded-lg border text-sm sm:text-base font-bold flex items-center justify-center shrink-0 transition-colors ${badgeClass}">
              ${keyLabel}
            </span>
            <span class="text-lg sm:text-xl font-bold truncate">${escapeHtml(opt)}</span>
          </span>
          ${stateIcon}
        </button>
      `;
    })
    .join('');

  let footerActionHtml = '';
  if (rs.phase === 'SPIN_WHEEL') {
    footerActionHtml = `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-[#FED7AA]">
        <div class="flex items-center gap-2 text-base sm:text-lg font-bold text-[#C2410C]">
          ${renderSpinIcon(`w-5 h-5 shrink-0 text-[#EA580C] ${rs.isSpinning ? 'animate-spin' : ''}`)}
          <span>${rs.isSpinning ? 'Բարաբանը պտտվում է...' : 'Ճիշտ է։ Պտտեք բարաբանը՝ տառ ընտրելու համար'}</span>
        </div>
        <button
          type="button"
          data-action="spin-wheel"
          ${rs.isSpinning ? 'disabled' : ''}
          class="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#EA580C] text-white text-base sm:text-lg font-bold hover:bg-[#C2410C] transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm disabled:opacity-60"
        >
          ${renderSpinIcon(`w-5 h-5 ${rs.isSpinning ? 'animate-spin' : ''}`)}
          <span>${rs.isSpinning ? 'Պտտվում է...' : 'Պտտել բարաբանը'}</span>
        </button>
      </div>
    `;
  } else if (rs.phase === 'PICK_LETTER') {
    footerActionHtml = `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-[#FED7AA]">
        <div class="flex items-center gap-2 text-base sm:text-lg font-bold text-[#C2410C]">
          ${renderUnlockIcon('w-5 h-5 shrink-0 text-[#EA580C]')}
          <span>Ճիշտ է։ Հիմա աջ կողմում ընտրեք 1 տառ իսպանական այբուբենից</span>
        </div>
      </div>
    `;
  } else if (rs.phase === 'WRONG_ANSWER') {
    footerActionHtml = `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-[#FED7AA]">
        <div class="flex items-center gap-2 text-base sm:text-lg font-semibold text-[#991B1B]">
          ${renderCrossIcon('w-5 h-5 shrink-0 text-[#DC2626]')}
          <span>Ճիշտ տարբերակը՝ <strong class="font-bold text-[#1C1917]">${escapeHtml(correctText)}</strong></span>
        </div>
        <button
          type="button"
          data-action="next-question"
          class="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#EA580C] text-white text-base sm:text-lg font-bold hover:bg-[#C2410C] transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          <span>Հաջորդ հարցը</span>
          ${renderArrowRightIcon('w-5 h-5')}
        </button>
      </div>
    `;
  } else if (rs.phase === 'POST_PICK') {
    let pickSummary = `<span class="text-base sm:text-lg font-bold text-[#065F46]">Ճիշտ պատասխան</span>`;
    if (rs.lastPickResult) {
      const ptsNote = rs.lastPickResult.pointsAdded > 0 ? ` (+${rs.lastPickResult.pointsAdded})` : '';
      pickSummary = rs.lastPickResult.hit
        ? `<span class="inline-flex items-center gap-2 text-base sm:text-lg font-bold text-[#065F46]">${renderCheckIcon('w-5 h-5 text-[#059669]')} «${escapeHtml(rs.lastPickResult.letter)}» տառը բացվեց${escapeHtml(ptsNote)}</span>`
        : `<span class="inline-flex items-center gap-2 text-base sm:text-lg font-semibold text-[#78716C]">${renderCrossIcon('w-5 h-5 text-[#A8A29E]')} «${escapeHtml(rs.lastPickResult.letter)}» տառը բառում չկա</span>`;
    }
    const nextLabel =
      rs.wordSolved && rs.queuePos + 1 >= rs.queue.length
        ? 'Ավարտել մասը'
        : 'Հաջորդ հարցը';

    footerActionHtml = `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-[#FED7AA]">
        <div>${pickSummary}</div>
        <button
          type="button"
          data-action="next-question"
          class="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#EA580C] text-white text-base sm:text-lg font-bold hover:bg-[#C2410C] transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
        >
          <span>${nextLabel}</span>
          ${renderArrowRightIcon('w-5 h-5')}
        </button>
      </div>
    `;
  }

  return `
    <section class="lg:col-span-7 flex flex-col justify-between rounded-2xl bg-white text-[#1C1917] border-2 border-[#FDBA74] p-6 sm:p-7 shadow-[0_14px_32px_rgba(194,65,12,0.12)]">
      <div class="space-y-5">
        <!-- Header metadata: clickable Spanish title & section -->
        <div class="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-[#FED7AA]">
          <div class="space-y-1.5 min-w-0">
            <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-base sm:text-lg text-[#7C2D12]">
              <button
                type="button"
                data-action="toggle-translation"
                data-key="title"
                class="font-bold text-[#9A3412] underline decoration-dotted decoration-[#FB923C] underline-offset-4 hover:decoration-[#EA580C] cursor-pointer text-left"
                title="Սեղմեք՝ հայերեն թարգմանությունը տեսնելու համար"
              >
                ${escapeHtml(round.titleEs)}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                data-action="toggle-translation"
                data-key="section"
                class="font-semibold text-[#C2410C] underline decoration-dotted decoration-[#FB923C] underline-offset-4 hover:decoration-[#EA580C] cursor-pointer text-left"
                title="Սեղմեք՝ հայերեն թարգմանությունը տեսնելու համար"
              >
                ${escapeHtml(question.sectionEs)}
              </button>
            </div>
            ${
              rs.translations.title || rs.translations.section
                ? `<div class="translation-reveal text-base font-semibold text-[#EA580C]">
                    ${rs.translations.title ? escapeHtml(round.titleHy) : ''}${rs.translations.title && rs.translations.section ? ' · ' : ''}${rs.translations.section ? escapeHtml(question.sectionHy) : ''}
                  </div>`
                : ''
            }
            <div>
              <button
                type="button"
                data-action="toggle-translation"
                data-key="instruction"
                class="text-sm sm:text-base text-[#57534E] hover:text-[#1C1917] underline decoration-dotted decoration-[#FDBA74] underline-offset-4 cursor-pointer text-left"
              >
                ${escapeHtml(round.instructionEs)}
              </button>
              ${
                rs.translations.instruction
                  ? `<div class="translation-reveal text-sm sm:text-base font-medium text-[#C2410C] mt-1">${escapeHtml(round.instructionHy)}</div>`
                  : ''
              }
            </div>
          </div>

          <div class="text-base sm:text-lg font-bold text-[#C2410C] tabular-nums whitespace-nowrap shrink-0">
            ${escapeHtml(progressText)}
          </div>
        </div>

        <!-- Clickable Spanish Dialogue Lines -->
        <div class="space-y-3.5">
          <div class="flex flex-wrap items-center justify-between gap-2 text-sm text-[#78716C]">
            <span class="inline-flex items-center gap-2">
              ${renderTranslateIcon('w-4 h-4 text-[#EA580C] shrink-0')}
              <span>Սեղմեք իսպաներեն տեքստի վրա՝ հայերեն թարգմանությունը բացելու համար</span>
            </span>
            <button
              type="button"
              data-action="toggle-all-dialogue"
              class="text-sm font-semibold text-[#C2410C] hover:text-[#9A3412] underline underline-offset-4 whitespace-nowrap shrink-0 cursor-pointer"
            >
              ${bothTranslationsOpen ? 'Թաքցնել թարգմանությունը' : 'Բացել երկուսը'}
            </button>
          </div>

          <!-- Dialogue Line 1 -->
          <button
            type="button"
            data-action="toggle-translation"
            data-key="prompt"
            aria-expanded="${rs.translations.prompt ? 'true' : 'false'}"
            class="es-clickable w-full text-left rounded-xl px-5 py-4 border-2 ${
              rs.translations.prompt
                ? 'bg-[#FFF7ED] border-[#FB923C]'
                : 'bg-[#FFFBF7] border-[#FED7AA] hover:border-[#F97316] hover:bg-[#FFF7ED]'
            } cursor-pointer"
          >
            <div class="flex items-start justify-between gap-3">
              <p class="text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug">
                ${escapeHtml(question.promptEs)}
              </p>
              <span class="text-sm font-bold text-[#EA580C] whitespace-nowrap shrink-0 mt-1">
                ${rs.translations.prompt ? 'Փակել' : 'Հայ'}
              </span>
            </div>
            ${
              rs.translations.prompt
                ? `<p class="translation-reveal mt-2.5 pt-2.5 border-t border-[#FED7AA] text-lg sm:text-xl font-medium text-[#C2410C] leading-relaxed">
                    ${escapeHtml(question.promptHy)}
                  </p>`
                : ''
            }
          </button>

          <!-- Dialogue Line 2 -->
          <button
            type="button"
            data-action="toggle-translation"
            data-key="reply"
            aria-expanded="${rs.translations.reply ? 'true' : 'false'}"
            class="es-clickable w-full text-left rounded-xl px-5 py-4 border-2 ${
              rs.translations.reply
                ? 'bg-[#FFF7ED] border-[#FB923C]'
                : 'bg-[#FFFBF7] border-[#FED7AA] hover:border-[#F97316] hover:bg-[#FFF7ED]'
            } cursor-pointer"
          >
            <div class="flex items-start justify-between gap-3">
              <p class="text-xl sm:text-2xl font-semibold text-[#1C1917] leading-snug">
                ${formatReplyWithAnswer(question.replyEs, correctText, !showFilledReply)}
              </p>
              <span class="text-sm font-bold text-[#EA580C] whitespace-nowrap shrink-0 mt-1">
                ${rs.translations.reply ? 'Փակել' : 'Հայ'}
              </span>
            </div>
            ${
              rs.translations.reply
                ? `<p class="translation-reveal mt-2.5 pt-2.5 border-t border-[#FED7AA] text-lg sm:text-xl font-medium text-[#C2410C] leading-relaxed">
                    ${escapeHtml(question.replyHy)}
                  </p>`
                : ''
            }
          </button>
        </div>

        <!-- 4 Multiple Choice Verb Options -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
          ${optionsHtml}
        </div>
      </div>

      ${footerActionHtml ? `<div class="mt-6">${footerActionHtml}</div>` : ''}
    </section>
  `;
}

function renderAlphabetPanel(round, rs) {
  const isUnlocked = rs.phase === 'PICK_LETTER' && !rs.wordSolved;

  const keysHtml = SPANISH_ALPHABET.map((letter) => {
    const used = rs.pickedLetters.includes(letter);
    const inWord = round.secretWord.includes(letter);

    let cls = '';
    let ariaState = '';
    if (used && inWord) {
      cls =
        'bg-[#059669] border-[#A7F3D0] text-white cursor-default shadow-sm';
      ariaState = 'բացված է բառում';
    } else if (used && !inWord) {
      cls =
        'bg-[#7C2D12]/60 border-white/10 text-[#FED7AA]/45 line-through cursor-default opacity-65';
      ariaState = 'բառում չկա';
    } else if (isUnlocked) {
      cls =
        'bg-white border-[#FEF08A] text-[#9A3412] hover:bg-[#FEF08A] hover:text-[#7C2D12] hover:border-white active:scale-95 cursor-pointer shadow-md';
      ariaState = 'ընտրել տառը';
    } else {
      cls =
        'bg-[#9A3412]/55 border-[#FDBA74]/30 text-[#FFEDD5]/75 opacity-75 cursor-not-allowed';
      ariaState = 'փակ է';
    }

    const disabledAttr = used || !isUnlocked ? 'disabled' : '';

    return `
      <button
        type="button"
        data-action="pick-letter"
        data-letter="${escapeHtml(letter)}"
        ${disabledAttr}
        aria-label="${escapeHtml(letter)} — ${ariaState}"
        class="h-12 sm:h-14 rounded-xl border-2 font-display text-xl sm:text-2xl font-bold flex items-center justify-center transition-all duration-150 select-none ${cls}"
      >
        ${escapeHtml(letter)}
      </button>
    `;
  }).join('');

  const statusLine = rs.wordSolved
    ? `<div class="inline-flex items-center gap-1.5 text-sm font-bold text-[#FEF08A]">${renderCheckIcon('w-4 h-4')} <span>Բառը գուշակված է</span></div>`
    : isUnlocked
      ? `<div class="inline-flex items-center gap-1.5 text-sm sm:text-base font-bold text-[#FEF08A]">${renderUnlockIcon('w-4 h-4')} <span>Ակտիվ է · Ընտրեք 1 տառ</span></div>`
      : `<div class="inline-flex items-center gap-1.5 text-sm font-medium text-[#FFEDD5]">${renderLockIcon('w-4 h-4')} <span>Փակ է · Նախ պատասխանեք</span></div>`;

  return `
    <aside class="lg:col-span-5 flex flex-col justify-between rounded-2xl bg-gradient-to-b from-[#C2410C] to-[#EA580C] border-2 border-[#FDBA74]/50 p-5 sm:p-6 transition-all duration-200 shadow-[0_14px_32px_rgba(194,65,12,0.22)] ${isUnlocked ? 'alphabet-unlocked' : ''}">
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/20">
          <h2 class="text-lg sm:text-xl font-bold text-white">Իսպանական այբուբեն</h2>
          ${statusLine}
        </div>

        <p class="text-sm sm:text-base text-[#FFF7ED] leading-relaxed">
          ${
            isUnlocked
              ? 'Ճիշտ պատասխանի համար դուք վաստակել եք 1 քայլ։ Ինքներդ ընտրեք ցանկացած տառ ստորև՝ բառը գուշակելու համար։'
              : 'Երբ ճիշտ ընտրեք բայի ժամանակաձևը, այբուբենը կբացվի, և դուք ինքներդ կընտրեք տառ։'
          }
        </p>

        <div class="grid grid-cols-6 sm:grid-cols-7 lg:grid-cols-6 gap-2" role="group" aria-label="Իսպանական այբուբենի տառեր">
          ${keysHtml}
        </div>
      </div>

      <div class="mt-6 pt-4 border-t border-white/20 flex flex-wrap items-center justify-between gap-3 text-sm text-[#FFEDD5] tabular-nums">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>Ճիշտ՝ <strong class="text-[#FEF08A] font-bold">${rs.answeredCorrect}</strong></span>
          <span aria-hidden="true">·</span>
          <span>Սխալ՝ <strong class="text-white font-bold">${rs.answeredWrong}</strong></span>
          <span aria-hidden="true">·</span>
          <span>Տառեր՝ <strong class="text-white font-bold">${rs.pickedLetters.length}</strong></span>
        </div>

        <button
          type="button"
          data-action="toggle-sound"
          aria-pressed="${SoundFX.isEnabled() ? 'false' : 'true'}"
          class="inline-flex items-center gap-1.5 text-sm font-semibold text-white hover:text-[#FEF08A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          ${renderSoundIcon(SoundFX.isEnabled())}
          <span>${SoundFX.isEnabled() ? 'Անջատել ձայնը' : 'Միացնել ձայնը'}</span>
        </button>
      </div>
    </aside>
  `;
}

function renderVictoryModal(round, rs) {
  if (!rs.showVictoryModal) return '';

  const allSolved = state.rounds.every((r) => r.wordSolved);
  const hasNextRound = state.activeRoundIndex + 1 < ROUNDS.length;
  const hasRemainingQuestions = rs.queuePos + 1 < rs.queue.length && !rs.practiceFinished;

  const solvedTiles = round.secretWord
    .split('')
    .map(
      (ch) => `
        <div class="w-14 h-16 sm:w-16 sm:h-20 rounded-xl bg-gradient-to-b from-white to-[#FEF08A] border-2 border-[#FACC15] flex items-center justify-center shadow-md">
          <span class="font-display text-3xl sm:text-4xl font-bold text-[#7C2D12]">${escapeHtml(ch)}</span>
        </div>
      `
    )
    .join('');

  const allWordsSummary = allSolved
    ? `
      <div class="pt-4 border-t border-white/20 text-center space-y-2">
        <p class="text-sm text-[#FFEDD5]">Բոլոր 3 փուլերի գուշակված բառերը</p>
        <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 font-display text-2xl font-bold text-[#FEF08A] tracking-wider">
          ${ROUNDS.map((r) => `<span>${escapeHtml(r.secretWord)}</span>`).join('<span class="text-white/40" aria-hidden="true">·</span>')}
        </div>
      </div>
    `
    : '';

  return `
    <div class="fixed inset-0 z-50 bg-[#431407]/75 backdrop-blur-sm flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-labelledby="victory-title">
      <div class="modal-card w-full max-w-xl rounded-2xl bg-gradient-to-b from-[#EA580C] to-[#C2410C] border-2 border-[#FEF08A]/70 p-7 sm:p-9 text-center space-y-6 shadow-[0_24px_64px_rgba(67,20,7,0.55)]">
        <div class="space-y-2">
          <p class="text-sm sm:text-base font-bold text-[#FEF08A] tabular-nums">
            ${allSolved ? 'Հաղթանակ · Բոլոր 3 մասերն ավարտված են' : `${escapeHtml(round.partLabelHy)} · Գաղտնի բառը գուշակված է`}
          </p>
          <h2 id="victory-title" class="font-display text-3xl sm:text-4xl font-bold text-white">
            ${allSolved ? 'Շնորհավորում ենք։' : 'Բառը բացվեց։'}
          </h2>
        </div>

        <div class="flex flex-wrap items-center justify-center gap-2.5 sm:gap-3">
          ${solvedTiles}
        </div>

        <div class="flex flex-wrap items-center justify-center gap-4 text-base sm:text-lg text-[#FFF7ED] tabular-nums">
          <span>Միավորներ՝ <strong class="text-[#FEF08A]">${rs.score}</strong></span>
          <span aria-hidden="true">·</span>
          <span>Ճիշտ պատասխաններ՝ <strong class="text-[#FEF08A]">${rs.answeredCorrect}</strong></span>
          <span aria-hidden="true">·</span>
          <span>Փորձված տառեր՝ <strong class="text-white">${rs.pickedLetters.length}</strong></span>
        </div>

        ${allWordsSummary}

        <div class="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-2">
          ${
            hasNextRound
              ? `<button
                  type="button"
                  data-action="go-next-round"
                  class="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#FEF08A] text-[#7C2D12] text-base sm:text-lg font-bold hover:bg-white transition-colors whitespace-nowrap cursor-pointer shadow-md"
                >
                  <span>Անցնել ${escapeHtml(ROUNDS[state.activeRoundIndex + 1].partLabelHy)}-ին</span>
                  ${renderArrowRightIcon('w-5 h-5')}
                </button>`
              : `<button
                  type="button"
                  data-action="reset-all"
                  class="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#FEF08A] text-[#7C2D12] text-base sm:text-lg font-bold hover:bg-white transition-colors whitespace-nowrap cursor-pointer shadow-md"
                >
                  <span>Խաղալ նորից (բոլոր մասերը)</span>
                </button>`
          }

          ${
            hasRemainingQuestions
              ? `<button
                  type="button"
                  data-action="continue-practice"
                  class="inline-flex items-center justify-center px-5 py-3.5 rounded-xl bg-white/15 text-white text-base font-semibold hover:bg-white/25 transition-colors whitespace-nowrap cursor-pointer"
                >
                  Շարունակել մնացած հարցերը
                </button>`
              : `<button
                  type="button"
                  data-action="reset-round"
                  class="inline-flex items-center justify-center px-5 py-3.5 rounded-xl bg-white/15 text-white text-base font-semibold hover:bg-white/25 transition-colors whitespace-nowrap cursor-pointer"
                >
                  Կրկնել այս մասը
                </button>`
          }
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  const round = getCurrentRound();
  const rs = getCurrentRoundState();
  const question = getCurrentQuestion();

  const navLinksHtml = ROUNDS.map((r, idx) => {
    const rState = state.rounds[idx];
    const isActive = idx === state.activeRoundIndex;
    return `
      <button
        type="button"
        data-action="switch-round"
        data-round-index="${idx}"
        class="inline-flex items-center gap-1.5 py-1.5 text-base sm:text-lg font-bold border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          isActive
            ? 'text-white border-[#FEF08A]'
            : 'text-[#FED7AA] border-transparent hover:text-white'
        }"
      >
        <span>${escapeHtml(r.partLabelHy)}</span>
        ${rState.wordSolved ? `<span class="text-[#FEF08A]" title="Բառը գուշակված է">${renderCheckIcon('w-4 h-4')}</span>` : ''}
      </button>
    `;
  }).join('');

  root.innerHTML = `
    <div class="min-h-screen flex flex-col">
      <!-- Top Bar Contract: 3 clean zones separated by gap-8 -->
      <header class="border-b border-[#FB923C]/40 bg-[#C2410C] shadow-sm">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 h-18 flex items-center justify-between gap-4 sm:gap-8">
          <span class="font-display text-xl sm:text-2xl font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            Поле чудес · ES—HY
          </span>

          <nav class="flex items-center gap-5 sm:gap-8" aria-label="Խաղի մասեր">
            ${navLinksHtml}
          </nav>

          <div class="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              data-action="toggle-sound"
              aria-pressed="${SoundFX.isEnabled() ? 'false' : 'true'}"
              class="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm sm:text-base font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                SoundFX.isEnabled()
                  ? 'bg-white/15 hover:bg-white/25 text-white'
                  : 'bg-[#FEF08A] hover:bg-white text-[#7C2D12]'
              }"
            >
              ${renderSoundIcon(SoundFX.isEnabled())}
              <span>${SoundFX.isEnabled() ? 'Անջատել ձայնը' : 'Միացնել ձայնը'}</span>
            </button>

            <button
              type="button"
              data-action="reset-round"
              class="px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-sm sm:text-base font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Նորից սկսել
            </button>
          </div>
        </div>
      </header>

      <!-- Main Game Stage -->
      <main class="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        ${renderWordTableau(round, rs)}

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          ${renderDialogueCard(round, rs, question)}
          ${renderAlphabetPanel(round, rs)}
        </div>
      </main>
    </div>

    ${renderVictoryModal(round, rs)}
  `;
}

// Delegated click handler on #app
document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;

  const action = target.dataset.action;

  if (action === 'select-option') {
    const idx = Number(target.dataset.optionIndex);
    if (!Number.isNaN(idx)) handleSelectOption(idx);
  } else if (action === 'spin-wheel') {
    handleSpinWheel();
  } else if (action === 'pick-letter') {
    const letter = target.dataset.letter;
    if (letter) handlePickLetter(letter);
  } else if (action === 'next-question') {
    handleNextQuestion();
  } else if (action === 'switch-round') {
    const idx = Number(target.dataset.roundIndex);
    if (!Number.isNaN(idx)) handleSwitchRound(idx);
  } else if (action === 'reset-round') {
    handleResetCurrentRound();
  } else if (action === 'reset-all') {
    handleResetAllRounds();
  } else if (action === 'toggle-translation') {
    const key = target.dataset.key;
    if (key) handleToggleTranslation(key);
  } else if (action === 'toggle-all-dialogue') {
    handleToggleDialogueTranslations();
  } else if (action === 'continue-practice') {
    handleContinuePractice();
  } else if (action === 'go-next-round') {
    handleGoNextRound();
  } else if (action === 'toggle-sound') {
    const enabled = SoundFX.toggle();
    const rs = getCurrentRoundState();
    rs.justRevealedLetter = null;
    if (!rs.isSpinning) {
      render();
    } else {
      document.querySelectorAll('[data-action="toggle-sound"]').forEach((btn) => {
        btn.setAttribute('aria-pressed', enabled ? 'false' : 'true');
        btn.innerHTML = `${renderSoundIcon(enabled)}<span>${enabled ? 'Անջատել ձայնը' : 'Միացնել ձայնը'}</span>`;
        if (btn.closest('header')) {
          btn.className = `inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm sm:text-base font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            enabled
              ? 'bg-white/15 hover:bg-white/25 text-white'
              : 'bg-[#FEF08A] hover:bg-white text-[#7C2D12]'
          }`;
        }
      });
    }
  }
});

// Keyboard support (1-4 for options, Space/Enter to spin when SPIN_WHEEL, A-Z / Ñ for letter pick, Enter for next question)
document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const rs = getCurrentRoundState();
  if (rs.showVictoryModal || rs.isSpinning) return;

  if (rs.phase === 'ANSWERING') {
    const numMap = { '1': 0, '2': 1, '3': 2, '4': 3 };
    if (event.key in numMap) {
      event.preventDefault();
      handleSelectOption(numMap[event.key]);
    }
  } else if (rs.phase === 'SPIN_WHEEL') {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      handleSpinWheel();
    }
  } else if (rs.phase === 'PICK_LETTER') {
    const upper = event.key.toUpperCase();
    if (SPANISH_ALPHABET.includes(upper)) {
      event.preventDefault();
      handlePickLetter(upper);
    }
  } else if (rs.phase === 'POST_PICK' || rs.phase === 'WRONG_ANSWER') {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleNextQuestion();
    }
  }
});

render();
