/**
 * E.V.A — Evacuation Vigilance Assistant
 * Core Application Controller (Dual-ESP32 Architecture)
 */
(() => {
  const STORAGE_KEY = "eva_roster_v2";
  const ESP_CFG_KEY = "eva_dual_esp_cfg_v2";

  // Default initial roster assigned across Room 1 & Room 2
  const DEFAULT_ROSTER = [
    { uid: "A4:7F:12:9C", name: "Aarav Sharma", room: 1, safe: false, reader: null, time: "-" },
    { uid: "B9:3E:41:08", name: "Priya Nair", room: 1, safe: false, reader: null, time: "-" },
    { uid: "C1:88:D2:55", name: "Rohan Verma", room: 1, safe: false, reader: null, time: "-" },
    { uid: "D7:20:9A:44", name: "Meera Kapoor", room: 2, safe: false, reader: null, time: "-" },
    { uid: "E2:5B:77:19", name: "Karthik Iyer", room: 2, safe: false, reader: null, time: "-" },
    { uid: "F5:14:63:8A", name: "Ananya Sen", room: 2, safe: false, reader: null, time: "-" }
  ];

  const state = {
    mode: "sim", // "sim" | "live"
    flameDetected: false,
    flameAnalog: 120,
    quakeDetected: false,
    quakeGForce: 0.02,
    adxl: { x: 0.02, y: -0.01, z: 0.98 },
    manualBuzzer: false,
    fireBuzzer: false,
    quakeBuzzer: false,
    rgbMode: "nominal", // "nominal" | "fire" | "quake" | "dual" | "manual"
    autoVoiceEnabled: true,
    rooms: { 1: 3, 2: 3 },
    sensors: {
      r1_lower: 0, // 0: clear (HIGH), 1: beam break (LOW)
      r1_upper: 0,
      r2_lower: 0,
      r2_upper: 0
    },
    roster: loadRoster(),
    fbAssemblyTotal: null,
    lastRfidScan: null,
    esp1Connected: false,
    esp2Connected: false,
    esp1Writer: null,
    esp2Writer: null,
    espPollTimer: null,
    esp1Endpoint: "",
    esp2Endpoint: "",
    espPollMs: 1500,
    lastEspRfidHandled: "",
    seismicHistory: new Array(70).fill(0.02),
    activeEmergencySignature: "none"
  };

  const audio = new window.EvaAudioEngine();
  const incidents = new window.EvaIncidentTracker();

  // DOM helper
  const $ = (id) => document.getElementById(id);

  function loadRoster() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return structuredClone(DEFAULT_ROSTER);
  }

  function saveRoster() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.roster));
    } catch {}
  }

  function formatTime(date = new Date()) {
    return date.toLocaleTimeString([], { hour12: false });
  }

  function logEvent(message, severity = "info") {
    const logEl = $("eventLog");
    if (!logEl) return;
    const item = document.createElement("div");
    item.className = `log-entry sev-${severity}`;
    item.innerHTML = `<span class="log-time">[${formatTime()}]</span><span>${escapeHtml(message)}</span>`;
    logEl.prepend(item);
    while (logEl.children.length > 80) {
      logEl.removeChild(logEl.lastChild);
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function syncInitialRoomsFromRoster() {
    const counts = { 1: 0, 2: 0 };
    for (const p of state.roster) {
      if (!p.safe && (p.room === 1 || p.room === 2)) {
        counts[p.room]++;
      }
    }
    state.rooms = counts;
  }

  function getTotalInside() {
    return (state.rooms[1] || 0) + (state.rooms[2] || 0);
  }

  function getTotalSafe() {
    if (state.fbAssemblyTotal !== null) return state.fbAssemblyTotal;
    return state.roster.filter((p) => p.safe).length;
  }

  // Tabs Navigation
  function initTabs() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        switchTab(tab);
      });
    });
    $("btnGoRegistry")?.addEventListener("click", () => switchTab("registry"));
  }

  function switchTab(tab) {
    document.querySelectorAll(".nav-tab").forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tab}`);
    });
  }

  // Alarm, Respective Buzzers & 8-Bit RGB Strip Orchestration
  function evaluateAlarms(forceSpeak = false) {
    const fire = state.flameDetected;
    const quake = state.quakeDetected;
    const manual = state.manualBuzzer;

    let sig = "none";
    if (fire && quake) sig = "dual";
    else if (fire) sig = "fire";
    else if (quake) sig = "quake";
    else if (manual) sig = "manual";

    const changed = sig !== state.activeEmergencySignature;
    state.activeEmergencySignature = sig;

    // Determine respective buzzers and 8-bit RGB strip mode
    if (sig === "dual") {
      state.fireBuzzer = true;
      state.quakeBuzzer = true;
      state.rgbMode = "dual";
    } else if (sig === "fire") {
      state.fireBuzzer = true;
      state.quakeBuzzer = false;
      state.rgbMode = "fire";
    } else if (sig === "quake") {
      state.fireBuzzer = false;
      state.quakeBuzzer = true;
      state.rgbMode = "quake";
    } else if (sig === "manual") {
      state.fireBuzzer = true;
      state.quakeBuzzer = true;
      state.rgbMode = "manual";
    } else {
      state.fireBuzzer = false;
      state.quakeBuzzer = false;
      state.rgbMode = "nominal";
    }

    if (sig === "none") {
      audio.stopAll();
      sendEsp2Command("ALARM:CLEAR");
      $("voiceTranscript").textContent =
        "Standby. Automated evacuation voice-over will broadcast here when flame or seismic activity is detected.";
      if (incidents.activeIncident) {
        incidents.endIncident();
        renderReportsTab();
      }
    } else if (changed || forceSpeak) {
      if (changed && sig !== "none") {
        incidents.startIncident(sig, { 1: state.rooms[1], 2: state.rooms[2] }, state.roster);
        renderReportsTab();
      }
      audio.startAlarmLoop(sig);
      if (sig === "manual") {
        audio.stopVoiceLoop();
        sendEsp2Command("ALARM:MANUAL");
        $("voiceTranscript").textContent =
          "Manual Emergency Alarm active. Both Fire and Earthquake buzzers sounding with amber alert RGB strip.";
      } else {
        sendEsp2Command(sig === "fire" ? "ALARM:FIRE" : (sig === "quake" ? "ALARM:QUAKE" : "ALARM:DUAL"));
        if (state.autoVoiceEnabled) {
          const inside = getTotalInside();
          const occMsg = `${inside} ${inside === 1 ? "person is" : "people are"} currently inside Office Rooms 1 and 2.`;
          audio.startEmergencyVoiceLoop(sig, occMsg);
        }
      }
    }

    renderAll();
  }

  async function sendEsp2Command(cmd) {
    if (state.esp2Writer) {
      try {
        const encoder = new TextEncoder();
        await state.esp2Writer.write(encoder.encode(cmd + "\n"));
      } catch {}
    }
  }

  // Hazard Triggers
  function triggerFire(active) {
    if (state.flameDetected === active) return;
    state.flameDetected = active;
    state.flameAnalog = active ? 3420 : 120;
    logEvent(
      active
        ? "ESP32 NODE 2: Flame detected! Fire Buzzer (GPIO 13) active & 8-bit RGB strip set to RED flame strobe."
        : "ESP32 NODE 2: Flame sensor cleared. Fire buzzer silenced.",
      active ? "fire" : "safe"
    );
    evaluateAlarms(active);
  }

  function triggerQuake(active) {
    if (state.quakeDetected === active) return;
    state.quakeDetected = active;
    state.quakeGForce = active ? 1.52 : 0.02;
    state.adxl = active ? { x: 0.74, y: -0.68, z: 1.48 } : { x: 0.02, y: -0.01, z: 0.98 };
    logEvent(
      active
        ? "ESP32 NODE 2: ADXL345 3-axis seismic vibration exceeded threshold! Quake Buzzer (GPIO 12) active & 8-bit RGB strip pulsing AMBER wave."
        : "ESP32 NODE 2: ADXL345 seismic vibration stabilized.",
      active ? "quake" : "safe"
    );
    evaluateAlarms(active);
  }

  function toggleManualBuzzer() {
    state.manualBuzzer = !state.manualBuzzer;
    logEvent(
      state.manualBuzzer
        ? "OPERATOR: Manual Emergency Alarm activated! Sounding Fire & Quake buzzers."
        : "OPERATOR: Manual Emergency Alarm silenced.",
      state.manualBuzzer ? "fire" : "info"
    );
    evaluateAlarms();
  }

  function toggleFireBuzzerOnly() {
    state.fireBuzzer = !state.fireBuzzer;
    logEvent(
      `OPERATOR: Fire Buzzer (GPIO 13) manually toggled ${state.fireBuzzer ? "ON" : "OFF"}.`,
      state.fireBuzzer ? "fire" : "info"
    );
    renderAll();
  }

  function toggleQuakeBuzzerOnly() {
    state.quakeBuzzer = !state.quakeBuzzer;
    logEvent(
      `OPERATOR: Earthquake Buzzer (GPIO 12) manually toggled ${state.quakeBuzzer ? "ON" : "OFF"}.`,
      state.quakeBuzzer ? "quake" : "info"
    );
    renderAll();
  }

  function resetAllAlerts() {
    state.flameDetected = false;
    state.flameAnalog = 120;
    state.quakeDetected = false;
    state.quakeGForce = 0.02;
    state.manualBuzzer = false;
    state.fireBuzzer = false;
    state.quakeBuzzer = false;
    state.rgbMode = "nominal";
    audio.stopAll();
    sendEsp2Command("ALARM:CLEAR");
    logEvent("SYSTEM: All hazards, buzzers, and RGB strip reset to NOMINAL.", "info");
    evaluateAlarms();
  }

  // Bidirectional IR Directional Simulation (One on top, one below)
  // Entry: LOWER (breaks first) -> UPPER (breaks second) -> Count increment
  // Exit:  UPPER (breaks first) -> LOWER (breaks second) -> Count decrement
  function simulateDirectionalIR(roomNum, direction) {
    const isEntry = direction === "in";
    const lowerKey = roomNum === 1 ? "r1_lower" : "r2_lower";
    const upperKey = roomNum === 1 ? "r1_upper" : "r2_upper";

    const firstKey = isEntry ? lowerKey : upperKey;
    const secondKey = isEntry ? upperKey : lowerKey;

    const firstLabel = isEntry ? `R${roomNum}-LOWER` : `R${roomNum}-UPPER`;
    const secondLabel = isEntry ? `R${roomNum}-UPPER` : `R${roomNum}-LOWER`;

    // 1. Break first beam
    state.sensors[firstKey] = 1;
    renderAll();

    setTimeout(() => {
      // 2. Break second beam while first is clearing
      state.sensors[firstKey] = 0;
      state.sensors[secondKey] = 1;
      renderAll();

      setTimeout(() => {
        // 3. Clear second beam and update count
        state.sensors[secondKey] = 0;
        if (isEntry) {
          state.rooms[roomNum] = (state.rooms[roomNum] || 0) + 1;
          logEvent(
            `ESP32 NODE 1: Room ${roomNum} ENTRY sequence confirmed (${firstLabel} → ${secondLabel}). Room ${roomNum} count: ${state.rooms[roomNum]}.`,
            "info"
          );
        } else {
          state.rooms[roomNum] = Math.max(0, (state.rooms[roomNum] || 0) - 1);
          logEvent(
            `ESP32 NODE 1: Room ${roomNum} EXIT sequence confirmed (${firstLabel} → ${secondLabel}). Room ${roomNum} count: ${state.rooms[roomNum]}.`,
            "info"
          );
        }
        renderAll();
      }, 250);
    }, 250);
  }

  function testSingleBeam(sensorKey) {
    state.sensors[sensorKey] = 1;
    const pinMap = {
      r1_lower: "GPIO 32 (R1-LOWER)",
      r1_upper: "GPIO 33 (R1-UPPER)",
      r2_lower: "GPIO 25 (R2-LOWER)",
      r2_upper: "GPIO 26 (R2-UPPER)"
    };
    logEvent(`ESP32 NODE 1: Sensor beam trip on ${pinMap[sensorKey] || sensorKey}.`, "info");
    renderAll();
    setTimeout(() => {
      state.sensors[sensorKey] = 0;
      renderAll();
    }, 1200);
  }

  // Safe Assembly RFID Scanning
  function scanRfidAtGate(readerNum, specificUid = null) {
    let person = null;
    if (specificUid) {
      person = state.roster.find((p) => p.uid.toUpperCase() === specificUid.toUpperCase());
      if (!person) {
        person = {
          uid: specificUid.toUpperCase(),
          name: `Visitor (${specificUid.slice(-5)})`,
          room: 1,
          safe: false,
          reader: null,
          time: "-"
        };
        state.roster.push(person);
      }
    } else {
      person = state.roster.find((p) => !p.safe);
    }

    if (!person) {
      logEvent(`RFID Reader #${readerNum}: All registered personnel verified in Safe Assembly Area.`, "safe");
      flashGate(readerNum, "All personnel safe");
      return;
    }

    if (!person.safe && state.rooms[person.room] > 0) {
      state.rooms[person.room]--;
    }

    person.safe = true;
    person.reader = readerNum;
    person.time = formatTime();
    state.lastRfidScan = `${person.name} (${person.uid}) @ RFID #${readerNum}`;

    saveRoster();
    flashGate(readerNum, `${person.name} verified`);
    logEvent(
      `RFID #${readerNum} (Safe Assembly Area): ${person.name} [${person.uid}] verified SAFE from Room ${person.room}.`,
      "safe"
    );
    incidents.logEvacuation(person.uid, person.name, person.room, readerNum);
    renderAll();
    renderReportsTab();
  }

  function markInsideAgain(uid) {
    const person = state.roster.find((p) => p.uid === uid);
    if (!person) return;
    if (person.safe) {
      person.safe = false;
      person.reader = null;
      person.time = "-";
      state.rooms[person.room] = (state.rooms[person.room] || 0) + 1;
      saveRoster();
      logEvent(`ROSTER: ${person.name} returned to Office Room ${person.room}.`, "info");
      renderAll();
    }
  }

  function flashGate(readerNum, text) {
    const card = $(`rfidGate${readerNum}`);
    const status = $(`rfidStatus${readerNum}`);
    if (status) status.textContent = text;
    if (card) {
      card.classList.add("scan-flash");
      setTimeout(() => card.classList.remove("scan-flash"), 1400);
    }
  }

  function loadDemoShift() {
    state.roster = structuredClone(DEFAULT_ROSTER);
    syncInitialRoomsFromRoster();
    state.lastRfidScan = null;
    saveRoster();
    if ($("rfidStatus1")) $("rfidStatus1").textContent = "Ready for scan";
    if ($("rfidStatus2")) $("rfidStatus2").textContent = "Ready for scan";
    logEvent("ESP32 #1 SIM: Demo shift loaded across Rooms 1 & 2 (6 personnel).", "info");
    renderAll();
  }

  function simulateAllEvacuate() {
    const remaining = state.roster.filter((p) => !p.safe);
    if (remaining.length === 0) {
      logEvent("MUSTER: All personnel already accounted for at Safe Assembly Area.", "safe");
      return;
    }
    remaining.forEach((p, idx) => {
      setTimeout(() => {
        scanRfidAtGate((idx % 2) + 1, p.uid);
      }, idx * 350);
    });
  }

  // Render UI
  function renderAll() {
    const totalInside = getTotalInside();
    const totalSafe = getTotalSafe();
    const totalTracked = totalInside + totalSafe;
    const musterPct = totalTracked === 0 ? 100 : Math.round((totalSafe / totalTracked) * 100);

    // Global Alert State Classes
    document.body.classList.remove("state-nominal", "state-fire", "state-quake", "state-manual");
    const banner = $("alertBanner");
    banner.classList.remove("banner-fire", "banner-quake", "banner-manual");

    const titleEl = $("globalAlertTitle");
    const descEl = $("globalAlertDesc");

    if (state.flameDetected && state.quakeDetected) {
      document.body.classList.add("state-fire");
      banner.classList.add("banner-fire");
      titleEl.textContent = "CRITICAL DUAL EMERGENCY — FLAME & EARTHQUAKE ACTIVE";
      descEl.textContent = `ESP32 #2 Fire & Quake buzzers active! 8-Bit RGB Strip strobe. ${totalInside} inside Rooms 1 & 2.`;
    } else if (state.flameDetected) {
      document.body.classList.add("state-fire");
      banner.classList.add("banner-fire");
      titleEl.textContent = "FIRE EMERGENCY — ESP32 FLAME SENSOR TRIGGERED";
      descEl.textContent = `Fire Buzzer (GPIO 13) active & Red RGB flame strip pulsing! Evacuate Rooms 1 & 2 (${totalInside} remaining).`;
    } else if (state.quakeDetected) {
      document.body.classList.add("state-quake");
      banner.classList.add("banner-quake");
      titleEl.textContent = "EARTHQUAKE ALERT — ESP32 SEISMIC TRIGGERED";
      descEl.textContent = `Quake Buzzer (GPIO 12) active & Yellow RGB seismic wave! Peak vibration: ${state.quakeGForce.toFixed(2)} g.`;
    } else if (state.manualBuzzer) {
      document.body.classList.add("state-manual");
      banner.classList.add("banner-manual");
      titleEl.textContent = "MANUAL EMERGENCY ALARM ACTIVE";
      descEl.textContent = "Operator activated alarm buzzers and warning amber RGB strip across ESP32 grid.";
    } else {
      document.body.classList.add("state-nominal");
      titleEl.textContent = "ALL SYSTEMS NOMINAL — MONITORING ACTIVE";
      descEl.textContent = "ESP32 #1 (Rooms 1 & 2 Upper/Lower IR) and ESP32 #2 (Hazard, Buzzers & 8-Bit RGB) ready.";
    }

    // KPIs
    if ($("kpiTotalInside")) $("kpiTotalInside").textContent = String(totalInside);
    if ($("kpiRoom1")) $("kpiRoom1").textContent = String(state.rooms[1] || 0);
    if ($("kpiRoom2")) $("kpiRoom2").textContent = String(state.rooms[2] || 0);
    if ($("resetTabR1")) $("resetTabR1").textContent = String(state.rooms[1] || 0);
    if ($("resetTabR2")) $("resetTabR2").textContent = String(state.rooms[2] || 0);
    if ($("resetTabTotal")) $("resetTabTotal").textContent = String(totalInside);
    if ($("kpiTotalSafe")) $("kpiTotalSafe").textContent = String(totalSafe);
    if ($("kpiRemaining")) $("kpiRemaining").textContent = String(totalInside);
    if ($("kpiRemainingMeta")) {
      $("kpiRemainingMeta").textContent =
        totalInside === 0
          ? "Lower GPIO 25 • Upper GPIO 26 (Clear)"
          : state.flameDetected || state.quakeDetected
            ? "EVACUATION IN PROGRESS"
            : "Lower GPIO 25 • Upper GPIO 26";
    }
    if ($("kpiCardRemaining")) {
      $("kpiCardRemaining").classList.toggle(
        "kpi-alert",
        (state.rooms[2] || 0) > 0 && (state.flameDetected || state.quakeDetected)
      );
    }

    const alarmActive = state.flameDetected || state.quakeDetected || state.manualBuzzer;
    $("kpiAlarmState").textContent = state.flameDetected
      ? "FIRE BUZZER"
      : state.quakeDetected
        ? "QUAKE BUZZER"
        : state.manualBuzzer
          ? "DUAL BUZZERS"
          : "STANDBY";
    $("kpiVoiceState").textContent =
      (state.flameDetected || state.quakeDetected) && state.autoVoiceEnabled
        ? "Voice-Over & RGB Active"
        : alarmActive
          ? "Buzzers Sounding"
          : "ESP32 Actuators Armed";
    $("kpiCardAlarm").classList.toggle("kpi-alert", alarmActive);

    // Global Alarm Buttons
    $("btnManualBuzzer").classList.toggle("ringing", state.manualBuzzer);
    $("btnManualBuzzerLabel").textContent = state.manualBuzzer ? "Alarm Buzzers: RINGING" : "Alarm Buzzers: OFF";
    $("bigManualBuzzerBtn").classList.toggle("active", state.manualBuzzer);
    $("bigBuzzerTitle").textContent = state.manualBuzzer ? "STOP EMERGENCY ALARMS" : "TRIGGER EMERGENCY ALARM";
    $("bigBuzzerSub").textContent = state.manualBuzzer
      ? "Alarm buzzers are currently sounding — click to silence"
      : "Click to sound both buzzers & activate 8-bit RGB strip across linked ESP32s";

    $("btnMuteLabel").textContent = audio.muted ? "Audio: MUTED" : "Audio: ON";

    // Facility Map Hazard Accents
    const buildingZone = $("buildingZone");
    buildingZone.classList.toggle("hazard-fire", state.flameDetected);
    buildingZone.classList.toggle("hazard-quake", state.quakeDetected);
    $("corridorBar").classList.toggle("evacuating", state.flameDetected || state.quakeDetected);
    $("evacRouteBadge").classList.toggle("evac-active", state.flameDetected || state.quakeDetected);
    $("evacRouteBadge").textContent =
      state.flameDetected || state.quakeDetected ? "EVACUATE NOW" : "EXIT ROUTE READY";

    // Rooms 1 & 2 Cards & Sensor Dots
    for (let r = 1; r <= 2; r++) {
      const count = state.rooms[r] || 0;
      $(`roomCount${r}`).textContent = String(count);
      $(`espR${r}`).textContent = String(count);
      const card = $(`roomCard${r}`);
      card.classList.toggle("occupied", count > 0);
      card.classList.toggle("hazard-alert", count > 0 && (state.flameDetected || state.quakeDetected));

      const dotsWrap = $(`roomDots${r}`);
      dotsWrap.innerHTML = "";
      const visibleDots = Math.min(count, 12);
      for (let i = 0; i < visibleDots; i++) {
        const dot = document.createElement("span");
        dot.className = "person-dot";
        dotsWrap.appendChild(dot);
      }
      if (count > 12) {
        const extra = document.createElement("span");
        extra.style.fontSize = "0.7rem";
        extra.textContent = `+${count - 12}`;
        dotsWrap.appendChild(extra);
      }
    }

    // Upper & Lower IR Beam Dots
    $("dotR1Upper").classList.toggle("broken", state.sensors.r1_upper === 1);
    $("dotR1Lower").classList.toggle("broken", state.sensors.r1_lower === 1);
    $("dotR2Upper").classList.toggle("broken", state.sensors.r2_upper === 1);
    $("dotR2Lower").classList.toggle("broken", state.sensors.r2_lower === 1);

    // Safe Assembly Area (guarded if RFID section removed)
    if ($("assemblyCountBadge")) $("assemblyCountBadge").textContent = `${totalSafe} SAFE`;
    if ($("musterPercent")) $("musterPercent").textContent = `${musterPct}%`;
    if ($("musterProgressBar")) $("musterProgressBar").style.width = `${musterPct}%`;
    if ($("espLastRfid")) $("espLastRfid").textContent = state.lastRfidScan || "None yet";

    const chips = $("safeRosterChips");
    if (chips) {
      chips.innerHTML = "";
      const safePeople = state.roster.filter((p) => p.safe);
      if (safePeople.length === 0) {
        chips.innerHTML = `<span style="font-size:0.75rem;color:var(--muted)">No check-ins recorded yet.</span>`;
      } else {
        safePeople.forEach((p) => {
          const chip = document.createElement("span");
          chip.className = "safe-chip";
          chip.textContent = `${p.name} • Gate #${p.reader || "?"}`;
          chips.appendChild(chip);
        });
      }
    }

    // 8-Bit RGB Strip Visualizer (8 WS2812B LEDs)
    const mode = state.rgbMode;
    const modeBadge = $("rgbStripModeBadge");
    const modeLabels = {
      nominal: "MODE: NOMINAL GREEN",
      fire: "MODE: FLAME RED STROBE",
      quake: "MODE: SEISMIC AMBER WAVE",
      dual: "MODE: DUAL HAZARD STROBE",
      manual: "MODE: MANUAL ALARM AMBER"
    };
    if (modeBadge) {
      modeBadge.textContent = modeLabels[mode] || "MODE: NOMINAL";
      modeBadge.className = `badge-pill ${mode !== "nominal" ? "speaking" : ""}`;
    }

    for (let i = 1; i <= 8; i++) {
      const led = $(`rgbLed${i}`);
      if (led) {
        led.className = `rgb-led ${mode}`;
      }
    }

    // Respective Buzzers Control Boxes
    const fireBox = $("fireBuzzerBox");
    const quakeBox = $("quakeBuzzerBox");
    const fireTag = $("fireBuzzerTag");
    const quakeTag = $("quakeBuzzerTag");

    if (fireBox && fireTag) {
      const active = state.fireBuzzer;
      fireBox.classList.toggle("active", active);
      fireTag.textContent = active ? "GPIO 13 • SOUNDING" : "GPIO 13 • STANDBY";
    }
    if (quakeBox && quakeTag) {
      const active = state.quakeBuzzer;
      quakeBox.classList.toggle("active", active);
      quakeTag.textContent = active ? "GPIO 12 • SOUNDING" : "GPIO 12 • STANDBY";
    }

    // Board 1: ESP32 Node 1 Telemetry
    $("esp1ConnBadge").textContent = state.esp1Connected ? "LIVE WI-FI / USB" : "SIMULATED";
    $("esp1ConnBadge").classList.toggle("connected", state.esp1Connected);

    // Board 2: ESP32 Node 2 Telemetry
    $("esp2ConnBadge").textContent = state.esp2Connected ? "LIVE WI-FI / USB" : "SIMULATED";
    $("esp2ConnBadge").classList.toggle("connected", state.esp2Connected);

    const flameEl = $("espFlameState");
    flameEl.textContent = state.flameDetected ? "FLAME DETECTED" : "NO FLAME";
    flameEl.className = `metric-state ${state.flameDetected ? "danger" : "safe"}`;
    $("espFlameAnalog").textContent = `${state.flameAnalog} / 4095`;
    $("espFlameMeter").style.width = `${Math.min(100, Math.round((state.flameAnalog / 4095) * 100))}%`;
    $("espFlameDigitalPin").textContent = state.flameDetected ? "LOW (Flame Alert)" : "HIGH (Safe)";

    const quakeEl = $("espQuakeState");
    quakeEl.textContent = state.quakeDetected ? "EARTHQUAKE!" : "STABLE";
    quakeEl.className = `metric-state ${state.quakeDetected ? "warn" : "safe"}`;
    $("espGForce").textContent = `${state.quakeGForce.toFixed(2)} g`;

    const adxlEl = $("adxlAxesReadout");
    if (adxlEl && state.adxl) {
      const x = state.adxl.x || 0;
      const y = state.adxl.y || 0;
      const z = state.adxl.z || 0;
      const sX = (x >= 0 ? "+" : "") + x.toFixed(2);
      const sY = (y >= 0 ? "+" : "") + y.toFixed(2);
      const sZ = (z >= 0 ? "+" : "") + z.toFixed(2);
      adxlEl.innerHTML = `X: ${sX}g &nbsp;Y: ${sY}g &nbsp;Z: ${sZ}g`;
    }

    $("telemetryFireBuzzer").textContent = `GPIO 13 (${state.fireBuzzer ? "ACTIVE" : "OFF"})`;
    $("telemetryQuakeBuzzer").textContent = `GPIO 12 (${state.quakeBuzzer ? "ACTIVE" : "OFF"})`;
    $("telemetryRgbStrip").textContent = `GPIO 14 (${state.rgbMode.toUpperCase()})`;

    renderRosterTables();
  }

  function renderRosterTables() {
    const dashBody = $("dashboardRosterBody");
    const fullBody = $("fullRosterBody");
    if (!dashBody || !fullBody) return;
    dashBody.innerHTML = "";
    fullBody.innerHTML = "";

    state.roster.forEach((p) => {
      const statusBadge = p.safe
        ? `<span class="status-pill status-safe">Safe (RFID #${p.reader || 1})</span>`
        : `<span class="status-pill status-inside">Inside Room ${p.room}</span>`;

      const row1 = document.createElement("tr");
      row1.innerHTML = `
        <td><code>${escapeHtml(p.uid)}</code></td>
        <td>${escapeHtml(p.name)}</td>
        <td>Room ${p.room}</td>
        <td>${statusBadge}</td>
        <td>
          ${
            p.safe
              ? `<button class="btn btn-xs btn-ghost" data-mark-inside="${escapeHtml(p.uid)}">Return</button>`
              : `<button class="btn btn-xs btn-safe" data-scan-r1="${escapeHtml(p.uid)}">RFID #1</button>
                 <button class="btn btn-xs btn-safe" data-scan-r2="${escapeHtml(p.uid)}">RFID #2</button>`
          }
        </td>
      `;
      dashBody.appendChild(row1);

      const row2 = document.createElement("tr");
      row2.innerHTML = `
        <td><code>${escapeHtml(p.uid)}</code></td>
        <td>${escapeHtml(p.name)}</td>
        <td>Office Room ${p.room}</td>
        <td>${statusBadge}</td>
        <td>${p.reader ? `RFID #${p.reader}` : "-"}</td>
        <td>${escapeHtml(p.time || "-")}</td>
        <td>
          <button class="btn btn-xs btn-danger-outline" data-delete-uid="${escapeHtml(p.uid)}">Remove</button>
        </td>
      `;
      fullBody.appendChild(row2);
    });

    dashBody.querySelectorAll("[data-scan-r1]").forEach((b) =>
      b.addEventListener("click", () => scanRfidAtGate(1, b.dataset.scanR1))
    );
    dashBody.querySelectorAll("[data-scan-r2]").forEach((b) =>
      b.addEventListener("click", () => scanRfidAtGate(2, b.dataset.scanR2))
    );
    dashBody.querySelectorAll("[data-mark-inside]").forEach((b) =>
      b.addEventListener("click", () => markInsideAgain(b.dataset.markInside))
    );
    fullBody.querySelectorAll("[data-delete-uid]").forEach((b) =>
      b.addEventListener("click", () => {
        state.roster = state.roster.filter((x) => x.uid !== b.dataset.deleteUid);
        saveRoster();
        renderAll();
      })
    );
  }

  // Seismic Canvas Waveform
  function startSeismicOscilloscope() {
    const canvas = $("seismicCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");

    setInterval(() => {
      const target = state.quakeDetected
        ? 0.75 + Math.random() * 1.1
        : 0.015 + Math.random() * 0.03;

      if (state.mode === "sim" || !state.esp2Connected) {
        state.quakeGForce = target;
        $("espGForce").textContent = `${target.toFixed(2)} g`;
        if (state.quakeDetected) {
          state.adxl = {
            x: (Math.random() * 1.6 - 0.8),
            y: (Math.random() * 1.6 - 0.8),
            z: 0.98 + (Math.random() * 1.2 - 0.6)
          };
        } else {
          state.adxl = {
            x: +(0.01 + Math.random() * 0.02).toFixed(2),
            y: -(0.01 + Math.random() * 0.02).toFixed(2),
            z: +(0.98 + Math.random() * 0.02).toFixed(2)
          };
        }
        const adxlEl = $("adxlAxesReadout");
        if (adxlEl) {
          const sX = (state.adxl.x >= 0 ? "+" : "") + state.adxl.x.toFixed(2);
          const sY = (state.adxl.y >= 0 ? "+" : "") + state.adxl.y.toFixed(2);
          const sZ = (state.adxl.z >= 0 ? "+" : "") + state.adxl.z.toFixed(2);
          adxlEl.innerHTML = `X: ${sX}g &nbsp;Y: ${sY}g &nbsp;Z: ${sZ}g`;
        }
      }

      state.seismicHistory.push(state.quakeGForce);
      if (state.seismicHistory.length > 70) state.seismicHistory.shift();

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Grid line
      ctx.strokeStyle = "#172336";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      // Waveform
      ctx.strokeStyle = state.quakeDetected ? "#f59e0b" : "#10b981";
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.seismicHistory.forEach((val, idx) => {
        const x = (idx / (state.seismicHistory.length - 1)) * w;
        const amp = Math.min(1, val / 1.8) * (h * 0.42);
        const sign = idx % 2 === 0 ? -1 : 1;
        const y = h / 2 + sign * amp;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }, 140);
  }

  // Web Serial for direct USB connection to ESP32 #1 or ESP32 #2
  async function connectSerialBoard(boardId) {
    if (!("serial" in navigator)) {
      alert("Web Serial API is supported in Chrome or Microsoft Edge over localhost / HTTPS.");
      logEvent("HARDWARE: Web Serial not supported in this browser (use Chrome/Edge).", "info");
      return;
    }

    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 115200 });

      if (boardId === "esp1") {
        state.esp1Connected = true;
        state.esp1Writer = port.writable?.getWriter() || null;
        logEvent("ESP32 NODE 1: Connected via USB Serial (115200 baud).", "safe");
      } else {
        state.esp2Connected = true;
        state.esp2Writer = port.writable?.getWriter() || null;
        logEvent("ESP32 NODE 2: Connected via USB Serial (115200 baud).", "safe");
      }

      setMode("live");
      renderAll();

      const decoder = new TextDecoderStream();
      port.readable.pipeTo(decoder.writable).catch(() => {});
      const reader = decoder.readable.getReader();

      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          handleSerialJson(boardId, line.trim());
        }
      }
    } catch (err) {
      logEvent(`USB SERIAL (${boardId.toUpperCase()}): ${err.message || "Connection cancelled"}`, "info");
    }
  }

  function handleSerialJson(boardId, raw) {
    if (!raw.startsWith("{")) return;
    try {
      const data = JSON.parse(raw);
      if (data.board === "esp32_occupancy" || boardId === "esp1") {
        state.esp1Connected = true;
        if (Array.isArray(data.rooms)) {
          state.rooms[1] = Number(data.rooms[0]) || 0;
          state.rooms[2] = Number(data.rooms[1]) || 0;
        }
        if (data.sensors) {
          if (typeof data.sensors.r1_lower === "number") state.sensors.r1_lower = data.sensors.r1_lower;
          if (typeof data.sensors.r1_upper === "number") state.sensors.r1_upper = data.sensors.r1_upper;
          if (typeof data.sensors.r2_lower === "number") state.sensors.r2_lower = data.sensors.r2_lower;
          if (typeof data.sensors.r2_upper === "number") state.sensors.r2_upper = data.sensors.r2_upper;
        }
        if (data.lastRfid && data.lastRfid !== state.lastEspRfidHandled) {
          state.lastEspRfidHandled = data.lastRfid;
          scanRfidAtGate(Number(data.lastReader) === 2 ? 2 : 1, data.lastRfid);
        }
        renderAll();
      } else if (data.board === "esp32_hazard" || boardId === "esp2") {
        state.esp2Connected = true;
        if (typeof data.flame === "boolean" && data.flame !== state.flameDetected) triggerFire(data.flame);
        if (typeof data.flameAnalog === "number") state.flameAnalog = data.flameAnalog;
        if (typeof data.quake === "boolean" && data.quake !== state.quakeDetected) triggerQuake(data.quake);
        if (typeof data.quakeGForce === "number") state.quakeGForce = data.quakeGForce;
        if (data.adxl && typeof data.adxl.x === "number") {
          state.adxl = { x: data.adxl.x, y: data.adxl.y, z: data.adxl.z };
        } else if (typeof data.ax === "number") {
          state.adxl = { x: data.ax, y: data.ay, z: data.az };
        }
        if (typeof data.fireBuzzer === "boolean") state.fireBuzzer = data.fireBuzzer;
        if (typeof data.quakeBuzzer === "boolean") state.quakeBuzzer = data.quakeBuzzer;
        if (data.rgbMode) state.rgbMode = data.rgbMode;
        renderAll();
      }
    } catch {}
  }

  // Dual ESP32 Wi-Fi Polling
  function startEspPolling() {
    stopEspPolling();
    const url1 = $("esp1EndpointInput")?.value.trim() || "";
    const url2 = $("esp2EndpointInput")?.value.trim() || "";
    const ms = Math.max(400, Number($("espPollMsInput")?.value) || 1500);

    if (!url1 && !url2) {
      logEvent("ESP32: Enter at least one ESP32 Wi-Fi /status URL to poll.", "info");
      return;
    }

    state.esp1Endpoint = url1;
    state.esp2Endpoint = url2;
    state.espPollMs = ms;
    localStorage.setItem(ESP_CFG_KEY, JSON.stringify({ url1, url2, ms }));
    setMode("live");

    const pollBoth = async () => {
      // 1. Poll ESP32 #1 (Occupancy & RFID)
      if (url1) {
        try {
          const res = await fetch(url1, { cache: "no-store" });
          if (res.ok) {
            const data = await res.json();
            state.esp1Connected = true;
            if (Array.isArray(data.rooms)) {
              state.rooms[1] = Number(data.rooms[0]) || 0;
              state.rooms[2] = Number(data.rooms[1]) || 0;
            }
            if (data.sensors) {
              if (typeof data.sensors.r1_lower === "number") state.sensors.r1_lower = data.sensors.r1_lower;
              if (typeof data.sensors.r1_upper === "number") state.sensors.r1_upper = data.sensors.r1_upper;
              if (typeof data.sensors.r2_lower === "number") state.sensors.r2_lower = data.sensors.r2_lower;
              if (typeof data.sensors.r2_upper === "number") state.sensors.r2_upper = data.sensors.r2_upper;
            }
            if (typeof data.rssi === "number" && $("esp1Rssi")) {
              $("esp1Rssi").textContent = `${data.rssi} dBm`;
            }
            if (data.lastRfid && data.lastRfid !== state.lastEspRfidHandled) {
              state.lastEspRfidHandled = data.lastRfid;
              scanRfidAtGate(Number(data.lastReader) === 2 ? 2 : 1, data.lastRfid);
            }
          } else {
            state.esp1Connected = false;
          }
        } catch {
          state.esp1Connected = false;
        }
      }

      // 2. Poll ESP32 #2 (Hazard & Alarms)
      if (url2) {
        try {
          const res = await fetch(url2, { cache: "no-store" });
          if (res.ok) {
            const data = await res.json();
            state.esp2Connected = true;
            if (typeof data.flame === "boolean" && data.flame !== state.flameDetected) triggerFire(data.flame);
            if (typeof data.flameAnalog === "number") state.flameAnalog = data.flameAnalog;
            if (typeof data.quake === "boolean" && data.quake !== state.quakeDetected) triggerQuake(data.quake);
            if (typeof data.quakeGForce === "number") state.quakeGForce = data.quakeGForce;
            if (data.adxl && typeof data.adxl.x === "number") {
              state.adxl = { x: data.adxl.x, y: data.adxl.y, z: data.adxl.z };
            } else if (typeof data.ax === "number") {
              state.adxl = { x: data.ax, y: data.ay, z: data.az };
            }
            if (typeof data.fireBuzzer === "boolean") state.fireBuzzer = data.fireBuzzer;
            if (typeof data.quakeBuzzer === "boolean") state.quakeBuzzer = data.quakeBuzzer;
            if (data.rgbMode) state.rgbMode = data.rgbMode;
            if (typeof data.rssi === "number" && $("esp2Rssi")) {
              $("esp2Rssi").textContent = `${data.rssi} dBm`;
            }
          } else {
            state.esp2Connected = false;
          }
        } catch {
          state.esp2Connected = false;
        }
      }

      renderAll();
    };

    pollBoth();
    state.espPollTimer = setInterval(pollBoth, ms);
    logEvent(`ESP32 WI-FI: Polling active endpoints every ${ms} ms.`, "info");
  }

  function stopEspPolling() {
    if (state.espPollTimer) {
      clearInterval(state.espPollTimer);
      state.espPollTimer = null;
    }
    state.esp1Connected = false;
    state.esp2Connected = false;
    renderAll();
  }

  function setMode(mode) {
    state.mode = mode;
    $("btnModeSim")?.classList.toggle("active", mode === "sim");
    $("btnModeLive")?.classList.toggle("active", mode === "live");
    const note = $("syncStatusNote");
    if (note) {
      note.textContent =
        mode === "live"
          ? "Live Hardware mode active — listening for ESP32 #1 & ESP32 #2 telemetry."
          : "Simulation mode active — test Room IR, Safe RFID, Flame, Quake, Buzzers & 8-Bit RGB Strip.";
    }
  }

  // Voice engine list
  function populateVoices() {
    const sel = $("voiceSelect");
    if (!sel) return;
    const voices = audio.getVoices();
    sel.innerHTML = "";
    if (voices.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Default System Voice";
      sel.appendChild(opt);
      return;
    }
    voices.forEach((v) => {
      const opt = document.createElement("option");
      opt.value = v.name;
      opt.textContent = `${v.name} (${v.lang})`;
      if (v.default) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function initFirmwareBlocks() {
    if (!window.EVA_FIRMWARE) return;
    if ($("codeEsp1")) $("codeEsp1").textContent = window.EVA_FIRMWARE.esp1;
    if ($("codeEsp2")) $("codeEsp2").textContent = window.EVA_FIRMWARE.esp2;

    document.querySelectorAll(".copy-code-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = $(btn.dataset.target);
        if (!target) return;
        try {
          await navigator.clipboard.writeText(target.textContent);
          const orig = btn.textContent;
          btn.textContent = "Copied!";
          setTimeout(() => (btn.textContent = orig), 1400);
        } catch {}
      });
    });
  }

  function exportCsv() {
    const rows = [["UID", "Name", "AssignedRoom", "SafeAssemblyStatus", "RFIDReader", "Timestamp"]];
    state.roster.forEach((p) => {
      rows.push([
        p.uid,
        p.name,
        `Room ${p.room}`,
        p.safe ? "SAFE" : "INSIDE",
        p.reader ? `RFID #${p.reader}` : "-",
        p.time || "-"
      ]);
    });
    const csv = rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `eva-evacuation-log-${Date.now()}.csv`;
    a.click();
  }

  function bindEvents() {
    $("btnModeSim")?.addEventListener("click", () => setMode("sim"));
    $("btnModeLive")?.addEventListener("click", () => setMode("live"));

    $("btnManualBuzzer")?.addEventListener("click", toggleManualBuzzer);
    $("bigManualBuzzerBtn")?.addEventListener("click", toggleManualBuzzer);
    $("btnResetAll")?.addEventListener("click", resetAllAlerts);

    // Respective buzzer buttons
    $("btnToggleFireBuzzer")?.addEventListener("click", toggleFireBuzzerOnly);
    $("btnToggleQuakeBuzzer")?.addEventListener("click", toggleQuakeBuzzerOnly);

    $("btnMuteAudio")?.addEventListener("click", () => {
      audio.setMuted(!audio.muted);
      if (!audio.muted && state.activeEmergencySignature !== "none") {
        evaluateAlarms(true);
      }
      renderAll();
    });

    $("chkAutoVoice")?.addEventListener("change", (e) => {
      state.autoVoiceEnabled = e.target.checked;
      if (!state.autoVoiceEnabled) audio.stopVoiceLoop();
    });

    $("volumeSlider")?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      $("volumeVal").textContent = `${v}%`;
      audio.setVolume(v / 100);
    });

    $("voiceSelect")?.addEventListener("change", (e) => {
      audio.setVoiceName(e.target.value);
    });

    $("btnTestFireVoice")?.addEventListener("click", () => {
      audio.playFireSirenPulse();
      audio.speak(
        `Test announcement. Flame detected by ESP32 Fire Node. ${getTotalInside()} people inside Office Rooms 1 and 2. Evacuate immediately to the Safe Assembly Area.`
      );
      logEvent("AUDIO TEST: Fire alarm buzzer & voice-over tested.", "info");
    });

    $("btnTestQuakeVoice")?.addEventListener("click", () => {
      audio.playQuakeAlertPulse();
      audio.speak(
        "Test announcement. Earthquake seismic vibration detected by ESP32. Drop, cover, and hold on, then evacuate Rooms 1 and 2 to the Safe Assembly Area."
      );
      logEvent("AUDIO TEST: Earthquake buzzer & voice-over tested.", "info");
    });

    $("btnStopVoice")?.addEventListener("click", () => {
      audio.stopAll();
      logEvent("AUDIO: Audio stopped.", "info");
    });

    // Room IR Bidirectional Simulation Buttons
    document.querySelectorAll("[data-action='ir-in']").forEach((btn) =>
      btn.addEventListener("click", () => simulateDirectionalIR(Number(btn.dataset.room), "in"))
    );
    document.querySelectorAll("[data-action='ir-out']").forEach((btn) =>
      btn.addEventListener("click", () => simulateDirectionalIR(Number(btn.dataset.room), "out"))
    );
    document.querySelectorAll("[data-action='test-beam']").forEach((btn) =>
      btn.addEventListener("click", () => testSingleBeam(btn.dataset.sensor))
    );

    // RFID Safe Gates
    $("btnSimRfid1")?.addEventListener("click", () => scanRfidAtGate(1));
    $("btnSimRfid2")?.addEventListener("click", () => scanRfidAtGate(2));

    // Hazard Sim Buttons
    $("btnTriggerFire")?.addEventListener("click", () => triggerFire(true));
    $("btnTriggerQuake")?.addEventListener("click", () => triggerQuake(true));
    $("btnClearHazards")?.addEventListener("click", resetAllAlerts);
    $("btnPopulateDemo")?.addEventListener("click", loadDemoShift);
    $("btnEvacuateAllSim")?.addEventListener("click", simulateAllEvacuate);

    // Hardware Quick Connect Buttons
    $("btnConnectEsp1")?.addEventListener("click", () => connectSerialBoard("esp1"));
    $("btnConnectEsp2")?.addEventListener("click", () => connectSerialBoard("esp2"));
    $("btnConfigEsp")?.addEventListener("click", () => switchTab("hardware"));
    $("btnSaveEspConfig")?.addEventListener("click", startEspPolling);
    $("btnStopEspPoll")?.addEventListener("click", stopEspPolling);

    // Add Personnel Form (Rooms 1 & 2 only)
    $("addPersonForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const uid = $("newUid").value.trim().toUpperCase();
      const name = $("newName").value.trim();
      const room = Number($("newRoom").value);
      if (!uid || !name) return;

      const existing = state.roster.find((p) => p.uid === uid);
      if (existing) {
        existing.name = name;
        existing.room = room;
      } else {
        state.roster.push({ uid, name, room, safe: false, reader: null, time: "-" });
        state.rooms[room] = (state.rooms[room] || 0) + 1;
      }
      saveRoster();
      $("newUid").value = "";
      $("newName").value = "";
      logEvent(`ROSTER: Registered ${name} [${uid}] to Office Room ${room}.`, "info");
      renderAll();
    });

    $("btnClearLog")?.addEventListener("click", () => {
      $("eventLog").innerHTML = "";
    });
    $("btnExportCsv")?.addEventListener("click", exportCsv);

    // Incident Reports & PDF Export
    $("btnGenerateSummary")?.addEventListener("click", () => {
      const all = incidents.getAll();
      incidents.generateSummaryPdf(all);
      logEvent(`REPORT: Generated Summary PDF across ${all.length} incident(s).`, "info");
    });

    $("btnFilteredSummaryPdf")?.addEventListener("click", () => {
      const filtered = getFilteredIncidents();
      const fromVal = $("reportFromDate")?.value;
      const toVal = $("reportToDate")?.value;
      const fromDt = fromVal ? new Date(fromVal + "T00:00:00") : null;
      const toDt = toVal ? new Date(toVal + "T23:59:59") : null;
      incidents.generateSummaryPdf(filtered, fromDt, toDt);
      logEvent(`REPORT: Generated Filtered Summary PDF (${filtered.length} incident(s)).`, "info");
    });

    $("btnClearIncidents")?.addEventListener("click", () => {
      incidents.clearAll();
      renderReportsTab();
      logEvent("REPORT: Cleared stored incident history.", "info");
    });

    ["reportFromDate", "reportToDate", "reportTypeFilter"].forEach((id) => {
      $(id)?.addEventListener("change", renderReportsTab);
    });
  }

  function getFilteredIncidents() {
    let list = incidents.getAll();
    const fromVal = $("reportFromDate")?.value;
    const toVal = $("reportToDate")?.value;
    const typeVal = $("reportTypeFilter")?.value || "all";

    if (fromVal) {
      const fromDt = new Date(fromVal + "T00:00:00");
      list = list.filter((inc) => new Date(inc.startTime) >= fromDt);
    }
    if (toVal) {
      const toDt = new Date(toVal + "T23:59:59");
      list = list.filter((inc) => new Date(inc.startTime) <= toDt);
    }
    if (typeVal !== "all") {
      list = list.filter((inc) => inc.type === typeVal);
    }
    return list;
  }

  function renderReportsTab() {
    const all = incidents.getAll();
    const filtered = getFilteredIncidents();

    const activeCard = $("activeIncidentCard");
    if (activeCard) {
      if (incidents.activeIncident && !incidents.activeIncident.endTime) {
        const inc = incidents.activeIncident;
        activeCard.style.display = "block";
        $("activeIncTitle").textContent = `ONGOING ${inc.type.toUpperCase()} INCIDENT — ${inc.id}`;
        $("activeIncMeta").textContent = `Started ${new Date(inc.startTime).toLocaleString()} • ${inc.totalInsideAtStart} inside at start`;
        $("activeIncEvacuated").textContent = String(inc.totalEvacuated);
        $("activeIncRemaining").textContent = String(inc.totalRemaining);
      } else {
        activeCard.style.display = "none";
      }
    }

    if ($("incStatTotal")) {
      $("incStatTotal").textContent = String(all.length);
      $("incStatFires").textContent = String(all.filter((i) => i.type === "fire" || i.type === "dual").length);
      $("incStatQuakes").textContent = String(all.filter((i) => i.type === "quake" || i.type === "dual").length);
      $("incStatEvacuated").textContent = String(all.reduce((s, i) => s + i.totalEvacuated, 0));
      $("incStatResolved").textContent = String(all.filter((i) => i.resolved).length);
    }

    const tbody = $("incidentTableBody");
    const emptyMsg = $("noIncidentsMsg");
    if (!tbody) return;
    tbody.innerHTML = "";

    if (emptyMsg) {
      emptyMsg.style.display = filtered.length === 0 ? "flex" : "none";
    }

    filtered.forEach((inc) => {
      const dur =
        inc.durationSec != null
          ? `${Math.floor(inc.durationSec / 60)}m ${inc.durationSec % 60}s`
          : "Ongoing";
      const statusPill = inc.resolved
        ? `<span class="status-pill status-resolved">Resolved</span>`
        : `<span class="status-pill status-active">Active</span>`;

      const row = document.createElement("tr");
      row.innerHTML = `
        <td><code>${escapeHtml(inc.id)}</code></td>
        <td><strong>${escapeHtml(inc.type.toUpperCase())}</strong></td>
        <td>${escapeHtml(new Date(inc.startTime).toLocaleString())}</td>
        <td>${escapeHtml(dur)}</td>
        <td>${inc.totalEvacuated}</td>
        <td>${inc.totalRemaining}</td>
        <td>${statusPill}</td>
        <td>
          <button class="btn btn-xs btn-primary" data-pdf-id="${escapeHtml(inc.id)}">📄 Print PDF</button>
          <button class="btn btn-xs btn-danger-outline" data-del-inc="${escapeHtml(inc.id)}">Delete</button>
        </td>
      `;
      tbody.appendChild(row);
    });

    tbody.querySelectorAll("[data-pdf-id]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const inc = incidents.getById(btn.dataset.pdfId);
        if (inc) {
          incidents.generatePdf(inc);
          logEvent(`REPORT: Downloaded PDF for ${inc.id} (${inc.type.toUpperCase()}).`, "info");
        }
      })
    );

    tbody.querySelectorAll("[data-del-inc]").forEach((btn) =>
      btn.addEventListener("click", () => {
        incidents.deleteById(btn.dataset.delInc);
        renderReportsTab();
      })
    );
  }

  function init() {
    audio.onTranscriptChange = (txt) => {
      if ($("voiceTranscript")) $("voiceTranscript").textContent = txt;
    };
    audio.onSpeakingChange = (speaking) => {
      const pill = $("speakerStatusPill");
      if (pill) {
        pill.textContent = speaking ? "VOICE-OVER ACTIVE" : "SPEAKER STANDBY";
        pill.classList.toggle("speaking", speaking);
      }
    };

    syncInitialRoomsFromRoster();
    initTabs();
    initFirmwareBlocks();
    bindEvents();
    populateVoices();
    if ("speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = populateVoices;
    }

    try {
      const savedEsp = JSON.parse(localStorage.getItem(ESP_CFG_KEY) || "{}");
      if (savedEsp.url1 && $("esp1EndpointInput")) $("esp1EndpointInput").value = savedEsp.url1;
      if (savedEsp.url2 && $("esp2EndpointInput")) $("esp2EndpointInput").value = savedEsp.url2;
      if (savedEsp.ms && $("espPollMsInput")) $("espPollMsInput").value = savedEsp.ms;
    } catch {}

    setInterval(() => {
      const clock = $("liveClock");
      if (clock) clock.textContent = formatTime();
    }, 1000);
    if ($("liveClock")) $("liveClock").textContent = formatTime();

    startSeismicOscilloscope();
    renderAll();
    renderReportsTab();
    logEvent("E.V.A Command Center online: Dual-ESP32 architecture active (2 Rooms Upper/Lower IR + Respective Buzzers + 8-Bit RGB Strip).", "info");

    // ── Firebase event bridge ──────────────────────────────────────────────
    // firebase-integration.js dispatches these custom events when live data arrives.
    // We update the same state variables that the simulator uses, then re-render.

    document.addEventListener("eva:room", (e) => {
      const { room, net } = e.detail;
      state.rooms[room] = Math.max(0, net);
      renderAll();
    });

    document.addEventListener("eva:assembly", (e) => {
      const { north, south, people } = e.detail;
      const nCount = Number(north) || 0;
      const sCount = Number(south) || 0;
      state.fbAssemblyTotal = nCount + sCount;

      if ($("rfidStatus1")) $("rfidStatus1").textContent = `North Gate: ${nCount} check-ins`;
      if ($("rfidStatus2")) $("rfidStatus2").textContent = `South Gate: ${sCount} check-ins`;

      const fbPeople = people || {};
      const entries = Object.entries(fbPeople);
      if (entries.length > 0) {
        entries.forEach(([uid, data]) => {
          const readerNum = data.gate === "south" ? 2 : 1;
          const name = (window._evaFirebasePeople && window._evaFirebasePeople[uid]?.name) || data.name || `Visitor (${uid.slice(-5)})`;
          const timeStr = Number(data.timestamp) > 1e12
            ? new Date(Number(data.timestamp)).toLocaleTimeString()
            : formatTime();
          const existing = state.roster.find(p => p.uid.toUpperCase() === uid.toUpperCase());
          if (existing) {
            existing.name = name;
            existing.safe = true;
            existing.reader = readerNum;
            existing.time = timeStr;
          } else {
            state.roster.push({
              uid: uid.toUpperCase(),
              name,
              room: 1,
              safe: true,
              reader: readerNum,
              time: timeStr
            });
          }
          state.lastRfidScan = `${name} (${uid.toUpperCase()}) @ ${data.gate === "south" ? "South" : "North"} Gate`;
        });
      } else if (state.fbAssemblyTotal > 0) {
        state.lastRfidScan = `North: ${nCount} • South: ${sCount}`;
      } else {
        state.roster.forEach(p => { p.safe = false; p.reader = null; p.time = "-"; });
        state.lastRfidScan = null;
      }
      renderAll();
    });

    document.addEventListener("eva:fire", (e) => {
      const { detected } = e.detail;
      if (detected !== state.flameDetected) triggerFire(detected);
    });

    document.addEventListener("eva:quake", (e) => {
      const { detected, adxl } = e.detail;
      if (detected !== state.quakeDetected) triggerQuake(detected);
      if (adxl) {
        state.adxl = { x: adxl.x, y: adxl.y, z: adxl.z };
        state.quakeGForce = adxl.magnitude || 0;
      }
      renderAll();
    });

    document.addEventListener("eva:log", (e) => {
      logEvent("[Firebase] " + e.detail.msg, e.detail.severity || "info");
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
