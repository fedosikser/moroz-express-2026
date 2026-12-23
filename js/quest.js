/* ООО «Мороз Экспресс» — клиентский движок квеста (T4)
 * - Первый экран 100dvh: Маскот -> Живые субтитры -> Плеер с автостартом/1-клик запуском -> Кнопка к заданию
 * - Обязательная проверка звука на первом QR (Старт) с тестом «дзынь!» и мгновенным стартом эфира в 1 нажатие
 * - Плавный ducking фоновой музыки через Web Audio API GainNode (с откатом на HTMLAudioElement.volume)
 * - Синхронные субтитры (.json + .vtt), кнопки глав «Вступление» / «Сразу к заданию», 13 mood-поз маскота
 * - Многоступенчатые переспросы подсказок (2-3 шага)
 * - Панель тестировщика (только если активирована секретная страница режима теста в localStorage)
 */
(function () {
  "use strict";

  const data = window.STATION_DATA;
  if (!data) return;

  const STORAGE_MUSIC = "moroz_bg_music_on";
  const STORAGE_STATE = "moroz_state_" + data.id;
  const STORAGE_SOUNDCHECK = "moroz_sound_checked";
  const STORAGE_TESTER = "moroz_tester_mode";
  const STORAGE_TESTER_ROUTES = "moroz_tester_routes";

  const BG_NORMAL_VOL = 0.42;
  const BG_DUCKED_VOL = 0.055;
  const BG_OFF_VOL = 0.0;
  const VOICE_VOL = 1.0;

  const prefersReduced =
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const params = new URLSearchParams(window.location.search);
  if (params.get("reset") === "1") {
    try {
      localStorage.removeItem(STORAGE_STATE);
    } catch (_) {}
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_STATE);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          riddleVisited: Boolean(parsed.riddleVisited),
          hintsOpened: Array.isArray(parsed.hintsOpened)
            ? parsed.hintsOpened
            : [],
        };
      }
    } catch (_) {}
    return { riddleVisited: false, hintsOpened: [] };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_STATE, JSON.stringify(state));
    } catch (_) {}
  }

  function getMusicPref() {
    try {
      const v = localStorage.getItem(STORAGE_MUSIC);
      return v === null ? true : v === "1";
    } catch (_) {
      return true;
    }
  }

  function setMusicPref(on) {
    try {
      localStorage.setItem(STORAGE_MUSIC, on ? "1" : "0");
    } catch (_) {}
  }

  const state = loadState();
  let musicEnabled = getMusicPref();
  let audioCtx = null;
  let bgGain = null;
  let webAudioReady = false;
  let duckDepth = 0;
  let bgFadeTimer = null;

  // Аудио-элементы
  const bgAudio = data.bgAudio ? new Audio(data.bgAudio) : null;
  if (bgAudio) {
    bgAudio.loop = true;
    bgAudio.preload = "auto";
    bgAudio.setAttribute("playsinline", "");
    bgAudio.volume = BG_NORMAL_VOL;
  }

  const voiceAudio = data.voiceAudio ? new Audio(data.voiceAudio) : null;
  if (voiceAudio) {
    voiceAudio.preload = "auto";
    voiceAudio.setAttribute("playsinline", "");
    voiceAudio.volume = VOICE_VOL;
    if (data.subtitlesVtt) {
      const track = document.createElement("track");
      track.kind = "subtitles";
      track.label = "Русский";
      track.srclang = "ru";
      track.src = data.subtitlesVtt;
      track.default = true;
      voiceAudio.appendChild(track);
    }
  }

  const bonusAudio =
    data.bonus && data.bonus.audio ? new Audio(data.bonus.audio) : null;
  if (bonusAudio) {
    bonusAudio.preload = "metadata";
    bonusAudio.setAttribute("playsinline", "");
    bonusAudio.volume = VOICE_VOL;
  }

  const sfxCache = new Map();
  function getSfx(src) {
    if (!src) return null;
    if (!sfxCache.has(src)) {
      const a = new Audio(src);
      a.preload = "auto";
      a.setAttribute("playsinline", "");
      a.volume = 0.78;
      sfxCache.set(src, a);
    }
    return sfxCache.get(src);
  }

  function ensureAudioContext() {
    if (audioCtx || !bgAudio) {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(function () {});
      }
      return;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      audioCtx = new Ctx();
      const src = audioCtx.createMediaElementSource(bgAudio);
      bgGain = audioCtx.createGain();
      bgGain.gain.value = musicEnabled ? currentBgTarget() : BG_OFF_VOL;
      src.connect(bgGain);
      bgGain.connect(audioCtx.destination);
      webAudioReady = true;
      bgAudio.volume = 1.0;
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(function () {});
      }
    } catch (_) {
      audioCtx = null;
      bgGain = null;
      webAudioReady = false;
    }
  }

  function currentBgTarget() {
    if (!musicEnabled) return BG_OFF_VOL;
    return duckDepth > 0 ? BG_DUCKED_VOL : BG_NORMAL_VOL;
  }

  function applyBgVolume(durationSec) {
    if (!bgAudio) return;
    const target = currentBgTarget();
    const dur = durationSec == null ? 0.38 : durationSec;

    if (webAudioReady && bgGain && audioCtx) {
      const now = audioCtx.currentTime;
      const g = bgGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(target, now + Math.max(0.06, dur));
      return;
    }

    if (bgFadeTimer) {
      clearInterval(bgFadeTimer);
      bgFadeTimer = null;
    }
    const start = bgAudio.volume;
    const steps = Math.max(1, Math.round(dur * 25));
    let step = 0;
    bgFadeTimer = setInterval(function () {
      step += 1;
      const t = Math.min(1, step / steps);
      try {
        bgAudio.volume = Math.max(0, Math.min(1, start + (target - start) * t));
      } catch (_) {
        clearInterval(bgFadeTimer);
        bgFadeTimer = null;
      }
      if (t >= 1) {
        clearInterval(bgFadeTimer);
        bgFadeTimer = null;
      }
    }, 40);
  }

  function startBgIfAllowed() {
    if (!bgAudio || !musicEnabled) return;
    ensureAudioContext();
    if (bgAudio.paused) {
      applyBgVolume(0.28);
      const p = bgAudio.play();
      if (p && typeof p.catch === "function") {
        p.catch(function () {});
      }
    }
  }

  function duckPush() {
    duckDepth += 1;
    applyBgVolume(0.28);
  }

  function duckPop(fadeSec) {
    duckDepth = Math.max(0, duckDepth - 1);
    applyBgVolume(fadeSec == null ? 0.6 : fadeSec);
  }

  function playSfx(src, force) {
    if (!src || (!musicEnabled && !force)) return;
    ensureAudioContext();
    const a = getSfx(src);
    if (!a) return;
    try {
      a.currentTime = 0;
    } catch (_) {}
    duckPush();
    let released = false;
    const release = function () {
      if (released) return;
      released = true;
      duckPop();
    };
    a.onended = release;
    a.onerror = release;
    const p = a.play();
    if (p && typeof p.catch === "function") {
      p.catch(release);
    }
    setTimeout(release, 4200);
  }

  // DOM элементы
  const mascotImg = document.getElementById("mascotImg");
  const stampOverlay = document.getElementById("stampOverlay");
  const musicBtn = document.getElementById("musicBtn");
  const musicLabel = document.getElementById("musicLabel");
  const particlesLayer = document.getElementById("particlesLayer");

  const liveSubEl = document.getElementById("liveSubtitle");
  const liveSubSpeaker = document.getElementById("liveSubSpeaker");
  const liveSubText = document.getElementById("liveSubText");
  const waveEl = document.getElementById("waveEl");

  const playBtn = document.getElementById("playBtn");
  const playIcon = document.getElementById("playIcon");
  const playerLabel = document.getElementById("playerLabel");
  const seekRange = document.getElementById("seekRange");
  const curTimeEl = document.getElementById("curTime");
  const durTimeEl = document.getElementById("durTime");
  const chaptersRow = document.getElementById("chaptersRow");
  const playerError = document.getElementById("playerError");

  const bonusBtn = document.getElementById("bonusLoriBtn");
  const jumpTaskBtn = document.getElementById("jumpTaskBtn");
  const riddlePanel = document.getElementById("riddlePanel");
  const celebrationBanner = document.getElementById("celebrationBanner");
  const hintsContainer = document.getElementById("hintsContainer");

  const roastDialog = document.getElementById("roastDialog");
  const roastSticker = document.getElementById("roastSticker");
  const roastTitle = document.getElementById("roastTitle");
  const roastText = document.getElementById("roastText");
  const roastCancel = document.getElementById("roastCancel");
  const roastConfirm = document.getElementById("roastConfirm");

  const soundCheckDialog = document.getElementById("soundCheckDialog");
  const soundCheckTestBtn = document.getElementById("soundCheckTestBtn");
  const soundCheckStartBtn = document.getElementById("soundCheckStartBtn");
  const soundCheckStatus = document.getElementById("soundCheckStatus");

  const speakerBtns = Array.from(document.querySelectorAll(".speaker-chip"));
  const terminalRiddleEl = document.getElementById("terminalRiddleLog");
  const skipTypeBtn = document.getElementById("skipTypeBtn");

  let subtitlesData = null;
  let bonusSubtitlesData = null;
  let voiceDuckActive = false;
  let bonusDuckActive = false;
  let hintVoiceAudio = null;
  let hintVoiceDuckActive = false;
  let isSeeking = false;

  // Снежинки / искорки
  if (particlesLayer && !prefersReduced) {
    const mode = data.particles || "spark";
    const count = mode === "snow" ? 24 : 15;
    for (let i = 0; i < count; i++) {
      const el = document.createElement("span");
      el.className = "particle particle--" + mode;
      const size = mode === "snow" ? 3 + Math.random() * 4 : 3 + Math.random() * 3.2;
      el.style.width = size + "px";
      el.style.height = size + "px";
      el.style.left = (Math.random() * 100).toFixed(2) + "%";
      el.style.animationDuration = (mode === "snow" ? 5.5 + Math.random() * 5 : 7 + Math.random() * 5.5).toFixed(2) + "s";
      el.style.animationDelay = (-Math.random() * 10).toFixed(2) + "s";
      el.style.setProperty("--drift", (Math.random() * 44 - 22).toFixed(1) + "px");
      particlesLayer.appendChild(el);
    }
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }

  // 13 mood-тегов -> стикеры T1
  const MOOD_DEFAULT = {
    radio: "../../img/stickers/santa-01-radio.webp",
    panic: "../../img/stickers/santa-02-panic.webp",
    warm: "../../img/stickers/santa-08-laugh.webp",
    surprise: "../../img/stickers/santa-07-attention.webp",
    thinking: "../../img/stickers/santa-05-phone-think.webp",
    wink: "../../img/stickers/santa-03-spatula-wink.webp",
    excited: "../../img/stickers/tree-01-trumpet.webp",
    laugh: "../../img/stickers/santa-08-laugh.webp",
    proud: "../../img/stickers/santa-04-detective.webp",
    celebrate: "../../img/stickers/santa-08-laugh.webp",
    serious: "../../img/stickers/santa-04-detective.webp",
    sleepy: "../../img/stickers/lori-01-sleeping-gift.webp",
    news: "../../img/stickers/santa-06-tv-venik.webp",
  };

  const MOOD_BY_SPEAKER = {
    "Эльф-диспетчер": {
      excited: "../../img/stickers/dispatcher-03-shout-headset.webp",
      serious: "../../img/stickers/dispatcher-01-strict.webp",
      panic: "../../img/stickers/dispatcher-02-facepalm.webp",
    },
    "Стажёр Кузьма": {
      laugh: "../../img/stickers/kuzma-02-guilty-grin.webp",
      proud: "../../img/stickers/kuzma-03-thumbs-up.webp",
      celebrate: "../../img/stickers/kuzma-03-thumbs-up.webp",
      panic: "../../img/stickers/kuzma-01-running-boxes.webp",
      wink: "../../img/stickers/kuzma-02-guilty-grin.webp",
      thinking: "../../img/stickers/kuzma-04-tangled-ribbon.webp",
    },
    "Лори": {
      sleepy: "../../img/stickers/lori-01-sleeping-gift.webp",
      warm: "../../img/stickers/lori-03-sniffing.webp",
      serious: "../../img/stickers/lori-06-proud-guard.webp",
      wink: "../../img/stickers/lori-02-listening-ear.webp",
      celebrate: "../../img/stickers/lori-04-wagging-happy.webp",
    },
    "Терминал": {
      serious: "../../img/stickers/terminal-01-boot.webp",
      thinking: "../../img/stickers/terminal-02-thinking.webp",
      celebrate: "../../img/stickers/terminal-06-success.webp",
      excited: "../../img/stickers/terminal-06-success.webp",
      proud: "../../img/stickers/birch-jar-03-proud.webp",
      warm: "../../img/stickers/terminal-04-detective.webp",
      wink: "../../img/stickers/charger-01-flex.webp",
      radio: "../../img/stickers/terminal-03-glitch.webp",
      panic: "../../img/stickers/terminal-03-glitch.webp",
      surprise: "../../img/stickers/terminal-04-detective.webp",
    },
    "Бортовой компьютер": {
      serious: "../../img/stickers/charger-06-charged.webp",
      proud: "../../img/stickers/charger-01-flex.webp",
      celebrate: "../../img/stickers/charger-06-charged.webp",
      panic: "../../img/stickers/charger-04-warning.webp",
      surprise: "../../img/stickers/charger-04-warning.webp",
      warm: "../../img/stickers/reindeer-02-sunglasses-wheel.webp",
      wink: "../../img/stickers/charger-01-flex.webp",
      thinking: "../../img/stickers/santa-05-phone-think.webp",
    },
    "Автоответчик": {
      celebrate: "../../img/stickers/oil-spray-06-complete.webp",
      wink: "../../img/stickers/oil-spray-04-wink.webp",
      warm: "../../img/stickers/oil-spray-01-salute.webp",
      laugh: "../../img/stickers/santa-03-spatula-wink.webp",
      serious: "../../img/stickers/santa-04-detective.webp",
      thinking: "../../img/stickers/birch-jar-03-proud.webp",
      excited: "../../img/stickers/gift-box-02-sneak.webp",
    },
    "Диктор Мороз-ТВ": {
      news: "../../img/stickers/santa-06-tv-venik.webp",
      excited: "../../img/stickers/tree-01-trumpet.webp",
      warm: "../../img/stickers/santa-08-laugh.webp",
    },
  };

  function resolveMoodSticker(speaker, mood) {
    if (data.moodOverrides && data.moodOverrides[mood]) {
      return data.moodOverrides[mood];
    }
    if (speaker && MOOD_BY_SPEAKER[speaker] && MOOD_BY_SPEAKER[speaker][mood]) {
      return MOOD_BY_SPEAKER[speaker][mood];
    }
    return MOOD_DEFAULT[mood] || null;
  }

  let currentMascotSrc = mascotImg ? mascotImg.getAttribute("src") : "";
  function setMascot(src, alt, mood) {
    if (!mascotImg || !src) return;
    if (mood) mascotImg.dataset.mood = mood;
    if (currentMascotSrc !== src) {
      currentMascotSrc = src;
      mascotImg.src = src;
      if (alt) mascotImg.alt = alt;
      mascotImg.classList.remove("is-pop");
      void mascotImg.offsetWidth;
      mascotImg.classList.add("is-pop");
    }
  }

  function setTalking(isOn) {
    if (mascotImg) mascotImg.classList.toggle("is-talking", isOn);
    if (waveEl) waveEl.classList.toggle("is-on", isOn);
  }

  // Кнопка фоновой музыки
  function updateMusicBtn() {
    if (!musicBtn) return;
    musicBtn.setAttribute("aria-pressed", musicEnabled ? "true" : "false");
    const onIcon = musicBtn.querySelector(".icon-on");
    const offIcon = musicBtn.querySelector(".icon-off");
    if (onIcon) onIcon.hidden = !musicEnabled;
    if (offIcon) offIcon.hidden = musicEnabled;
    if (musicLabel) musicLabel.textContent = musicEnabled ? "Фон" : "Выкл";
  }

  if (musicBtn) {
    updateMusicBtn();
    musicBtn.addEventListener("click", function () {
      musicEnabled = !musicEnabled;
      setMusicPref(musicEnabled);
      updateMusicBtn();
      if (!bgAudio) return;
      ensureAudioContext();
      if (musicEnabled) {
        startBgIfAllowed();
        applyBgVolume(0.35);
      } else {
        applyBgVolume(0.18);
        setTimeout(function () {
          if (!musicEnabled && bgAudio && !bgAudio.paused) bgAudio.pause();
        }, 210);
      }
    });
  }

  const ICON_PLAY =
    '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>';
  const ICON_PAUSE =
    '<rect x="7" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13" y="5" width="4" height="14" rx="1" fill="currentColor"/>';

  function setVoiceUi(playing, needsGesture) {
    if (playIcon) playIcon.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    if (playBtn) {
      playBtn.classList.toggle("needs-gesture", Boolean(!playing && needsGesture));
      playBtn.setAttribute("aria-label", playing ? "Пауза" : "Включить звук");
    }
    setTalking(playing || Boolean(bonusAudio && !bonusAudio.paused));
  }

  function stopBonus() {
    if (!bonusAudio) return;
    if (!bonusAudio.paused) bonusAudio.pause();
    if (bonusDuckActive) {
      bonusDuckActive = false;
      duckPop();
    }
    if (bonusBtn) {
      bonusBtn.classList.remove("is-playing");
      bonusBtn.setAttribute("aria-pressed", "false");
    }
  }

  function stopHintVoice() {
    if (hintVoiceAudio) {
      try {
        hintVoiceAudio.onended = null;
        hintVoiceAudio.onerror = null;
        if (!hintVoiceAudio.paused) hintVoiceAudio.pause();
      } catch (_) {}
      hintVoiceAudio = null;
    }
    if (hintVoiceDuckActive) {
      hintVoiceDuckActive = false;
      duckPop();
    }
  }

  function playHintVoice(src) {
    stopHintVoice();
    if (!src) return;
    stopVoice();
    stopBonus();
    ensureAudioContext();
    startBgIfAllowed();
    const a = new Audio(src);
    a.preload = "auto";
    a.setAttribute("playsinline", "");
    a.volume = VOICE_VOL;
    hintVoiceAudio = a;
    hintVoiceDuckActive = true;
    duckPush();
    const release = function () {
      if (hintVoiceAudio === a) {
        hintVoiceAudio = null;
      }
      if (hintVoiceDuckActive) {
        hintVoiceDuckActive = false;
        duckPop();
      }
    };
    a.onended = release;
    a.onerror = release;
    const p = a.play();
    if (p && typeof p.catch === "function") {
      p.catch(function () {
        release();
      });
    }
  }

  function stopVoice() {
    if (!voiceAudio) return;
    if (!voiceAudio.paused) voiceAudio.pause();
    if (voiceDuckActive) {
      voiceDuckActive = false;
      duckPop();
    }
    setVoiceUi(false, false);
  }

  // Запуск основного голосового трека в 1 касание (+ фоновая музыка с ducking)
  function startVoicePlayback(fromGesture) {
    if (!voiceAudio) {
      if (data.previewAudioJingleOnly) {
        if (fromGesture) ensureAudioContext();
        startBgIfAllowed();
        setVoiceUi(true, false);
        playSfx(data.previewAudioJingleOnly, true);
        setTimeout(function () {
          setVoiceUi(false, false);
        }, 2200);
      }
      return Promise.resolve(true);
    }
    if (playerError) playerError.hidden = true;
    if (fromGesture) ensureAudioContext();
    stopHintVoice();
    stopBonus();
    if (!voiceDuckActive) {
      voiceDuckActive = true;
      duckPush();
    }
    startBgIfAllowed();
    const p = voiceAudio.play();
    if (p && typeof p.then === "function") {
      return p
        .then(function () {
          ensureAudioContext();
          setVoiceUi(true, false);
          if (playerLabel && data.activeLabel) {
            playerLabel.textContent = data.activeLabel;
          }
          if (subtitlesData) {
            updateSubtitleAndMood(subtitlesData, voiceAudio.currentTime);
          }
          return true;
        })
        .catch(function () {
          if (voiceDuckActive) {
            voiceDuckActive = false;
            duckPop();
          }
          setVoiceUi(false, true);
          return false;
        });
    }
    setVoiceUi(true, false);
    return Promise.resolve(true);
  }

  function toggleVoicePlayback() {
    if (!voiceAudio) {
      startVoicePlayback(true);
      return;
    }
    if (voiceAudio.paused) {
      startVoicePlayback(true);
    } else {
      voiceAudio.pause();
      if (voiceDuckActive) {
        voiceDuckActive = false;
        duckPop();
      }
      setVoiceUi(false, false);
    }
  }

  // Субтитры и главы
  function renderChapters(chapters) {
    if (!chaptersRow || !Array.isArray(chapters) || chapters.length === 0) return;
    chaptersRow.hidden = false;
    chaptersRow.innerHTML = "";
    chapters.forEach(function (ch) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chapter-btn";
      b.dataset.chapterId = ch.id;
      b.textContent = ch.id === "task" ? "Сразу к заданию" : ch.label;
      b.title = "Перейти к этой части аудио";
      b.addEventListener("click", function () {
        if (!voiceAudio) return;
        const chapterTime = ch.id === "intro" ? 0 : ch.start;
        try {
          voiceAudio.currentTime = chapterTime;
        } catch (_) {}
        if (curTimeEl) curTimeEl.textContent = fmtTime(chapterTime);
        if (seekRange) seekRange.value = String(chapterTime);
        if (subtitlesData) updateSubtitleAndMood(subtitlesData, chapterTime);
        startVoicePlayback(true);
        if (ch.id === "finale" && stampOverlay) {
          stampOverlay.classList.add("is-visible");
        }
      });
      chaptersRow.appendChild(b);
    });
  }

  function updateSubtitleAndMood(subData, currentTime) {
    if (!subData || !Array.isArray(subData.cues)) return;
    let active = null;
    for (let i = 0; i < subData.cues.length; i++) {
      const c = subData.cues[i];
      if (currentTime >= c.start && currentTime < c.end) {
        active = c;
        break;
      }
    }
    if (liveSubEl && liveSubSpeaker && liveSubText && active) {
      liveSubEl.classList.add("is-active");
      liveSubSpeaker.textContent = active.speaker || "В эфире";
      liveSubText.textContent = active.text;
    }
    if (chaptersRow && Array.isArray(subData.chapters)) {
      let curCh = subData.chapters[0] ? subData.chapters[0].id : null;
      for (let i = 0; i < subData.chapters.length; i++) {
        if (currentTime >= subData.chapters[i].start - 0.1) {
          curCh = subData.chapters[i].id;
        }
      }
      Array.from(chaptersRow.children).forEach(function (btn) {
        btn.classList.toggle("is-active", btn.dataset.chapterId === curCh);
      });
    }
    if (active && active.mood) {
      const img = resolveMoodSticker(active.speaker, active.mood);
      if (img) setMascot(img, active.speaker || "", active.mood);
      if (active.speaker === "Эльф-диспетчер" || active.speaker === "Стажёр Кузьма") {
        const spId = active.speaker === "Эльф-диспетчер" ? "dispatcher" : "kuzma";
        speakerBtns.forEach(function (btn) {
          btn.classList.toggle("is-active", btn.dataset.speaker === spId);
        });
      }
    }
  }

  function preloadSubtitlesAndMoods(subData) {
    if (!subData || !Array.isArray(subData.cues)) return;
    subData.cues.forEach(function (c) {
      const img = resolveMoodSticker(c.speaker, c.mood);
      if (img) {
        const im = new Image();
        im.src = img;
      }
    });
  }

  const timelineCues = Array.isArray(data.cues) ? data.cues : null;
  if (timelineCues) {
    timelineCues.forEach(function (c) {
      if (c.img) {
        const im = new Image();
        im.src = c.img;
      }
    });
  }

  if (data.subtitlesJson && voiceAudio) {
    fetch(data.subtitlesJson)
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (json) {
        if (!json) return;
        subtitlesData = json;
        renderChapters(json.chapters);
        preloadSubtitlesAndMoods(json);
        // Показываем первую реплику сразу в облаке субтитров до старта
        if (voiceAudio.paused && json.cues && json.cues[0] && liveSubSpeaker && liveSubText) {
          liveSubSpeaker.textContent = json.cues[0].speaker + " · нажмите, чтобы слушать";
          liveSubText.textContent = json.cues[0].text;
        }
      })
      .catch(function () {});
  }

  if (data.bonus && data.bonus.subtitlesJson) {
    fetch(data.bonus.subtitlesJson)
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (json) {
        if (!json) return;
        bonusSubtitlesData = json;
        preloadSubtitlesAndMoods(json);
      })
      .catch(function () {});
  }

  // События основного плеера
  if (voiceAudio) {
    voiceAudio.addEventListener("loadedmetadata", function () {
      if (durTimeEl) durTimeEl.textContent = fmtTime(voiceAudio.duration);
      if (seekRange) seekRange.max = String(voiceAudio.duration || 100);
    });

    voiceAudio.addEventListener("timeupdate", function () {
      if (!isSeeking && seekRange && isFinite(voiceAudio.duration) && voiceAudio.duration > 0) {
        seekRange.value = String(voiceAudio.currentTime);
        seekRange.max = String(voiceAudio.duration);
      }
      if (curTimeEl) curTimeEl.textContent = fmtTime(voiceAudio.currentTime);
      if (durTimeEl && isFinite(voiceAudio.duration)) {
        durTimeEl.textContent = fmtTime(voiceAudio.duration);
      }
      if (subtitlesData && (!bonusAudio || bonusAudio.paused)) {
        updateSubtitleAndMood(subtitlesData, voiceAudio.currentTime);
      } else if (timelineCues && (!bonusAudio || bonusAudio.paused)) {
        const t = voiceAudio.currentTime;
        let activeCue = timelineCues[0];
        for (let i = 0; i < timelineCues.length; i++) {
          if (t >= timelineCues[i].t) activeCue = timelineCues[i];
        }
        if (activeCue) setMascot(activeCue.img, activeCue.alt || "");
      }
    });

    voiceAudio.addEventListener("ended", function () {
      if (voiceDuckActive) {
        voiceDuckActive = false;
        duckPop(3.2);
      }
      if (stampOverlay && data.stampOnAudioEnd) {
        stampOverlay.classList.add("is-visible");
      }
      setVoiceUi(false, false);
    });

    voiceAudio.addEventListener("error", function () {
      if (voiceDuckActive) {
        voiceDuckActive = false;
        duckPop();
      }
      setVoiceUi(false, false);
      if (playerError) {
        playerError.hidden = false;
        playerError.textContent = "Звук недоступен — читайте задание и полный текст ниже.";
      }
    });
  }

  if (playBtn) {
    playBtn.addEventListener("click", toggleVoicePlayback);
  }

  // Нажатие по облаку субтитров или самому маскоту тоже сразу включает/ставит на паузу звук!
  if (liveSubEl) {
    liveSubEl.addEventListener("click", function () {
      if (bonusAudio && !bonusAudio.paused) {
        stopBonus();
        setTalking(false);
        return;
      }
      toggleVoicePlayback();
    });
  }
  if (mascotImg) {
    mascotImg.addEventListener("click", function () {
      if (voiceAudio && voiceAudio.paused && (!bonusAudio || bonusAudio.paused)) {
        startVoicePlayback(true);
      }
    });
  }

  if (seekRange && voiceAudio) {
    seekRange.addEventListener("input", function () {
      isSeeking = true;
      if (curTimeEl) curTimeEl.textContent = fmtTime(Number(seekRange.value));
    });
    seekRange.addEventListener("change", function () {
      try {
        voiceAudio.currentTime = Number(seekRange.value);
      } catch (_) {}
      isSeeking = false;
    });
  }

  // Переключение спикеров на Точке 1
  speakerBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      speakerBtns.forEach(function (b) {
        b.classList.toggle("is-active", b === btn);
      });
      setMascot(btn.dataset.sticker, btn.dataset.alt || "");
    });
  });

  // Бонус «Мысли Лори» на сцене Точки 1 (выводит живые субтитры в главное облако!)
  if (bonusBtn && bonusAudio && data.bonus) {
    bonusAudio.addEventListener("timeupdate", function () {
      if (bonusAudio.paused) return;
      if (bonusSubtitlesData) {
        updateSubtitleAndMood(bonusSubtitlesData, bonusAudio.currentTime);
      }
    });

    bonusAudio.addEventListener("ended", function () {
      stopBonus();
      if (data.bonus.endSticker) {
        setMascot(data.bonus.endSticker, data.bonus.endAlt || "Лори", "celebrate");
      }
      setTalking(Boolean(voiceAudio && !voiceAudio.paused));
    });

    bonusBtn.addEventListener("click", function () {
      ensureAudioContext();
      startBgIfAllowed();
      if (bonusAudio.paused) {
        stopHintVoice();
        stopVoice();
        setMascot(data.bonus.sticker, data.bonus.stickerAlt || "Лори", "sleepy");
        if (liveSubSpeaker && liveSubText) {
          liveSubSpeaker.textContent = "Лори · мысли вслух";
          liveSubText.textContent = "Ну вот… опять кто-то ходит в прихожей.";
        }
        if (!bonusDuckActive) {
          bonusDuckActive = true;
          duckPush();
        }
        bonusBtn.classList.add("is-playing");
        bonusBtn.setAttribute("aria-pressed", "true");
        bonusAudio
          .play()
          .then(function () {
            setTalking(true);
          })
          .catch(function () {
            stopBonus();
          });
      } else {
        stopBonus();
        setTalking(false);
      }
    });
  }

  // ПРОВЕРКА ЗВУКА НА САМОМ ПЕРВОМ QR-КОДЕ (Старт) + автозапуск на остальных точках
  if (data.requireSoundCheck && soundCheckDialog && params.get("skipcheck") !== "1") {
    const soundCheckMusic = data.soundCheckAudio ? new Audio(data.soundCheckAudio) : null;
    if (soundCheckMusic) {
      soundCheckMusic.preload = "auto";
      soundCheckMusic.setAttribute("playsinline", "");
      soundCheckMusic.volume = 0.7;
    }
    if (typeof soundCheckDialog.showModal === "function") {
      soundCheckDialog.showModal();
    }
    soundCheckDialog.addEventListener("cancel", function (event) {
      event.preventDefault();
    });
    if (soundCheckTestBtn) {
      soundCheckTestBtn.addEventListener("click", function () {
        if (!soundCheckMusic) return;
        if (!soundCheckMusic.paused) {
          soundCheckMusic.pause();
          soundCheckTestBtn.textContent = "♫ Продолжить музыку";
          soundCheckTestBtn.setAttribute("aria-pressed", "false");
          if (soundCheckStatus) soundCheckStatus.textContent = "Музыка на паузе. Можно включить снова.";
          return;
        }
        if (soundCheckMusic.ended) soundCheckMusic.currentTime = 0;
        const playback = soundCheckMusic.play();
        if (playback && typeof playback.then === "function") {
          playback.then(function () {
            soundCheckTestBtn.classList.add("is-tested");
            soundCheckTestBtn.textContent = "❚❚ Пауза · музыка играет";
            soundCheckTestBtn.setAttribute("aria-pressed", "true");
            if (soundCheckStatus) soundCheckStatus.textContent = "Слышно музыку? Можно начинать квест.";
          }).catch(function () {
            if (soundCheckStatus) soundCheckStatus.textContent = "Музыка не запустилась. Проверьте громкость и нажмите ещё раз.";
          });
        }
      });
    }
    if (soundCheckMusic) {
      soundCheckMusic.addEventListener("ended", function () {
        soundCheckTestBtn.textContent = "♫ Слушать ещё раз";
        soundCheckTestBtn.setAttribute("aria-pressed", "false");
      });
    }
    if (soundCheckStartBtn) {
      soundCheckStartBtn.addEventListener("click", function () {
        if (soundCheckMusic) {
          soundCheckMusic.pause();
          soundCheckMusic.currentTime = 0;
        }
        try {
          localStorage.setItem(STORAGE_SOUNDCHECK, "1");
        } catch (_) {}
        if (soundCheckDialog.open) soundCheckDialog.close();
        // В ОДИН КЛИК сразу запускаем речь Д. Мороза и приглушённый фон!
        startVoicePlayback(true);
      });
    }
  } else if (voiceAudio) {
    // На точках 1-4 пробуем автостарт сразу при открытии; если браузер ждёт касания — подсвечиваем кнопку Play
    startVoicePlayback(false).then(function (started) {
      if (!started && playerLabel) {
        playerLabel.textContent = "Нажмите ▶ — звук включится сразу";
      }
    });
  } else if (data.previewAudioJingleOnly) {
    setVoiceUi(false, true);
  }

  // Конфетти и переход ко второму экрану (Задание и подсказки)
  function fireBurst(originEl) {
    if (prefersReduced) return;
    const rect = originEl
      ? originEl.getBoundingClientRect()
      : { left: window.innerWidth / 2, top: window.innerHeight / 2, width: 0, height: 0 };
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const layer = document.createElement("div");
    layer.className = "burst-layer";
    const colors = ["#F0C45A", "#C9382D", "#6F9176", "#F6EFE0", "#E87E43"];
    for (let i = 0; i < 18; i++) {
      const p = document.createElement("span");
      p.className = "burst-piece";
      p.style.left = cx + "px";
      p.style.top = cy + "px";
      p.style.background = colors[i % colors.length];
      const angle = (Math.PI * 2 * i) / 18 + (Math.random() * 0.3 - 0.15);
      const dist = 65 + Math.random() * 105;
      p.style.setProperty("--bx", (Math.cos(angle) * dist).toFixed(1) + "px");
      p.style.setProperty("--by", (Math.sin(angle) * dist - 25).toFixed(1) + "px");
      p.style.setProperty("--br", (Math.random() * 360 - 180).toFixed(0) + "deg");
      layer.appendChild(p);
    }
    document.body.appendChild(layer);
    setTimeout(function () {
      layer.remove();
    }, 1150);
  }

  let typeTimer = null;
  let typeStarted = false;
  function runTerminalTypewriter() {
    if (!terminalRiddleEl || !data.terminalRiddleText || typeStarted) return;
    typeStarted = true;
    const full = data.terminalRiddleText;
    if (prefersReduced) {
      terminalRiddleEl.textContent = full;
      if (skipTypeBtn) skipTypeBtn.hidden = true;
      return;
    }
    let idx = 0;
    terminalRiddleEl.textContent = "";
    const cursor = document.createElement("span");
    cursor.className = "cursor-blink";
    terminalRiddleEl.appendChild(cursor);
    if (skipTypeBtn) {
      skipTypeBtn.hidden = false;
      skipTypeBtn.onclick = function () {
        clearInterval(typeTimer);
        typeTimer = null;
        terminalRiddleEl.textContent = full;
        skipTypeBtn.hidden = true;
      };
    }
    typeTimer = setInterval(function () {
      idx += 3;
      terminalRiddleEl.textContent = full.slice(0, idx);
      if (idx >= full.length) {
        clearInterval(typeTimer);
        typeTimer = null;
        if (skipTypeBtn) skipTypeBtn.hidden = true;
      } else {
        terminalRiddleEl.appendChild(cursor);
      }
    }, 32);
  }

  if (terminalRiddleEl && data.terminalRiddleText) {
    terminalRiddleEl.textContent = data.terminalRiddleText;
  }

  function markFoundAndScroll(playCelebration) {
    if (stampOverlay && data.stampOnReveal) {
      stampOverlay.classList.add("is-visible");
    }
    if (celebrationBanner) celebrationBanner.hidden = false;
    if (playCelebration && !state.riddleVisited) {
      state.riddleVisited = true;
      saveState();
      playSfx(data.revealSfx || "../../audio/sfx-found-chime.mp3", true);
      fireBurst(jumpTaskBtn);
    }
    if (terminalRiddleEl && data.terminalRiddleText && !typeStarted) {
      runTerminalTypewriter();
    }
    if (riddlePanel) {
      riddlePanel.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "start" });
    }
  }

  if (jumpTaskBtn) {
    jumpTaskBtn.addEventListener("click", function () {
      // Если звук ещё не был запущен — запускаем сразу вместе с переходом!
      if (voiceAudio && voiceAudio.paused && voiceAudio.currentTime === 0) {
        startVoicePlayback(true);
      } else {
        startBgIfAllowed();
      }
      markFoundAndScroll(true);
    });
  }

  if (state.riddleVisited) {
    if (stampOverlay && data.stampOnReveal) stampOverlay.classList.add("is-visible");
    if (celebrationBanner) celebrationBanner.hidden = false;
  }

  const HINT_VOICE_PREFIX = {
    start: "00",
    "point-1": "01",
    "point-2": "02",
    "point-3": "03",
    "point-4": "04",
  };
  const HINT_VOICE_SUFFIX = ["1", "2", "answer"];

  function resolveHintAudio(idx, hint) {
    if (hint && hint.audio) return hint.audio;
    const prefix = data.hintPrefix || HINT_VOICE_PREFIX[data.id];
    const suffix = HINT_VOICE_SUFFIX[idx];
    if (!prefix || !suffix) return null;
    return "../../audio/hints/hint-" + prefix + "-" + suffix + ".mp3";
  }

  // Многоступенчатые переспросы подсказок (2-3 шага) + озвучка подколов
  const HINT_CONFIRM_STEPS = [
    [
      {
        title: "Точно уверены?",
        sticker: "../../img/stickers/santa-09-skeptical.webp",
        audio: "../../audio/hints/tease-hint1-a.mp3",
        text: "Точно уверены? Вроде ещё не замёрзли, можно подумать минутку.",
        cancel: "Подумаем ещё",
        confirm: "Всё равно хочу",
      },
      {
        title: "Последний намёк!",
        sticker: "../../img/stickers/dispatcher-04-suspicious.webp",
        audio: "../../audio/hints/tease-hint1-b.mp3",
        text: "Эй, стажёры, связь и так еле ловит. Ещё разок оглядитесь по сторонам… Ладно, открываю первый намёк?",
        cancel: "Не надо, сам!",
        confirm: "Да, открывай",
      },
    ],
    [
      {
        title: "Сдаваться рано!",
        sticker: "../../img/stickers/reindeer-03-side-eye.webp",
        audio: "../../audio/hints/tease-hint2-a.mp3",
        text: "Ого, сдаваться рано! Точно нужна вторая подсказка?",
        cancel: "Держимся",
        confirm: "Нужна!",
      },
      {
        title: "Записываю в блокнот!",
        sticker: "../../img/stickers/santa-10-notepad.webp",
        audio: "../../audio/hints/tease-hint2-b.mp3",
        text: "Мороз Экспресс записывает в блокнот: «чуть не сдались на ровном месте». Ну вы даёте, олени и то быстрее находят. Точно показать?",
        cancel: "Упс, сами найдём",
        confirm: "Показывай",
      },
    ],
    [
      {
        title: "Тайна исчезнет!",
        sticker: "../../img/stickers/santa-07-attention.webp",
        audio: "../../audio/hints/tease-answer-a.mp3",
        text: "Последний шанс блеснуть дедукцией. Если нажмёте, тайна исчезнет. Точно смотрим?",
        cancel: "Не жму!",
        confirm: "Смотрим",
      },
      {
        title: "Официально сдаёмся?",
        sticker: "../../img/stickers/santa-11-sigh-shrug.webp",
        audio: "../../audio/hints/tease-answer-b.mp3",
        text: "Ну всё, сдаёмся официально. Директор Дед Мороз грустно вздыхает… Вы точно уверены?",
        cancel: "Передумали",
        confirm: "Точно-точно",
      },
      {
        title: "Печатаю координаты…",
        sticker: "../../img/stickers/santa-10-notepad.webp",
        text: "Печатаю координаты… Последнее слово семьи?",
        cancel: "Стоп, ищем!",
        confirm: "Открыть координаты",
      },
    ],
  ];

  const LOCK_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const KEY_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="14" r="4"/><path d="M11 11l8-8M16 6l3 3M14 8l2 2"/></svg>';
  const CHECK_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';

  let pendingHintIdx = null;
  let pendingStepIdx = 0;

  function getHintSteps(idx, hint) {
    if (Array.isArray(hint.confirmSteps) && hint.confirmSteps.length > 0) {
      return hint.confirmSteps;
    }
    return HINT_CONFIRM_STEPS[idx] || HINT_CONFIRM_STEPS[0];
  }

  function renderHints() {
    if (!hintsContainer || !Array.isArray(data.hints) || data.hints.length === 0) return;
    hintsContainer.innerHTML = "";
    data.hints.forEach(function (hint, idx) {
      const opened = state.hintsOpened.indexOf(idx) !== -1;
      const unlocked = idx === 0 || state.hintsOpened.indexOf(idx - 1) !== -1;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hint-trigger";
      if (opened) btn.classList.add("is-opened");
      if (idx === data.hints.length - 1) btn.classList.add("hint-trigger--final");
      btn.disabled = !unlocked && !opened;
      btn.dataset.hintIdx = String(idx);

      const left = document.createElement("span");
      left.className = "hint-trigger-left";
      left.innerHTML = (opened ? CHECK_ICON : unlocked ? KEY_ICON : LOCK_ICON) + "<span>" + hint.label + "</span>";

      const status = document.createElement("span");
      status.className = "hint-status";
      status.textContent = opened ? "🔊 Слушать" : unlocked ? "Нажмите" : "Закрыто";

      btn.appendChild(left);
      btn.appendChild(status);
      btn.addEventListener("click", function () {
        if (opened) {
          const clip = resolveHintAudio(idx, hint);
          if (clip) playHintVoice(clip);
          return;
        }
        startBgIfAllowed();
        openRoastDialog(idx, hint);
      });
      hintsContainer.appendChild(btn);

      if (opened) {
        const body = document.createElement("div");
        body.className = "hint-body";
        const strong = document.createElement("strong");
        strong.textContent = hint.subtitle || hint.label;
        const p = document.createElement("span");
        p.textContent = hint.text;
        body.appendChild(strong);
        body.appendChild(p);
        hintsContainer.appendChild(body);
      }
    });
  }

  function renderRoastStep() {
    if (pendingHintIdx === null) return;
    const hint = data.hints[pendingHintIdx];
    const steps = getHintSteps(pendingHintIdx, hint);
    const step = steps[pendingStepIdx] || steps[0];
    if (roastSticker) {
      roastSticker.src = step.sticker;
      roastSticker.alt = "Персонаж переспрашивает";
    }
    if (roastTitle) {
      roastTitle.textContent = step.title + " (" + (pendingStepIdx + 1) + "/" + steps.length + ")";
    }
    if (roastText) roastText.textContent = step.text;
    if (roastCancel) roastCancel.textContent = step.cancel || "Подумаем ещё";
    if (roastConfirm) roastConfirm.textContent = step.confirm || "Открыть";
    if (step.audio) {
      playHintVoice(step.audio);
    } else {
      stopHintVoice();
      playSfx(data.hintSfx || "../../audio/sfx-terminal-beep.mp3", true);
    }
  }

  function openRoastDialog(idx, hint) {
    pendingHintIdx = idx;
    pendingStepIdx = 0;
    renderRoastStep();
    if (roastDialog && typeof roastDialog.showModal === "function") {
      if (!roastDialog.open) roastDialog.showModal();
    } else if (window.confirm(getHintSteps(idx, hint)[0].text)) {
      confirmHintOpen();
    }
  }

  function confirmHintOpen() {
    if (pendingHintIdx === null) return;
    const idx = pendingHintIdx;
    const steps = getHintSteps(idx, data.hints[idx]);
    if (pendingStepIdx < steps.length - 1) {
      pendingStepIdx += 1;
      renderRoastStep();
      return;
    }
    pendingHintIdx = null;
    pendingStepIdx = 0;
    if (state.hintsOpened.indexOf(idx) === -1) {
      state.hintsOpened.push(idx);
      saveState();
    }
    if (roastDialog && roastDialog.open) roastDialog.close();
    const hintClip = resolveHintAudio(idx, data.hints[idx]);
    if (hintClip) {
      playHintVoice(hintClip);
    } else {
      stopHintVoice();
      playSfx(data.hintSfx || "../../audio/sfx-terminal-beep.mp3", true);
    }
    if (data.hints[idx] && data.hints[idx].revealSticker) {
      setMascot(data.hints[idx].revealSticker, "");
    }
    renderHints();
  }

  if (roastCancel && roastDialog) {
    roastCancel.addEventListener("click", function () {
      pendingHintIdx = null;
      pendingStepIdx = 0;
      stopHintVoice();
      roastDialog.close();
    });
  }
  if (roastConfirm) roastConfirm.addEventListener("click", confirmHintOpen);
  if (roastDialog) {
    roastDialog.addEventListener("click", function (e) {
      if (e.target === roastDialog) {
        pendingHintIdx = null;
        pendingStepIdx = 0;
        stopHintVoice();
        roastDialog.close();
      }
    });
  }

  renderHints();

  // ПАНЕЛЬ ТЕСТИРОВЩИКА (появляется только после захода на секретную страницу теста)
  (function initTesterBar() {
    let enabled = false;
    let payload = null;
    try {
      enabled = localStorage.getItem(STORAGE_TESTER) === "1";
      const raw = localStorage.getItem(STORAGE_TESTER_ROUTES);
      if (raw) payload = JSON.parse(raw);
    } catch (_) {}
    if (!enabled || !payload || !Array.isArray(payload.stages)) return;

    const stages = payload.stages;
    const curIdx = stages.findIndex(function (s) {
      return s.id === data.id;
    });
    if (curIdx === -1) return;

    document.body.classList.add("has-tester-bar");
    const bar = document.createElement("nav");
    bar.className = "tester-bar";
    bar.setAttribute("aria-label", "Панель тестировщика");

    const prev = stages[curIdx - 1];
    const next = stages[curIdx + 1];

    const prevEl = document.createElement("a");
    prevEl.textContent = "← Пред.";
    if (prev) {
      prevEl.href = "../" + prev.slug + "/?skipcheck=1";
    } else {
      prevEl.href = "#";
      prevEl.className = "is-disabled";
    }

    const hubEl = document.createElement("a");
    hubEl.className = "tester-hub-link";
    hubEl.href = "../" + payload.hubSlug + "/";
    hubEl.textContent = "ТЕСТ " + (curIdx + 1) + "/" + stages.length;

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.title = "Сбросить подсказки этой точки";
    resetBtn.textContent = "↻";
    resetBtn.addEventListener("click", function () {
      try {
        localStorage.removeItem(STORAGE_STATE);
      } catch (_) {}
      window.location.reload();
    });

    const nextEl = document.createElement("a");
    nextEl.className = "tester-next";
    if (next) {
      nextEl.href = "../" + next.slug + "/";
      nextEl.textContent = "След. →";
    } else {
      nextEl.href = "../" + payload.hubSlug + "/";
      nextEl.textContent = "К меню ✓";
    }

    const exitBtn = document.createElement("button");
    exitBtn.type = "button";
    exitBtn.title = "Выключить режим тестировщика";
    exitBtn.textContent = "✕";
    exitBtn.addEventListener("click", function () {
      try {
        localStorage.removeItem(STORAGE_TESTER);
      } catch (_) {}
      bar.remove();
      document.body.classList.remove("has-tester-bar");
    });

    bar.appendChild(prevEl);
    bar.appendChild(hubEl);
    bar.appendChild(resetBtn);
    bar.appendChild(nextEl);
    bar.appendChild(exitBtn);
    document.body.appendChild(bar);
  })();
})();
