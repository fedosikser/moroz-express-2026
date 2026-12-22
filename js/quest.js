/* ООО «Мороз Экспресс» — клиентский движок страниц квеста (T4)
 * - Плавный ducking фоновой музыки через Web Audio API (с откатом на HTMLAudioElement.volume)
 * - Бонусная кнопка «Мысли Лори» на Точке 1
 * - 3 уровня подсказок с плашками-подколами из сценария
 * - Эффект печати терминала для Точки 3
 * - Никаких общих баз данных со спойлерами: каждая страница хранит только свои данные
 */
(function () {
  "use strict";

  const data = window.STATION_DATA;
  if (!data) return;

  const STORAGE_MUSIC = "moroz_bg_music_on";
  const STORAGE_STATE = "moroz_state_" + data.id;
  const BG_NORMAL_VOL = 0.24;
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
          riddleOpen: Boolean(parsed.riddleOpen),
          hintsOpened: Array.isArray(parsed.hintsOpened)
            ? parsed.hintsOpened
            : [],
        };
      }
    } catch (_) {}
    return { riddleOpen: false, hintsOpened: [] };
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
  let bgStarted = false;
  let audioCtx = null;
  let bgGain = null;
  let webAudioReady = false;
  let duckDepth = 0; // число активных источников озвучки/SFX
  let bgFadeTimer = null;

  // Создаём аудио-элементы
  const bgAudio = data.bgAudio ? new Audio(data.bgAudio) : null;
  if (bgAudio) {
    bgAudio.loop = true;
    bgAudio.preload = "metadata";
    bgAudio.setAttribute("playsinline", "");
    bgAudio.volume = BG_NORMAL_VOL;
  }

  const voiceAudio = data.voiceAudio ? new Audio(data.voiceAudio) : null;
  if (voiceAudio) {
    voiceAudio.preload = "metadata";
    voiceAudio.setAttribute("playsinline", "");
    voiceAudio.volume = VOICE_VOL;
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
      a.volume = 0.72;
      sfxCache.set(src, a);
    }
    return sfxCache.get(src);
  }

  // Web Audio GainNode для надёжного ducking на iOS Safari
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
      bgAudio.volume = 1.0; // громкость управляется через GainNode
      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(function () {});
      }
    } catch (_) {
      // Откат на HTMLAudioElement.volume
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
    const dur = durationSec == null ? 0.42 : durationSec;

    if (webAudioReady && bgGain && audioCtx) {
      const now = audioCtx.currentTime;
      const g = bgGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(target, now + Math.max(0.08, dur));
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
      applyBgVolume(0.35);
      const p = bgAudio.play();
      if (p && typeof p.then === "function") {
        p.then(function () {
          bgStarted = true;
          updateMusicBtn();
        }).catch(function () {
          // Автозапуск без жеста пользователя может быть заблокирован
        });
      }
    }
  }

  function duckPush() {
    duckDepth += 1;
    applyBgVolume(0.32);
  }

  function duckPop() {
    duckDepth = Math.max(0, duckDepth - 1);
    applyBgVolume(0.65);
  }

  function playSfx(src, force) {
    if (!src || (!musicEnabled && !force)) return;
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
    setTimeout(release, 4500);
  }

  // DOM элементы
  const mascotImg = document.getElementById("mascotImg");
  const stampOverlay = document.getElementById("stampOverlay");
  const musicBtn = document.getElementById("musicBtn");
  const musicLabel = document.getElementById("musicLabel");
  const particlesLayer = document.getElementById("particlesLayer");

  const playBtn = document.getElementById("playBtn");
  const playIcon = document.getElementById("playIcon");
  const seekRange = document.getElementById("seekRange");
  const curTimeEl = document.getElementById("curTime");
  const durTimeEl = document.getElementById("durTime");
  const waveEl = document.getElementById("waveEl");
  const playerNote = document.getElementById("playerNote");
  const playerError = document.getElementById("playerError");

  const bonusBtn = document.getElementById("bonusLoriBtn");
  const bonusTranscript = document.getElementById("bonusLoriTranscript");
  const bonusStatus = document.getElementById("bonusLoriStatus");

  const textToggleBtn = document.getElementById("textToggleBtn");
  const transcriptBody = document.getElementById("transcriptBody");

  const revealBtn = document.getElementById("revealRiddleBtn");
  const riddlePanel = document.getElementById("riddlePanel");
  const celebrationBanner = document.getElementById("celebrationBanner");
  const hintsContainer = document.getElementById("hintsContainer");
  const roastDialog = document.getElementById("roastDialog");
  const roastSticker = document.getElementById("roastSticker");
  const roastTitle = document.getElementById("roastTitle");
  const roastText = document.getElementById("roastText");
  const roastCancel = document.getElementById("roastCancel");
  const roastConfirm = document.getElementById("roastConfirm");

  const speakerBtns = Array.from(document.querySelectorAll(".speaker-chip"));
  const terminalRiddleEl = document.getElementById("terminalRiddleLog");
  const skipTypeBtn = document.getElementById("skipTypeBtn");

  // Генерация снежинок / тёплых искорок
  if (particlesLayer && !prefersReduced) {
    const mode = data.particles || "spark";
    const count = mode === "snow" ? 26 : 16;
    for (let i = 0; i < count; i++) {
      const el = document.createElement("span");
      el.className = "particle particle--" + mode;
      const size = mode === "snow" ? 3 + Math.random() * 4.5 : 3 + Math.random() * 3.5;
      el.style.width = size + "px";
      el.style.height = size + "px";
      el.style.left = (Math.random() * 100).toFixed(2) + "%";
      el.style.animationDuration = (mode === "snow" ? 5.5 + Math.random() * 5.5 : 7 + Math.random() * 6).toFixed(2) + "s";
      el.style.animationDelay = (-Math.random() * 10).toFixed(2) + "s";
      el.style.setProperty("--drift", (Math.random() * 48 - 24).toFixed(1) + "px");
      particlesLayer.appendChild(el);
    }
  }

  // Формат времени
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ":" + (r < 10 ? "0" : "") + r;
  }

  // Маскот: пружинный скачок
  let currentMascotSrc = mascotImg ? mascotImg.getAttribute("src") : "";
  function setMascot(src, alt) {
    if (!mascotImg || !src) return;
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

  // Кнопка музыки
  function updateMusicBtn() {
    if (!musicBtn) return;
    musicBtn.setAttribute("aria-pressed", musicEnabled ? "true" : "false");
    const onIcon = musicBtn.querySelector(".icon-on");
    const offIcon = musicBtn.querySelector(".icon-off");
    if (onIcon) onIcon.hidden = !musicEnabled;
    if (offIcon) offIcon.hidden = musicEnabled;
    if (musicLabel) musicLabel.textContent = musicEnabled ? "Музыка" : "Без фона";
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
        applyBgVolume(0.45);
      } else {
        applyBgVolume(0.2);
        setTimeout(function () {
          if (!musicEnabled && bgAudio && !bgAudio.paused) {
            bgAudio.pause();
          }
        }, 230);
      }
    });
  }

  // SVG иконки Play/Pause
  const ICON_PLAY =
    '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>';
  const ICON_PAUSE =
    '<rect x="7" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13" y="5" width="4" height="14" rx="1" fill="currentColor"/>';

  let voiceDuckActive = false;
  let bonusDuckActive = false;
  let isSeeking = false;

  function setVoiceUi(playing) {
    if (playIcon) playIcon.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    if (playBtn) {
      playBtn.setAttribute("aria-label", playing ? "Поставить на паузу" : "Включить сообщение");
    }
    setTalking(playing || (bonusAudio && !bonusAudio.paused));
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
    if (bonusStatus) bonusStatus.textContent = "Нажмите, чтобы послушать пса Лори";
  }

  function stopVoice() {
    if (!voiceAudio) return;
    if (!voiceAudio.paused) voiceAudio.pause();
    if (voiceDuckActive) {
      voiceDuckActive = false;
      duckPop();
    }
    setVoiceUi(false);
  }

  // Предзагрузка стикеров из таймлайна, чтобы смена кадра была мгновенной
  const timelineCues = Array.isArray(data.cues)
    ? data.cues
    : Array.isArray(data.speakerCues)
      ? data.speakerCues
      : null;

  (function preloadCueStickers() {
    const urls = new Set();
    if (timelineCues) {
      timelineCues.forEach(function (c) {
        if (c.img || c.sticker) urls.add(c.img || c.sticker);
      });
    }
    if (data.bonus && Array.isArray(data.bonus.cues)) {
      data.bonus.cues.forEach(function (c) {
        if (c.img) urls.add(c.img);
      });
    }
    if (data.riddleSticker) urls.add(data.riddleSticker);
    urls.forEach(function (u) {
      const im = new Image();
      im.src = u;
    });
  })();

  // Основной плеер
  if (playBtn && voiceAudio) {
    voiceAudio.addEventListener("loadedmetadata", function () {
      if (durTimeEl) durTimeEl.textContent = fmtTime(voiceAudio.duration);
      if (seekRange) seekRange.max = String(Math.floor(voiceAudio.duration) || 100);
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

      // Переключение стикера по таймлайну озвучки ({ t, img } или speakerCues)
      if (timelineCues && timelineCues.length > 0) {
        const t = voiceAudio.currentTime;
        let activeCue = timelineCues[0];
        for (let i = 0; i < timelineCues.length; i++) {
          const cueTime = timelineCues[i].t != null ? timelineCues[i].t : timelineCues[i].at;
          if (t >= cueTime) activeCue = timelineCues[i];
        }
        if (activeCue && (!bonusAudio || bonusAudio.paused)) {
          setMascot(activeCue.img || activeCue.sticker, activeCue.alt || "");
          if (activeCue.id) {
            speakerBtns.forEach(function (btn) {
              btn.classList.toggle("is-active", btn.dataset.speaker === activeCue.id);
            });
          }
        }
      }
    });

    voiceAudio.addEventListener("ended", function () {
      if (voiceDuckActive) {
        voiceDuckActive = false;
        duckPop();
      }
      setVoiceUi(false);
      if (playerNote) {
        playerNote.textContent = data.endedNote || "Сообщение завершено — можно переслушать или открыть загадку.";
      }
    });

    voiceAudio.addEventListener("error", function () {
      if (voiceDuckActive) {
        voiceDuckActive = false;
        duckPop();
      }
      setVoiceUi(false);
      if (playerError) {
        playerError.hidden = false;
        playerError.textContent = "Аудио не загрузилось — но ниже есть полный текст сообщения.";
      }
    });

    playBtn.addEventListener("click", function () {
      if (playerError) playerError.hidden = true;
      ensureAudioContext();
      startBgIfAllowed();

      if (voiceAudio.paused) {
        stopBonus();
        if (data.playSticker) {
          setMascot(data.playSticker, data.playStickerAlt || "");
        }
        if (!voiceDuckActive) {
          voiceDuckActive = true;
          duckPush();
        }
        const p = voiceAudio.play();
        if (p && typeof p.then === "function") {
          p.then(function () {
            setVoiceUi(true);
            if (playerNote && data.playingNote) {
              playerNote.textContent = data.playingNote;
            }
          }).catch(function () {
            if (voiceDuckActive) {
              voiceDuckActive = false;
              duckPop();
            }
            setVoiceUi(false);
            if (playerError) {
              playerError.hidden = false;
              playerError.textContent = "Браузер приостановил звук — нажмите Play ещё раз или читайте текст ниже.";
            }
          });
        }
      } else {
        voiceAudio.pause();
        if (voiceDuckActive) {
          voiceDuckActive = false;
          duckPop();
        }
        setVoiceUi(false);
        if (playerNote) {
          playerNote.textContent = "Пауза — музыка плавно возвращается.";
        }
      }
    });

    if (seekRange) {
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
  } else if (playBtn && data.previewAudioJingleOnly) {
    // Безопасный предпросмотр для Точки 5 (без спойлер-аудио)
    let jinglePlaying = false;
    playBtn.addEventListener("click", function () {
      ensureAudioContext();
      startBgIfAllowed();
      if (!jinglePlaying) {
        jinglePlaying = true;
        setVoiceUi(true);
        if (playerNote) {
          playerNote.textContent = "Звучит заставка «Мороз-ТВ» и праздничный фон (полный выпуск подключится к финалу).";
        }
        playSfx(data.previewAudioJingleOnly, true);
        setTimeout(function () {
          jinglePlaying = false;
          setVoiceUi(false);
        }, 2300);
      }
    });
  }

  // Ручное переключение персонажей на Точке 1
  if (speakerBtns.length > 0) {
    speakerBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        speakerBtns.forEach(function (b) {
          b.classList.toggle("is-active", b === btn);
        });
        setMascot(btn.dataset.sticker, btn.dataset.alt || "");
      });
    });
  }

  // Бонус «Мысли Лори» на Точке 1
  if (bonusBtn && bonusAudio && data.bonus) {
    if (Array.isArray(data.bonus.cues) && data.bonus.cues.length > 0) {
      bonusAudio.addEventListener("timeupdate", function () {
        if (bonusAudio.paused) return;
        const t = bonusAudio.currentTime;
        let activeCue = data.bonus.cues[0];
        for (let i = 0; i < data.bonus.cues.length; i++) {
          if (t >= data.bonus.cues[i].t) activeCue = data.bonus.cues[i];
        }
        if (activeCue) setMascot(activeCue.img, activeCue.alt || "Лори");
      });
    }

    bonusAudio.addEventListener("ended", function () {
      stopBonus();
      if (data.bonus.endSticker) {
        setMascot(data.bonus.endSticker, data.bonus.endAlt || "Лори");
      }
      if (bonusStatus) bonusStatus.textContent = "Лори всё сказал! Нажмите, чтобы переслушать";
      setTalking(voiceAudio && !voiceAudio.paused);
    });

    bonusAudio.addEventListener("error", function () {
      stopBonus();
      if (bonusTranscript) bonusTranscript.hidden = false;
      if (bonusStatus) bonusStatus.textContent = "Запись недоступна — текст Лори открыт ниже";
    });

    bonusBtn.addEventListener("click", function () {
      ensureAudioContext();
      startBgIfAllowed();
      if (bonusAudio.paused) {
        stopVoice();
        if (bonusTranscript) bonusTranscript.hidden = false;
        setMascot(data.bonus.sticker, data.bonus.stickerAlt || "Лори слушает");
        if (!bonusDuckActive) {
          bonusDuckActive = true;
          duckPush();
        }
        bonusBtn.classList.add("is-playing");
        bonusBtn.setAttribute("aria-pressed", "true");
        if (bonusStatus) bonusStatus.textContent = "Говорит Лори… (фон приглушён)";
        const p = bonusAudio.play();
        if (p && typeof p.then === "function") {
          p.then(function () {
            setTalking(true);
          }).catch(function () {
            stopBonus();
          });
        }
      } else {
        stopBonus();
        setTalking(false);
        if (bonusStatus) bonusStatus.textContent = "Пауза — нажмите, чтобы дослушать Лори";
      }
    });
  }

  // Переключатель видимости текста поздравления
  if (textToggleBtn && transcriptBody) {
    textToggleBtn.addEventListener("click", function () {
      const hidden = transcriptBody.hidden;
      transcriptBody.hidden = !hidden;
      textToggleBtn.textContent = hidden ? "Скрыть текст" : "Показать текст";
      textToggleBtn.setAttribute("aria-expanded", hidden ? "true" : "false");
    });
  }

  // Конфетти при находке подарка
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
    for (let i = 0; i < 20; i++) {
      const p = document.createElement("span");
      p.className = "burst-piece";
      p.style.left = cx + "px";
      p.style.top = cy + "px";
      p.style.background = colors[i % colors.length];
      const angle = (Math.PI * 2 * i) / 20 + (Math.random() * 0.35 - 0.17);
      const dist = 70 + Math.random() * 110;
      p.style.setProperty("--bx", (Math.cos(angle) * dist).toFixed(1) + "px");
      p.style.setProperty("--by", (Math.sin(angle) * dist - 30).toFixed(1) + "px");
      p.style.setProperty("--br", (Math.random() * 360 - 180).toFixed(0) + "deg");
      layer.appendChild(p);
    }
    document.body.appendChild(layer);
    setTimeout(function () {
      layer.remove();
    }, 1200);
  }

  // Печатная машинка для терминала (Точка 3)
  let typeTimer = null;
  function runTerminalTypewriter() {
    if (!terminalRiddleEl || !data.terminalRiddleText) return;
    const full = data.terminalRiddleText;
    if (typeTimer) {
      clearInterval(typeTimer);
      typeTimer = null;
    }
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
      const slice = full.slice(0, idx);
      terminalRiddleEl.textContent = slice;
      if (idx >= full.length) {
        clearInterval(typeTimer);
        typeTimer = null;
        if (skipTypeBtn) skipTypeBtn.hidden = true;
      } else {
        terminalRiddleEl.appendChild(cursor);
      }
    }, 34);
  }

  // Открытие блока «Куда дальше?» / празднование находки
  function openRiddle(fromClick) {
    if (!riddlePanel) return;
    riddlePanel.hidden = false;
    if (celebrationBanner) celebrationBanner.hidden = false;
    if (revealBtn) revealBtn.hidden = true;
    if (stampOverlay && data.stampOnReveal) {
      stampOverlay.classList.add("is-visible");
    }
    if (data.riddleSticker) {
      setMascot(data.riddleSticker, data.riddleStickerAlt || "");
    }
    if (fromClick) {
      state.riddleOpen = true;
      saveState();
      ensureAudioContext();
      startBgIfAllowed();
      playSfx(data.revealSfx || "../../audio/sfx-found-chime.mp3");
      fireBurst(revealBtn);
      riddlePanel.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth", block: "nearest" });
    }
    runTerminalTypewriter();
  }

  if (revealBtn) {
    revealBtn.addEventListener("click", function () {
      openRiddle(true);
    });
  }

  if (state.riddleOpen && riddlePanel) {
    openRiddle(false);
  }

  // Подсказки с плашками-подколами
  const ROAST_ICONS = [
    "../../img/stickers/santa-09-skeptical.webp",
    "../../img/stickers/santa-10-notepad.webp",
    "../../img/stickers/santa-11-sigh-shrug.webp",
  ];
  const LOCK_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const KEY_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="14" r="4"/><path d="M11 11l8-8M16 6l3 3M14 8l2 2"/></svg>';
  const CHECK_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';

  let pendingHintIdx = null;

  function renderHints() {
    if (!hintsContainer || !Array.isArray(data.hints) || data.hints.length === 0) {
      return;
    }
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
      status.textContent = opened ? "Открыто" : unlocked ? "Нажмите" : "Сначала прошлую";

      btn.appendChild(left);
      btn.appendChild(status);

      btn.addEventListener("click", function () {
        if (opened) return;
        ensureAudioContext();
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

  function openRoastDialog(idx, hint) {
    pendingHintIdx = idx;
    const pool = hint.roasts || ["Точно открываем подсказку?"];
    const line = pool[Math.floor(Math.random() * pool.length)];
    if (roastSticker) {
      roastSticker.src = hint.roastSticker || ROAST_ICONS[idx] || ROAST_ICONS[0];
      roastSticker.alt = "Персонаж подшучивает над запросом подсказки";
    }
    if (roastTitle) {
      roastTitle.textContent = hint.roastTitle || "Погодите-ка!";
    }
    if (roastText) {
      roastText.textContent = line;
    }
    if (roastDialog && typeof roastDialog.showModal === "function") {
      roastDialog.showModal();
    } else if (window.confirm(line)) {
      confirmHintOpen();
    }
  }

  function confirmHintOpen() {
    if (pendingHintIdx === null) return;
    const idx = pendingHintIdx;
    pendingHintIdx = null;
    if (state.hintsOpened.indexOf(idx) === -1) {
      state.hintsOpened.push(idx);
      saveState();
    }
    if (roastDialog && roastDialog.open) roastDialog.close();
    playSfx(data.hintSfx || "../../audio/sfx-terminal-beep.mp3");
    if (data.hints[idx] && data.hints[idx].revealSticker) {
      setMascot(data.hints[idx].revealSticker, "");
    }
    renderHints();
  }

  if (roastCancel && roastDialog) {
    roastCancel.addEventListener("click", function () {
      pendingHintIdx = null;
      roastDialog.close();
    });
  }

  if (roastConfirm) {
    roastConfirm.addEventListener("click", confirmHintOpen);
  }

  if (roastDialog) {
    roastDialog.addEventListener("click", function (e) {
      if (e.target === roastDialog) {
        pendingHintIdx = null;
        roastDialog.close();
      }
    });
  }

  renderHints();
})();
